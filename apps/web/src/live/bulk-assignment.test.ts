import { describe, expect, it, vi } from 'vitest';
import { createState } from '../state.js';
import type { LiveContext } from './actions.js';
import { applyBulkAssignment, currentBulkPreview, openBulkAssignment, previewBulkAssignment } from './bulk-assignment.js';

vi.mock('./inbox-actions.js', () => ({ loadInboxScreen: vi.fn(), loadSupervisorAgents: vi.fn() }));
const items = [{ id: 'item-1', version: 3 }];
function fixture() {
  const state = createState(new Date());
  const live = state.live;
  live.session = { status: 'signed_in', email: 'owner@example.test', memberships: [], tenantId: 'tenant' };
  live.supervisorAgentId = 'operator';
  live.supervisorAgents = { status: 'ready', value: [], loadedAt: 1 };
  const preview = vi.spyOn(live.conversationsApi, 'previewBulkAssignment')
    .mockResolvedValue({ ok: true, data: { eligible: 2, incompatible: 1, items } });
  const apply = vi.spyOn(live.conversationsApi, 'applyBulkAssignment').mockResolvedValue({ ok: true, data: { moved: 1 } });
  const context: LiveContext = { state, live, refresh: vi.fn(), now: () => 1, newKey: () => 'id', endSession: vi.fn(), switchWorkspace: vi.fn() };
  return { state, live, context, preview, apply };
}

describe('bulk assignment confirmation', () => {
  it('requires a fresh preview for the selected destination and submits only the reviewed versions', async () => {
    const { state, live, context, preview, apply } = fixture();
    await expect(applyBulkAssignment(context)).resolves.toBe(false);
    await expect(openBulkAssignment(context)).resolves.toBe(true);
    await expect(previewBulkAssignment(context)).resolves.toBe(false);
    state.dialogForm['bulkAssignmentTarget'] = 'employee';
    await expect(previewBulkAssignment(context)).resolves.toBe(true);
    expect(preview).toHaveBeenCalledWith('tenant', { source: 'operator', target: 'employee', inbox: null });
    state.dialogForm['bulkAssignmentTarget'] = 'unassigned';
    expect(currentBulkPreview(state)).toBeNull();
    await expect(applyBulkAssignment(context)).resolves.toBe(false);
    live.inboxQuery = { ...live.inboxQuery, filters: [{ key: 'connection_id', operator: 'eq', value: 'sales' }] };
    await expect(previewBulkAssignment(context)).resolves.toBe(true);
    await expect(applyBulkAssignment(context)).resolves.toBe(true);
    expect(apply).toHaveBeenCalledWith('tenant', { source: 'operator', target: null, inbox: 'sales' }, items);
    expect(state.dialog).toBeNull();
  });
});
