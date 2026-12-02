import { Inject, Injectable } from '@nestjs/common';
import type { MetaWhatsAppSpend } from '@convo/contracts';
import type { AuthenticatedSession } from '../auth/auth.service.js';
import { AuthorizationService } from '../authorization/authorization.service.js';
import type { ChannelTransportPort } from '../channels/channel-transport.js';
import { ChannelCredentialService } from '../channels/credential.service.js';
import { unavailableSpendAccount, type SpendTemplate } from '../channels/meta-whatsapp-spend.js';
import { ApiHttpError } from '../http-error.js';
import { CHANNEL_TRANSPORT } from '../tokens.js';
import type { CampaignReportFilters } from './campaign-request.js';

const DAY_MS = 86_400_000;

interface SpendConnection {
  readonly connection_id: string;
  readonly waba_id: string;
}

@Injectable()
export class MetaWhatsAppSpendService {
  constructor(
    @Inject(AuthorizationService) private readonly authorization: AuthorizationService,
    @Inject(ChannelCredentialService) private readonly credentials: ChannelCredentialService,
    @Inject(CHANNEL_TRANSPORT) private readonly transport: ChannelTransportPort,
  ) {}

  report(session: AuthenticatedSession, tenantId: string, filters: CampaignReportFilters): Promise<MetaWhatsAppSpend> {
    return this.authorization.authorized(session, tenantId, 'channel.manage', async ({ sql, principal }) => {
      this.authorization.requireResource(principal, 'report.read', {});
      const range = metaSpendRange(filters);
      const fetch = this.transport.fetchWhatsAppSpend?.bind(this.transport);
      if (fetch === undefined) throw new ApiHttpError(422, 'meta_spend_unavailable', 'Meta WhatsApp transport is not configured.');

      const connections = await sql.query<SpendConnection>(`
        SELECT c.id AS connection_id, c.settings->>'waba_id' AS waba_id
          FROM channel_connections c
          JOIN channel_credentials credential ON credential.connection_id=c.id AND credential.tenant_id=c.tenant_id
         WHERE c.tenant_id=$1 AND c.kind='whatsapp' AND c.disconnected_at IS NULL
           AND c.settings->>'waba_id' ~ '^[0-9]+$'
           AND credential.purpose='access_token' AND credential.status='active'
         ORDER BY c.credential_verified_at DESC NULLS LAST, c.id`, [tenantId]);
      const catalog = await sql.query<SpendTemplate & { readonly waba_id: string }>(`
        SELECT DISTINCT ON (c.settings->>'waba_id', t.provider_template_id)
               c.settings->>'waba_id' AS waba_id, t.provider_template_id AS id, t.template_name AS name, t.language
          FROM whatsapp_templates t
          JOIN channel_connections c ON c.id=t.connection_id AND c.tenant_id=t.tenant_id
         WHERE t.tenant_id=$1 AND c.kind='whatsapp' AND t.status<>'disabled'
           AND t.provider_template_id ~ '^[0-9]+$'
         ORDER BY c.settings->>'waba_id', t.provider_template_id, t.last_synced_at DESC NULLS LAST, t.connection_id`, [tenantId]);

      // Two senders on one WABA share one report. Prefer the latest verified
      // token and try the next if the first cannot read account metadata.
      const wabas = new Map<string, SpendConnection[]>();
      for (const connection of connections.rows) {
        const group = wabas.get(connection.waba_id) ?? [];
        group.push(connection);
        wabas.set(connection.waba_id, group);
      }
      const accounts = await Promise.all(Array.from(wabas, async ([id, group]) => {
        const templates = catalog.rows.filter((template) => template.waba_id === id)
          .map(({ id: templateId, name, language }) => ({ id: templateId, name, language }));
        let best = unavailableSpendAccount(id);
        for (const connection of group) {
          const result = await this.credentials.withActive(sql,
            { tenantId, connectionId: connection.connection_id, purpose: 'access_token' },
            (token) => fetch(token, id, range.start / 1000, range.end / 1000, templates));
          if (result === null) continue;
          if (result.pricing_status === 'available' || result.template_status === 'available') return result;
          if (result.currency !== null) best = result;
        }
        return best;
      }));
      return { from: day(range.start), to: day(range.end - DAY_MS), fetched_at: new Date().toISOString(), accounts };
    });
  }
}

export function metaSpendRange(filters: CampaignReportFilters, now = Date.now()) {
  if (filters.campaignId !== null || (filters.channel !== null && filters.channel !== 'whatsapp')) {
    throw new ApiHttpError(400, 'meta_spend_scope', 'Meta spend is reported for WhatsApp accounts.');
  }
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const end = filters.toExclusiveAt === null ? today : Math.min(Date.parse(filters.toExclusiveAt), today);
  const start = filters.fromAt === null ? end - 30 * DAY_MS : Date.parse(filters.fromAt);
  if (end <= start || end - start > 90 * DAY_MS || start < today - 90 * DAY_MS) {
    throw new ApiHttpError(400, 'meta_spend_period', 'Choose completed UTC dates within the last 90 days.');
  }
  return { start, end };
}

function day(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}
