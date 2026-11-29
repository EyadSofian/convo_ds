import type { Principal, SqlExecutor } from '@convo/domain';
import type { AuthenticatedSession } from '../auth/auth.service.js';
import type { AuthorizationService } from '../authorization/authorization.service.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadPrincipal, requireTarget, readDetail } = vi.hoisted(() => ({
  loadPrincipal: vi.fn(), requireTarget: vi.fn(), readDetail: vi.fn(),
}));
vi.mock(import('../authorization/authorization.service.js'), async (original) => ({
  ...await original(), loadPrincipalForMembership: loadPrincipal,
}));
vi.mock(import('./supervisor-directory.js'), async (original) => ({
  ...await original(), requireScopedSupervisorAgent: requireTarget,
}));
vi.mock(import('./record.js'), async (original) => ({
  ...await original(), readDetail,
}));

import { assignmentReplyScope, RoutingService } from './routing.service.js';

const tenant = '00000000-0000-4000-8000-000000000001';
const source = '00000000-0000-4000-8000-000000000002';
const target = '00000000-0000-4000-8000-000000000003';
const inboxA = '00000000-0000-4000-8000-000000000004';
const inboxB = '00000000-0000-4000-8000-000000000005';
const conversation = '00000000-0000-4000-8000-000000000006';
const session = {} as AuthenticatedSession;
const supervisor: Principal = {
  membershipId: '00000000-0000-4000-8000-000000000007', membershipStatus: 'active', tenantStatus: 'active',
  grants: { 'conversation.assign': 'tenant', 'conversation.read': 'tenant' }, scopes: [], delegationCeiling: null,
};

function harness(queryRows: readonly unknown[] = [{ id: null, version: null, total: 1, eligible: 1 }]) {
  const query = vi.fn(async () => ({ rows: queryRows }));
  const sql = { query } as unknown as SqlExecutor;
  const authorization = {
    authorized: async (_session: AuthenticatedSession, _tenant: string, _permission: string,
      action: (scope: { sql: SqlExecutor; principal: Principal }) => Promise<unknown>) => action({ sql, principal: supervisor }),
  } as unknown as AuthorizationService;
  return { routing: new RoutingService(authorization, {} as never, {} as never, {} as never), query };
}

describe('bulk assignment safety edge cases', () => {
  beforeEach(() => vi.clearAllMocks());

  it('widens an own-only target grant for its newly assigned conversation', () => {
    expect(assignmentReplyScope('own')).toBe('scoped');
    expect(assignmentReplyScope('scoped')).toBe('scoped');
    expect(assignmentReplyScope('tenant')).toBe('tenant');
  });

  it('converts an own-only target grant to the scope of the conversation they will receive', async () => {
    requireTarget.mockResolvedValue({ membershipId: target });
    loadPrincipal.mockResolvedValue({
      ...supervisor, membershipId: target, grants: { 'conversation.reply': 'own' }, scopes: [{ type: 'inbox', id: inboxA }],
    } satisfies Principal);
    const { routing } = harness();

    await expect(routing.previewBulkAssignment(session, tenant, { source, target, inbox: inboxA }))
      .resolves.toMatchObject({ eligible: 1, incompatible: 0 });
  });

  it('refuses a target that disappeared after being found in the supervisor directory', async () => {
    requireTarget.mockResolvedValue({ membershipId: target });
    loadPrincipal.mockResolvedValue(null);
    const { routing } = harness();

    await expect(routing.applyBulkAssignment(session, tenant, { source, target, inbox: null }, [
      { id: conversation, version: 3 },
    ])).rejects.toMatchObject({ status: 422 });
  });

  it('refuses a visible target with no conversation reply grant', async () => {
    requireTarget.mockResolvedValue({ membershipId: target });
    loadPrincipal.mockResolvedValue({
      ...supervisor, membershipId: target, grants: { 'conversation.read': 'scoped' }, scopes: [{ type: 'inbox', id: inboxA }],
    } satisfies Principal);
    const { routing } = harness();

    await expect(routing.previewBulkAssignment(session, tenant, { source, target, inbox: inboxA }))
      .rejects.toMatchObject({ status: 422 });
  });

  it('refuses a target whose inbox grants cannot work the selected conversation', async () => {
    requireTarget.mockResolvedValue({ membershipId: target });
    loadPrincipal.mockResolvedValue({
      ...supervisor, membershipId: target, grants: { 'conversation.reply': 'scoped' }, scopes: [{ type: 'inbox', id: inboxB }],
    } satisfies Principal);
    readDetail.mockResolvedValue({
      id: conversation, connectionId: inboxA, teamId: null, participantMembershipIds: [],
      assigneeMembershipId: source, version: 3, status: 'open',
    });
    const { routing } = harness();

    await expect(routing.applyBulkAssignment(session, tenant, { source, target, inbox: null }, [
      { id: conversation, version: 3 },
    ])).rejects.toMatchObject({ status: 422 });
  });
});
