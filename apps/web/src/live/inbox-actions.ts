import type { ApiError } from '../api/client.js';
import { pushToast } from '../state.js';
import type { LiveContext } from './actions.js';
import { loadOpenContact } from './contact-actions.js';
import { claimInboxRead, refreshInboxLists } from './inbox-lists.js';
import { unassignedFilterProjection } from './inbox-query.js';
import { loadEpisodes, loadNotes, markConversationRead } from './lifecycle-actions.js';
import { loadRouting } from './routing-actions.js';
import { subscribe } from './realtime.js';
import type { EventSourceFactory, RealtimeEvent } from './realtime.js';
import { adoptConversation, claimRead, currentTenantId, failed, forTenant, fromResult, LOADING, ready, refetching, reloading, rowsOf, singleFlight } from './store.js';
import { loadMetadataCatalog } from './metadata-catalog.js';
import { loadSavedViews } from './saved-view-actions.js';
import { loadNotifications } from './notification-actions.js';
import { loadQuickReplies } from './quick-reply-actions.js';

/**
 * The Inbox, against the real API.
 *
 * Two rules shape every function here.
 *
 * **A realtime event says what changed; the server says what it is.** An event
 * is not applied as data. It marks the affected lists stale and triggers a
 * re-read of the endpoints that own them. That costs a request, and it buys the
 * thing that matters: an agent who may only *preview* a conversation receives a
 * projected card, so patching local state from event payloads would leave the
 * screen holding a mixture of records and cards and no way to tell which is
 * which. Re-reading gets the caller exactly what they are allowed, every time.
 *
 * **Nothing is written locally before the server agrees.** A reply appears on
 * the timeline when the command exists, not when the button was pressed; a
 * claim moves a conversation when the claim was won, not when it was attempted.
 * The one exception is the composer's text, which belongs to the operator and
 * is never sent on their behalf.
 */

function t(context: LiveContext, ar: string, en: string): string {
  return context.state.lang === 'ar' ? ar : en;
}

/* ------------------------------------------------------------------ lists -- */

export interface InboxLoadOptions {
  /**
   * Keep the rows on screen while the new answer is read. Used for a search
   * and for coming back to the Inbox from another screen: blanking a list the
   * operator was just reading into placeholders made every keystroke look like
   * a reload, and made returning to the Inbox look like starting over.
   */
  readonly keepRows?: boolean;
}

/** Loads both halves of the inbox: the queue and the caller's own work. */
export async function loadInboxScreen(context: LiveContext, options: InboxLoadOptions = {}): Promise<void> {
  const { live } = context;
  const keep = options.keepRows === true;
  return forTenant(context, undefined, async (tenantId) => {
    // A bookmarked supervisor lens is still validated by the server on every
    // read. The browser restores only the opaque membership reference; it
    // never restores a different session or an assumed directory entry.
    if (live.supervisorAgentId === null && uuid(context.state.route.params['agent'])) {
      live.supervisorAgentId = context.state.route.params['agent']!;
    }
    // Only the newest read of the lists may write them; see `claimInboxRead`.
    const current = claimInboxRead(live);
    if (live.supervisorAgentId !== null) {
      live.conversations = refetching(live, live.conversations);
      live.supervisorWorkload = refetching(live, live.supervisorWorkload);
      context.refresh();
      const [page, workload] = await Promise.all([
        live.conversationsApi.supervisorList(tenantId, live.supervisorAgentId, { ...live.inboxQuery, cursor: null }),
        live.conversationsApi.supervisorWorkload(tenantId, live.supervisorAgentId),
      ]);
      if (!current()) return;
      live.conversations = page.ok ? ready(page.data.items, context.now()) : failed(page.error);
      live.supervisorWorkload = fromResult(workload, context.now());
      live.inboxNextCursor = page.ok ? page.data.nextCursor : null;
      if (!page.ok) live.error = page.error;
      else if (!workload.ok) live.error = workload.error;
      context.refresh();
      return;
    }
    live.unassigned = keep ? reloading(live.unassigned, true) : refetching(live, live.unassigned);
    live.conversations = keep ? reloading(live.conversations, true) : refetching(live, live.conversations);
    live.inboxPending = true;
    context.refresh();

    // Each list is drawn as soon as its own answer lands. Waiting for both
    // made the visible list as slow as the slower of the two reads.
    let outstanding = 2;
    const draw = (apply: () => void): void => {
      // A newer read owns the lists; the catalogues below are still this
      // screen's to load, whichever read wrote the rows.
      if (!current()) return;
      apply();
      outstanding -= 1;
      live.inboxPending = outstanding > 0;
      context.refresh();
    };
    await Promise.all([
      live.conversationsApi.unassigned(tenantId, unassignedFilterProjection(live.inboxQuery)).then((unassigned) => draw(() => {
        live.unassigned = fromResult(unassigned, context.now());
      })),
      live.conversationsApi.list(tenantId, live.inboxQuery).then((mine) => draw(() => {
        live.conversations = mine.ok ? ready(mine.data.items, context.now()) : failed(mine.error);
        live.inboxNextCursor = mine.ok ? mine.data.nextCursor : null;
      })),
    ]);
    if (live.labels.status === 'idle') await loadMetadataCatalog(context);
    if (live.savedViews.status === 'idle') await loadSavedViews(context);
    if (live.people.status === 'idle' || live.teams.status === 'idle' || live.connections.status === 'idle' || live.campaigns.status === 'idle') {
      await loadInboxPickerCatalogues(context, tenantId);
    }
  });
}

