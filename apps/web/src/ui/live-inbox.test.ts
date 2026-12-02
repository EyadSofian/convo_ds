/** @vitest-environment happy-dom */
import { describe, expect, it } from 'vitest';
import { ready } from '../live/store.js';
import { createState } from '../state.js';
import { renderInbox } from './live-inbox.js';
import { routingSection } from './routing-panel.js';

const NOW = new Date('2026-09-20T10:00:00.000Z');

function state() {
  const app = createState(NOW);
  app.lang = 'en';
  app.route = { screen: 'inbox', conversationId: null, params: {} };
  app.live.session = { status: 'signed_in', email: 'owner@example.test', memberships: [], tenantId: 'tenant-1' };
  app.live.labels = ready([], NOW.getTime());
  app.live.savedViews = ready([], NOW.getTime());
  app.live.people = ready([], NOW.getTime());
  app.live.teams = ready([], NOW.getTime());
  app.live.connections = ready([], NOW.getTime());
  app.live.campaigns = ready([], NOW.getTime());
  app.live.customFields = ready([], NOW.getTime());
  return app;
}

describe('Inbox list controls', () => {
  it('shows the server assignee, message author and readers while respecting read-only capabilities',()=>{
    const app=state();app.inboxQueue='all';const conversation={id:'thread',connectionId:'line',peerIdentity:'201001234567',contactId:null,teamId:null,assigneeMembershipId:'member',assigneeName:'Ahmed',channel:'whatsapp',inboxLabel:'School',status:'open',priority:'normal',version:1,lastActivityAt:NOW.toISOString(),capabilities:{reply:false,note:false,close:false,assign:false,handoff:false}};
    app.live.conversations=ready([conversation]as never,1);app.live.openConversationId='thread';app.live.openConversation=ready(conversation as never,1);
    app.live.timeline=ready([{id:'message',direction:'out',at:NOW.toISOString(),content_type:'text',text:'Hello',attachments:[],author_name:'Ahmed',author_membership_id:'member',seen_by:[{membershipId:'reader',name:'Sara',seenAt:NOW.toISOString()}],command_state:null,delivery_state:'read',delivery_anomaly:null,provider_message_id:'test'}]as never,1);
    const root=renderInbox(app);expect(root.querySelector('.convrow__assignee')?.textContent).toContain('Ahmed');expect(root.querySelector('.msg__author')?.textContent).toBe('Sent by Ahmed');expect(root.querySelector('.msg__team-seen')?.textContent).toBe('Seen by Sara');expect(root.querySelector('.composer--readonly')).not.toBeNull();expect(root.querySelector('[data-act="live-routing-assign"]')).toBeNull();
    app.lang='ar';expect(renderInbox(app).querySelector('.msg__team-seen')?.textContent).toBe('شاهدها Sara');
  });

  it('shows the quote action, draft preview and persisted quote in a WhatsApp thread', () => {
    const app = state();
    const conversation = {
      id: 'thread', channel: 'whatsapp', peerIdentity: '201001234567', inboxLabel: 'School',
      assigneeMembershipId: 'member', status: 'open', priority: 'normal',
      serviceWindow: { status: 'open', lastCustomerInboundAt: NOW.toISOString(), serviceWindowExpiresAt: '2026-09-21T10:00:00Z' },
    };
    const original = { id: 'original', direction: 'in', at: NOW.toISOString(), text: 'What time?', provider_message_id: 'wamid.original', attachments: [] };
    app.live.openConversationId = 'thread';
    app.live.openConversation = ready(conversation as never, 1);
    app.live.timeline = ready([original, { ...original, id: 'sent', direction: 'out', text: 'At 6', quoted_reply: { text: original.text } }] as never, 1);
    app.live.quotedReply = { conversationId: 'thread', messageId: 'original', text: original.text };
    const root = renderInbox(app);
    expect(root.querySelectorAll('[data-act="live-quote-reply"]')).toHaveLength(1);
    expect(root.querySelector('.composer__quote')?.textContent).toContain(original.text);
    expect(root.querySelector('[data-message="sent"] blockquote')?.textContent).toContain(original.text);
    app.live.quotedReply = { conversationId: 'thread', messageId: 'original', text: null };
    expect(renderInbox(app).querySelector('.composer__quote')?.textContent).toContain('Customer message');
    app.live.openConversation = ready({ ...conversation, serviceWindow: { status: 'closed' } } as never, 1);
    expect(renderInbox(app).querySelector('[data-act="live-quote-reply"]')).toBeNull();
  });

  it('lets a scoped reader open unassigned work without offering claim or note editing', () => {
    const app = state();
    app.live.unassigned = ready([{
      id: 'thread', inboxLabel: 'School', channel: 'whatsapp', maskedLabel: '•••123',
      contactDisplayName: 'Mona', priority: 'normal', status: 'open', waitingSinceAt: null,
      claimable: false, readable: true, version: 1,
    }], 1);
    expect(renderInbox(app).querySelector('[data-act="live-inbox-open"]')).not.toBeNull();
    expect(renderInbox(app).querySelector('[data-act="live-inbox-claim"]')).toBeNull();
    const conversation = {
      id: 'thread', channel: 'whatsapp', peerIdentity: '201001234567', inboxLabel: 'School',
      assigneeMembershipId: 'other', status: 'open', priority: 'normal',
      capabilities: { reply: false, note: false, assign: false, handoff: false, close: false },
    };
    app.live.openConversationId = 'thread';
    app.live.openConversation = ready(conversation as never, 1);
    app.live.notes = ready([{ id: 'note', conversationId: 'thread', authorMembershipId: 'other', body: 'Internal note', createdAt: NOW.toISOString(), editedAt: null, deletedAt: null }], 1);
    expect(renderInbox(app).textContent).toContain('Internal note');
    expect(renderInbox(app).querySelector('[data-act="live-note-edit"]')).toBeNull();
    expect(renderInbox(app).querySelector('[data-act="live-note-delete"]')).toBeNull();
    expect(routingSection(app, app.live, conversation as never, { mayAssign: true, mayAsk: true })).toBeNull();
    for (const mode of ['note', 'reply'] as const) {
      app.composerTab = mode;
      app.live.openConversation = ready({ ...conversation, capabilities: { ...conversation.capabilities, note: mode !== 'note', reply: mode !== 'reply' } } as never, 1);
      expect(renderInbox(app).querySelector('.composer__blocked')?.textContent).toContain('Your role allows reading');
    }
  });

  it('offers only supported filters on Unassigned and requires an explicit value', () => {
    const app = state();
    app.openMenu = 'inbox-filters';
    const initial = renderInbox(app);
    const keys = initial.querySelector('[data-form="inboxFilterKey"]') as HTMLSelectElement;
    expect([...keys.options].map((option) => option.value)).toEqual(['', 'channel', 'label_id', 'priority']);
    expect((initial.querySelector('[data-act="live-inbox-filter-apply"]') as HTMLButtonElement).disabled).toBe(true);
    app.dialogForm = { inboxFilterKey: 'priority' };
    expect((renderInbox(app).querySelector('[data-act="live-inbox-filter-apply"]') as HTMLButtonElement).disabled).toBe(true);
    app.dialogForm = { inboxFilterKey: 'priority', inboxFilterValue: 'high' };
    expect((renderInbox(app).querySelector('[data-act="live-inbox-filter-apply"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the All empty state and a Mine count only while the Mine query is loaded', () => {
    const app = state();
    app.inboxQueue = 'all';
    app.live.inboxQuery = { ...app.live.inboxQuery, queue: 'all' };
    app.live.conversations = ready([], 1);
    expect(renderInbox(app).textContent).toContain('No conversations in this view');
    app.inboxQueue = 'mine';
    app.live.inboxQuery = { ...app.live.inboxQuery, queue: 'mine' };
    expect(renderInbox(app).textContent).toContain('Nothing assigned to you');
    expect(renderInbox(app).textContent).toContain('Mine');
  });

  it('shows a trusted customer name or channel-specific fallback on unassigned cards', () => {
    const app = state();
    const card = { id: 'conversation-1', inboxLabel: 'Digital School', channel: 'messenger', maskedLabel: '••••347',
      contactDisplayName: null, priority: 'normal', status: 'open', waitingSinceAt: null, claimable: true, version: 1 };
    app.live.unassigned = ready([card, { ...card, id: 'conversation-2', channel: 'instagram' },
      { ...card, id: 'conversation-3', channel: 'whatsapp' }, { ...card, id: 'conversation-4', contactDisplayName: 'Mona' }] as never, 1);
    const root = renderInbox(app);
    const names = [...root.querySelectorAll('.convrow--card .convrow__name')].map((row) => row.textContent);
    expect(names).toEqual(['Messenger customer', 'Instagram customer', '••••347', 'Mona']);
  });

  it('never presents an opaque Meta sender ID as a customer name in All or a thread', () => {
    const app = state();
    const peerIdentity = '28575734085430204';
    const conversation = {
      id: 'conversation-1', contactId: 'contact-1', connectionId: 'connection-1', peerIdentity,
      contactDisplayName: peerIdentity, inboxLabel: 'Digital School', channel: 'messenger',
      teamId: null, assigneeMembershipId: null, status: 'open', priority: 'normal',
      version: 1, labels: [], customFields: [], lastActivityAt: NOW.toISOString(), unread: true,
    };
    app.inboxQueue = 'all';
    app.live.inboxQuery = { ...app.live.inboxQuery, queue: 'all' };
    app.live.conversations = ready([conversation] as never, 1);
    app.live.openConversationId = 'conversation-1';
    app.live.openConversation = ready(conversation as never, 1);
    app.live.timeline = ready([], 1);
    const root = renderInbox(app);
    expect(root.querySelector('.convrow--record .convrow__name')?.textContent).toBe('Messenger customer');
    expect(root.querySelector('.thread__name')?.textContent).toBe('Messenger customer');
    expect(root.textContent).not.toContain(peerIdentity);

    app.live.conversations = ready([{ ...conversation, contactDisplayName: 'Eyad Sofian' }] as never, 2);
    app.live.openConversation = ready({ ...conversation, contactDisplayName: 'Eyad Sofian' } as never, 2);
    const named = renderInbox(app);
    expect(named.querySelector('.convrow--record .convrow__name')?.textContent).toBe('Eyad Sofian');
    expect(named.querySelector('.thread__name')?.textContent).toBe('Eyad Sofian');
  });
  it('shows the latest text under readable Inbox rows without adding it to Unassigned cards', () => {
    const app = state();
    const conversation = {
      id: 'conversation-1', contactId: 'contact-1', connectionId: 'connection-1', peerIdentity: '123456789',
      contactDisplayName: 'Eyad Sofian', inboxLabel: 'Digital School', channel: 'messenger',
      teamId: null, assigneeMembershipId: 'member-1', status: 'open', priority: 'normal',
      version: 1, labels: [], customFields: [], lastActivityAt: NOW.toISOString(), unread: false,
      lastMessagePreview: 'Hello from Messenger',
    };
    app.inboxQueue = 'all';
    app.live.inboxQuery = { ...app.live.inboxQuery, queue: 'all' };
    app.live.conversations = ready([conversation] as never, 1);
    expect(renderInbox(app).querySelector('.convrow--record .convrow__preview')?.textContent).toBe('Hello from Messenger');
    app.inboxQueue = 'unassigned';
    app.live.unassigned = ready([{ id: 'conversation-2', inboxLabel: 'Digital School', channel: 'messenger',
      maskedLabel: '••••789', contactDisplayName: 'Eyad Sofian', priority: 'normal', status: 'open',
      waitingSinceAt: null, claimable: true, version: 1 }] as never, 1);
    expect(renderInbox(app).querySelector('.convrow--card .convrow__name')?.textContent).toBe('Eyad Sofian');
    expect(renderInbox(app).querySelector('.convrow--card .convrow__preview')).toBeNull();
    // An open card carries no status; unassigned pending or snoozed work says so.
    expect(renderInbox(app).querySelector('.convrow--card .convrow__meta')?.textContent).not.toContain('Snoozed');
    app.live.unassigned = ready([{ id: 'conversation-3', inboxLabel: 'Digital School', channel: 'messenger',
      maskedLabel: '••••790', contactDisplayName: 'Mona', priority: 'normal', status: 'snoozed',
      waitingSinceAt: null, claimable: true, version: 2 }] as never, 1);
    const snoozed = renderInbox(app).querySelector('.convrow--card') as HTMLElement;
    expect(snoozed.querySelector('.convrow__meta')?.textContent).toContain('Snoozed');
    expect(snoozed.querySelector('.convrow__claim')?.hasAttribute('disabled')).toBe(false);
  });
  it('makes archived conversations discoverable without including them in the live queue by default', () => {
    const app = state();
    const archive = renderInbox(app).querySelector('[data-act="live-inbox-archived-toggle"]') as HTMLButtonElement;
    expect(archive).not.toBeNull();
    expect(archive.textContent).toContain('Archived');
    expect(archive.getAttribute('aria-pressed')).toBe('false');
    app.live.inboxQuery = { ...app.live.inboxQuery, filters: [{ key: 'status', operator: 'eq', value: 'archived' }] };
    expect(renderInbox(app).querySelector('[data-act="live-inbox-archived-toggle"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('renders the refresh action and a clearly named circular supervisor control', () => {
    const app = state();
    const root = renderInbox(app);
    expect(root.querySelector('.inbox-refresh-trigger[data-act="live-inbox-reload"]')).not.toBeNull();
    const supervisor = root.querySelector('.inbox-supervisor-trigger') as HTMLButtonElement;
    expect(supervisor.getAttribute('title')).toBe('Supervisor view');
    expect(supervisor.getAttribute('aria-label')).toBe('Supervisor view for an agent');
    expect(supervisor.getAttribute('aria-pressed')).toBe('false');
    expect(supervisor.getAttribute('aria-expanded')).toBe('false');
    app.supervisorPickerOpen = true;
    expect(renderInbox(app).querySelector('.inbox-supervisor-trigger')?.getAttribute('aria-expanded')).toBe('true');
    app.live.supervisorAgentId = 'member-1';
    expect(renderInbox(app).querySelector('.inbox-supervisor-trigger')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps Inbox refresh steady while marking only a requested refresh busy', () => {
    const app = state();
    app.live.unassigned = { status: 'loading' };
    app.live.conversations = { status: 'loading' };
    let refresh = renderInbox(app).querySelector('.inbox-refresh-trigger') as HTMLButtonElement;
    expect(refresh.hasAttribute('aria-busy')).toBe(false);
    expect(refresh.disabled).toBe(false);
    expect(refresh.textContent).toContain('Refresh');
    expect(refresh.querySelector('svg, .spinner')).toBeNull();

    app.live.refreshing = 'live-inbox-reload';
    refresh = renderInbox(app).querySelector('.inbox-refresh-trigger') as HTMLButtonElement;
    expect(refresh.getAttribute('aria-busy')).toBe('true');
    expect(refresh.disabled).toBe(true);
    expect(refresh.textContent).toContain('Refresh');
    expect(refresh.querySelector('svg, .spinner')).toBeNull();
  });

  it('renders supervisor picker states and a zero-safe workload banner', () => {
    const app = state();
    app.supervisorPickerOpen = true;
    app.live.supervisorAgents = { status: 'loading' };
    expect(renderInbox(app).textContent).toContain('Loading in-scope agents');
    app.live.supervisorAgents = { status: 'error', error: { code: 'forbidden', message: 'No', requestId: 'r', status: 403, details: [] } };
    expect(renderInbox(app).textContent).toContain('Supervisor view is not available');
    app.live.supervisorAgents = ready([], 1);
    expect(renderInbox(app).textContent).toContain('No active agents are available');

    const agent = { membershipId: 'member-1', name: 'Ahmed', email: 'ahmed@example.test', teams: ['Sales'] };
    app.live.supervisorAgents = ready([agent] as never, 1);
    const picker = renderInbox(app).querySelector('.inbox-supervisor-picker') as HTMLElement;
    expect((picker.querySelector('select') as HTMLSelectElement).value).toBe('');
    expect(picker.classList.contains('inbox-supervisor-picker--status')).toBe(false);
    expect(picker.querySelector('.inbox-supervisor-picker__teams')).toBeNull();
    expect(picker.querySelector('option[value="member-1"]')?.textContent).toBe('Ahmed');
    app.live.supervisorAgents = ready([agent, { ...agent, membershipId: 'member-2', email: 'ahmed2@example.test' }] as never, 1);
    const duplicatePicker = renderInbox(app).querySelector('.inbox-supervisor-picker') as HTMLElement;
    expect(duplicatePicker.querySelector('option[value="member-1"]')?.textContent).toContain('ahmed@example.test');
    app.live.supervisorAgents = ready([agent] as never, 1);
    app.live.supervisorAgentId = agent.membershipId;
    app.live.supervisorWorkload = { status: 'ready', loadedAt: 1, value: {
      agent, current: { assigned: 0, open: 0, pending: 0, snoozed: 0, unreplied: 0, urgent: 0, high: 0 }, byStatus: [], byChannel: [],
    } as never };
    const banner = renderInbox(app).querySelector('.inbox-supervisor-banner') as HTMLElement;
    expect(renderInbox(app).querySelector('.inbox-supervisor-picker__teams')?.textContent).toBe('Sales');
    expect(banner.textContent).toContain("Viewing Ahmed's workload");
    expect(banner.textContent).toContain('Sales');
    expect(banner.textContent).toContain('0 active conversations');
    expect(banner.querySelector('[data-act="live-supervisor-open-report"][data-arg="member-1"]')).not.toBeNull();
    app.live.supervisorAgents = { status: 'idle' };
    app.live.supervisorWorkload = { status: 'ready', loadedAt: 1, value: {
      agent: { ...agent, teams: ['Fallback team'] }, current: { assigned: 0, open: 0, pending: 0, snoozed: 0, unreplied: 0, urgent: 0, high: 0 }, byStatus: [], byChannel: [],
    } as never };
    expect(renderInbox(app).textContent).toContain('Fallback team');
    app.live.supervisorWorkload = { status: 'loading' };
    expect(renderInbox(app).textContent).toContain('Loading workload');
  });

  it('offers the WhatsApp export only to a supervisor with contact permissions and an unambiguous inbox filter', () => {
    const app = state();
    const exportButton = () => renderInbox(app).querySelector<HTMLButtonElement>('[data-act="live-supervisor-export-customers"]');
    app.live.supervisorAgentId = 'agent';
    expect(exportButton()).toBeNull();
    const membership = { id: 'manager', tenant: { id: 'tenant-1' }, role: { key: 'custom' }, permissions: ['contact.export'] };
    app.live.session = { status: 'signed_in', tenantId: 'tenant-1', email: 'manager@example.test', memberships: [membership] as never };
    expect(exportButton()).toBeNull();
    membership.permissions.push('contact.read', 'conversation.assign');
    expect(renderInbox(app).querySelector('[data-act="live-supervisor-bulk-open"]')).not.toBeNull();
    expect(exportButton()?.textContent).toContain('Export WhatsApp customers CSV');
    expect(exportButton()?.disabled).toBe(false);
    app.live.inboxQuery = { ...app.live.inboxQuery, filters: [{ key: 'connection_id', operator: 'in', value: ['line-a','line-b'] }] };
    expect(exportButton()?.disabled).toBe(true);
    expect(exportButton()?.title).toContain('Pick one inbox');
  });

  it('renders catalogue-backed custom and label filters with active chips and saved-view actions', () => {
    const app = state();
    app.inboxQueue = 'mine';
    app.openMenu = 'inbox-filters';
    app.dialogForm = { inboxFilterCatalogueSearch: '___' };
    expect(renderInbox(app).textContent).toContain('No matching filter');

    app.dialogForm = { inboxFilterKey: 'custom_field', inboxFilterFieldId: 'field-bool', inboxFilterOperator: 'eq' };
    app.live.customFields = ready([
      { id: 'field-bool', target: 'conversation', key: 'active', name: 'Active', type: 'boolean', options: [], state: 'active' },
      { id: 'field-choice', target: 'conversation', key: 'kind', name: 'Kind', type: 'single_select', options: ['A', 'B'], state: 'active' },
      { id: 'field-text', target: 'conversation', key: 'memo', name: 'Memo', type: 'text', options: [], state: 'active' },
      { id: 'field-multi', target: 'conversation', key: 'labels', name: 'Kinds', type: 'multi_select', options: ['A'], state: 'active' },
    ] as never, 1);
    expect(renderInbox(app).querySelector('select[aria-label="Filter value"]')).not.toBeNull();
    app.dialogForm = { inboxFilterKey: 'custom_field', inboxFilterFieldId: 'field-bool', inboxFilterOperator: 'unavailable' };
    expect(renderInbox(app).querySelector('.inbox-filter-popover select[data-form="inboxFilterOperator"]')?.getAttribute('value')).toBeNull();
    app.dialogForm = { inboxFilterKey: 'custom_field', inboxFilterFieldId: 'field-choice', inboxFilterOperator: 'eq' };
    expect(renderInbox(app).querySelectorAll('select[aria-label="Filter value"]')).toHaveLength(1);
    app.dialogForm = { inboxFilterKey: 'custom_field', inboxFilterFieldId: 'field-text', inboxFilterOperator: 'contains' };
    expect(renderInbox(app).querySelector('input[aria-label="Filter value"]')).not.toBeNull();
    app.dialogForm = { inboxFilterKey: 'custom_field', inboxFilterFieldId: 'field-multi', inboxFilterOperator: 'is_set' };
    expect(renderInbox(app).querySelector('.filter-value-editor')).toBeNull();
    app.dialogForm = { inboxFilterKey: 'custom_field', inboxFilterFieldId: 'missing-field', inboxFilterOperator: 'eq' };
    expect(renderInbox(app).querySelector('.field__hint')?.textContent).toContain('Choose a field');
    app.dialogForm = { inboxFilterKey: 'custom_field', inboxFilterOperator: 'eq' };
    expect(renderInbox(app).querySelector('.field__hint')?.textContent).toContain('Choose a field');
    app.dialogForm = { inboxFilterKey: 'custom_field', inboxFilterFieldId: 'field-unexpected', inboxFilterOperator: 'eq' };
    const priorFields = app.live.customFields.status === 'ready' ? app.live.customFields.value : [];
    app.live.customFields = ready([
      ...priorFields,
      { id: 'field-unexpected', target: 'conversation', key: 'strange', name: 'Strange', type: 'future_type', options: [], state: 'active' },
    ] as never, 1);
    expect(renderInbox(app).querySelector('input[aria-label="Filter value"]')).not.toBeNull();
    app.dialogForm = { inboxFilterKey: 'customer_phone', inboxFilterOperator: 'contains' };
    expect(renderInbox(app).querySelector('input[aria-label="Filter value"]')).not.toBeNull();
    for (const [type, expected] of [['date', 'date'], ['number', 'number'], ['email', 'email'], ['phone', 'tel']] as const) {
      const id = `field-${type}`;
      const previous = app.live.customFields.status === 'ready' ? app.live.customFields.value : [];
      app.live.customFields = ready([...previous, { id, target: 'conversation', key: type, name: type, type, options: [], state: 'active' }] as never, 1);
      app.dialogForm = { inboxFilterKey: 'custom_field', inboxFilterFieldId: id, inboxFilterOperator: 'eq' };
      expect(renderInbox(app).querySelector(`input[aria-label="Filter value"][type="${expected}"]`)).not.toBeNull();
    }

    app.dialogForm = { inboxFilterKey: 'label_id', inboxFilterOperator: 'in', inboxFilterValue: 'label-1' };
    app.live.labels = ready([
      { id: 'label-1', name: 'VIP', color: '#123456', state: 'active', version: 1 },
      { id: 'label-2', name: 'Billing', color: '#654321', state: 'active', version: 1 },
    ] as never, 1);
    const labelPicker = renderInbox(app).querySelector('.inbox-filter-picker') as HTMLElement;
    expect(labelPicker.textContent).toContain('VIP');
    expect(labelPicker.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
    for (const key of ['status', 'priority', 'channel'] as const) {
      app.dialogForm = { inboxFilterKey: key, inboxFilterOperator: 'eq' };
      expect(renderInbox(app).querySelector('select[data-form="inboxFilterValue"]')).not.toBeNull();
    }
    app.dialogForm = { inboxFilterKey: 'assignment_state', inboxFilterOperator: 'eq' };
    expect(renderInbox(app).querySelector('select[data-form="inboxFilterValue"]')?.textContent).toContain('Unassigned');
    app.dialogForm = { inboxFilterKey: 'unread', inboxFilterOperator: 'eq' };
    expect(renderInbox(app).querySelector('select[data-form="inboxFilterValue"]')).not.toBeNull();
    app.dialogForm = { inboxFilterKey: 'created_at', inboxFilterOperator: 'before' };
    expect(renderInbox(app).querySelector('input[data-form="inboxFilterValue"][type="date"]')).not.toBeNull();
    app.live.people = ready([], 1);
    app.dialogForm = { inboxFilterKey: 'assigned_agent_id', inboxFilterOperator: 'eq' };
    const emptyPicker = renderInbox(app).querySelector('select[data-form="inboxFilterValue"]') as HTMLSelectElement;
    expect(emptyPicker.disabled).toBe(true);
    expect(emptyPicker.textContent).toContain('No available values');
    app.openMenu = 'inbox-saved-views';
    app.live.selectedSavedViewId = 'gone';
    app.live.inboxQuery = { ...app.live.inboxQuery, filters: [{ key: 'campaign_id', operator: 'eq', value: 'missing-id' }] };
    const root = renderInbox(app);
    expect(root.textContent).toContain('No saved views yet');
    expect(root.querySelector('[data-act="live-inbox-saved-view-retire"][data-arg="gone"]')).not.toBeNull();
    expect(root.textContent).toContain('…');
  });

  it('names agents in the filter by their display name, with the email only to tell namesakes apart', () => {
    const app = state();
    app.inboxQueue = 'mine';
    app.live.people = ready([
      { membership_id: 'agent-1', display_name: 'Ahmed Elhammady', email: 'aelhammady@example.test', status: 'active' },
      { membership_id: 'agent-2', display_name: 'Ahmed Ibrahim', email: 'aibrahim@example.test', status: 'active' },
      { membership_id: 'agent-3', display_name: ' Sara ', email: 'sara1@example.test', status: 'active' },
      { membership_id: 'agent-4', display_name: 'Sara', email: 'sara2@example.test', status: 'active' },
      { membership_id: 'agent-5', display_name: '', email: 'unnamed@example.test', status: 'active' },
      // A member read before names existed carries no display_name at all.
      { membership_id: 'agent-6', email: 'legacy@example.test', status: 'active' },
    ] as never, 1);
    app.openMenu = 'inbox-filters';
    app.dialogForm = { inboxFilterKey: 'assigned_agent_id', inboxFilterOperator: 'eq' };
    const options = [...renderInbox(app).querySelectorAll('select[data-form="inboxFilterValue"] option')].map((option) => option.textContent);
    expect(options).toEqual(['Choose', 'Ahmed Elhammady', 'Ahmed Ibrahim', 'Sara · sara1@example.test', 'Sara · sara2@example.test', 'unnamed@example.test', 'legacy@example.test']);

    app.openMenu = null;
    app.live.inboxQuery = { ...app.live.inboxQuery, filters: [{ key: 'assigned_agent_id', operator: 'eq', value: 'agent-2' }] };
    const chips = renderInbox(app).querySelector('.inbox-filter-chips') as HTMLElement;
    expect(chips.textContent).toContain('Ahmed Ibrahim');
    expect(chips.textContent).not.toContain('aibrahim@example.test');
  });

  it('uses current server catalogues for agent, team, connection, label and campaign filters', () => {
    const app = state();
    app.inboxQueue = 'mine';
    app.live.people = ready([
      { membership_id: 'agent-1', email: 'agent@example.test', status: 'active' },
      { membership_id: 'agent-2', email: 'inactive@example.test', status: 'inactive' },
    ] as never, 1);
    app.live.teams = ready([{ id: 'team-1', name: 'Sales', archived: false }, { id: 'team-2', name: 'Old', archived: true }] as never, 1);
    app.live.connections = ready([
      { id: 'connection-1', display_name: 'Main line', disconnected_at: null },
      { id: 'connection-3', display_name: 'Second line', disconnected_at: null },
      { id: 'connection-2', display_name: 'Disconnected', disconnected_at: NOW.toISOString() },
    ] as never, 1);
    app.live.labels = ready([{ id: 'label-1', name: 'VIP', color: '#123456', state: 'active' }, { id: 'label-2', name: 'Old', state: 'retired' }] as never, 1);
    app.live.campaigns = ready([{ id: 'campaign-1', name: 'Intake' }] as never, 1);
    app.openMenu = 'inbox-filters';
    for (const key of ['assigned_agent_id', 'team_id', 'connection_id', 'campaign_id', 'campaign_seen', 'campaign_replied', 'campaign_seen_without_reply'] as const) {
      app.dialogForm = { inboxFilterKey: key, inboxFilterOperator: 'eq' };
      const root = renderInbox(app);
      expect(root.querySelector('select[data-form="inboxFilterValue"]')?.textContent).not.toBe('');
      if (key === 'connection_id') {
        const options = root.querySelector('select[data-form="inboxFilterValue"]')?.textContent ?? '';
        expect(options).toContain('Main line');
        expect(options).toContain('Second line');
        expect(options).not.toContain('Disconnected');
      }
    }
    app.dialogForm = { inboxFilterKey: 'label_id', inboxFilterOperator: 'eq' };
    expect(renderInbox(app).querySelector('select[data-form="inboxFilterValue"]')?.textContent).toContain('VIP');

    app.live.inboxQuery = { ...app.live.inboxQuery, filters: [
      { key: 'assigned_agent_id', operator: 'eq', value: 'agent-1' },
      { key: 'team_id', operator: 'eq', value: 'team-1' },
      { key: 'connection_id', operator: 'eq', value: 'connection-1' },
      { key: 'label_id', operator: 'in', value: ['label-1'] },
      { key: 'campaign_id', operator: 'eq', value: 'campaign-1' },
      { key: 'campaign_seen', operator: 'eq', value: 'campaign-1' },
      { key: 'assigned_agent_id', operator: 'eq', value: 'unknown-agent' },
      { key: 'team_id', operator: 'eq', value: 'unknown-team' },
      { key: 'connection_id', operator: 'eq', value: 'unknown-connection' },
      { key: 'label_id', operator: 'eq', value: 'unknown-label' },
      { key: 'campaign_id', operator: 'eq', value: 'unknown-campaign' },
      { key: 'waiting_since', operator: 'is_set' },
      { key: 'unknown_filter', operator: 'future_operator', value: 'opaque' } as never,
    ] };
    app.openMenu = null;
    const chips = renderInbox(app).querySelector('.inbox-filter-chips') as HTMLElement;
    expect(chips.textContent).toContain('agent@example.test');
    expect(chips.textContent).toContain('Sales');
    expect(chips.textContent).toContain('Main line');
    expect(chips.textContent).toContain('matches all labels VIP');
    expect(chips.textContent).toContain('Intake');
    expect(chips.textContent).toContain('Read campaign message · Intake');
    expect(chips.textContent).toContain('Waiting since is set');
    app.live.inboxSearchDraft = 'visitor';
    expect(renderInbox(app).querySelector('[data-act="live-inbox-search"][data-arg=""]')).not.toBeNull();
    app.live.savedViews = { status: 'loading' };
    app.live.selectedSavedViewId = null;
    app.openMenu = 'inbox-saved-views';
    expect(renderInbox(app).querySelector('[data-act="live-inbox-saved-view-retire"]')).toBeNull();

    app.live.savedViews = ready([{ id: 'view-1', ownerMembershipId: 'member-1', teamId: null, name: 'My queue', resource: 'conversations', visibility: 'private', conditions: { kind: 'group', operator: 'all', conditions: [] }, version: 1 }] as never, 1);
    app.live.selectedSavedViewId = 'view-1';
    const savedViews = renderInbox(app);
    expect(savedViews.querySelector('[data-act="live-inbox-saved-view-apply"][data-arg="view-1"]')).not.toBeNull();
    expect(savedViews.textContent).toContain('My queue');
    app.live.selectedSavedViewId = 'another-view';
    expect(renderInbox(app).querySelector('[data-act="live-inbox-saved-view-apply"][data-arg="view-1"]')?.className).toContain('btn--ghost');
  });

  it('keeps supervisor conversation inspection read-only in the rendered thread', () => {
    const app = state();
    app.live.supervisorAgentId = 'member-1';
    app.live.openConversationId = 'conversation-1';
    app.live.openConversation = { status: 'ready', loadedAt: 1, value: {
      id: 'conversation-1', contactId: null, connectionId: 'connection-1', peerIdentity: 'visitor-1',
      inboxLabel: 'Website chat', channel: 'web_chat', teamId: null, assigneeMembershipId: 'member-1',
      status: 'open', priority: 'normal', version: 2, labels: [], customFields: [],
    } as never };
    app.live.timeline = ready([], 1);
    app.live.supervisorAgents = ready([{ membershipId: 'member-1', name: 'Ahmed', email: 'a@example.test', teams: [] }] as never, 1);
    app.live.supervisorWorkload = { status: 'ready', loadedAt: 1, value: {
      agent: { membershipId: 'member-1', name: 'Ahmed', email: 'a@example.test', teams: [] },
      current: { assigned: 1, open: 1, pending: 0, snoozed: 0, unreplied: 0, urgent: 0, high: 0 }, byStatus: [], byChannel: [],
    } as never };
    const root = renderInbox(app);
    expect(root.querySelector('.thread__toolbar .badge')?.textContent).toContain('Read-only');
    expect(root.querySelector('.composer')).toBeNull();
    expect(root.querySelector('[data-act="live-conversation-transition"]')).toBeNull();
  });

  it('fails closed on free-form WhatsApp replies when the service window is unknown', () => {
    const app = state();
    app.live.openConversationId = 'conversation-1';
    app.live.openConversation = { status: 'ready', loadedAt: 1, value: {
      id: 'conversation-1', contactId: null, connectionId: 'connection-1', peerIdentity: '15550001111',
      inboxLabel: 'WhatsApp', channel: 'whatsapp', teamId: null, assigneeMembershipId: 'member-1',
      status: 'open', priority: 'normal', version: 2, labels: [], customFields: [],
    } as never };
    app.live.timeline = ready([], 1);
    const root = renderInbox(app);
    expect(root.querySelector('.composer__input')).toBeNull();
    expect(root.querySelector('.composer__closed-window')).not.toBeNull();
    expect(root.textContent).toContain('We cannot verify an active WhatsApp customer service window');
    expect(root.textContent).not.toContain('24-hour messaging window closed');
  });

  it('renders the template action, distinguishes closed windows, and shows durable template content in the timeline', () => {
    const app = state();
    app.live.openConversationId = 'conversation-1';
    app.live.openConversation = { status: 'ready', loadedAt: 1, value: {
      id: 'conversation-1', contactId: null, connectionId: 'connection-1', peerIdentity: 'visitor',
      inboxLabel: 'WhatsApp', channel: 'whatsapp', teamId: null, assigneeMembershipId: 'member-1',
      status: 'open', priority: 'normal', version: 2, labels: [], customFields: [],
      serviceWindow: { status: 'closed', lastCustomerInboundAt: null, serviceWindowExpiresAt: null },
    } as never };
    app.live.timeline = ready([{
      id: 'message-1', direction: 'out', text: '', at: NOW.toISOString(), deliveryState: 'delivered',
      template_name: 'welcome', template_language: 'ar', template_preview: 'مرحبًا يا Sara',
    }] as never, 1);
    app.live.connections = ready([{ id: 'connection-1', kind: 'whatsapp', capabilities: { templates: true } }] as never, 1);
    let root = renderInbox(app);
    expect(root.querySelector('.composer__input')).toBeNull();
    expect(root.querySelector('[data-act="live-whatsapp-template-open"]')).not.toBeNull();
    expect(root.textContent).toContain('24-hour messaging window closed');
    expect(root.textContent).toContain('WhatsApp template · welcome');
    expect(root.textContent).toContain('مرحبًا يا Sara');
    // Agents get a 403 from channel management. That must not hide replies.
    for (const connections of [
      { status: 'error', error: { status: 403, code: 'permission_denied', message: 'No channel management access', requestId: null, details: [] } },
      { status: 'loading' },
      ready([], 1),
    ] as const) {
      app.live.connections = connections;
      root = renderInbox(app);
      expect(root.querySelector('[data-act="live-whatsapp-template-open"]')?.getAttribute('data-arg')).toBe('conversation-1');
      expect(root.querySelector('.composer__input')).toBeNull();
    }
  });

  it('infers a WhatsApp read from the customer reply without confusing employee seen or Meta receipts', () => {
    const app = state();
    const conversation = {
      id: 'conversation-1', contactId: null, connectionId: 'connection-1', peerIdentity: '15550001111',
      inboxLabel: 'WhatsApp', channel: 'whatsapp', teamId: null, assigneeMembershipId: 'member-1',
      status: 'open', priority: 'normal', version: 2, labels: [], customFields: [],
    };
    app.live.openConversationId = conversation.id;
    app.live.openConversation = { status: 'ready', loadedAt: 1, value: conversation as never };
    app.live.timeline = ready([
      { id: 'out-1', direction: 'out', text: 'هل اطلعت على العرض؟', at: NOW.toISOString(),
        command_state: 'provider_accepted', delivery_state: null, delivery_anomaly: null, provider_message_id: 'provider-1' },
      { id: 'in-1', direction: 'in', text: 'نعم، مهتم', at: new Date(NOW.getTime() + 60_000).toISOString(),
        command_state: null, delivery_state: null, delivery_anomaly: null, provider_message_id: null },
    ] as never, 1);

    let root = renderInbox(app);
    const inferred = root.querySelector('[data-message="out-1"] .msg__delivery--inferred') as HTMLElement;
    expect(inferred.textContent).toContain('Read');
    expect(inferred.getAttribute('data-read-source')).toBe('customer-reply');
    expect(inferred.getAttribute('title')).toContain('Meta did not send a read receipt');
    expect(root.querySelector('[data-message="in-1"] .msg__delivery')).toBeNull();

    app.live.openConversation = { status: 'ready', loadedAt: 2, value: { ...conversation, channel: 'messenger' } as never };
    root = renderInbox(app);
    expect(root.querySelector('[data-message="out-1"] .msg__delivery--inferred')).toBeNull();
    expect(root.querySelector('[data-message="out-1"] .msg__state')?.textContent).toContain('Accepted');

    app.live.openConversation = { status: 'ready', loadedAt: 3, value: conversation as never };
    app.live.timeline = ready([
      { id: 'out-failed', direction: 'out', text: 'لم تصل', at: NOW.toISOString(),
        command_state: 'provider_accepted', delivery_state: 'failed', delivery_anomaly: null, provider_message_id: 'provider-2' },
      { id: 'in-2', direction: 'in', text: 'رد', at: new Date(NOW.getTime() + 60_000).toISOString(),
        command_state: null, delivery_state: null, delivery_anomaly: null, provider_message_id: null },
    ] as never, 1);
    root = renderInbox(app);
    expect(root.querySelector('[data-message="out-failed"] .msg__delivery--inferred')).toBeNull();
    expect(root.querySelector('[data-message="out-failed"] .msg__delivery--failed')).not.toBeNull();
  });

  it('shows Unicode emoji messages and Instagram reactions without turning reactions into customer messages', () => {
    const app = state();
    app.live.openConversationId = 'conversation-1';
    app.live.openConversation = { status: 'ready', loadedAt: 1, value: {
      id: 'conversation-1', contactId: null, connectionId: 'connection-1', peerIdentity: 'visitor',
      inboxLabel: 'Instagram', channel: 'instagram', teamId: null, assigneeMembershipId: 'member-1',
      status: 'open', priority: 'normal', version: 2, labels: [], customFields: [],
    } as never };
    app.live.timeline = ready([
      { id: 'in-1', direction: 'in', text: 'أهلًا 😀', at: NOW.toISOString() },
      { id: 'react-1', direction: 'reaction', text: '❤️', reaction_action: 'react', at: NOW.toISOString() },
    ] as never, 1);
    let root = renderInbox(app);
    expect(root.querySelector('.msg--in .msg__bubble')?.textContent).toBe('أهلًا 😀');
    expect(root.querySelector('.msg--reaction')?.textContent).toContain('Customer reacted ❤️');
    expect(root.querySelectorAll('.msg--in')).toHaveLength(1);
    app.live.timeline = ready([{ id: 'react-2', direction: 'reaction', text: '❤️', reaction_action: 'unreact', at: NOW.toISOString() }] as never, 1);
    root = renderInbox(app);
    expect(root.querySelector('.msg--reaction')?.textContent).toContain('Customer removed reaction ❤️');
    app.lang = 'ar';
    app.live.timeline = ready([
      { id: 'react-3', direction: 'reaction', text: null, reaction_action: 'react', at: NOW.toISOString() },
      { id: 'react-4', direction: 'reaction', text: null, reaction_action: 'unreact', at: NOW.toISOString() },
    ] as never, 1);
    root = renderInbox(app);
    expect(root.querySelectorAll('.msg--reaction')[0]?.textContent).toContain('تفاعل العميل');
    expect(root.querySelectorAll('.msg--reaction')[1]?.textContent).toContain('أزال العميل تفاعله');
  });

  it('shows a Messenger Like image and never loads an arbitrary attachment URL', () => {
    const app = state();
    app.live.openConversationId = 'conversation-1';
    app.live.openConversation = { status: 'ready', loadedAt: 1, value: {
      id: 'conversation-1', contactId: null, connectionId: 'connection-1', peerIdentity: 'visitor',
      inboxLabel: 'Messenger', channel: 'messenger', teamId: null, assigneeMembershipId: 'member-1',
      status: 'open', priority: 'normal', version: 2, labels: [], customFields: [],
    } as never };
    app.live.timeline = ready([
      { id: 'like', direction: 'in', text: null, attachments: [{ type: 'image', providerId: 'https://scontent.xx.fbcdn.net/like.png' }], at: NOW.toISOString() },
      { id: 'unsafe', direction: 'in', text: null, attachments: [{ type: 'image', providerId: 'https://fbcdn.net.attacker.example/steal' }], at: NOW.toISOString() },
    ] as never, 1);
    const root = renderInbox(app);
    const image = root.querySelector<HTMLImageElement>('[data-message="like"] img');
    expect(image?.getAttribute('src')).toBe('https://scontent.xx.fbcdn.net/like.png');
    expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(root.querySelector('[data-message="unsafe"] img')).toBeNull();
    expect(root.querySelector('[data-message="unsafe"]')?.textContent).toContain('Customer attachment');
  });

  it('rejects malformed and non-Meta attachment URLs while accepting Instagram CDN stickers', () => {
    const app = state();
    app.live.openConversationId = 'conversation-1';
    app.live.openConversation = { status: 'ready', loadedAt: 1, value: {
      id: 'conversation-1', contactId: null, connectionId: 'connection-1', peerIdentity: 'visitor',
      inboxLabel: 'Messenger', channel: 'messenger', teamId: null, assigneeMembershipId: 'member-1',
      status: 'open', priority: 'normal', version: 2, labels: [], customFields: [],
    } as never };
    const rejected = [
      null, [], 'not an attachment', { type: 'document', providerId: 'https://scontent.xx.fbcdn.net/a' },
      { type: 'image', providerId: 42 }, { type: 'image', providerId: 'a'.repeat(8193) },
      { type: 'image', providerId: 'not a URL' }, { type: 'image', providerId: 'http://scontent.xx.fbcdn.net/a' },
      { type: 'image', providerId: 'https://user@scontent.xx.fbcdn.net/a' },
      { type: 'image', providerId: 'https://:secret@scontent.xx.fbcdn.net/a' },
      { type: 'image', providerId: 'https://scontent.xx.fbcdn.net:444/a' },
      { type: 'image', providerId: 'https://example.test/a' },
    ];
    app.live.timeline = ready([
      { id: 'rejected', direction: 'in', text: null, attachments: rejected, at: NOW.toISOString() },
      { id: 'sticker', direction: 'in', text: null, attachments: [{ type: 'sticker', providerId: 'https://scontent.cdninstagram.com/sticker.png' }], at: NOW.toISOString() },
    ] as never, 1);
    const root = renderInbox(app);
    expect(root.querySelector('[data-message="rejected"] img')).toBeNull();
    expect(root.querySelector('[data-message="rejected"]')?.textContent).toContain('Customer attachment');
    expect(root.querySelector<HTMLImageElement>('[data-message="sticker"] img')?.src).toBe('https://scontent.cdninstagram.com/sticker.png');
  });

  it('shows what the business sent from Meta on our side, without calling it the customer’s', () => {
    const app = state();
    app.live.openConversationId = 'conversation-1';
    app.live.openConversation = { status: 'ready', loadedAt: 1, value: {
      id: 'conversation-1', contactId: null, connectionId: 'connection-1', peerIdentity: 'visitor',
      inboxLabel: 'Messenger', channel: 'messenger', teamId: null, assigneeMembershipId: 'member-1',
      status: 'open', priority: 'normal', version: 2, labels: [], customFields: [],
    } as never };
    const meta = { direction: 'out', command_state: 'sent_elsewhere', delivery_state: null, delivery_anomaly: null, at: NOW.toISOString() };
    app.live.timeline = ready([
      { ...meta, id: 'suite', text: 'مساء الخير', attachments: [] },
      { ...meta, id: 'photo', text: null, attachments: [{ type: 'image', providerId: 'https://scontent.xx.fbcdn.net/offer.png' }] },
      { ...meta, id: 'file', text: null, attachments: [{ type: 'file', providerId: 'https://example.test/brochure.pdf' }] },
    ] as never, 1);
    let root = renderInbox(app);
    expect(root.querySelector('[data-message="suite"]')?.classList.contains('msg--out')).toBe(true);
    expect(root.querySelector('[data-message="suite"]')?.textContent).toContain('Sent from Meta');
    expect(root.querySelector('[data-message="photo"] img')?.getAttribute('alt')).toBe('Image sent to customer');
    expect(root.querySelector('[data-message="file"]')?.textContent).toContain('Attachment sent');
    expect(root.querySelector('[data-message="file"]')?.textContent).not.toContain('Customer attachment');
    app.lang = 'ar';
    root = renderInbox(app);
    expect(root.querySelector('[data-message="suite"]')?.textContent).toContain('أُرسلت من Meta');
    expect(root.querySelector('[data-message="file"]')?.textContent).toContain('مرفق مرسل');
  });

  it('keeps free-form reply available in an open window but hides template controls in the supervisor lens', () => {
    const app = state();
    app.live.openConversationId = 'conversation-1';
    app.live.openConversation = { status: 'ready', loadedAt: 1, value: {
      id: 'conversation-1', contactId: null, connectionId: 'connection-1', peerIdentity: 'visitor',
      inboxLabel: 'WhatsApp', channel: 'whatsapp', teamId: null, assigneeMembershipId: 'member-1',
      status: 'open', priority: 'normal', version: 2, labels: [], customFields: [],
      serviceWindow: { status: 'open', lastCustomerInboundAt: NOW.toISOString(), serviceWindowExpiresAt: new Date(NOW.getTime() + 86400000).toISOString() },
    } as never };
    app.live.connections = ready([{ id: 'connection-1', kind: 'whatsapp', capabilities: { templates: true } }] as never, 1);
    let root = renderInbox(app);
    expect(root.querySelector('.composer__input')).not.toBeNull();
    expect(root.querySelector('[data-act="live-whatsapp-template-open"]')).not.toBeNull();
    // How long free-form replies stay allowed, and a warning in the last hour.
    expect(root.querySelector('.composer__window')?.textContent).toBe('Free-form window open · closes in 24h');
    expect(root.querySelector('[data-act="menu"][data-arg="quick-replies"]')).not.toBeNull();
    const open = app.live.openConversation.status === 'ready' ? app.live.openConversation.value : null;
    app.live.openConversation = ready({ ...open, serviceWindow: { status: 'open', lastCustomerInboundAt: NOW.toISOString(), serviceWindowExpiresAt: new Date(NOW.getTime() + 25 * 60000).toISOString() } } as never, 1);
    expect(renderInbox(app).querySelector('.composer__window--ending')?.textContent).toBe('Free-form window open · closes in 25 min');
    app.lang = 'ar';
    expect(renderInbox(app).querySelector('.composer__window')?.textContent).toContain('25 دقيقة');
    app.live.openConversation = ready({ ...open, serviceWindow: { status: 'open', lastCustomerInboundAt: NOW.toISOString(), serviceWindowExpiresAt: new Date(NOW.getTime() + 3 * 3600000).toISOString() } } as never, 1);
    expect(renderInbox(app).querySelector('.composer__window')?.textContent).toContain('3 ساعة');
    app.live.openConversation = ready({ ...open, serviceWindow: { status: 'open', lastCustomerInboundAt: null, serviceWindowExpiresAt: null } } as never, 1);
    expect(renderInbox(app).querySelector('.composer__window')).toBeNull();
    app.lang = 'en';
    app.live.openConversation = ready(open as never, 1);
    // Typing "/" shows the suggestions and points the reply box at them.
    app.live.slash = { start: 0, end: 1, query: '' };
    app.live.quickReplies = ready([{ id: 'q-1', shortcut: 'hi', title: 'Hi', kind: 'text', body: 'Hello', location: null, version: 1, updatedAt: NOW.toISOString() }], 1);
    root = renderInbox(app);
    expect(root.querySelector('.composer__slash [role="option"]')?.getAttribute('data-arg')).toBe('q-1');
    expect(root.querySelector('.composer__input')?.getAttribute('aria-controls')).toBe('slash-list');
    app.live.slash = null;
    app.live.supervisorAgentId = 'member-1';
    root = renderInbox(app);
    expect(root.querySelector('.composer__input')).toBeNull();
    expect(root.querySelector('[data-act="live-whatsapp-template-open"]')).toBeNull();
  });
});
