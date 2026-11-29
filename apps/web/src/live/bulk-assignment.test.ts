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

  it('refuses ambiguous scopes and clears stale or failed previews', async () => {
    const { state, live, context, preview, apply } = fixture();
    live.supervisorAgentId = null;
    await expect(openBulkAssignment(context)).resolves.toBe(false);
    live.supervisorAgentId = 'operator';
    live.busy = 'other';
    await expect(openBulkAssignment(context)).resolves.toBe(false);
    live.busy = null;
    live.inboxQuery = { ...live.inboxQuery, filters: [{ key: 'connection_id', operator: 'in', value: ['one', 'two'] }] };
    await expect(openBulkAssignment(context)).resolves.toBe(false);
    live.inboxQuery = { ...live.inboxQuery, filters: [] };
    live.supervisorAgents = { status: 'idle' };
    await openBulkAssignment(context);
    state.dialogForm['bulkAssignmentTarget'] = 'unassigned';
    const error = { code: 'version_conflict', message: 'The assignment changed.', requestId: 'request', status: 409, details: [] };
    preview.mockResolvedValueOnce({ ok: false, error });
    await expect(previewBulkAssignment(context)).resolves.toBe(false);
    expect(live.error).toEqual(error);
    await previewBulkAssignment(context);
    apply.mockResolvedValueOnce({ ok: false, error });
    await expect(applyBulkAssignment(context)).resolves.toBe(false);
    expect(currentBulkPreview(state)).toBeNull();
    expect(live.error).toEqual(error);
    await previewBulkAssignment(context);
    state.lang = 'en';
    await applyBulkAssignment(context);
    expect(state.dialog).toBeNull();
  });

  it('ignores pending work from a dismissed dialog or a replaced workspace', async () => {
    const { state, context, preview, apply } = fixture();
    await openBulkAssignment(context);
    state.dialogForm['bulkAssignmentTarget'] = 'unassigned';
    preview.mockImplementationOnce(async () => {
      state.dialog = null;
      return { ok: true, data: { eligible: 1, incompatible: 0, items } };
    });
    await expect(previewBulkAssignment(context)).resolves.toBe(false);
    await openBulkAssignment(context);
    state.dialogForm['bulkAssignmentTarget'] = 'unassigned';
    await previewBulkAssignment(context);
    apply.mockImplementationOnce(async () => {
      state.live = createState(new Date()).live;
      return { ok: true, data: { moved: 1 } };
    });
    await expect(applyBulkAssignment(context)).resolves.toBe(false);
  });

});
