import type { MetaWhatsAppSpend } from '@convo/contracts';
import type { CrmSettings } from '../api/people.js';
import type { AttachmentDraft } from './chat-attachment.js';
import type { InboxLine } from '../api/conversations.js';
import type { TemplateLibrary, ChannelCatalogueEntry, ChannelConnection, ChannelTestRecipient, ChannelsApi, CreatedMetaApp, MetaAppSummary, QuickWhatsAppOptions, QuickWhatsAppLookup } from '../api/channels.js';
import type { ApiError, ApiResult } from '../api/client.js';
import type {
  Collaborator,
  Conversation,
  ConversationsApi,
  DirectoryAgent,
  Episode,
  Handoff,
  Note,
  QueueCard,
  TimelineMessage,
  WhatsAppTemplateCatalogueItem,
  SupervisorAgent,
  SupervisorWorkload,
} from '../api/conversations.js';
import { INBOX_QUERY_DEFAULT, type InboxQuery } from '@convo/domain';
import type { Contact, ContactCampaignHistory, ContactsApi, ContactSummary } from '../api/contacts.js';
import type { CustomField, Label, MetadataApi, QuickReply } from '../api/metadata.js';
import type { SlashToken } from './quick-replies.js';
import type { AssignmentReportRow, AudiencePreview, Campaign, CampaignLead, CampaignRecipient, CampaignReport, CampaignReportExport, CampaignsApi, OperationalReport, ResponseReport, ResolutionReport, TeamReportRow } from '../api/campaigns.js';
import { disconnectedCampaignsApi } from '../api/campaigns.js';
import {
  DEFAULT_AUTOMATION_LIST_QUERY,
  DEFAULT_AUTOMATION_RUNS_QUERY,
  type Automation,
  type AutomationListQuery,
  type AutomationRun,
  type AutomationRunsQuery,
  type AutomationTemplate,
  type AutomationsApi,
  type WhatsAppTemplate,
} from '../api/automations.js';
import { disconnectedAutomationsApi } from '../api/automations.js';
import { disconnectedMetadataApi } from '../api/people.js';
import { disconnectedSavedViewsApi } from '../api/people.js';
import type { SavedAudience, SavedView, SavedViewsApi } from '../api/saved-views.js';
import type { RealtimeSubscription } from './realtime.js';
import type { Notification, NotificationsApi } from '../api/notifications.js';
import type {
  MemberInbox,
  Invitation,
  MembershipSummary,
  OwnershipTransfer,
  PeopleApi,
  Permission,
  Person,
  Role,
  SessionSummary,
  Team,
} from '../api/people.js';

/**
 * Server-backed state for the People, Channels and Inbox screens.
 *
 * Everything here describes what the *server* said, and when. Nothing in this
 * file reads the demo dataset, and nothing in it is invented locally — an
 * inbox that filled a gap with a plausible value would be showing an operator
 * something no server ever said.
 *
 * A resource is deliberately a four-state value rather than `data | null`. The
 * screens have to tell "not asked yet" from "asked and empty" from "asked and
 * refused", because those are three different things to put in front of an
 * operator, and a nullable field collapses them into one.
 */
export type Resource<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly value: T; readonly loadedAt: number }
  | { readonly status: 'error'; readonly error: ApiError };

export const IDLE: Resource<never> = { status: 'idle' };
export const LOADING: Resource<never> = { status: 'loading' };

export function ready<T>(value: T, loadedAt: number): Resource<T> {
  return { status: 'ready', value, loadedAt };
}

export function failed<T>(error: ApiError): Resource<T> {
  return { status: 'error', error };
}

/** Folds a result into a resource, so no caller writes the same branch twice. */
/**
 * The state a list takes while it is read again.
 *
 * A list already on screen stays there while a change is confirmed, so a click
 * does not blank the page into placeholders; one that never loaded shows them.
 */
export function reloading<T>(resource: Resource<T>, keep: boolean): Resource<T> {
  return keep && resource.status === 'ready' ? resource : LOADING;
}

/** A list read again: kept on screen during a refresh somebody asked for, a placeholder otherwise. */
export function refetching<T>(live: LiveState, resource: Resource<T>): Resource<T> {
  return reloading(resource, live.refreshing !== null);
}

