import type { BulkAssignmentScope } from '../api/conversations.js';
import { pushToast, type AppState } from '../state.js';
import type { LiveContext } from './actions.js';
import { loadInboxScreen, loadSupervisorAgents } from './inbox-actions.js';
import { assignedExportInbox } from './inbox-query.js';
import { forTenant } from './store.js';

function selectedScope(state: AppState): BulkAssignmentScope | null {
  const source = state.live.supervisorAgentId;
  const inbox = assignedExportInbox(state.live.inboxQuery);
  const target = state.dialogForm['bulkAssignmentTarget'];
  if (source === null || inbox === null || target === undefined || target === '') return null;
  return { source, target: target === 'unassigned' ? null : target, inbox: inbox || null };
}

export function currentBulkPreview(state: AppState) {
  const scope = selectedScope(state);
  const current = state.bulkAssignmentPreview;
  return current !== null && scope !== null && current.scope.source === scope.source &&
    current.scope.target === scope.target && current.scope.inbox === scope.inbox ? current : null;
}

export async function openBulkAssignment(context: LiveContext): Promise<boolean> {
  const { state, live } = context;
  if (live.supervisorAgentId === null || assignedExportInbox(live.inboxQuery) === null || live.busy !== null) return false;
  state.dialog = { kind: 'bulk-assignment', arg: live.supervisorAgentId };
  state.dialogForm = {};
  state.bulkAssignmentPreview = null;
  live.error = null;
  context.refresh();
  if (live.supervisorAgents.status !== 'ready') await loadSupervisorAgents(context);
  return true;
}

export async function previewBulkAssignment(context: LiveContext): Promise<boolean> {
  const { state, live } = context;
  const dialog = state.dialog;
  const scope = selectedScope(state);
  if (dialog?.kind !== 'bulk-assignment' || scope === null || live.busy !== null) return false;
  return forTenant(context, false, async (tenant) => {
    live.busy = 'bulk-assignment-preview';
    live.error = null;
    state.bulkAssignmentPreview = null;
    context.refresh();
    const result = await live.conversationsApi.previewBulkAssignment(tenant, scope);
    live.busy = null;
    if (state.live !== live || state.dialog !== dialog) return false;
    if (result.ok) state.bulkAssignmentPreview = { scope, preview: result.data };
    else live.error = result.error;
    context.refresh();
    return result.ok;
  });
}

export async function applyBulkAssignment(context: LiveContext): Promise<boolean> {
  const { state, live } = context;
  const dialog = state.dialog;
  const current = currentBulkPreview(state);
  if (dialog?.kind !== 'bulk-assignment' || current === null || current.preview.items.length === 0 || live.busy !== null) return false;
  return forTenant(context, false, async (tenant) => {
    live.busy = 'bulk-assignment-apply';
    live.error = null;
    context.refresh();
    const result = await live.conversationsApi.applyBulkAssignment(tenant, current.scope, current.preview.items);
    live.busy = null;
    if (state.live !== live) return false;
    if (state.dialog === dialog) {
      state.bulkAssignmentPreview = null;
      if (result.ok) state.dialog = null;
      else live.error = result.error;
    }
    if (result.ok) {
      const count = String(result.data.moved);
      pushToast(state, state.lang === 'ar' ? `تم نقل ${count} محادثة.` : `Moved ${count} conversations.`);
      await loadInboxScreen(context, { keepRows: true });
    }
    context.refresh();
    return result.ok;
  });
}
