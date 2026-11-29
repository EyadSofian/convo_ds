import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { authorize, chatFileMessageType, chatFileSizeLimit, type OutboundMedia } from '@convo/domain';
import { InboundMediaService } from '../channels/inbound-media.service.js';
import { parseSendMessage } from '../channels/outbound-request.js';
import { OutboundService } from '../channels/outbound.service.js';
import type { ApiConfig } from '../config.js';
import { latestConversationInbound } from '../conversations/event-boundary.js';
import { readableScope } from '../conversations/inbox-query-compiler.js';
import { readDetail, resourceOf } from '../conversations/record.js';
import { readTimeline, timelineBinding, timelineCodec, TIMELINE_PAGE_SIZE } from '../conversations/timeline.js';
import { ApiHttpError } from '../http-error.js';
import { API_CONFIG } from '../tokens.js';
import { CrmWhatsAppService, crmClientId, invalid, notFound, object, uuid, type CrmContext } from './crm-whatsapp.service.js';

export function crmAttachments(attachments: unknown) {
  if (!Array.isArray(attachments)) return [];
  return attachments.flatMap((item: unknown, index) => {
    if (typeof item !== 'object' || item === null) return [];
    const entry = item as Record<string, unknown>;
    const stored = entry['storedMedia'] === true;
    if (!stored && (typeof entry['providerId'] !== 'string' || entry['providerId'] === '')) return [];
    return [{
      index, source: stored ? 'outbound' : 'inbound',
      type: typeof entry['type'] === 'string' ? entry['type'] : null,
      mimeType: typeof entry['mimeType'] === 'string' ? entry['mimeType'] : null,
      filename: typeof entry['filename'] === 'string' ? entry['filename'] : null,
      caption: typeof entry['caption'] === 'string' ? entry['caption'] : null,
    }];
  });
}

@Injectable()
export class CrmInboxService {
  constructor(
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Inject(CrmWhatsAppService) private readonly crm: CrmWhatsAppService,
    @Inject(OutboundService) private readonly outbound: OutboundService,
    @Inject(InboundMediaService) private readonly inboundMedia: InboundMediaService,
  ) {}

  async list(context: CrmContext, connectionId?: string, cursor?: string) {
    this.requireInbox(context);
    const connection = connectionId === undefined ? null : uuid(connectionId, 'connectionId');
    if (connection !== null && !context.key.connection_ids.includes(connection)) throw notFound();
    const after = cursor === undefined ? null : uuid(cursor, 'cursor');
    const values: unknown[] = [context.key.connection_ids, connection, after];
    const scope = readableScope(context.principal, (value) => { values.push(value); return `$${values.length}`; });
    const rows = await context.sql.query<{ id: string } & Record<string, unknown>>(
      `SELECT c.id::text, c.connection_id::text AS "connectionId", c.contact_id::text AS "contactId",
              c.peer_identity AS "customerIdentity", contact.display_name AS "customerName",
              c.assignee_membership_id::text AS "assigneeMembershipId", c.status, c.last_activity_at AS "lastActivityAt"
         FROM conversations c
         JOIN channel_connections line ON line.id=c.connection_id AND line.kind='whatsapp' AND line.disconnected_at IS NULL
         LEFT JOIN contacts contact ON contact.id=c.contact_id AND contact.deleted_at IS NULL
        WHERE c.connection_id=ANY($1::uuid[]) AND ($2::uuid IS NULL OR c.connection_id=$2)
          AND ($3::uuid IS NULL OR c.id>$3) AND c.deleted_at IS NULL AND ${scope}
        ORDER BY c.id LIMIT 51`, values,
    );
    return { items: rows.rows.slice(0, 50), nextCursor: rows.rows.length > 50 ? rows.rows[49]!.id : null };
  }

  async transcript(context: CrmContext, id: string, cursor?: string) {
    const detail = await this.thread(context, id);
    const codec = timelineCodec(this.config.secrets.idempotencyHash);
    const binding = timelineBinding(context.tenantId, `${context.key.id}:${detail.id}`);
    const decoded = cursor === undefined ? null : codec.decode(cursor, binding);
    if (decoded?.status === 'rejected') throw new ApiHttpError(400, decoded.code, decoded.message);
    const after = decoded === null ? null : { at: decoded.after.value, id: decoded.after.id };
    const { sql } = context;
    const [page, inbound] = await Promise.all([
      readTimeline(sql, detail.id, detail.connectionId, detail.peerIdentity, after, TIMELINE_PAGE_SIZE),
      latestConversationInbound(sql, detail.id),
    ]);
    const closes = inbound.lastInboundAt === null ? null : new Date(inbound.lastInboundAt.getTime() + 86_400_000);
    const oldest = page.rows[0];
    return {
      conversationId: detail.id, connectionId: detail.connectionId, contactId: detail.contactId, status: detail.status,
      serviceWindow: { open: closes !== null && closes > inbound.serverNow, lastCustomerMessageAt: inbound.lastInboundAt, expiresAt: closes },
      items: page.rows.map((row) => ({
        id: row.id, direction: row.direction, at: row.at, type: row.content_type, text: row.text ?? row.template_preview,
        commandState: row.command_state, deliveryState: row.delivery_state, authorMembershipId: row.author_membership_id,
        attachments: crmAttachments(row.attachments),
      })),
      nextCursor: page.hasMore && oldest !== undefined ? codec.encode(binding, { value: oldest.at, id: oldest.id }, 900) : null,
    };
  }