export function fromResult<T>(result: ApiResult<T>, now: number): Resource<T> {
  return result.ok ? ready(result.data, now) : failed(result.error);
}

const readTickets = new WeakMap<object, Map<string, number>>();

/**
 * Starts a read whose answer only the newest read may write.
 *
 * The returned check says whether this read is still the newest of its name.
 * Reads of one list overlap — a keystroke's search, the next keystroke's, a
 * realtime refresh — and the last answer to *arrive* used to win, even when it
 * answered an older question.
 */
export function claimRead(owner: object, name: string): () => boolean {
  let named = readTickets.get(owner);
  if (named === undefined) {
    named = new Map();
    readTickets.set(owner, named);
  }
  const ticket = (named.get(name) ?? 0) + 1;
  named.set(name, ticket);
  const table = named;
  return () => table.get(name) === ticket;
}

interface Flight {
  again: boolean;
  done: Promise<void>;
}

const flights = new WeakMap<object, Map<string, Flight>>();

/**
 * Runs `work` once at a time per owner and name, folding overlapping calls.
 *
 * A call made while the work is running does not start a second copy beside
 * it; it asks for one more run after the current one, however many calls
 * asked. Every caller's promise settles once a run that started after its call
 * has finished — so a caller that has just changed something still sees the
 * change, and twenty realtime events in a burst cost two reads, not twenty.
 */
export function singleFlight(owner: object, name: string, work: () => Promise<void>): Promise<void> {
  let named = flights.get(owner);
  if (named === undefined) {
    named = new Map();
    flights.set(owner, named);
  }
  const running = named.get(name);
  if (running !== undefined) {
    running.again = true;
    return running.done;
  }
  const flight: Flight = { again: false, done: Promise.resolve() };
  const table = named;
  table.set(name, flight);
  flight.done = (async () => {
    try {
      do {
        flight.again = false;
        await work();
      } while (flight.again);
    } finally {
      table.delete(name);
    }
  })();
  return flight.done;
}

/**
 * Puts the record a command answered with on screen as the open conversation.
 *
 * A command's answer is the record after the change, and not every command
 * answers with the reply window: assigning or resolving does not move it. A
 * missing window is therefore carried over from the same conversation already
 * on screen rather than read as "unknown" — which closed a WhatsApp composer
 * until the page was reloaded.
 */
export function adoptConversation(live: LiveState, record: Conversation, now: number): void {
  const previous = live.openConversation;
  const window = record.serviceWindow ??
    (previous.status === 'ready' && previous.value.id === record.id ? previous.value.serviceWindow : undefined);
  live.openConversation = ready(window === undefined ? record : { ...record, serviceWindow: window }, now);
}

export type SessionState =
  | { readonly status: 'unknown' }
  | {
      readonly status: 'signed_out';
      readonly error: ApiError | null;
      /** True when a session that was open stopped being accepted by the server. */
      readonly expired?: boolean;
      /** The session probe itself failed, so nobody knows yet whether there is one. */
      readonly probeError?: ApiError;
    }
  | {
      readonly status: 'signed_in';
      readonly email: string;
      readonly memberships: readonly MembershipSummary[];
      readonly tenantId: string | null;
    };

/**
 * The one place a mutation's progress is recorded.
 *
 * `busy` names the operation in flight so exactly the control that started it
 * can show a pending state and refuse a second click, rather than the whole
 * screen greying out. `error` is the server's answer to the last attempt, kept
 * beside the form that caused it.
 */
/** The broadcast ledger's outcome filter. Seen and replied are separate facts. */
export type RecipientFilter = 'all' | 'replied' | 'seen_no_reply' | 'not_replied' | 'failed';
export const RECIPIENT_FILTERS: readonly RecipientFilter[] = ['all', 'replied', 'seen_no_reply', 'not_replied', 'failed'];

export type CampaignView = 'all' | 'drafts' | 'scheduled' | 'sending' | 'completed' | 'audiences';