function uuid(value: string | undefined): value is string {
  return value !== undefined && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/** Opens the protected agent picker; a 403 is displayed as such, never faked. */
export async function loadSupervisorAgents(context: LiveContext): Promise<void> {
  return forTenant(context, undefined, async (tenantId) => {
    context.live.supervisorAgents = LOADING;
    context.refresh();
    const result = await context.live.conversationsApi.supervisorAgents(tenantId);
    context.live.supervisorAgents = fromResult(result, context.now());
    if (!result.ok) context.live.error = result.error;
    context.refresh();
  });
}

/** Lists the selected agent's work under the signed-in supervisor's own RBAC. */
export async function loadSupervisorInbox(context: LiveContext, agentMembershipId: string): Promise<boolean> {
  if (!rowsOf(context.live.supervisorAgents).some((agent) => agent.membershipId === agentMembershipId)) return false;
  return forTenant(context, false, async (tenantId) => {
    const current = claimInboxRead(context.live);
    context.live.conversations = LOADING;
    context.live.supervisorWorkload = LOADING;
    context.live.supervisorAgentId = agentMembershipId;
    context.state.inboxQueue = 'mine';
    context.state.route = { ...context.state.route, params: { ...context.state.route.params, agent: agentMembershipId } };
    context.refresh();
    const [result, workload] = await Promise.all([
      context.live.conversationsApi.supervisorList(tenantId, agentMembershipId, { ...context.live.inboxQuery, cursor: null }),
      context.live.conversationsApi.supervisorWorkload(tenantId, agentMembershipId),
    ]);
    // Another agent was picked, or the lens closed, while this was loading.
    if (!current() || context.live.supervisorAgentId !== agentMembershipId) return result.ok;
    context.live.conversations = result.ok ? ready(result.data.items, context.now()) : failed(result.error);
    context.live.supervisorWorkload = fromResult(workload, context.now());
    context.live.inboxNextCursor = result.ok ? result.data.nextCursor : null;
    if (!result.ok) context.live.error = result.error;
    else if (!workload.ok) context.live.error = workload.error;
    context.refresh();
    return result.ok;
  });
}

/**
 * Uses only server-provided labels for ID-backed Inbox filters. A browser must
 * never invite an operator to paste a membership, connection, label or campaign
 * UUID just to express a query.
 */
async function loadInboxPickerCatalogues(context: LiveContext, tenantId: string): Promise<void> {
  const { live } = context;
  const [people, teams, connections, campaigns] = await Promise.all([
    live.api.people(tenantId),
    live.api.teams(tenantId),
    live.channels.connections(tenantId),
    live.campaignsApi.list(tenantId),
  ]);
  const now = context.now();
  live.people = fromResult(people, now);
  live.teams = fromResult(teams, now);
  live.connections = fromResult(connections, now);
  live.campaigns = fromResult(campaigns, now);
  context.refresh();
}

/** Appends one cursor page without changing the filter URL or duplicating rows. */
export async function loadMoreInbox(context: LiveContext): Promise<void> {
  const cursor = context.live.inboxNextCursor;
  if (cursor === null || context.live.busy !== null) return;
  return forTenant(context, undefined, async (tenantId) => {
    context.live.busy = 'inbox-load-more';
    context.refresh();
    const result = context.live.supervisorAgentId === null
      ? await context.live.conversationsApi.list(tenantId, { ...context.live.inboxQuery, cursor })
      : await context.live.conversationsApi.supervisorList(tenantId, context.live.supervisorAgentId, { ...context.live.inboxQuery, cursor });
    context.live.busy = null;
    if (!result.ok) {
      context.live.error = result.error;
      context.refresh();
      return;
    }
    const existing = context.live.conversations.status === 'ready' ? context.live.conversations.value : [];
    const seen = new Set(existing.map((conversation) => conversation.id));
    context.live.conversations = ready([...existing, ...result.data.items.filter((conversation) => !seen.has(conversation.id))], context.now());
    context.live.inboxNextCursor = result.data.nextCursor;
    // A continuation is a transport position, never part of the persisted
    // operator query. Realtime therefore always re-reads its first page.
    context.live.inboxQuery = { ...context.live.inboxQuery, cursor: null };
    context.refresh();
  });
}


/* ---------------------------------------------------------------- reading -- */

/** Opens a conversation: the record, then its most recent page of messages. */
export async function openConversation(context: LiveContext, id: string): Promise<void> {
  const { live } = context;
  return forTenant(context, undefined, async (tenantId) => {
    live.openConversationId = id;
    live.openConversation = LOADING;
    live.timeline = LOADING;
    live.timelineCursor = null;
    live.composer = '';
    live.quotedReply = null;
    live.slash = null;
    // The note draft belongs to the conversation it was being written about.
    // Carrying it to the next thread is how an internal remark about one
    // customer ends up filed against another.
    live.noteDraft = '';
    live.editingNoteId = null;
    live.noteEdit = '';
    live.notes = LOADING;
    live.episodes = LOADING;
    live.lifecyclePanel = null;
    live.routingPanel = null;
    live.routingChoice = '';
    live.handoffNote = '';
    // The directory is not loaded here: it is a per-conversation list that goes
    // stale immediately, so it is fetched when a picker actually opens.
    live.assignees = { status: 'idle' };
    live.handoffs = LOADING;
    live.collaborators = LOADING;
    live.lostAccess = false;
    // The open conversation belongs in the URL: a reload, a back button or a
    // link pasted to a colleague should land on the same thread. `refresh`
    // syncs the address bar from the route.
    context.state.route = { ...context.state.route, conversationId: id };
    // A deep link or notification may arrive while the phone's queue drawer is
    // open. Selecting a thread must reveal that thread, not leave the drawer
    // covering it.
    context.state.listOpen = false;
    context.refresh();

    const conversation = await live.conversationsApi.read(tenantId, id);
    // Somebody opened another thread while this one was loading. Its answer
    // must not land on the screen now showing a different customer.
    if (live.openConversationId !== id) return;
    live.openConversation = fromResult(conversation, context.now());
    if (!conversation.ok) {
      // No record means no contents: the timeline carries the same refusal
      // rather than spinning forever beside an error.
      live.timeline = failed(conversation.error);
      live.openContact = { status: 'idle' };
      live.notes = failed(conversation.error);
      live.episodes = failed(conversation.error);
      live.handoffs = failed(conversation.error);
      live.collaborators = failed(conversation.error);
      context.refresh();
      return;
    }
    await Promise.all([
      loadTimeline(context, id),
      // The customer beside the conversation. A conversation nobody has written
      // to has no contact, and the panel says so rather than inventing one.
      loadOpenContact(context, conversation.data.contactId),
      loadNotes(context, id),
      loadEpisodes(context, id),
      loadRouting(context, id),
      // Saved replies for the composer, read once per workspace visit.
      loadQuickReplies(context),
    ]);
    // Read last, and only once the contents are actually on screen: a cursor
    // moved before the messages arrived would mark as seen what a failed
    // timeline never showed anybody.
    // The read belongs to the signed-in viewer, including a supervisor. The
    // selected agent's cursor is never sent to, or changed by, this endpoint.
    if (live.openConversationId !== id) return;
    if (live.timeline.status === 'ready') await markConversationRead(context, id);
  });
}

/**
 * Re-reads the open record in place.
 *
 * Deliberately does not blank it first: the thread header, the status pill and
 * the lifecycle controls would all flicker through a skeleton for a change that
 * usually moves one field. A failed re-read leaves the last good record
 * standing rather than replacing a working screen with an error somebody did
 * not ask for — the next action against a stale version is refused by the
 * server's fence anyway.
 */
export async function refreshOpenConversation(context: LiveContext, id: string): Promise<void> {
  const { live } = context;
  return forTenant(context, undefined, async (tenantId) => {
    const fresh = await live.conversationsApi.read(tenantId, id);
    if (fresh.ok && live.openConversationId === id) {
      live.openConversation = ready(fresh.data, context.now());
      context.refresh();
    }
  });
}

export async function loadTimeline(context: LiveContext, id: string): Promise<void> {
  const { live } = context;
  return forTenant(context, undefined, async (tenantId) => {
    const current = claimRead(live, `timeline:${id}`);
    const page = await live.conversationsApi.timeline(tenantId, id, null);
    // A realtime event or a send for a thread that is no longer open: its
    // messages belong to that thread, not to the one on screen.
    if (!current() || live.openConversationId !== id) return;
    live.timeline = page.ok ? ready(page.data.messages, context.now()) : failed(page.error);
    live.timelineCursor = page.ok ? page.data.nextCursor : null;
    context.refresh();
  });
}

/**
 * Loads the page before the one on screen.
 *
 * Prepended, not replaced: reading further back into a conversation must not
 * take away what is already visible.
 */
export async function loadOlderMessages(context: LiveContext): Promise<void> {
  const { live } = context;
  return forTenant(context, undefined, async (tenantId) => {
    const id = live.openConversationId;
    const cursor = live.timelineCursor;
    if (id === null || cursor === null || live.timeline.status !== 'ready') {
      // Nothing open, nothing older, or nothing on screen to prepend to.
      return;
    }
    const existing = live.timeline.value;
    live.busy = 'load-older';
    context.refresh();

    const page = await live.conversationsApi.timeline(tenantId, id, cursor);
    live.busy = null;
    if (live.openConversationId !== id) {
      context.refresh();
      return;
    }
    if (!page.ok) {
      live.error = page.error;
      context.refresh();
      return;
    }
    live.timeline = ready([...page.data.messages, ...existing], context.now());
    live.timelineCursor = page.data.nextCursor;
    context.refresh();
  });
}

/* --------------------------------------------------------------- mutating -- */

/**
 * Claims a conversation at the version on the card in front of the agent.
 *
 * A conflict is not an error to apologise for: somebody else got there first,
 * which is the system working. The queue is re-read so the card disappears.
 */
export async function claimConversation(
  context: LiveContext,
  id: string,
  version: number,
): Promise<boolean> {
  const { live } = context;
  return forTenant(context, false, async (tenantId) => {
    live.busy = `claim:${id}`;
    live.error = null;
    context.refresh();

    const result = await live.conversationsApi.claim(tenantId, id, version);
    live.busy = null;
    if (!result.ok) {
      live.error = result.error;
      pushToast(
        context.state,
        claimFailureText(context, result.error),
        result.error.code === 'conversation_version_conflict' ? 'warning' : 'danger',
      );
      await refreshInboxLists(context);
      return false;
    }
    if (live.openConversationId !== result.data.id) {
      // Claimed from a queue card while another thread was open. What was
      // typed there belongs to that customer, exactly as when a thread is
      // opened, and the previous thread's timeline is not this one's.
      live.timeline = LOADING;
      live.timelineCursor = null;
      live.composer = '';
      live.quotedReply = null;
      live.noteDraft = '';
      live.editingNoteId = null;
      live.noteEdit = '';
      live.lifecyclePanel = null;
      live.routingPanel = null;
      live.routingChoice = '';
      live.handoffNote = '';
      live.assignees = { status: 'idle' };
      live.lostAccess = false;
    }
    adoptConversation(live, result.data, context.now());
    live.openConversationId = result.data.id;
    context.state.inboxQueue = 'mine';
    context.state.listOpen = false;
    context.state.route = { ...context.state.route, screen: 'inbox', conversationId: result.data.id };
    context.refresh();
    await Promise.all([
      refreshInboxLists(context),
      loadTimeline(context, result.data.id),
      loadOpenContact(context, result.data.contactId),
      // Notes, history and offers belong to the thread now on screen; a claim
      // from the queue card used to leave the previous thread's in their place.
      loadNotes(context, result.data.id),
      loadEpisodes(context, result.data.id),
      loadRouting(context, result.data.id),
      // An older API answers a claim without the reply window; read it rather
      // than leave a WhatsApp composer closed until a reload.
      live.openConversation.status === 'ready' && live.openConversation.value.serviceWindow === undefined
        ? refreshOpenConversation(context, result.data.id)
        : Promise.resolve(),
    ]);
    await markConversationRead(context, result.data.id);
    pushToast(context.state, t(context, 'المحادثة الآن لديك.', 'The conversation is yours.'));
    return true;
  });
}

function claimFailureText(context: LiveContext, error: ApiError): string {
  if (error.code === 'conversation_version_conflict') {
    return t(
      context,
      'زميل آخر استلمها قبلك. حُدِّثت القائمة.',
      'A colleague claimed it first. The list has been refreshed.',
    );
  }
  return error.message;
}

/**
 * Sends what is in the composer.
 *
 * The reply is addressed to the **conversation**; the recipient comes from the
 * server's record. The composer is cleared only after the command exists, so a
 * failed send does not lose what the agent wrote.
 */
export function selectQuotedReply(context: LiveContext, messageId: string): void {
  const { live, state } = context;
  if (live.openConversationId === null || live.timeline.status !== 'ready') return;
  const message = live.timeline.value.find((entry) => entry.id === messageId);
  if (message?.direction !== 'in' || !message.provider_message_id) return;
  live.quotedReply = { conversationId: live.openConversationId, messageId, text: message.text?.slice(0, 180) ?? null };
  state.composerTab = 'reply';
  state.focusTarget = '.composer__input';
  context.refresh();
}

export async function sendReply(context: LiveContext): Promise<boolean> {
  const { live } = context;
  return forTenant(context, false, async (tenantId) => {
    const id = live.openConversationId;
    const text = live.composer.trim();
    if (id === null || text === '') {
      // Nothing open, or nothing written. Sending blank is not a send.
      return false;
    }
    const quote = live.quotedReply?.conversationId === id ? live.quotedReply : null;
    live.busy = 'send-reply';
    live.error = null;
    context.refresh();

    const result = await live.conversationsApi.reply(tenantId, id, {
      text,
      clientMessageId: context.newKey(),
      ...(quote === null ? {} : { replyToMessageId: quote.messageId }),
    });
    live.busy = null;
    if (live.openConversationId !== id || currentTenantId(live) !== tenantId) return result.ok;
    if (!result.ok) {
      live.error = result.error;
      if (result.error.code === 'outside_service_window' && live.openConversation.status === 'ready') {
        live.openConversation = ready({
          ...live.openConversation.value,
          serviceWindow: { status: 'closed', lastCustomerInboundAt: live.openConversation.value.serviceWindow?.lastCustomerInboundAt ?? null, serviceWindowExpiresAt: live.openConversation.value.serviceWindow?.serviceWindowExpiresAt ?? null },
        }, context.now());
      }
      // The composer is deliberately kept: retyping a reply because the network
      // blinked is the worst small thing a messaging tool can do to somebody.
      pushToast(context.state, result.error.message, 'danger');
      context.refresh();
      return false;
    }
    live.composer = '';
    live.quotedReply = null;
    live.slash = null;
    await loadTimeline(context, id);
    await markConversationRead(context, id);
    return true;
  });
}

export async function openWhatsAppTemplates(context: LiveContext): Promise<boolean> {
  const conversation = context.live.openConversation.status === 'ready' ? context.live.openConversation.value : null;
  if (conversation === null || conversation.channel !== 'whatsapp' || context.live.supervisorAgentId !== null) return false;
  context.state.dialog = { kind: 'whatsapp-template', arg: conversation.id };
  context.state.dialogForm = {};
  context.live.conversationTemplates = LOADING;
  context.live.conversationTemplateCursor = null;
  context.refresh();
  const tenantId = currentTenantId(context.live);
  if (tenantId === null) return false;
  const result = await context.live.conversationsApi.whatsappTemplates(tenantId, conversation.id);
  context.live.conversationTemplates = result.ok ? ready(result.data.items, context.now()) : failed(result.error);
  context.live.conversationTemplateCursor = result.ok ? result.data.nextCursor : null;
  if (!result.ok) context.live.error = result.error;
  context.refresh();
  return result.ok;
}

export async function searchWhatsAppTemplates(context: LiveContext): Promise<boolean> {
  const conversationId = context.state.dialog?.kind === 'whatsapp-template' ? context.state.dialog.arg : null;
  const tenantId = currentTenantId(context.live);
  if (conversationId === null || tenantId === null) return false;
  context.live.conversationTemplates = LOADING;
  context.live.conversationTemplateCursor = null;
  context.refresh();
  const result = await context.live.conversationsApi.whatsappTemplates(tenantId, conversationId, {
    search: (context.state.dialogForm['whatsappTemplateSearch'] ?? '').trim(),
    language: context.state.dialogForm['whatsappTemplateLanguage'] ?? '',
    category: context.state.dialogForm['whatsappTemplateCategory'] ?? '',
    status: context.state.dialogForm['whatsappTemplateStatus'] ?? 'approved',
  });
  context.live.conversationTemplates = result.ok ? ready(result.data.items, context.now()) : failed(result.error);
  context.live.conversationTemplateCursor = result.ok ? result.data.nextCursor : null;
  if (!result.ok) context.live.error = result.error;
  context.refresh();
  return result.ok;
}

export async function loadMoreWhatsAppTemplates(context: LiveContext): Promise<boolean> {
  const conversationId = context.state.dialog?.kind === 'whatsapp-template' ? context.state.dialog.arg : null;
  const tenantId = currentTenantId(context.live);
  const cursor = context.live.conversationTemplateCursor;
  if (conversationId === null || tenantId === null || cursor === null || context.live.busy === 'whatsapp-template-more') return false;
  context.live.busy = 'whatsapp-template-more';
  context.refresh();
  const result = await context.live.conversationsApi.whatsappTemplates(tenantId, conversationId, {
    search: (context.state.dialogForm['whatsappTemplateSearch'] ?? '').trim(),
    language: context.state.dialogForm['whatsappTemplateLanguage'] ?? '',
    category: context.state.dialogForm['whatsappTemplateCategory'] ?? '',
    status: context.state.dialogForm['whatsappTemplateStatus'] ?? 'approved',
    cursor,
  });
  context.live.busy = null;
  if (result.ok) {
    const previous = rowsOf(context.live.conversationTemplates);
    context.live.conversationTemplates = ready([...previous, ...result.data.items], context.now());
    context.live.conversationTemplateCursor = result.data.nextCursor;
  } else context.live.error = result.error;
  context.refresh();
  return result.ok;
}

export async function refreshWhatsAppTemplates(context: LiveContext): Promise<boolean> {
  const conversationId = context.state.dialog?.kind === 'whatsapp-template' ? context.state.dialog.arg : null;
  const conversation = context.live.openConversation.status === 'ready' ? context.live.openConversation.value : null;
  const tenantId = currentTenantId(context.live);
  if (conversationId === null || conversation === null || tenantId === null || conversation.id !== conversationId) return false;
  context.live.busy = 'whatsapp-template-refresh';
  context.live.error = null;
  context.refresh();
  const synced = await context.live.channels.syncWhatsAppTemplates(tenantId, conversation.connectionId);
  if (!synced.ok) {
    context.live.busy = null;
    context.live.error = synced.error;
    context.refresh();
    return false;
  }
  context.live.busy = null;
  context.state.dialogForm = { ...context.state.dialogForm, whatsappTemplateId: '' };
  return searchWhatsAppTemplates(context);
}

export async function sendWhatsAppTemplate(context: LiveContext): Promise<boolean> {
  const { live, state } = context;
  const conversationId = state.dialog?.kind === 'whatsapp-template' ? state.dialog.arg : null;
  const tenantId = currentTenantId(live);
  const templateId = state.dialogForm['whatsappTemplateId'] ?? '';
  const template = rowsOf(live.conversationTemplates).find((item) => item.id === templateId);
  if (conversationId === null || tenantId === null || template === undefined || !template.sendSupported || template.status !== 'approved') return false;
  const parameters = Object.fromEntries(template.parameters.map((parameter) => [parameter.key, state.dialogForm[templateParameterKey(parameter.key)] ?? '']));
  if (template.parameters.some((parameter) => parameters[parameter.key]?.trim() === '')) {
    live.error = { status: 422, code: 'template_parameters_invalid', message: t(context, 'أكمل كل متغيرات القالب قبل الإرسال.', 'Fill in every template parameter before sending.'), requestId: null, details: [] };
    context.refresh();
    return false;
  }
  live.busy = 'send-template';
  live.error = null;
  const clientMessageId = state.dialogForm['whatsappTemplateClientMessageId'] ?? context.newKey();
  state.dialogForm = { ...state.dialogForm, whatsappTemplateClientMessageId: clientMessageId };
  context.refresh();
  const result = await live.conversationsApi.replyTemplate(tenantId, conversationId, { templateId, parameters, clientMessageId });
  live.busy = null;
  if (!result.ok) {
    live.error = result.error;
    pushToast(state, result.error.message, 'danger');
    context.refresh();
    return false;
  }
  state.dialog = null;
  state.dialogForm = {};
  await loadTimeline(context, conversationId);
  await markConversationRead(context, conversationId);
  return true;
}

export function templateParameterKey(key: string): string { return `whatsappTemplateParameter_${key.replaceAll(':', '_')}`; }

/* --------------------------------------------------------------- realtime -- */

export interface RealtimeWiring {
  readonly open: EventSourceFactory;
  readonly baseUrl: string;
}

/**
 * Opens the stream for the current company.
 *
 * Every event triggers a re-read rather than a local patch — see this module's
 * note. A reset reloads the whole screen, because after a permission change
 * both what was delivered and what was skipped were chosen under rules that no
 * longer apply.
 */
export function startRealtime(context: LiveContext, wiring: RealtimeWiring, reconnecting = false): void {
  const { live } = context;
  const tenantId = currentTenantId(live);
  if (tenantId === null || live.subscription !== null) {
    return;
  }
  // A new stream starts at the newest event, not at the beginning of history,
  // so whatever happened between the lists being read and the stream opening
  // is read once when it first opens. Later opens are `EventSource` resuming
  // from its own Last-Event-ID, which misses nothing.
  let opened = false;
  live.subscription = subscribe({
    baseUrl: wiring.baseUrl,
    tenantId,
    open: wiring.open,
    now: context.now,
    handlers: {
      onConnect: () => {
        live.realtime = { status: 'live', since: context.now() };
        context.refresh();
        if (opened) return;
        void loadNotifications(context,true);
        opened = true;
        if (context.state.route.screen === 'inbox') void refreshInboxLists(context);
        const openId = live.openConversationId;
        if (openId !== null && live.timeline.status === 'ready') void loadTimeline(context, openId);
      },
      onEvent: (event) => {
        if (event.type === 'notification.changed') {
          void loadNotifications(context, true,event.entity.id);
          return;
        }
        void applyRealtimeEvent(context, event);
      },
      onReset: (reason) => {
        live.realtime = { status: 'stale', reason, retryAt: context.now() };
        void loadInboxScreen(context);
      },
      onDisconnect: (reason, willRetry) => {
        if (!willRetry) {
          // The stream closed itself and will not come back. The screen says
          // so rather than looking quiet.
          live.subscription = null;
          live.realtime = { status: 'stopped', reason };
          context.refresh();
          return;
        }
        // `EventSource` reconnects on its own, using the floor the server sent.
        // What is on screen is a snapshot until it does, and that is what this
        // says.
        live.realtime = { status: 'stale', reason, retryAt: context.now() };
        context.refresh();
      },
    },
  });
  // A replacement for a stream that died keeps saying "reconnecting" until
  // `open` actually fires; claiming live on a request that may fail again
  // would make the pill flicker on every retry.
  live.realtime = reconnecting
    ? { status: 'stale', reason: 'reconnecting', retryAt: context.now() }
    : { status: 'live', since: context.now() };
  context.refresh();
}

/**
 * Replaces a stream that can no longer deliver, and only such a stream.
 *
 * `EventSource` owns reconnection while it is retrying; opening a second one
 * beside it would race. It stops retrying for good after an HTTP error answer
 * (a deploy's 502, say), and then nothing would ever move the screen off
 * "reconnecting". This is the one place a replacement is opened, and it opens
 * it only then — or when `force` says the page was frozen in the back/forward
 * cache, which no readyState reports.
 *
 * A stream stopped on purpose (access revoked, no `EventSource`) stays
 * stopped: coming back would ask the same question and get the same answer.
 * The screen keeps saying "reconnecting" until the new stream actually opens,
 * rather than claiming live the moment a request is sent.
 */
export function resumeRealtime(context: LiveContext, wiring: RealtimeWiring, force = false): boolean {
  const { live } = context;
  if (live.realtime.status === 'stopped' || live.realtime.status === 'idle') return false;
  const subscription = live.subscription;
  if (!force && subscription !== null && !subscription.ended()) return false;
  subscription?.close();
  live.subscription = null;
  startRealtime(context, wiring, true);
  return true;
}

export function stopRealtime(context: LiveContext): void {
  const { live } = context;
  live.subscription?.close();
  live.subscription = null;
  live.realtime = { status: 'idle' };
}

/**
 * Applies one event by re-reading what it touched.
 *
 * The open conversation is refreshed only when the event is about it, so an
 * agent reading one thread is not interrupted by traffic in another.
 */
export async function applyRealtimeEvent(
  context: LiveContext,
  event: RealtimeEvent,
): Promise<void> {
  const { live } = context;
  live.realtime = { status: 'live', since: context.now() };
  const tasks: Promise<unknown>[] = [refreshInboxLists(context)];
  // Assignment changes can remove the selected agent from the event scope. A
  // state/routing event delivered inside the supervisor's readable scope is
  // therefore the narrow safe invalidation set: message-only events leave the
  // current workload unchanged, while any live-work mutation re-reads it.
  if (
    live.supervisorAgentId !== null &&
    (event.type === 'conversation.state' || event.type === 'conversation.assigned' || event.type === 'conversation.routing')
  ) {
    tasks.push(singleFlight(live, 'supervisor-workload', () => refreshSupervisorWorkload(context)));
  }
  if (event.scope.conversationId === live.openConversationId) {
    const id = event.scope.conversationId;
    // Folded per thread: a burst of events about the open thread is one read.
    // A contact event changes the header, not the messages.
    if (event.type !== 'conversation.contact') tasks.push(singleFlight(live, `timeline:${id}`, () => loadTimeline(context, id)));
    if (event.type === 'message.inbound') {
      // The new customer message is the durable evidence that reopens the
      // WhatsApp service window. Refresh the conversation capability projection
      // as well as its timeline so Reply can become available without a reload.
      tasks.push(singleFlight(live, `record:${id}`, () => refreshOpenConversation(context, id)));
    }
    if (event.type === 'conversation.handoff') {
      // The offers moved; the record did not. Re-reading the whole conversation
      // for an offer somebody made would be a request for a banner.
      tasks.push(singleFlight(live, `routing:${id}`, () => loadRouting(context, id)));
    }
    if (
      event.type === 'conversation.state' ||
      event.type === 'conversation.assigned' ||
      event.type === 'conversation.routing' ||
      event.type === 'conversation.contact'
    ) {
      // State and assignment affect lifecycle controls; a resolved contact name
      // changes the visible header. Re-read the authorized detail in both cases.
      tasks.push(singleFlight(live, `record:${id}`, () => refreshOpenConversation(context, id)));
    }
  }
  await Promise.all(tasks);
  if (
    (event.type === 'message.inbound' || event.type === 'message.external' || event.type === 'message.delivery') &&
    event.scope.conversationId === live.openConversationId
  ) await markConversationRead(context, event.scope.conversationId);
}

/**
 * Re-reads what an operator coming back to the Inbox expects to be current —
 * both lists and the open thread — quietly, with what is on screen kept until
 * the answers replace it. Used when the tab returns after a while and when a
 * silent stream is replaced: either way, events may have been missed.
 */
export async function catchUpInbox(context: LiveContext): Promise<void> {
  const { live } = context;
  const id = live.openConversationId;
  await Promise.all([
    refreshInboxLists(context),
    ...(id === null ? [] : [
      singleFlight(live, `timeline:${id}`, () => loadTimeline(context, id)),
      singleFlight(live, `record:${id}`, () => refreshOpenConversation(context, id)),
    ]),
  ]);
  if (id !== null) await markConversationRead(context, id);
}

/** Refresh only the selected workload projection after relevant realtime work. */
export async function refreshSupervisorWorkload(context: LiveContext): Promise<void> {
  const agentId = context.live.supervisorAgentId;
  if (agentId === null) return;
  return forTenant(context, undefined, async (tenantId) => {
    const result = await context.live.conversationsApi.supervisorWorkload(tenantId, agentId);
    if (result.ok) context.live.supervisorWorkload = ready(result.data, context.now());
    else context.live.error = result.error;
    context.refresh();
  });
}