  async replyText(context: CrmContext, id: string, body: unknown) {
    const input = object(body);
    if (typeof input['text'] !== 'string' || input['text'].trim() === '') throw invalid('Provide non-empty message text.');
    return this.reply(context, id, input['clientMessageId'], input['text']);
  }

  async replyMedia(context: CrmContext, id: string, clientId: unknown, media: OutboundMedia) {
    return this.reply(context, id, clientId, '', media);
  }

  async download(context: CrmContext, id: string, messageId: string, index: string, source: string) {
    const detail = await this.thread(context, id);
    const event = uuid(messageId, 'messageId');
    if (source === 'inbound') {
      return this.inboundMedia.readAuthorized(context.sql, context.tenantId, detail.connectionId, detail.id, event, index);
    }
    if (source !== 'outbound' || index !== '0') throw notFound();
    const result = await context.sql.query<{ data: Buffer; mimeType: string; filename: string }>(
      `SELECT media.data,media.mime_type AS "mimeType",media.filename
         FROM outbound_message_media media JOIN outbound_messages message ON message.id=media.message_id
        WHERE message.id=$1 AND message.conversation_id=$2`, [event, detail.id],
    );
    const file = result.rows[0];
    if (file === undefined) throw notFound();
    return file;
  }

  private async reply(context: CrmContext, id: string, clientId: unknown, text: string, media?: OutboundMedia) {
    const detail = await this.thread(context, id);
    if (!authorize(context.principal, 'conversation.reply', resourceOf(detail)).allowed) throw notFound();
    const messageType = media === undefined ? 'text' : chatFileMessageType('whatsapp', media.mimeType);
    if (messageType === null) throw new ApiHttpError(422, 'file_type_unsupported', 'This file type cannot be sent on WhatsApp.');
    if (media !== undefined && media.data.length > chatFileSizeLimit('whatsapp', media.mimeType)) {
      throw new ApiHttpError(413, 'file_too_large', 'The attachment exceeds the WhatsApp size limit for this file type.');
    }
    const parsed = parseSendMessage({ peerIdentity: detail.peerIdentity, messageType, text, clientMessageId: clientId });
    if (!parsed.ok) throw new ApiHttpError(400, 'invalid_input', 'The reply is not valid.', parsed.details);
    const fingerprint = createHash('sha256').update(JSON.stringify([
      'reply', detail.id, text, media?.mimeType, media?.filename, media === undefined ? null : createHash('sha256').update(media.data).digest('hex'),
    ])).digest('hex');
    const clientMessageId = parsed.value.clientMessageId;
    const previous = await this.crm.existingMessage(context, clientMessageId, fingerprint);
    if (previous !== null) return this.crm.status(context, previous);
    const { sql, tenantId, principal, key } = context;
    const suppressed = await sql.query("SELECT 1 FROM channel_suppressions WHERE kind='whatsapp' AND peer_identity=$1", [detail.peerIdentity]);
    if (suppressed.rows.length > 0) throw new ApiHttpError(409, 'consent_withdrawn', 'This number opted out of WhatsApp messages.');
    const message = await this.outbound.queueAuthorized(sql, principal, tenantId, detail.connectionId, {
      ...parsed.value, clientMessageId: crmClientId(key.id, clientMessageId),
    }, detail.id, true, media);
    await sql.query(`INSERT INTO crm_whatsapp_sends (tenant_id,key_id,client_message_id,request_hash,message_id,contact_id)
      VALUES ($1,$2,$3,$4,$5,$6)`, [tenantId, key.id, clientMessageId, fingerprint, message.id, detail.contactId]);
    return this.crm.status(context, message.id);
  }

  private requireInbox(context: CrmContext): void {
    if (!context.key.inbox_enabled) throw new ApiHttpError(403, 'crm_inbox_disabled', 'This key does not have Inbox access.');
  }

  private async thread(context: CrmContext, id: string) {
    this.requireInbox(context);
    const detail = await readDetail(context.sql, uuid(id, 'conversationId'));
    if (detail === null || detail.channel !== 'whatsapp' || !context.key.connection_ids.includes(detail.connectionId)
        || !authorize(context.principal, 'conversation.read', resourceOf(detail)).allowed) throw notFound();
    const liveLine = await context.sql.query('SELECT 1 FROM channel_connections WHERE id=$1 AND disconnected_at IS NULL', [detail.connectionId]);
    if (liveLine.rows.length === 0) throw notFound();
    return detail;
  }
}
