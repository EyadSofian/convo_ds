import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedSession } from '../auth/auth.service.js';
import type { AuthorizationService } from '../authorization/authorization.service.js';
import type { ChannelTransportPort } from '../channels/channel-transport.js';
import type { ChannelCredentialService } from '../channels/credential.service.js';
import { unavailableSpendAccount } from '../channels/meta-whatsapp-spend.js';
import { parseReportFilters } from './campaign-request.js';
import { MetaWhatsAppSpendService, metaSpendRange } from './meta-whatsapp-spend.service.js';

const now = Date.parse('2026-12-02T12:00:00Z');
const session = { userId: 'owner' } as AuthenticatedSession;

function fixture(fetch?: ChannelTransportPort['fetchWhatsAppSpend']) {
  const query = vi.fn()
    .mockResolvedValueOnce({ rows: ['first', 'second', 'third'].map((connection_id) => ({ connection_id, waba_id: '123' })) })
    .mockResolvedValueOnce({ rows: [{ waba_id: '999', id: '9' }, { waba_id: '123', id: '7', name: 'welcome', language: 'ar' }] });
  const sql = { query };
  const authorization = {
    authorized: vi.fn((_session, _tenant, _permission, run) => run({ sql, principal: {} })),
    requireResource: vi.fn(),
  } as unknown as AuthorizationService;
  const active = vi.fn().mockResolvedValueOnce(null).mockImplementation((_sql, binding, use) => use(binding.connectionId));
  const credentials = { withActive: active } as unknown as ChannelCredentialService;
  const transport = { fetchWhatsAppSpend: fetch } as ChannelTransportPort;
  return { service: new MetaWhatsAppSpendService(authorization, credentials, transport), active };
}

describe('Meta spend report', () => {
  it('returns the account diagnostics if none of its available credentials can read costs', async () => {
    const unavailable = unavailableSpendAccount('123');
    const fetch = vi.fn().mockResolvedValueOnce({ ...unavailable, currency: 'EGP', name: 'School' }).mockResolvedValueOnce(unavailable);
    const { service, active } = fixture(fetch);
    const result = await service.report(session, 'school', parseReportFilters({}));
    expect(active).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls.map(([token, id, from, to, templates]) => [token, id, to - from, templates])).toEqual([
      ['second', '123', 30 * 86400, [{ id: '7', name: 'welcome', language: 'ar' }]],
      ['third', '123', 30 * 86400, [{ id: '7', name: 'welcome', language: 'ar' }]],
    ]);
    expect(result.accounts).toEqual([{ ...unavailable, currency: 'EGP', name: 'School' }]);
  });

  it('retains successful template totals when pricing analytics is unavailable', async () => {
    const available = { ...unavailableSpendAccount('123'), template_status: 'available' as const };
    const { service, active } = fixture(vi.fn().mockResolvedValue(available));
    expect((await service.report(session, 'school', parseReportFilters({}))).accounts).toEqual([available]);
    expect(active).toHaveBeenCalledTimes(2);
  });

  it('reports that the connection is unavailable on an installation without Meta transport', async () => {
    await expect(fixture().service.report(session, 'school', parseReportFilters({})))
      .rejects.toMatchObject({ code: 'meta_spend_unavailable' });
  });

  it('uses completed UTC days and honors explicit date filters', () => {
    expect(metaSpendRange(parseReportFilters({ channel: 'whatsapp', from: '2026-11-01', to: '2026-11-03' }), now)).toEqual({
      start: Date.parse('2026-11-01'), end: Date.parse('2026-11-04'),
    });
    expect(metaSpendRange(parseReportFilters({ from: '2026-12-01', to: '2026-12-03' }), now)).toEqual({
      start: Date.parse('2026-12-01'), end: Date.parse('2026-12-02'),
    });
    expect(() => metaSpendRange(parseReportFilters({ from: '2026-12-02' }), now)).toThrow('completed UTC');
  });

  it.each([{ channel: 'instagram' }, { campaignId: '4e83affe-be65-43e1-aeae-ca0d0547a98f' }])('rejects narrower account-incompatible scope %j', (filters) => {
    expect(() => metaSpendRange(parseReportFilters(filters), now)).toThrow('WhatsApp accounts');
  });
});
