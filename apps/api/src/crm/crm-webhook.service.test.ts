import type { Principal } from '@convo/domain';
import { describe, expect, it, vi } from 'vitest';
import { CrmWebhookService } from './crm-webhook.service.js';

const { loadPrincipal, readDetail, postWebhook } = vi.hoisted(() => ({
  loadPrincipal: vi.fn(), readDetail: vi.fn(), postWebhook: vi.fn(),
}));
vi.mock(import('../authorization/authorization.service.js'), async (original) => ({
  ...await original(), loadPrincipalForMembership: loadPrincipal,
}));
vi.mock(import('../conversations/record.js'), async (original) => ({
  ...await original(), readDetail,
}));
vi.mock(import('./crm-webhook-target.js'), async (original) => ({
  ...await original(), postWebhook,
}));

describe('CRM webhook permissions are checked again after claim', () => {
  it('delivers a signed event when the API key issuer still has inbox access', async () => {
    vi.clearAllMocks();
    const tenant = '00000001-0000-4000-8000-000000000001';
    const claim = { tenant_id: tenant, key_id: 'key', event_id: 'event', lease_id: 'lease', attempts: 0 };
    const principal: Partial<Principal> = {
      membershipStatus: 'active', tenantStatus: 'active', delegationCeiling: null,
      grants: { 'api_key.manage': 'tenant', 'conversation.read': 'tenant' },
    };
    const thread = { id: 'thread', connectionId: 'line', contactId: 'contact', teamId: null, participantMembershipIds: [] };
    const sql = {
      query: vi.fn(async (statement: string) => {
        if (statement.includes('app_current_tenant')) return { rows: [{ tenant }] };
        if (statement.includes('FROM crm_whatsapp_keys')) return { rows: [{
          webhook_url: 'https://crm.example.test/callback', created_by: 'issuer', conversation_id: 'thread',
          connection_id: 'line', occurred_at: new Date('2026-11-29T12:00:00Z'), content_type: 'text',
          text_body: 'Hello', attachments: [],
        }] };
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const poolQuery = vi.fn().mockResolvedValueOnce({ rows: [claim] }).mockResolvedValueOnce({ rows: [] });
    const service = new CrmWebhookService({ query: poolQuery, connect: async () => sql } as never, {
      secrets: { authHash: 'test-auth-hash-secret' },
    } as never);
    loadPrincipal.mockResolvedValueOnce(principal);
    readDetail.mockResolvedValueOnce(thread);
    postWebhook.mockResolvedValueOnce(true);

    await expect(service.drain(5)).resolves.toBe(1);
    expect(postWebhook).toHaveBeenCalledWith(
      'https://crm.example.test/callback', expect.any(String),
      expect.stringContaining('whatsapp.message.received'), 'event',
    );
    expect(poolQuery).toHaveBeenLastCalledWith(expect.stringContaining('DELETE'), [tenant, 'key', 'event', 'lease']);
  });

  it('discards a pending callback when the issuer or conversation is no longer accessible', async () => {
    vi.clearAllMocks();
    const tenant = '00000001-0000-4000-8000-000000000001';
    const claim = { tenant_id: tenant, key_id: 'key', event_id: 'event', lease_id: 'lease', attempts: 0 };
    const makePrincipal = (grants: Principal['grants']): Partial<Principal> => ({
      membershipStatus: 'active', tenantStatus: 'active', delegationCeiling: null, grants,
    });
    const thread = { id: 'thread', connectionId: 'line', teamId: null, participantMembershipIds: [] };
    for (const [issuer, conversation] of [
      [null, thread], [makePrincipal({ 'api_key.manage': 'tenant' }), null],
      [makePrincipal({ 'conversation.read': 'tenant' }), thread], [makePrincipal({ 'api_key.manage': 'tenant' }), thread],
    ]) {
      const sql = {
        query: vi.fn(async (statement: string) => {
          if (statement.includes('app_current_tenant')) return { rows: [{ tenant }] };
          if (statement.includes('FROM crm_whatsapp_keys')) return { rows: [{ created_by: 'issuer', conversation_id: 'thread' }] };
          return { rows: [] };
        }),
        release: vi.fn(),
      };
      const poolQuery = vi.fn().mockResolvedValueOnce({ rows: [claim] }).mockResolvedValueOnce({ rows: [] });
      const service = new CrmWebhookService({ query: poolQuery, connect: async () => sql } as never, {} as never);
      loadPrincipal.mockResolvedValueOnce(issuer);
      readDetail.mockResolvedValueOnce(conversation);
      await expect(service.drain(5)).resolves.toBe(1);
      expect(poolQuery).toHaveBeenLastCalledWith(expect.stringContaining('DELETE'), [tenant, 'key', 'event', 'lease']);
    }
    expect(postWebhook).not.toHaveBeenCalled();
  });
});