export interface LiveState {
  readonly api: PeopleApi;
  readonly channels: ChannelsApi;
  readonly conversationsApi: ConversationsApi;
  readonly contactsApi: ContactsApi;
  readonly metadataApi: MetadataApi;
  readonly campaignsApi: CampaignsApi;
  readonly automationsApi: AutomationsApi;
  readonly savedViewsApi: SavedViewsApi;
  readonly notificationsApi: NotificationsApi | null;
  notifications: Resource<readonly Notification[]>;
  notificationNextCursor: string | null;
  notificationUnreadCount: Resource<number>;
  pushStatus: 'idle' | 'checking' | 'enabling' | 'enabled' | 'browser' | 'denied' | 'unavailable' | 'error';
  pushPublicKey: string | null;
  session: SessionState;
  memberInboxes: Resource<readonly MemberInbox[]>;
  people: Resource<readonly Person[]>;
  roles: Resource<readonly Role[]>;
  teams: Resource<readonly Team[]>;
  invitations: Resource<readonly Invitation[]>;
  permissions: Resource<readonly Permission[]>;
  transfers: Resource<readonly OwnershipTransfer[]>;
  connections: Resource<readonly ChannelConnection[]>;
  metaApps: Resource<readonly MetaAppSummary[]>;
  createdMetaApp: CreatedMetaApp | null;
  catalogue: Resource<readonly ChannelCatalogueEntry[]>;
  templateLibrary: Resource<TemplateLibrary>;
  testRecipients: Resource<readonly ChannelTestRecipient[]>;
  /**
   * The Unassigned queue, as **cards**.
   *
   * A separate field from `conversations` because it is a separate shape: a
   * card carries a masked label and no message text, and the two must never be
   * able to substitute for one another in a view.
   */
  unassigned: Resource<readonly QueueCard[]>;
  /** Conversations this caller may read. Records, not cards. */
  conversations: Resource<readonly Conversation[]>;
  /** Read-only staff list offered by the guarded Supervisor lens. */
  supervisorAgents: Resource<readonly SupervisorAgent[]>;
  supervisorAgentId: string | null;
  /** Server-calculated active workload for the guarded Supervisor lens. */
  supervisorWorkload: Resource<SupervisorWorkload>;
  openConversationId: string | null;
  openConversation: Resource<Conversation>;
  timeline: Resource<readonly TimelineMessage[]>;
  /** The position to page further back from, or `null` at the beginning. */
  timelineCursor: string | null;
  /** What the operator has typed but not sent. Never sent on their behalf. */
  composer: string;
  quotedReply: { readonly conversationId: string; readonly messageId: string; readonly text: string | null } | null;
  /** The workspace's saved replies, for the composer's picker and "/" shortcuts. */
  quickReplies: Resource<readonly QuickReply[]>;
  /** The "/shortcut" being typed in the reply box, while it is being typed. */
  slash: SlashToken | null;
  /** Which "/" suggestion Enter would use. */
  slashActive: number;
  attachmentDraft: AttachmentDraft | null;
  inboxLines: Resource<readonly InboxLine[]>;
  /**
   * The private notes on the open conversation, and what is being written.
   *
   * A separate draft from `composer` on purpose: a note and a reply go to
   * different places, and one field for both is how an internal remark ends up
   * sent to a customer.
   */
  notes: Resource<readonly Note[]>;
  noteDraft: string;
  /**
   * The note being corrected, and the text of the correction.
   *
   * Separate from `noteDraft` so opening an edit does not consume what somebody
   * had started writing as a new note, and so cancelling an edit gives that
   * draft back untouched.
   */
  editingNoteId: string | null;
  noteEdit: string;
  /** The reporting episodes of the open conversation. */
  episodes: Resource<readonly Episode[]>;
  /** Which lifecycle control is expanded, if any. Never two at once. */
  lifecyclePanel: 'wait' | 'snooze' | 'resolve' | null;
  /**
   * Work routing on the open conversation.
   *
   * The directory is loaded only when somebody opens the picker: it is a list
   * of colleagues computed per conversation, and fetching it for every thread
   * an agent glances at would be a request per glance. It is also deliberately
   * a *suggestion* — the server re-checks the target inside the write, so a
   * stale entry costs a typed refusal rather than a wrong assignment.
   */
  assignees: Resource<readonly DirectoryAgent[]>;
  handoffs: Resource<readonly Handoff[]>;
  collaborators: Resource<readonly Collaborator[]>;
  /** Which routing control is expanded. Never two at once, for the same reason. */
  routingPanel: 'assign' | 'handoff' | 'priority' | 'collaborators' | null;
  /** What the operator picked in the assignee or collaborator list, before they pressed anything. */
  routingChoice: string;
  handoffNote: string;
  /**
   * True when a conversation this person **was** reading became unreadable.
   *
   * Different from any other denial, and worth its own flag: a first read that
   * is refused means the conversation was never theirs, while a re-read that is
   * refused means it moved — a handoff was accepted, or a supervisor reassigned
   * it out from under them. Telling somebody "this moved" about a thread they
   * never had would be a lie about what just happened.
   */
  lostAccess: boolean;
  realtime: RealtimeState;
  subscription: RealtimeSubscription | null;
  /** The contact behind the open conversation, for the customer panel. */
  openContact: Resource<Contact>;
  /** The Contacts screen's list, and the search behind it. */
  contacts: Resource<readonly ContactSummary[]>;
  contactQuery: string;
  selectedContactId: string | null;
  selectedContact: Resource<Contact>;
  selectedContactCampaignHistory: Resource<readonly ContactCampaignHistory[]>;
  labels: Resource<readonly Label[]>;
  /** The complete catalogue for workspace management, including retired labels. */
  workspaceLabels: Resource<readonly Label[]>;
  customFields: Resource<readonly CustomField[]>;
  /** This user's active sessions, for the Settings screen. */
  sessions: Resource<readonly SessionSummary[]>;
  crmSettings: Resource<CrmSettings>;
  campaigns: Resource<readonly Campaign[]>;
  campaignRecipients: Resource<readonly CampaignRecipient[]>;
  /** Which recipients the ledger shows: everyone, or only one outcome. */
  campaignRecipientFilter: RecipientFilter;
  campaignLeads: Resource<readonly CampaignLead[]>;
  campaignReport: Resource<CampaignReport>;
  metaWhatsAppSpend: Resource<MetaWhatsAppSpend>;
  operationalReport: Resource<OperationalReport>;
  assignmentReport: Resource<readonly AssignmentReportRow[]>;
  responseReport: Resource<ResponseReport>;
  resolutionReport: Resource<ResolutionReport>;
  teamReport: Resource<readonly TeamReportRow[]>;
  assignmentNextCursor: string | null;
  assignmentLoadingMore: boolean;
  assignmentRequestGeneration: number;
  /** Monotonic guard so a slower response for an old filter cannot replace newer data. */
  analyticsRequestGeneration: number;
  operationalAgentOptions: { readonly tenantId: string; readonly agents: OperationalReport['agents'] } | null;
  /** The campaigns the Analytics campaign filter can offer. */
  reportCampaigns: readonly { readonly id: string; readonly name: string }[];
  campaignReportExport: Resource<CampaignReportExport>;
  automationTemplates: Resource<readonly AutomationTemplate[]>;
  automations: Resource<readonly Automation[]>;
  /** The server-side definition query currently shown in My Automations. */
  automationQuery: Omit<AutomationListQuery, 'cursor'>;
  automationNextCursor: string | null;
  automationRuns: Resource<readonly AutomationRun[]>;
  /** The server-side query currently shown in Runs & Logs. */
  automationRunsQuery: Omit<AutomationRunsQuery, 'cursor'>;
  automationRunsNextCursor: string | null;
  whatsappTemplates: Resource<readonly WhatsAppTemplate[]>;
  inboxNumberLookup: { readonly key: string; readonly result: Resource<QuickWhatsAppLookup> } | null;
  quickWhatsAppOptions: Resource<QuickWhatsAppOptions>;
  quickWhatsAppLookup: { readonly key: string; readonly result: Resource<QuickWhatsAppLookup> } | null;
  conversationTemplates: Resource<readonly WhatsAppTemplateCatalogueItem[]>;
  conversationTemplateCursor: string | null;
  selectedCampaignId: string | null;
  /** Which campaigns the list shows: a lifecycle bucket, or the saved audiences. */
  campaignView: CampaignView;
  /** Single authoritative readable-Inbox query, shared by load and realtime. */
  inboxQuery: InboxQuery;
  /** Text currently being typed before the debounced server search commits it. */
  inboxSearchDraft: string;
  /** Opaque continuation returned for the current readable Inbox query. */
  inboxNextCursor: string | null;
  /**
   * The lists are being read again for a new search or on coming back to the
   * Inbox. The rows already on screen stay, and the search box says it is
   * working, instead of the list blinking into placeholders on every keystroke.
   */
  inboxPending: boolean;
  /** Views loaded from the guarded API; never browser-local query presets. */
  savedViews: Resource<readonly SavedView[]>;
  selectedSavedViewId: string | null;
  /** Archived conversations ticked for bringing back or deleting. */
  archivedSelection: readonly string[];
  /** Reusable campaign audiences. */
  audiences: Resource<readonly SavedAudience[]>;
  /**
   * The last audience count, and the channel and filter it counted. The editor
   * compares the key with what is on screen, so a count is never shown for a
   * filter it did not describe.
   */
  audiencePreview: { readonly key: string; readonly result: Resource<AudiencePreview> } | null;
  contactFilters: { labelId: string; fieldId: string; fieldValue: string };
  busy: string | null;
  /**
   * The Refresh somebody pressed, by its action, while it is in flight. The
   * screen keeps showing what it has while the lists are read again, and only
   * that Refresh control shows progress.
   */
  refreshing: string | null;
  error: ApiError | null;
  /** Incremented on every settled mutation, so a view can key off freshness. */
  revision: number;
}

