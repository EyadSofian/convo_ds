import type { Principal, SqlExecutor } from '@convo/domain';
import { describe, expect, it, vi } from 'vitest';
import type { CrmContext } from './crm-whatsapp.service.js';
import { CrmInboxService, crmAttachments } from './crm-inbox.service.js';

describe('CRM attachment projection', () => {
  it('preserves downloadable source and index without leaking provider IDs', () => {
    expect(crmAttachments(null)).toEqual([]);
    expect(crmAttachments([null, 42, {}, { providerId: '' }, {
      type: 'image', providerId: 'private-provider-id', mimeType: 'image/jpeg', caption: 'Example',
    }, { storedMedia: true, filename: 'guide.pdf' }])).toEqual([
      { index: 4, source: 'inbound', type: 'image', mimeType: 'image/jpeg', caption: 'Example', filename: null },
      { index: 5, source: 'outbound', type: null, mimeType: null, caption: null, filename: 'guide.pdf' },
    ]);
  });
});


const line = '00000000-0000-4000-8000-000000000001';
const thread = '00000000-0000-4000-8000-000000000002';
function inbox(principal: Principal['grants'] = { 'conversation.read': 'tenant', 'conversation.reply': 'tenant' }) {
  const query = vi.fn();
  const service = new CrmInboxService({ secrets: { idempotencyHash: 'test-secret' } } as never, {} as never, {} as never, {} as never);
  const context = {
    sql: { query } as unknown as SqlExecutor, key: { id: 'test', connection_ids: [line], inbox_enabled: true },
    principal: { membershipId: 'member', membershipStatus: 'active', tenantStatus: 'active', grants: principal, delegationCeiling: null, scopes: [] },
    tenantId: 'tenant',
  } as CrmContext;
  const found = { id: thread, connection_id: line, peer_identity: '12025550100', contact_id: null, team_id: null,
    display_name: 'Sales', kind: 'whatsapp', owner_state: 'human_active', last_activity_at: new Date(), status: 'open' };
  const mockThread = (liveness = true) => {
    query.mockResolvedValueOnce({ rows: [found] }).mockResolvedValueOnce({ rows: [] });
    if (liveness) query.mockResolvedValueOnce({ rows: [{}] });
  };
  return { service, context, query, mockThread, found };
}

describe('CRM inbox pagination and permission boundaries', () => {
  it('paginates the UUID directory using a fixed boundary from the previous page', async () => {
    const { service, context, query } = inbox();
    const rows = Array.from({ length: 51 }, () => ({ id: thread }));
    query.mockResolvedValueOnce({ rows }).mockResolvedValueOnce({ rows: [] });
    const first = await service.list(context);
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).toBe(thread);
    expect(await service.list(context, line, first.nextCursor!)).toEqual({ items: [], nextCursor: null });
    expect(query).toHaveBeenLastCalledWith(expect.any(String), [[line], line, thread]);
  });

  it('reports a closed service window for a thread with no customer message', async () => {
    const { service, context, query, mockThread } = inbox();
    mockThread();
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ last_inbound_at: null, server_now: new Date() }] });
    const detail = await service.transcript(context, thread);
    expect(detail.serviceWindow).toEqual({ open: false, lastCustomerMessageAt: null, expiresAt: null });
  });

  it('refuses transcript or replies outside the current key and issuer permissions', async () => {
    const visible = inbox({ 'conversation.read': 'tenant' });
    visible.mockThread();
    await expect(visible.service.replyText(visible.context, thread, { text: 'Example' })).rejects.toMatchObject({ status: 404 });
    const unreadable = inbox({ 'conversation.reply': 'tenant' });
    unreadable.mockThread(false);
    await expect(unreadable.service.transcript(unreadable.context, thread)).rejects.toMatchObject({ status: 404 });
    const disconnected = inbox();
    disconnected.mockThread(false);
    disconnected.query.mockResolvedValueOnce({ rows: [] });
    await expect(disconnected.service.transcript(disconnected.context, thread)).rejects.toMatchObject({ status: 404 });
    const wrongLine = inbox();
    wrongLine.query.mockResolvedValueOnce({ rows: [{ ...wrongLine.found, connection_id: thread }] }).mockResolvedValueOnce({ rows: [] });
    await expect(wrongLine.service.transcript(wrongLine.context, thread)).rejects.toMatchObject({ status: 404 });
    const wrongChannel = inbox();
    wrongChannel.query.mockResolvedValueOnce({ rows: [{ ...wrongChannel.found, kind: 'messenger' }] }).mockResolvedValueOnce({ rows: [] });
    await expect(wrongChannel.service.transcript(wrongChannel.context, thread)).rejects.toMatchObject({ status: 404 });
  });
});
