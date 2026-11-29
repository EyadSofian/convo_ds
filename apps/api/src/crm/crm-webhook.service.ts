import { Inject, Injectable } from '@nestjs/common';
import { asExecutor, withTenant } from '@convo/database';
import { authorize } from '@convo/domain';
import type { Pool } from 'pg';
import { loadPrincipalForMembership } from '../authorization/authorization.service.js';
import type { ApiConfig } from '../config.js';
import { readDetail, resourceOf } from '../conversations/record.js';
import { API_CONFIG, API_POOL } from '../tokens.js';
import { crmAttachments } from './crm-inbox.service.js';
import { postWebhook, webhookSigningSecret } from './crm-webhook-target.js';

interface Claim {
  readonly tenant_id: string;
  readonly key_id: string;
  readonly event_id: string;
  readonly lease_id: string;
  readonly attempts: number;
}

const MAX_ATTEMPTS = 8;

@Injectable()
export class CrmWebhookService {
  constructor(
    @Inject(API_POOL) private readonly pool: Pool,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  async drain(limit: number): Promise<number> {
    const queue = await asExecutor(this.pool).query<Claim>(
      `WITH due AS (
         SELECT tenant_id,key_id,event_id FROM crm_whatsapp_webhook_queue
          WHERE due_at<=now() ORDER BY due_at,key_id,event_id LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE crm_whatsapp_webhook_queue work
          SET due_at=now()+interval '2 minutes', lease_id=gen_random_uuid()
         FROM due WHERE (work.tenant_id,work.key_id,work.event_id)=(due.tenant_id,due.key_id,due.event_id)
       RETURNING work.tenant_id::text,work.key_id::text,work.event_id::text,work.lease_id::text,work.attempts`, [limit],
    );
    await Promise.all(queue.rows.map((claim) => this.deliver(claim)));
    return queue.rows.length;
  }

  private async deliver(claim: Claim): Promise<void> {
    const payload = await withTenant(this.pool, claim.tenant_id, async (client) => {
      const sql = asExecutor(client);
      const row = (await sql.query<{
        webhook_url: string; created_by: string; conversation_id: string; connection_id: string;
        occurred_at: Date; content_type: string | null; text_body: string | null; attachments: unknown;
      }>(`SELECT k.webhook_url,k.created_by::text,e.conversation_id::text,e.connection_id::text,
                 e.occurred_at,e.content_type,e.text_body,e.attachments
            FROM crm_whatsapp_keys k JOIN inbound_events e ON e.id=$2 AND e.tenant_id=k.tenant_id
            JOIN memberships member ON member.id=k.created_by AND member.status='active'
            JOIN users account ON account.id=member.user_id AND account.status='active'
            JOIN channel_connections line ON line.id=e.connection_id
           WHERE k.id=$1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now())
             AND k.inbox_enabled AND k.webhook_url IS NOT NULL AND e.connection_id=ANY(k.connection_ids)
             AND e.kind='message' AND e.conversation_id IS NOT NULL AND line.kind='whatsapp' AND line.disconnected_at IS NULL`,
        [claim.key_id, claim.event_id])).rows[0];
      if (row === undefined) return null;
      const principal = await loadPrincipalForMembership(sql, row.created_by);
      const thread = await readDetail(sql, row.conversation_id);
      if (principal === null || thread === null || !authorize(principal, 'api_key.manage').allowed
          || !authorize(principal, 'conversation.read', resourceOf(thread)).allowed) return null;
      const json = JSON.stringify({
        id: claim.event_id, type: 'whatsapp.message.received', occurredAt: row.occurred_at,
        data: {
          conversationId: thread.id, connectionId: row.connection_id, contactId: thread.contactId,
          message: { id: claim.event_id, direction: 'in', at: row.occurred_at, type: row.content_type,
            text: row.text_body, attachments: crmAttachments(row.attachments) },
        },
      });
      return { url: row.webhook_url, json };
    });
    const sent = payload === null || await postWebhook(payload.url, webhookSigningSecret(this.config.secrets.authHash, claim.key_id),
      payload.json, claim.event_id).catch(() => false);
    const sql = asExecutor(this.pool);
    const values = [claim.tenant_id, claim.key_id, claim.event_id, claim.lease_id];
    if (sent || claim.attempts + 1 >= MAX_ATTEMPTS) {
      await sql.query('DELETE FROM crm_whatsapp_webhook_queue WHERE tenant_id=$1 AND key_id=$2 AND event_id=$3 AND lease_id=$4', values);
    } else {
      await sql.query(`UPDATE crm_whatsapp_webhook_queue SET attempts=attempts+1,
           due_at=now()+make_interval(secs => $5), lease_id=NULL
         WHERE tenant_id=$1 AND key_id=$2 AND event_id=$3 AND lease_id=$4`,
      [...values, 30 * 2 ** claim.attempts]);
    }
  }
}