/**
 * What the live connection is doing, in the operator's terms.
 *
 * `stale` is the one that matters: the stream is not delivering, so what is on
 * screen is a snapshot from a moment ago. Saying so is the difference between a
 * quiet inbox and a broken one, and an operator cannot tell those apart by
 * looking.
 */
export type RealtimeState =
  | { readonly status: 'idle' }
  | { readonly status: 'live'; readonly since: number }
  | { readonly status: 'stale'; readonly reason: string; readonly retryAt: number }
  | { readonly status: 'stopped'; readonly reason: string };

export function createLiveState(
  api: PeopleApi,
  channels: ChannelsApi,
  conversations: ConversationsApi,
  contacts: ContactsApi,
  metadata: MetadataApi = disconnectedMetadataApi(),
  campaignsApi: CampaignsApi = disconnectedCampaignsApi(),
  automationsApi: AutomationsApi = disconnectedAutomationsApi(),
  savedViewsApi: SavedViewsApi = disconnectedSavedViewsApi(),
  notificationsApi: NotificationsApi | null = null,
): LiveState {
  return {
    api,
    notificationsApi,
    notifications: IDLE,
    notificationNextCursor: null,
    notificationUnreadCount: IDLE,
    pushStatus: 'idle',
    pushPublicKey: null,
    channels,
    conversations: IDLE,
    supervisorAgents: IDLE,
    supervisorAgentId: null,
    supervisorWorkload: IDLE,
    session: { status: 'unknown' },
    memberInboxes: IDLE,
    people: IDLE,
    roles: IDLE,
    teams: IDLE,
    invitations: IDLE,
    permissions: IDLE,
    transfers: IDLE,
    connections: IDLE,
    metaApps: IDLE,
    createdMetaApp: null,
    catalogue: IDLE,
    templateLibrary: IDLE,
    testRecipients: IDLE,
    unassigned: IDLE,
    openConversationId: null,
    openConversation: IDLE,
    timeline: IDLE,
    timelineCursor: null,
    composer: '',
    quotedReply: null,
    quickReplies: IDLE,
    slash: null,
    slashActive: 0,
    attachmentDraft: null,
    inboxLines: IDLE,
    notes: IDLE,
    noteDraft: '',
    editingNoteId: null,
    noteEdit: '',
    episodes: IDLE,
    lifecyclePanel: null,
    assignees: IDLE,
    handoffs: IDLE,
    collaborators: IDLE,
    routingPanel: null,
    routingChoice: '',
    handoffNote: '',
    lostAccess: false,
    realtime: { status: 'idle' },
    subscription: null,
    openContact: IDLE,
    contacts: IDLE,
    contactQuery: '',
    selectedContactId: null,
    selectedContact: IDLE,
    selectedContactCampaignHistory: IDLE,
    labels: IDLE,
    workspaceLabels: IDLE,
    customFields: IDLE,
    sessions: IDLE,
    crmSettings: IDLE,
    campaigns: IDLE,
    campaignRecipients: IDLE,
    campaignRecipientFilter: 'all',
    campaignLeads: IDLE,
    campaignReport: IDLE,
    metaWhatsAppSpend: IDLE,
    operationalReport: IDLE,
    assignmentReport: IDLE,
    responseReport: IDLE,
    resolutionReport: IDLE,
    teamReport: IDLE,
    assignmentNextCursor: null,
    assignmentLoadingMore: false,
    assignmentRequestGeneration: 0,
    analyticsRequestGeneration: 0,
    operationalAgentOptions: null,
    reportCampaigns: [],
    campaignReportExport: IDLE,
    automationTemplates: IDLE,
    automations: IDLE,
    automationQuery: DEFAULT_AUTOMATION_LIST_QUERY,
    automationNextCursor: null,
    automationRuns: IDLE,
    automationRunsQuery: DEFAULT_AUTOMATION_RUNS_QUERY,
    automationRunsNextCursor: null,
    whatsappTemplates: IDLE,
    inboxNumberLookup: null,
    quickWhatsAppOptions: IDLE,
    quickWhatsAppLookup: null,
    conversationTemplates: IDLE,
    conversationTemplateCursor: null,
    selectedCampaignId: null,
    campaignView: 'all',
    inboxQuery: INBOX_QUERY_DEFAULT,
    inboxSearchDraft: '',
    inboxNextCursor: null,
    inboxPending: false,
    savedViews: IDLE,
    selectedSavedViewId: null,
    archivedSelection: [],
    audiences: IDLE,
    audiencePreview: null,
    contactFilters: { labelId: '', fieldId: '', fieldValue: '' },
    conversationsApi: conversations,
    contactsApi: contacts,
    metadataApi: metadata,
    campaignsApi,
    automationsApi,
    savedViewsApi,
    busy: null,
    refreshing: null,
    error: null,
    revision: 0,
  };
}

