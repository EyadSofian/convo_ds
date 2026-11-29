import { Inject, Injectable } from '@nestjs/common';
import { asExecutor, withTenant } from '@convo/database';
import type { SqlExecutor } from '@convo/domain';
import type { Pool } from 'pg';
import { requireRow } from '../require-row.js';
import { API_POOL, CHANNEL_TRANSPORT } from '../tokens.js';
import { ProfileLookupError } from './channel-transport.js';
import type { ChannelTransportPort } from './channel-transport.js';
import { ChannelCredentialService } from './credential.service.js';
import { ContactService } from '../contacts/contact.service.js';
import { normalizeSearchText } from '@convo/domain';
import { ConversationService } from '../conversations/conversation.service.js';
import { externalEcho } from '../conversations/event-boundary.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { inboundRowFrom } from './inbound-projection.js';
import type { InboundRow } from './inbound-projection.js';

/**
 * The inbound worker: journaled events become normalized inbound events.
 *
 * This is everything the webhook ACK deliberately does *not* do (DEL-04). It
 * runs after the response, in its own transaction, and it is safe to run twice:
 * the projection is keyed on the source event so a redelivery, a crash halfway,
 * or a deliberate replay all converge on the same rows rather than adding more.
 *
 * Out-of-order arrival needs no special handling here, and that is by design.
 * Each event carries its own `occurred_at` from the provider and its own
 * `observed_at` from us, and nothing folds a status into a message row — so a
 * `read` that arrives before its `delivered` simply lands earlier in the table
 * with an earlier observation time and a later provider time (ADR-0006).
 */

export interface NormalizationResult {
  readonly claimed: number;
  readonly projected: number;
  readonly alreadyProjected: number;
  readonly failed: number;
}

interface QueuedRow {
  readonly event_id: string;
  readonly connection_id: string | null;
  readonly normalized: Record<string, unknown> | null;
}

/** How long a claim is held before another worker may take the row. */
const LEASE_SECONDS = 60;