/**
 * A fresh state over the same transport.
 *
 * Used when a session ends. A new object rather than a reset of the old one:
 * a request still in flight holds the old object, so whatever it brings back
 * lands somewhere nothing renders instead of in the next person's workspace.
 */
export function renewLiveState(previous: LiveState): LiveState {
  return createLiveState(
    previous.api,
    previous.channels,
    previous.conversationsApi,
    previous.contactsApi,
    previous.metadataApi,
    previous.campaignsApi,
    previous.automationsApi,
    previous.savedViewsApi,
    previous.notificationsApi,
  );
}

/** The tenant the screens are working in, or `null` when not signed in. */
export function currentTenantId(live: LiveState): string | null {
  return live.session.status === 'signed_in' ? live.session.tenantId : null;
}

/**
 * Runs `work` for the company being viewed, or does nothing.
 *
 * One guard for every action in every module rather than one per module. Each
 * of them needs a company and none of them can invent one; a session with no
 * active membership renders screens with no controls, so this is the single
 * place that says "there is nothing here to act on" — and the single place a
 * test has to reach to prove it.
 */
export async function forTenant<T>(
  context: { readonly live: LiveState },
  fallback: T,
  work: (tenantId: string) => Promise<T>,
): Promise<T> {
  const tenantId = currentTenantId(context.live);
  return tenantId === null ? fallback : work(tenantId);
}

/**
 * True when the failure means "not for you" rather than "went wrong". A 404 is
 * included: the API conceals a non-membership as "not found", so from the
 * browser's side access to it has gone either way.
 */
export function isDenial(error: ApiError): boolean {
  return error.status === 403 || error.status === 404;
}

/** The session of an open workspace. Only screens drawn inside the shell ask, and the shell requires one. */
export function openSession(live: LiveState): Extract<SessionState, { readonly status: 'signed_in' }> {
  return live.session as Extract<SessionState, { readonly status: 'signed_in' }>;
}

/**
 * The rows a resource holds, or none.
 *
 * Every list view needs the same thing — the rows if they are here, an empty
 * list otherwise — and writing that as a ternary at each call site is how one
 * of them ends up reading `resource.value` while it is still loading.
 */
export function rowsOf<T>(resource: Resource<readonly T[]>): readonly T[] {
  return resource.status === 'ready' ? resource.value : [];
}