@Injectable()
export class ChannelNormalizationService {
  constructor(
    @Inject(API_POOL) private readonly pool: Pool,
    @Inject(ConversationService) private readonly conversations: ConversationService,
    @Inject(ContactService) private readonly contacts: ContactService,
    @Inject(CHANNEL_TRANSPORT) private readonly transport: ChannelTransportPort,
    @Inject(ChannelCredentialService) private readonly credentials: ChannelCredentialService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  /**
   * Tenants with queued work.
   *
   * Read from the queue, not from `channel_events`: the events table is behind
   * FORCE RLS and a worker has no tenant context yet, so asking it "is there
   * work anywhere" would correctly return nothing. The queue exists precisely
   * to answer that question without holding any customer content.
   */
  async pendingTenants(limit = 50): Promise<readonly string[]> {
    const rows = await asExecutor(this.pool).query<{ tenant_id: string }>(
      `SELECT DISTINCT tenant_id::text
         FROM channel_event_queue
        WHERE lease_until IS NULL OR lease_until < now()
        LIMIT $1`,
      [limit],
    );
    return rows.rows.map((row) => row.tenant_id);
  }

  async pendingProfileTenants(limit = 50): Promise<readonly string[]> {
    const rows = await asExecutor(this.pool).query<{ tenant_id: string }>(
      `SELECT DISTINCT tenant_id::text FROM contact_profile_queue
        WHERE attempts < 5 AND next_attempt_at <= now()
          AND (lease_until IS NULL OR lease_until < now()) LIMIT $1`, [limit],
    );
    return rows.rows.map((row) => row.tenant_id);
  }

  /** Profile failures retry independently; they never roll back inbound mail. */
  async drainProfiles(tenantId: string, limit = 10): Promise<number> {
    if (this.transport.fetchPeerProfile === undefined) return 0;
    const rows = await withTenant(this.pool, tenantId, async (client) => asExecutor(client).query<{
      contact_id: string; connection_id: string; peer_identity: string; kind: 'messenger' | 'instagram';
      page_id: string | null;
    }>(
      `WITH claimed AS (
         SELECT q.tenant_id, q.contact_id, q.connection_id
           FROM contact_profile_queue q
          WHERE q.tenant_id=$1 AND q.attempts<5 AND q.next_attempt_at<=now()
            AND (q.lease_until IS NULL OR q.lease_until<now())
          ORDER BY q.next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED
       ), leased AS (
         UPDATE contact_profile_queue q SET lease_until=now()+interval '45 seconds'
           FROM claimed x WHERE q.tenant_id=x.tenant_id AND q.contact_id=x.contact_id
             AND q.connection_id=x.connection_id
         RETURNING q.contact_id, q.connection_id
       )
       SELECT l.contact_id::text, l.connection_id::text, i.external_id AS peer_identity, c.kind,
              -- Instagram conversations run through the Page linked to the account.
              CASE WHEN c.kind='instagram' THEN c.settings->>'facebook_page_id' ELSE c.external_asset_id END AS page_id
         FROM leased l
         JOIN channel_connections c ON c.id=l.connection_id
         JOIN contact_identities i ON i.contact_id=l.contact_id AND i.scope_id=l.connection_id
           AND i.valid_to IS NULL`, [tenantId, limit],
    ));
    let enriched = 0;
    for (const row of rows.rows) {
      // The credential exists only inside the callback and is never logged or
      // returned by the API. A bounded provider timeout protects this worker.
      let name: string | null = null;
      let failureCode = 'profile_unavailable';
      try {
        name = await withTenant(this.pool, tenantId, async (client) =>
          this.credentials.withActive(asExecutor(client),
            { tenantId, connectionId: row.connection_id, purpose: 'access_token' },
            (token) => this.transport.fetchPeerProfile!(row.kind, token, row.peer_identity, row.page_id)));
      } catch (error) {
        if (error instanceof ProfileLookupError) failureCode = error.code;
        // A missing/rotating key or provider failure is retryable profile work,
        // never a reason to stop normalizing customer messages.
      }
      await withTenant(this.pool, tenantId, async (client) => {
        const sql = asExecutor(client);
        if (name !== null) {
          // Never overwrite a name an operator corrected manually.
          const changed = await sql.query(
            `UPDATE contacts SET display_name=$3, search_name=$4, updated_at=now()
              WHERE id=$1 AND display_name=$2 AND deleted_at IS NULL`,
            [row.contact_id, row.peer_identity, name, normalizeSearchText(name)],
          );
          if (Number(changed.rowCount) > 0) {
            enriched += 1;
            // The message event preceded this asynchronous lookup. Notify only
            // authorized conversation readers to refresh; do not put the name
            // or provider identity on the realtime wire.
            const conversations = await sql.query<{
              id: string; version: number; team_id: string | null; assignee_membership_id: string | null;
            }>(
              `SELECT id::text, version, team_id::text, assignee_membership_id::text
                 FROM conversations WHERE tenant_id=$1 AND contact_id=$2 AND connection_id=$3`,
              [tenantId, row.contact_id, row.connection_id],
            );
            for (const conversation of conversations.rows) {
              await this.realtime.emit(sql, tenantId, {
                type: 'conversation.contact', entityType: 'conversation',
                entityId: conversation.id, entityVersion: conversation.version,
                conversationId: conversation.id, connectionId: row.connection_id,
                teamId: conversation.team_id, assigneeMembershipId: conversation.assignee_membership_id,
                occurredAt: new Date(), payload: {},
              });
            }
          }
          await sql.query('DELETE FROM contact_profile_queue WHERE tenant_id=$1 AND contact_id=$2 AND connection_id=$3',
            [tenantId, row.contact_id, row.connection_id]);
        } else {
          await sql.query(
            `UPDATE contact_profile_queue SET attempts=attempts+1, lease_until=NULL,
                next_attempt_at=now() + make_interval(secs => least(86400, 60 * power(2, attempts))::int),
                last_error_code=$4
              WHERE tenant_id=$1 AND contact_id=$2 AND connection_id=$3`,
            [tenantId, row.contact_id, row.connection_id, failureCode],
          );
        }
      });
    }
    return enriched;
  }

  /**
   * Drains up to `limit` queued events for one tenant.
   *
   * `FOR UPDATE SKIP LOCKED` is the claim: two workers running at once take
   * different rows rather than the same row twice, and a worker that dies mid
   * transaction releases its rows on rollback. The lease is the second line —
   * it covers a worker that commits its claim and then dies, which a row lock
   * alone would not.
   */
  async drain(tenantId: string, limit = 100, workerId = 'worker-inbound'): Promise<NormalizationResult> {
    return withTenant(this.pool, tenantId, async (client) => {
      const sql = asExecutor(client);
      const queued = await sql.query<QueuedRow>(
        `WITH claimed AS (
           SELECT q.event_id
             FROM channel_event_queue q
            WHERE q.tenant_id = $1
              AND (q.lease_until IS NULL OR q.lease_until < now())
            ORDER BY q.enqueued_at
            LIMIT $2
              FOR UPDATE SKIP LOCKED
         ), leased AS (
           UPDATE channel_event_queue q
              SET leased_by = $3,
                  lease_until = now() + make_interval(secs => $4),
                  attempts = q.attempts + 1
             FROM claimed
            WHERE q.event_id = claimed.event_id
            RETURNING q.event_id
         )
         SELECT leased.event_id::text,
                e.connection_id::text,
                e.normalized
           FROM leased
           -- The join is inside the tenant's RLS context, so an event id that
           -- somehow named another tenant's row simply finds nothing.
           LEFT JOIN channel_events e ON e.id = leased.event_id`,
        [tenantId, limit, workerId, LEASE_SECONDS],
      );

      let projected = 0;
      let alreadyProjected = 0;
      let failed = 0;
      let receiptsPending = false;
      for (const row of queued.rows) {
        if (row.normalized === null || row.connection_id === null) {
          // Queued but unreadable from here. Left in the queue with its attempt
          // counted and an error recorded, rather than deleted: silently
          // dropping work is how an inbox loses a message.
          failed += 1;
          await sql.query(
            `UPDATE channel_event_queue
                SET leased_by = NULL, lease_until = NULL, last_error = 'event_not_visible'
              WHERE event_id = $1`,
            [row.event_id],
          );
          continue;
        }
        const inserted = await projectEvent(sql, tenantId, row.event_id, row.connection_id, row.normalized);
        if (inserted === null) {
          alreadyProjected += 1;
        } else {
          projected += 1;
          receiptsPending ||= inserted.row.kind === 'delivery_status' || inserted.row.kind === 'read_status';
          // The inbox side of the same transaction: a conversation exists, it
          // knows a customer is waiting, and the feed says so. All three commit
          // with the normalized event or none of them do (DEL-07).
          await this.record(sql, tenantId, row.connection_id, inserted.id, inserted.row);
        }
        await sql.query(
          `UPDATE channel_events SET status = 'normalized', processed_at = now() WHERE id = $1`,
          [row.event_id],
        );
        // Done means gone. A completed row left in the queue is a row some
        // future worker will try again.
        await sql.query('DELETE FROM channel_event_queue WHERE event_id = $1', [row.event_id]);
      }
      if (receiptsPending) {
        // Commit the wakeup with the receipts. Refreshing its revision prevents
        // a concurrent fold from clearing work that arrived after its snapshot.
        await sql.query(
          `INSERT INTO delivery_receipt_work (tenant_id) VALUES ($1)
           ON CONFLICT (tenant_id) DO UPDATE SET revision=EXCLUDED.revision`,
          [tenantId],
        );
      }
      return { claimed: queued.rows.length, projected, alreadyProjected, failed };
    });
  }

  /**
   * Turns one normalized event into inbox state.
   *
   * Only a customer *message* touches the conversation. A delivery receipt is
   * about an outbound message and is folded on the outbound side; an
   * unsupported or quarantined element is a fact about a payload, not about a
   * customer, and must not make a conversation appear in the queue.
   */
  private async record(
    sql: SqlExecutor,
    tenantId: string,
    connectionId: string,
    inboundEventId: string,
    inbound: InboundRow,
  ): Promise<void> {
    // A thread somebody archived after this was said stays archived: reading old
    // messages back must not bring it back as a new conversation.
    if (inbound.history && (await archivedSince(sql, tenantId, connectionId, inbound))) {
      return;
    }
    if (inbound.kind === 'echo') {
      await this.recordEcho(sql, tenantId, connectionId, inboundEventId, inbound);
      return;
    }
    if (inbound.kind !== 'message') {
      return;
    }
    if (inbound.history) {
      await this.recordHistoricMessage(sql, tenantId, connectionId, inboundEventId, inbound);
      return;
    }
    const conversation = await this.conversations.ensure(
      sql,
      tenantId,
      connectionId,
      inbound.peerIdentity,
    );
    // Bind at normalization time, after ensure selected or created the active
    // thread. Both writes share the worker transaction, including the first
    // inbound that opened a new conversation.
    await bindEvent(sql, tenantId, inboundEventId, conversation.id);
    const contactId = await this.identifyCustomer(sql, tenantId, connectionId, inbound);
    await this.conversations.noteInbound(sql, tenantId, conversation, {
      inboundEventId,
      occurredAt: inbound.occurredAt,
      contactId,
      payload: {
        providerMessageId: inbound.providerMessageId,
        contentType: inbound.contentType,
        text: inbound.text,
      },
    });
    await sql.query(
      `INSERT INTO crm_whatsapp_webhook_queue (tenant_id,key_id,event_id)
       SELECT $1,k.id,$3 FROM crm_whatsapp_keys k
        WHERE k.tenant_id=$1 AND k.inbox_enabled AND k.webhook_url IS NOT NULL AND k.revoked_at IS NULL
          AND (k.expires_at IS NULL OR k.expires_at>now()) AND $2::uuid=ANY(k.connection_ids)
       ON CONFLICT DO NOTHING`, [tenantId, connectionId, inboundEventId],
    );
  }

  /**
   * The customer's identity, resolved in the caller's transaction. It is scoped
   * to the connection the message arrived on: the same person writing to two
   * pages is two identities until somebody says otherwise (CT-02, CT-03).
   */
  private async identifyCustomer(
    sql: SqlExecutor,
    tenantId: string,
    connectionId: string,
    inbound: InboundRow,
  ): Promise<string> {
    const kind = await connectionKind(sql, connectionId);
    const contact = await this.contacts.resolve(
      sql,
      tenantId,
      { kind, scopeId: connectionId, externalId: inbound.peerIdentity },
      { source: 'inbound_message', providerMessageId: inbound.providerMessageId },
    );
    // A name the channel sent with the message (a WhatsApp profile name, the
    // operator's own system naming its customer) replaces the bare identity —
    // and only that: a name somebody gave the contact is never overwritten.
    const senderName = inbound.senderName;
    if (senderName !== null) {
      await sql.query(
        `UPDATE contacts SET display_name=$3, search_name=$4, updated_at=now()
          WHERE id=$1 AND display_name=$2 AND deleted_at IS NULL`,
        [contact.contactId, inbound.peerIdentity, senderName, normalizeSearchText(senderName)],
      );
    }
    if (kind === 'messenger' || kind === 'instagram') {
      await sql.query(
        `INSERT INTO contact_profile_queue (tenant_id, contact_id, connection_id)
         SELECT $1, $2, $3 WHERE EXISTS
           (SELECT 1 FROM contacts WHERE id=$2 AND display_name=$4)
         ON CONFLICT (tenant_id, contact_id, connection_id) DO UPDATE SET
           attempts=0, next_attempt_at=now(), lease_until=NULL
         WHERE contact_profile_queue.attempts >= 5`,
        [tenantId, contact.contactId, connectionId, inbound.peerIdentity],
      );
    }
    return contact.contactId;
  }

  /**
   * A customer message read back from the provider rather than delivered live.
   *
   * It makes the customer and their words appear, in the time they were said, and
   * does nothing else: it is not news. A resolved thread stays resolved, nobody
   * is notified, and the reporting episode is left to the first live message so
   * a month-old question does not become a month-long first response.
   */
  private async recordHistoricMessage(
    sql: SqlExecutor,
    tenantId: string,
    connectionId: string,
    inboundEventId: string,
    inbound: InboundRow,
  ): Promise<void> {
    const existing = await openThread(sql, tenantId, connectionId, inbound.peerIdentity);
    const conversation = await this.conversations.ensure(sql, tenantId, connectionId, inbound.peerIdentity);
    await bindEvent(sql, tenantId, inboundEventId, conversation.id);
    const contactId = await this.identifyCustomer(sql, tenantId, connectionId, inbound);
    const updated = await sql.query<{ version: number }>(
      `UPDATE conversations
          SET contact_id = coalesce(contact_id, $2),
              last_inbound_at = greatest(coalesce(last_inbound_at, $3), $3),
              last_activity_at = CASE WHEN $4::boolean THEN $3 ELSE greatest(last_activity_at, $3) END,
              waiting_since = CASE WHEN assignee_membership_id IS NULL
                                   THEN least(coalesce(waiting_since, $3), $3) ELSE waiting_since END,
              version = version + 1
        WHERE id = $1
        RETURNING version`,
      [conversation.id, contactId, inbound.occurredAt, existing === undefined],
    );
    await this.realtime.emit(sql, tenantId, {
      type: 'message.external', entityType: 'conversation',
      entityId: conversation.id, entityVersion: requireRow(updated.rows, 'the conversation vanished while importing').version,
      conversationId: conversation.id, connectionId,
      teamId: conversation.teamId, assigneeMembershipId: conversation.assigneeMembershipId,
      occurredAt: inbound.occurredAt, payload: {},
    });
  }

  /**
   * A message the business sent from outside CONVO, reported back by Meta.
   *
   * It joins the customer's open thread as something *we* said: it is bound to
   * the conversation, moves its activity time so the list order matches what
   * the customer sees, and tells authorized readers to re-read. It does not
   * touch the lifecycle — an echo is also what Meta's automated replies look
   * like, and an instant reply is not somebody answering the customer.
   *
   * An echo of a message CONVO sent (by provider id, or by Meta's app stamp) is
   * already in the thread as that message, and records nothing beyond the row.
   *
   * An echo with no open thread opens one. Nobody can cold-message on these
   * channels, so it means a customer wrote and we never heard about it — a
   * Business Suite reply to them must not vanish with it. Nobody is waiting on
   * the new thread as far as we know, and if the customer's message follows, as
   * it does when an instant reply drains first, it joins the same thread.
   */
  private async recordEcho(
    sql: SqlExecutor,
    tenantId: string,
    connectionId: string,
    inboundEventId: string,
    echo: InboundRow,
  ): Promise<void> {
    // The same rule the timeline reads with, so the two cannot disagree.
    const external = await sql.query(
      `SELECT 1 FROM inbound_events x WHERE x.id=$1 AND ${externalEcho('x')}`,
      [inboundEventId],
    );
    if (external.rows.length === 0) {
      return;
    }
    const open = await openThread(sql, tenantId, connectionId, echo.peerIdentity);
    const conversation = open ?? (await this.openThreadForEcho(sql, tenantId, connectionId, echo));
    await bindEvent(sql, tenantId, inboundEventId, conversation.id);
    // Activity only, not the version: nothing an agent could be editing
    // changed, so an in-flight claim or status change must not lose to this.
    await sql.query(
      `UPDATE conversations SET last_activity_at = GREATEST(last_activity_at, $2)
        WHERE id=$1`,
      [conversation.id, echo.occurredAt],
    );
    await this.realtime.emit(sql, tenantId, {
      type: 'message.external', entityType: 'conversation',
      entityId: conversation.id, entityVersion: conversation.version,
      conversationId: conversation.id, connectionId,
      teamId: conversation.teamId, assigneeMembershipId: conversation.assigneeMembershipId,
      occurredAt: echo.occurredAt, payload: {},
    });
  }

  private async openThreadForEcho(
    sql: SqlExecutor,
    tenantId: string,
    connectionId: string,
    echo: InboundRow,
  ): Promise<ThreadRef> {
    const created = await this.conversations.ensure(sql, tenantId, connectionId, echo.peerIdentity, 'outbound_contact');
    const contactId = await this.identifyCustomer(sql, tenantId, connectionId, echo);
    // A new row says "just now"; the list should say when this was actually sent.
    await sql.query(
      'UPDATE conversations SET contact_id = coalesce(contact_id, $2), last_activity_at = $3 WHERE id = $1',
      [created.id, contactId, echo.occurredAt],
    );
    return created;
  }
}

/** Just what is needed to say on the feed that a thread changed. */
interface ThreadRef {
  readonly id: string;
  readonly version: number;
  readonly teamId: string | null;
  readonly assigneeMembershipId: string | null;
}

async function openThread(
  sql: SqlExecutor,
  tenantId: string,
  connectionId: string,
  peerIdentity: string,
): Promise<ThreadRef | undefined> {
  const rows = await sql.query<ThreadRef>(
    `SELECT id::text, version, team_id::text AS "teamId", assignee_membership_id::text AS "assigneeMembershipId"
       FROM conversations
      WHERE tenant_id=$1 AND connection_id=$2 AND peer_identity=$3 AND status <> 'archived'`,
    [tenantId, connectionId, peerIdentity],
  );
  return rows.rows[0];
}

async function bindEvent(sql: SqlExecutor, tenantId: string, inboundEventId: string, conversationId: string): Promise<void> {
  await sql.query(
    `UPDATE inbound_events SET conversation_id=$2
      WHERE id=$1 AND tenant_id=$3 AND conversation_id IS NULL`,
    [inboundEventId, conversationId, tenantId],
  );
}

async function archivedSince(
  sql: SqlExecutor,
  tenantId: string,
  connectionId: string,
  inbound: InboundRow,
): Promise<boolean> {
  const rows = await sql.query(
    `SELECT 1 FROM conversations
      WHERE tenant_id=$1 AND connection_id=$2 AND peer_identity=$3
        AND status = 'archived' AND archived_at >= $4
      LIMIT 1`,
    [tenantId, connectionId, inbound.peerIdentity, inbound.occurredAt],
  );
  return rows.rows.length > 0;
}

/** The channel a connection speaks. An identity is only meaningful within it. */
async function connectionKind(sql: SqlExecutor, connectionId: string): Promise<string> {
  const rows = await sql.query<{ kind: string }>(
    'SELECT kind FROM channel_connections WHERE id = $1',
    [connectionId],
  );
  return requireRow(rows.rows, 'the message names a channel that does not exist').kind;
}

/**
 * Projects one journaled event into the normalized table.
 *
 * Returns the row it added, or `null` when the event was already projected.
 * `ON CONFLICT DO NOTHING` against the source-uniqueness index is what makes a
 * replay idempotent: running this over an event that was already projected
 * changes nothing and reports so, rather than either failing or silently
 * doubling a customer's message. The caller uses the returned row to decide
 * what the arrival means for the inbox — which is exactly the work a replay
 * must not repeat.
 */
async function projectEvent(
  sql: SqlExecutor,
  tenantId: string,
  eventId: string,
  connectionId: string,
  event: Record<string, unknown>,
): Promise<{ readonly id: string; readonly row: InboundRow } | null> {
  const row = inboundRowFrom(event, new Date());
  const inserted = await sql.query<{ id: string }>(
    `INSERT INTO inbound_events
       (tenant_id, connection_id, event_id, kind, provider_message_id, peer_identity,
        asset_identity, content_type, text_body, attachments, detail, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12)
     ON CONFLICT (tenant_id, event_id, kind, coalesce(provider_message_id, '')) DO NOTHING
     RETURNING id::text`,
    [
      tenantId,
      connectionId,
      eventId,
      row.kind,
      row.providerMessageId,
      row.peerIdentity,
      row.assetIdentity,
      row.contentType,
      row.text,
      row.attachments,
      row.detail,
      row.occurredAt,
    ],
  );
  const insertedId = inserted.rows[0]?.id;
  return insertedId === undefined ? null : { id: insertedId, row };
}
