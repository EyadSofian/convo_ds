import { inboxNumberCustomer } from './quick-whatsapp-customer.js';
import type { Conversation, InboxLine, QueueCard, TimelineMessage } from '../api/conversations.js';
import type { Person } from '../api/people.js';
import type { Child } from '../dom.js';
import { h } from '../dom.js';
import { clockTime, dayLabel, initials, relativeTime } from '../format.js';
import { icon } from '../icons.js';
import { chatFileTypes, chatFileSizeLimit, INBOX_FILTER_CATALOGUE, type InboxFilter, type InboxFilterDefinition } from '@convo/domain';
import { hasPermission, routingAbility } from '../live/ability.js';
import { toggled } from '../live/audience.js';
import { activeFilterCount, assignedExportInbox, simpleFilterValue } from '../live/inbox-query.js';
import { currentTenantId, isDenial, rowsOf } from '../live/store.js';
import { voiceDraft } from '../live/voice-message.js';
import type { LiveState, Resource } from '../live/store.js';
import type { AppState } from '../state.js';
import { LIST_WIDTH_MAX, LIST_WIDTH_MIN } from '../state.js';
import { renderContactPanel } from './contact-panel.js';
import { CHANNEL_NAMES, phrase, t } from './copy.js';
import type { Phrase } from './copy.js';
import {
  episodesSection,
  lifecycleControls,
  lifecycleForm,
  lifecycleNotice,
  notesSection,
  statusBadge,
} from './lifecycle-panel.js';
import { metadataSection } from './metadata-section.js';
import {
  avatar,
  button,
  emptyState,
  errorState,
  isolated,
  messageSkeleton,
  refreshButton,
  segmented,
  selectControl,
  skeleton,
} from './parts.js';
import { movedAway, priorityBadge, routingSection } from './routing-panel.js';
import { voiceNote } from './voice-note.js';
import { emojiPicker } from './emoji-picker.js';
import { quickReplyPicker, slashSuggestions } from './quick-reply-picker.js';

/**
 * The Inbox, backed entirely by the API.
 *
 * Three zones, and each one shows exactly what the server is willing to say:
 *
 * - **Queue** — the Unassigned work, as *projected cards*. A card carries a
 *   masked label and no message text, because that is what the server sends to
 *   somebody who has not claimed the conversation (IAM-11).
 * - **Mine** — conversations this caller may actually read, as records.
 * - **Thread** — the timeline of one conversation, with a reply composer only
 *   once it is theirs, and a private-note composer that never reaches the
 *   customer.
 *
 * The live connection's state is on screen, deliberately — as the status pill
 * in the header (shell.ts). A stream that has stopped delivering looks exactly
 * like a quiet inbox.
 */

const DELIVERY_LABEL: Readonly<Record<string, Phrase>> = {
  sent: { ar: 'أُرسلت', en: 'Sent' },
  delivered: { ar: 'سُلّمت', en: 'Delivered' },
  read: { ar: 'قُرئت', en: 'Read' },
  failed: { ar: 'لم تصل', en: 'Not delivered' },
};

/** WhatsApp voice notes are capped here; the server refuses anything longer. */
const VOICE_MAX_SECONDS = 90;

const COMMAND_LABEL: Readonly<Record<string, Phrase>> = {
  queued: { ar: 'في الانتظار', en: 'Queued' },
  dispatching: { ar: 'جارٍ الإرسال', en: 'Sending' },
  provider_accepted: { ar: 'قبلها المزوّد', en: 'Accepted' },
  rejected: { ar: 'مرفوضة', en: 'Rejected' },
  retry_scheduled: { ar: 'ستُعاد المحاولة', en: 'Retry scheduled' },
  skipped: { ar: 'تم تخطيها', en: 'Skipped' },
  cancelled: { ar: 'ملغاة', en: 'Cancelled' },
  failed: { ar: 'فشلت', en: 'Failed' },
  outcome_unknown: { ar: 'النتيجة غير معروفة', en: 'Outcome unknown' },
  // Sent from Meta Business Suite or by Meta's automated replies, not from here.
  sent_elsewhere: { ar: 'أُرسلت من Meta', en: 'Sent from Meta' },
};

/* ------------------------------------------------------------------ shell -- */

export function renderInbox(state: AppState): HTMLElement {
  const live = state.live;
  const open = live.openConversationId !== null;
  const supervisorMode = live.supervisorAgentId !== null;
  return h(
    'div',
    {
      class: 'inbox',
      'data-list': state.listOpen ? 'open' : 'closed',
      'data-panel': open && state.panelOpen ? 'open' : 'closed',
      'data-panel-drawer': open && state.panelDrawer ? 'open' : 'closed',
      style: `--list-width:${String(state.listWidth)}px`,
    },
    [
      renderListZone(state, live),
      h('button', {
        type: 'button',
        class: 'zone-scrim zone-scrim--list',
        'data-act': 'close-overlays',
        'data-arg': 'list',
        'data-scrim': 'true',
        'aria-label': t(state, 'إغلاق قائمة المحادثات', 'Close conversation list'),
        tabindex: '-1',
      }),
      renderThreadZone(state, live),
      open
        ? h('button', {
            type: 'button',
            class: 'zone-scrim zone-scrim--panel',
            'data-act': 'close-overlays',
            'data-arg': 'panel-drawer',
            'data-scrim': 'true',
            'aria-label': t(state, 'إغلاق التفاصيل', 'Close details'),
            tabindex: '-1',
          })
        : null,
      open
        ? renderContactPanel(state, live, {
            'conversation-metadata': {
              node: live.openConversation.status === 'ready'
                ? metadataSection(state, live, 'conversation', live.openConversation.value, { readOnly: supervisorMode || (live.openConversation.value.capabilities?.reply === false && live.openConversation.value.capabilities.note === false) })
                : null,
            },
            routing: {
              node: !supervisorMode && live.openConversation.status === 'ready'
                ? routingSection(state, live, live.openConversation.value, routingAbility(live))
                : null,
            },
            notes: {
              node: supervisorMode ? null : notesSection(state, live),
              summary: foldedCount(live.notes),
            },
            episodes: { node: episodesSection(state, live), summary: foldedCount(live.episodes) },
          })
        : null,
    ],
  );
}

/**
 * The draggable edge of the queue column. A `separator` with a value range, so
 * the width is adjustable from the keyboard as well as by pointer.
 */
function listResizer(state: AppState): HTMLElement {
  return h('button', {
    type: 'button',
    class: 'list-resizer',
    'data-act': 'resize-list-step',
    role: 'separator',
    'aria-orientation': 'vertical',
    'aria-label': t(state, 'عرض قائمة المحادثات', 'Conversation list width'),
    'aria-valuemin': String(LIST_WIDTH_MIN),
    'aria-valuemax': String(LIST_WIDTH_MAX),
    'aria-valuenow': String(state.listWidth),
  });
}

/* ------------------------------------------------------------------- list -- */

function renderListZone(state: AppState, live: LiveState): HTMLElement {
  const supervisorMode = live.supervisorAgentId !== null;
  const supervisorOpen = supervisorMode || state.supervisorPickerOpen;
  const activeFilters = activeFilterCount(live.inboxQuery);
  return h('section', { class: 'zone zone--list', 'aria-label': t(state, 'قائمة المحادثات', 'Conversation list') }, [
    h('header', { class: 'listhead' }, [
      h('div', { class: 'listhead__row listhead__row--primary' }, [
        supervisorMode ? h('div', { class: 'listhead__supervisor', role: 'status' }, [
          icon('eye', 15), t(state, 'عرض إشرافي للقراءة فقط', 'Read-only supervisor view'),
        ]) : segmented(
          [
            { value: 'unassigned', label: t(state, 'غير مسندة', 'Unassigned'), count: countOf(live.unassigned) },
            // Only a page is loaded; more beyond it reads as "50+", not "50".
            { value: 'mine', label: t(state, 'محادثاتي', 'Mine'), count: live.inboxQuery.queue === 'mine' ? countOf(live.conversations) : undefined, more: live.inboxNextCursor !== null },
            { value: 'all', label: t(state, 'الكل', 'All') },
          ],
          state.inboxQueue,
          'live-inbox-queue',
          t(state, 'طابور المحادثات', 'Conversation queue'),
        ),
        h('div', { class: 'listhead__tools' }, [
          // Background refreshes and post-action reloads update the list in place.
          refreshButton(state, 'live-inbox-reload', false, true, 'inbox-refresh-trigger'),
          button({
            icon: 'close',
            act: 'close-overlays',
            arg: 'list',
            variant: 'ghost',
            small: true,
            title: t(state, 'إغلاق القائمة', 'Close list'),
            extraClass: 'listhead__close',
          }),
        ]),
      ]),
      // One row, because every line up here is a conversation less on a laptop.
      h('div', { class: 'listhead__row listhead__row--actions' }, [
        !supervisorMode && hasPermission(live, 'conversation.reply')
          ? button({ label: t(state, 'رسالة واتساب', 'WhatsApp message'), icon: 'send', act: 'live-quick-whatsapp-open', variant: 'primary', small: true, extraClass: 'inbox-quick-message', title: t(state, 'رسالة واتساب جديدة', 'New WhatsApp message') })
          : null,
        inboxLinePicker(state, live),
      ]),
      h('div', { class: 'listhead__row' }, [
        inboxSearch(state, live),
        h('div', { class: 'listhead__tools' }, [
          h('div', { class: 'menu-anchor' }, [
            button({
              icon: 'filter',
              act: 'menu',
              arg: 'inbox-filters',
              variant: 'ghost',
              small: true,
              expanded: state.openMenu === 'inbox-filters',
              haspopup: 'dialog',
              title: activeFilters === 0
                ? t(state, 'إضافة فلتر', 'Add filter')
                : t(state, `إضافة فلتر (${String(activeFilters)} مفعّلة)`, `Add filter (${String(activeFilters)} active)`),
              extraClass: activeFilters === 0 ? undefined : 'btn--active',
            }),
            state.openMenu === 'inbox-filters' ? inboxFilters(state, live) : null,
          ]),
          h('div', { class: 'menu-anchor' }, [
            button({
              icon: 'bookmark', act: 'menu', arg: 'inbox-saved-views', variant: 'ghost', small: true,
              expanded: state.openMenu === 'inbox-saved-views', haspopup: 'dialog',
              title: t(state, 'العروض المحفوظة', 'Saved views'),
              extraClass: live.selectedSavedViewId === null ? undefined : 'btn--active',
            }),
            state.openMenu === 'inbox-saved-views' ? savedViewsMenu(state, live) : null,
          ]),
          button({
            icon: 'eye', act: 'live-supervisor-open', variant: 'ghost',
            pressed: supervisorOpen,
            expanded: state.supervisorPickerOpen,
            controls: 'inbox-supervisor-picker',
            title: supervisorOpen ? t(state, 'إغلاق العرض الإشرافي', 'Close supervisor view') : t(state, 'عرض الوكيل', 'Supervisor view'),
            ariaLabel: supervisorOpen ? t(state, 'إغلاق العرض الإشرافي', 'Close supervisor view') : t(state, 'عرض إشرافي للوكيل', 'Supervisor view for an agent'),
            extraClass: 'inbox-supervisor-trigger',
          }),
        ]),
      ]),
      inboxNumberCustomer(state),
      h('div', { class: 'listhead__row listhead__row--sort' }, [
        h('span', { class: 'listhead__sortlabel', 'aria-hidden': 'true' }, [t(state, 'الترتيب', 'Sort')]),
        selectControl({
          act: 'live-inbox-sort', value: live.inboxQuery.sort,
          ariaLabel: t(state, 'ترتيب المحادثات', 'Sort conversations'),
          options: [
            { value: 'activity_desc', label: t(state, 'أحدث نشاط', 'Newest activity') },
            { value: 'activity_asc', label: t(state, 'أقدم نشاط', 'Oldest activity') },
            { value: 'created_desc', label: t(state, 'أحدث إنشاء', 'Newest created') },
            { value: 'created_asc', label: t(state, 'أقدم إنشاء', 'Oldest created') },
            { value: 'waiting_desc', label: t(state, 'الأطول انتظارًا', 'Waiting longest') },
            { value: 'priority_desc', label: t(state, 'الأولوية', 'Priority') },
          ],
        }),
        button({
          label: t(state, 'الأرشيف', 'Archived'),
          icon: 'archive',
          act: 'live-inbox-archived-toggle',
          pressed: archivedView(live),
          small: true,
          title: archivedView(live) ? t(state, 'العودة إلى المحادثات الحالية', 'Back to current conversations') : t(state, 'عرض المحادثات المؤرشفة', 'Show archived conversations'),
          extraClass: 'inbox-archive-toggle',
        }),
      ]),
    ]),
    supervisorPicker(state, live),
    supervisorBanner(state, live),
    activeFilterChips(state, live),
    listResizer(state),
    h('div', { class: 'zone__body', 'data-scroll': 'list', 'aria-busy': live.inboxPending ? 'true' : 'false' }, [
      supervisorMode || state.inboxQueue !== 'unassigned' ? mineList(state, live) : queueList(state, live),
    ]),
  ]);
}

function supervisorPicker(state: AppState, live: LiveState): Child {
  if (!state.supervisorPickerOpen) return null;
  if (live.supervisorAgents.status === 'idle') return null;
  if (live.supervisorAgents.status === 'loading') return h('div', { class: 'inbox-supervisor-picker inbox-supervisor-picker--status', id: 'inbox-supervisor-picker', role: 'status' }, [
    icon('eye', 15), h('span', {}, [t(state, 'جارٍ تحميل الوكلاء المتاحين…', 'Loading in-scope agents…')]),
  ]);
  if (live.supervisorAgents.status === 'error') return h('div', { class: 'inbox-supervisor-picker inbox-supervisor-picker--status', id: 'inbox-supervisor-picker', role: 'status' }, [
    icon('eye', 15), h('span', {}, [t(state, 'لا تملك صلاحية العرض الإشرافي.', 'Supervisor view is not available to this role.')]),
  ]);
  const agents = live.supervisorAgents.value;
  if (agents.length === 0) return h('div', { class: 'inbox-supervisor-picker inbox-supervisor-picker--status', id: 'inbox-supervisor-picker', role: 'status' }, [
    icon('eye', 15), h('span', {}, [t(state, 'لا يوجد وكلاء نشطون ضمن نطاقك.', 'No active agents are available in your scope.')]),
  ]);
  const seenNames = new Set<string>();
  const duplicateNames = new Set<string>();
  for (const agent of agents) {
    if (seenNames.has(agent.name)) duplicateNames.add(agent.name);
    seenNames.add(agent.name);
  }
  const selectedAgent = agents.find((agent) => agent.membershipId === live.supervisorAgentId);
  const options = [
    { value: '', label: t(state, 'اختر وكيلًا…', 'Choose an agent…') },
    ...agents.map((agent) => ({
      value: agent.membershipId,
      label: `${agent.name}${duplicateNames.has(agent.name) ? ` · ${agent.email}` : ''}`,
    })),
  ];
  return h('div', { class: 'inbox-supervisor-picker', id: 'inbox-supervisor-picker' }, [
    h('div', { class: 'inbox-supervisor-picker__heading' }, [
      icon('eye', 15), h('span', {}, [t(state, 'عرض إشرافي', 'Supervisor view')]),
    ]),
    h('label', { class: 'inbox-supervisor-picker__control' }, [
      h('span', { class: 'inbox-supervisor-picker__label' }, [t(state, 'الوكيل', 'Agent')]),
      selectControl({ act: 'live-supervisor-agent', value: live.supervisorAgentId ?? '', ariaLabel: t(state, 'اختر وكيلًا للعرض الإشرافي', 'Choose an agent for supervisor view'), options }),
    ]),
    selectedAgent === undefined || selectedAgent.teams.length === 0 ? null : h('span', { class: 'inbox-supervisor-picker__teams' }, [selectedAgent.teams.join(' · ')]),
  ]);
}

/** A server-backed operational summary; never an inference from a loaded page. */
function supervisorBanner(state: AppState, live: LiveState): Child {
  const agentId = live.supervisorAgentId;
  if (agentId === null) return null;
  const agent = rowsOf(live.supervisorAgents).find((entry) => entry.membershipId === agentId);
  const workload = live.supervisorWorkload.status === 'ready' ? live.supervisorWorkload.value : null;
  const name = agent?.name ?? t(state, 'الوكيل المحدد', 'Selected agent');
  const teams = agent?.teams ?? workload?.agent.teams ?? [];
  const count = workload?.current.assigned ?? 0;
  const detail = workload?.current;
  const exportInbox = assignedExportInbox(live.inboxQuery);
  return h('section', { class: 'inbox-supervisor-banner', role: 'status', 'aria-live': 'polite' }, [
    h('div', { class: 'inbox-supervisor-banner__identity' }, [
      h('strong', {}, [t(state, `عرض حمل ${name}`, `Viewing ${name}'s workload`)]),
      teams.length === 0 ? null : h('span', { class: 'inbox-supervisor-banner__teams' }, [teams.join(' · ')]),
      live.supervisorWorkload.status === 'loading'
        ? h('span', { class: 'inbox-supervisor-banner__count' }, [t(state, 'جارٍ تحميل الحمل…', 'Loading workload…')])
        : h('span', { class: 'inbox-supervisor-banner__count' }, [t(state, `${String(count)} محادثات نشطة`, `${String(count)} active conversations`)]),
    ]),
    h('div', { class: 'inbox-supervisor-banner__metrics', 'aria-label': t(state, 'ملخص حمل الوكيل', 'Agent workload summary') }, [
      supervisorMetric(t(state, 'مفتوحة', 'Open'), detail?.open ?? 0),
      supervisorMetric(t(state, 'معلّقة', 'Pending'), detail?.pending ?? 0),
      supervisorMetric(t(state, 'مؤجلة', 'Snoozed'), detail?.snoozed ?? 0),
      supervisorMetric(t(state, 'دون رد', 'Unreplied'), detail?.unreplied ?? 0),
    ]),
    h('div', { class: 'inbox-supervisor-banner__actions' }, [
      button({ label: t(state, 'فتح تقرير الوكيل', 'Open agent report'), act: 'live-supervisor-open-report', arg: agentId, variant: 'ghost', small: true }),
      hasPermission(live, 'conversation.assign') ? button({
        label: t(state, 'نقل المحادثات', 'Move conversations'), act: 'live-supervisor-bulk-open', variant: 'ghost', small: true,
        disabled: live.busy !== null || exportInbox === null,
      }) : null,
      hasPermission(live, 'contact.export') && hasPermission(live, 'contact.read') ? button({
        label: t(state, 'تصدير عملاء واتساب CSV', 'Export WhatsApp customers CSV'),
        title: exportInbox === null
          ? t(state, 'اختار إنبوكس واحد أو امسح فلتر الإنبوكس', 'Pick one inbox or clear the inbox filter')
          : t(state, 'صدّر أسماء وأرقام العملاء حسب فلتر الإنبوكس', 'Export customer names and numbers using the inbox filter'),
        icon: 'download', act: 'live-supervisor-export-customers', variant: 'ghost', small: true,
        disabled: live.busy !== null || exportInbox === null,
        busy: live.busy === 'contacts:export',
      }) : null,
      button({ label: t(state, 'إنهاء العرض', 'Exit'), act: 'live-supervisor-exit', variant: 'ghost', small: true }),
    ]),
  ]);
}

function supervisorMetric(label: string, value: number): HTMLElement {
  return h('span', { class: 'inbox-supervisor-banner__metric' }, [
    h('span', { class: 'inbox-supervisor-banner__metric-label' }, [label]),
    h('strong', {}, [String(value)]),
  ]);
}

function countOf(resource: Resource<readonly unknown[]>): number | undefined {
  return resource.status === 'ready' ? resource.value.length : undefined;
}

/** What a folded panel header says about its contents: how many, when any. */
function foldedCount(resource: Resource<readonly unknown[]>): string | undefined {
  const count = rowsOf(resource).length;
  return count === 0 ? undefined : String(count);
}

function lineLabel(state: AppState, line: InboxLine, lines: readonly InboxLine[]): string {
  const matchingNames = lines.filter((candidate) => candidate.label === line.label && candidate.channel === line.channel);
  const label = matchingNames.length > 1 ? `${line.label} · …${line.assetSuffix}` : line.label;
  return `${CHANNEL_NAMES[line.channel]?.[state.lang] ?? line.channel} · ${label}`;
}

function inboxLinePicker(state: AppState, live: LiveState): HTMLElement {
  const lines = rowsOf(live.inboxLines);
  const selected = simpleFilterValue(live.inboxQuery, 'connection_id');
  const line = lines.find((option) => option.id === selected);
  const opened = state.openMenu === 'inbox-lines';
  return h('div', { class: 'menu-anchor inbox-lines' }, [
    button({ label: line === undefined ? t(state, 'فلتر الإنبوكس', 'Filter by inbox') : lineLabel(state, line, lines),
      icon: 'filter', act: 'live-inbox-lines', variant: 'ghost', small: true, expanded: opened, haspopup: 'dialog' }),
    opened ? h('div', { class: 'popover inbox-lines__options', role: 'dialog', 'data-overlay': 'popover', 'aria-label': t(state, 'اختار إنبوكس', 'Choose an inbox') }, [
      button({ label: t(state, 'كل الإنبوكسات', 'All inboxes'), act: 'live-inbox-line-pick', arg: '', pressed: selected === '', variant: 'ghost', small: true }),
      live.inboxLines.status === 'loading' ? h('p', { role: 'status' }, [t(state, 'جاري التحميل…', 'Loading inboxes…')]) : null,
      live.inboxLines.status === 'error' ? h('p', { role: 'alert' }, [live.inboxLines.error.message]) : null,
      ...lines.map((option) => button({ label: lineLabel(state, option, lines), act: 'live-inbox-line-pick', arg: option.id,
        pressed: selected === option.id, variant: 'ghost', small: true })),
    ]) : null,
  ]);
}

function inboxFilters(state: AppState, live: LiveState): HTMLElement {
  const search = state.dialogForm['inboxFilterCatalogueSearch'] ?? '';
  const unassigned = state.inboxQueue === 'unassigned';
  const definitions = INBOX_FILTER_CATALOGUE.filter((definition) => definition.inbox &&
    (!unassigned || definition.key === 'priority' || definition.key === 'channel' || definition.key === 'label_id') &&
    filterLabel(state, definition).toLowerCase().includes(search.toLowerCase()));
  const selected = definitions.find((definition) => definition.key === state.dialogForm['inboxFilterKey']);
  const selectedField = selected?.key === 'custom_field'
    ? rowsOf(live.customFields).find((field) => field.id === (state.dialogForm['inboxFilterFieldId'] ?? ''))
    : undefined;
  const operators = unassigned ? ['eq'] : selected?.key === 'custom_field' ? customFieldOperators(selectedField?.type) : selected?.operators ?? [];
  const requestedOperator = state.dialogForm['inboxFilterOperator'] ?? '';
  const operator = operators.includes(requestedOperator) ? requestedOperator : operators[0] ?? '';
  const row = (label: string, control: HTMLElement): HTMLElement => h('label', { class: 'field field--row' }, [h('span', { class: 'field__label' }, [label]), control]);
  return h('div', { class: 'popover inbox-filter-popover', role: 'dialog', 'data-overlay': 'popover', 'data-trap': 'mobile-inbox-filters', 'aria-label': t(state, 'تصفية المحادثات', 'Filter conversations') }, [
    h('div', { class: 'inbox-filter-popover__head' }, [
      h('strong', {}, [t(state, 'الفلاتر', 'Filters')]),
      button({ icon: 'close', act: 'close-menu', variant: 'ghost', small: true, title: t(state, 'إغلاق الفلاتر', 'Close filters') }),
    ]),
    h('input', { class: 'input input--sm', type: 'search', value: search, placeholder: t(state, 'ابحث عن فلتر', 'Find a filter'), 'data-act': 'form-toggle', 'data-form': 'inboxFilterCatalogueSearch' }),
    ...(definitions.length === 0 ? [h('p', { class: 'empty-copy' }, [t(state, 'لا يوجد فلتر مطابق.', 'No matching filter.')])] : [
      row(t(state, 'الحقل', 'Field'), selectControl({ act: 'form-toggle', form: 'inboxFilterKey', value: selected?.key ?? '', options: [
        { value: '', label: t(state, 'اختر الفلتر', 'Choose a filter') },
        ...definitions.map((definition) => ({ value: definition.key, label: filterLabel(state, definition) })),
      ] })),
      ...(selected === undefined ? [] : [
      row(t(state, 'المطابقة', 'Match'), selectControl({ act: 'form-toggle', form: 'inboxFilterOperator', value: operator, options: operators.map((value) => ({ value, label: operatorLabel(state, value) })) })),
      filterValueEditor(state, live, selected, operator),
      ]),
      button({ label: t(state, 'إضافة فلتر', 'Add filter'), act: 'live-inbox-filter-apply', variant: 'primary', small: true, disabled: live.busy !== null || selected === undefined || (selected.key === 'custom_field' && selectedField === undefined) || (operator !== 'is_set' && operator !== 'is_not_set' && (state.dialogForm['inboxFilterValue'] ?? '').trim() === '') }),
    ]),
  ]);
}

function inboxSearch(state: AppState, live: LiveState): HTMLElement {
  // Working while the lists are read for a new search: the rows stay, and the
  // magnifier turns into a spinner so the wait has a visible owner.
  const searching = live.inboxPending && live.inboxQuery.search !== null;
  return h('div', { class: 'inbox-search', 'aria-busy': searching ? 'true' : 'false' }, [
    searching
      ? h('span', { class: 'spinner inbox-search__spinner', role: 'status', 'aria-label': t(state, 'جارٍ البحث', 'Searching') })
      : icon('search', 16),
    h('input', {
      class: 'inbox-search__input', type: 'search', value: live.inboxSearchDraft,
      placeholder: t(state, 'ابحث بالاسم أو الهاتف أو المعرّف', 'Search name, phone or ID'),
      'aria-label': t(state, 'بحث في المحادثات', 'Search conversations'), 'data-act': 'live-inbox-search',
    }),
    live.inboxSearchDraft === '' ? null : button({ icon: 'close', act: 'live-inbox-search', arg: '', variant: 'ghost', small: true, title: t(state, 'مسح البحث', 'Clear search') }),
  ]);
}

function activeFilterChips(state: AppState, live: LiveState): Child {
  if (live.inboxQuery.filters.length === 0) return null;
  return h('div', { class: 'inbox-filter-chips', role: 'list', 'aria-label': t(state, 'الفلاتر المطبقة', 'Applied filters') }, [
    ...live.inboxQuery.filters.map((filter, index) => h('span', { class: 'inbox-filter-chip', role: 'listitem' }, [
      filterDescription(state, live, filter),
      button({ icon: 'close', act: 'live-inbox-filter-remove', arg: String(index), variant: 'ghost', small: true, title: t(state, 'إزالة الفلتر', 'Remove filter') }),
    ])),
    button({ label: t(state, 'مسح الكل', 'Clear all'), act: 'live-inbox-filter-clear', variant: 'ghost', small: true }),
  ]);
}

function filterValueEditor(state: AppState, live: LiveState, definition: InboxFilterDefinition, operator: string): HTMLElement | null {
  if (operator === 'is_set' || operator === 'is_not_set') return null;
  const form = state.dialogForm;
  const key = 'inboxFilterValue';
  const row = (label: string, control: HTMLElement): HTMLElement => h('label', { class: 'field field--row' }, [h('span', { class: 'field__label' }, [label]), control]);
  if (definition.key === 'custom_field') {
    const fields = rowsOf(live.customFields).filter((field) => field.target === 'conversation' && field.state === 'active');
    const selectedField = fields.find((field) => field.id === (form['inboxFilterFieldId'] ?? ''));
    return h('div', { class: 'filter-value-editor' }, [
      row(t(state, 'الحقل المخصص', 'Custom field'), selectControl({ act: 'form-toggle', form: 'inboxFilterFieldId', value: form['inboxFilterFieldId'] ?? '', options: [{ value: '', label: t(state, 'اختر حقلاً', 'Choose a field') }, ...fields.map((field) => ({ value: field.id, label: field.name }))] })),
      selectedField === undefined
        ? h('p', { class: 'field__hint' }, [t(state, 'اختر حقلاً لإظهار قيمة مناسبة لنوعه.', 'Choose a field to show the value control for its type.')])
        : customFieldValueControl(state, selectedField.type, selectedField.options, key),
    ]);
  }
  return valueControl(state, live, definition, key);
}

/** Only operators the server validates for this typed custom field. */
function customFieldOperators(type: string | undefined): readonly string[] {
  if (type === 'boolean') return ['eq', 'neq', 'is_set', 'is_not_set'];
  if (type === 'number' || type === 'date' || type === 'single_select') return ['eq', 'neq', 'is_set', 'is_not_set'];
  if (type === 'text' || type === 'email' || type === 'phone') return ['eq', 'contains', 'is_set', 'is_not_set'];
  // Multi-select has no comparison semantics in the API yet; existence tests
  // remain useful and, unlike a guessed containment query, are unambiguous.
  if (type === 'multi_select') return ['is_set', 'is_not_set'];
  return ['eq', 'is_set', 'is_not_set'];
}

function customFieldValueControl(state: AppState, type: string, options: readonly string[], key: string): HTMLElement {
  const value = state.dialogForm[key] ?? '';
  const ariaLabel = t(state, 'قيمة الفلتر', 'Filter value');
  if (type === 'boolean') return selectControl({ act: 'form', form: key, value, ariaLabel, options: [{ value: '', label: t(state, 'اختر', 'Choose') }, { value: 'true', label: t(state, 'نعم', 'Yes') }, { value: 'false', label: t(state, 'لا', 'No') }] });
  if (type === 'single_select') return selectControl({ act: 'form', form: key, value, ariaLabel, options: [{ value: '', label: t(state, 'اختر', 'Choose') }, ...options.map((option) => ({ value: option, label: option }))] });
  const inputType = type === 'date' ? 'date' : type === 'number' ? 'number' : type === 'email' ? 'email' : type === 'phone' ? 'tel' : 'text';
  return h('input', { class: 'input', type: inputType, value, placeholder: t(state, 'القيمة', 'Value'), 'aria-label': ariaLabel, 'data-act': 'form', 'data-form': key, dir: inputType === 'text' ? undefined : 'ltr' });
}

function valueControl(state: AppState, live: LiveState, definition: InboxFilterDefinition, key: string): HTMLElement {
  const value = state.dialogForm[key] ?? '';
  const ariaLabel = t(state, 'قيمة الفلتر', 'Filter value');
  const enumValues = enumOptions(state, definition.key);
  if (definition.valueType === 'boolean') return selectControl({ act: 'form', form: key, value, ariaLabel, options: [{ value: '', label: t(state, 'اختر', 'Choose') }, { value: 'true', label: t(state, 'نعم', 'Yes') }, { value: 'false', label: t(state, 'لا', 'No') }] });
  if (enumValues !== null) return selectControl({ act: 'form', form: key, value, ariaLabel, options: [{ value: '', label: t(state, 'اختر', 'Choose') }, ...enumValues] });
  const picked = pickerOptions(live, definition);
  if (definition.valueType === 'label_id' && (state.dialogForm['inboxFilterOperator'] === 'in' || state.dialogForm['inboxFilterOperator'] === 'not_in')) {
    const selected = new Set(value.split(',').filter(Boolean));
    return h('div', { class: 'inbox-filter-picker', role: 'group', 'aria-label': t(state, 'اختر التصنيفات', 'Choose labels') }, [
      ...picked!.map((option) => button({
        label: option.label,
        act: 'live-inbox-filter-value-toggle',
        arg: option.value,
        variant: selected.has(option.value) ? 'primary' : 'ghost',
        small: true,
        pressed: selected.has(option.value),
      })),
    ]);
  }
  if (picked !== null) return selectControl({ act: 'form', form: key, value, ariaLabel, disabled: picked.length === 0, options: [{ value: '', label: picked.length === 0 ? t(state, 'لا توجد قيم متاحة', 'No available values') : t(state, 'اختر', 'Choose') }, ...picked] });
  return h('input', { class: 'input', type: definition.valueType === 'date' ? 'date' : 'text', value, placeholder: t(state, 'القيمة', 'Value'), 'aria-label': ariaLabel, 'data-act': 'form', 'data-form': key, dir: definition.valueType === 'text' || definition.valueType === 'custom_field' ? undefined : 'ltr' });
}

/** Converts server-backed resources into labels before they reach a picker. */
function pickerOptions(live: LiveState, definition: InboxFilterDefinition): readonly { readonly value: string; readonly label: string }[] | null {
  if (definition.valueType === 'membership_id') {
    const people = rowsOf(live.people).filter((person) => person.status === 'active');
    return people.map((person) => ({ value: person.membership_id, label: personLabel(person, people) }));
  }
  if (definition.valueType === 'team_id') {
    return rowsOf(live.teams).filter((team) => !team.archived).map((team) => ({ value: team.id, label: team.name }));
  }
  if (definition.valueType === 'connection_id') {
    return rowsOf(live.connections).filter((connection) => connection.disconnected_at === null).map((connection) => ({ value: connection.id, label: connection.display_name }));
  }
  if (definition.valueType === 'label_id') {
    return rowsOf(live.labels).filter((label) => label.state === 'active').map((label) => ({ value: label.id, label: label.name }));
  }
  if (definition.valueType === 'campaign_id') {
    return rowsOf(live.campaigns).map((campaign) => ({ value: campaign.id, label: campaign.name }));
  }
  return null;
}

function enumOptions(state: AppState, key: string): readonly { readonly value: string; readonly label: string }[] | null {
  if (key === 'status') return ['open', 'pending', 'snoozed', 'resolved'].map((value) => ({ value, label: value }));
  if (key === 'priority') return ['urgent', 'high', 'normal', 'low'].map((value) => ({ value, label: phrase(state, { urgent: { ar: 'عاجلة', en: 'Urgent' }, high: { ar: 'مرتفعة', en: 'High' }, normal: { ar: 'عادية', en: 'Normal' }, low: { ar: 'منخفضة', en: 'Low' } }, value) }));
  if (key === 'channel') return ['whatsapp', 'messenger', 'instagram', 'web_chat', 'custom'].map((value) => ({ value, label: phrase(state, CHANNEL_NAMES, value) }));
  if (key === 'assignment_state') return [{ value: 'assigned', label: t(state, 'مسندة', 'Assigned') }, { value: 'unassigned', label: t(state, 'غير مسندة', 'Unassigned') }];
  return null;
}

function filterLabel(state: AppState, definition: InboxFilterDefinition): string {
  const labels: Readonly<Record<InboxFilterDefinition['key'], readonly [string, string]>> = {
    status: ['الحالة', 'Status'], assignment_state: ['الإسناد', 'Assignment'], assigned_agent_id: ['الوكيل', 'Agent'], team_id: ['الفريق', 'Team'], channel: ['القناة', 'Channel'], connection_id: ['الإنبوكس', 'Inbox'], label_id: ['التصنيف', 'Label'], priority: ['الأولوية', 'Priority'], unread: ['القراءة', 'Read state'], unreplied: ['بانتظار رد', 'Awaiting reply'], created_at: ['تاريخ الإنشاء', 'Created'], last_activity_at: ['آخر نشاط', 'Last activity'], waiting_since: ['بانتظار منذ', 'Waiting since'], customer_name: ['اسم العميل', 'Customer name'], customer_phone: ['هاتف العميل', 'Customer phone'], collaborator_id: ['متعاون', 'Collaborator'], participant_id: ['مشارك', 'Participant'], handoff_target_id: ['تحويل إلى', 'Handoff target'], campaign_id: ['الحملة', 'Campaign'],
    campaign_seen: ['قرأ رسالة الحملة', 'Read campaign message'],
    campaign_replied: ['ردّ على الحملة', 'Replied to campaign'],
    campaign_seen_without_reply: ['قرأ رسالة الحملة ولم يردّ', 'Read campaign message without replying'],
    custom_field: ['حقل مخصص', 'Custom field'],
  };
  const label = labels[definition.key];
  return t(state, label[0], label[1]);
}

function operatorLabel(state: AppState, operator: string): string {
  const labels: Record<string, readonly [string, string]> = { eq: ['يساوي', 'is'], neq: ['لا يساوي', 'is not'], in: ['ضمن', 'is any of'], not_in: ['ليس ضمن', 'is none of'], contains: ['يتضمن', 'contains'], before: ['قبل', 'before'], after: ['بعد', 'after'], is_set: ['موجود', 'is set'], is_not_set: ['غير موجود', 'is not set'] };
  const label = labels[operator];
  return label === undefined ? operator : t(state, label[0], label[1]);
}

function filterDescription(state: AppState, live: LiveState, filter: InboxFilter): string {
  const definition = INBOX_FILTER_CATALOGUE.find((entry) => entry.key === filter.key);
  const name = definition === undefined ? filter.key : filterLabel(state, definition);
  const values = filter.value === undefined ? [] : Array.isArray(filter.value) ? filter.value : [String(filter.value)];
  const value = values.map((entry) => filterValueLabel(state, live, filter, entry)).join(filter.key === 'label_id' ? ' + ' : ', ');
  const operator = filter.key === 'label_id' && filter.operator === 'in'
    ? t(state, 'تطابق جميع التصنيفات', 'matches all labels')
    : operatorLabel(state, filter.operator);
  if (definition?.valueType === 'campaign_id' && filter.key !== 'campaign_id') return `${name} · ${value}`;
  return `${name} ${operator}${value === '' ? '' : ` ${value}`}`;
}

function filterValueLabel(state: AppState, live: LiveState, filter: InboxFilter, value: string): string {
  if (filter.key === 'assigned_agent_id' || filter.key === 'collaborator_id' || filter.key === 'participant_id' || filter.key === 'handoff_target_id') {
    const people = rowsOf(live.people);
    const person = people.find((entry) => entry.membership_id === value);
    return person === undefined ? pendingValue() : personLabel(person, people);
  }
  if (filter.key === 'team_id') return rowsOf(live.teams).find((team) => team.id === value)?.name ?? pendingValue();
  if (filter.key === 'connection_id') {
    const lines = rowsOf(live.inboxLines);
    const line = lines.find((option) => option.id === value);
    if (line !== undefined) return lineLabel(state, line, lines);
    return rowsOf(live.connections).find((connection) => connection.id === value)?.display_name ?? pendingValue();
  }
  if (filter.key === 'label_id') return rowsOf(live.labels).find((label) => label.id === value)?.name ?? pendingValue();
  if (INBOX_FILTER_CATALOGUE.some((definition) => definition.key === filter.key && definition.valueType === 'campaign_id')) return rowsOf(live.campaigns).find((campaign) => campaign.id === value)?.name ?? pendingValue();
  return value;
}

/**
 * A member as people know them: by name, with the email only where two share a
 * name or no name was given, so the right person is still told apart.
 */
function personLabel(person: Person, people: readonly Person[]): string {
  const name = person.display_name?.trim() ?? '';
  if (name === '') return person.email;
  const shared = people.some((other) => other.membership_id !== person.membership_id && other.display_name?.trim() === name);
  return shared ? `${name} · ${person.email}` : name;
}

/** The fallback avoids leaking opaque query identifiers into the visual UI. */
function pendingValue(): string { return '…'; }

function savedViewsMenu(state: AppState, live: LiveState): HTMLElement {
  const views = live.savedViews.status === 'ready' ? live.savedViews.value : [];
  return h('div', { class: 'popover inbox-saved-views', role: 'group', 'data-overlay': 'popover', 'aria-label': t(state, 'العروض المحفوظة', 'Saved views') }, [
    ...views.map((view) => button({ label: view.name, act: 'live-inbox-saved-view-apply', arg: view.id, variant: view.id === live.selectedSavedViewId ? 'primary' : 'ghost', small: true })),
    views.length === 0 ? h('p', { class: 'empty-copy' }, [t(state, 'لا توجد عروض محفوظة.', 'No saved views yet.')]) : null,
    button({ label: t(state, 'حفظ العرض الحالي', 'Save current view'), act: 'dialog', arg: 'saved-inbox-view:create', variant: 'default', small: true }),
    live.selectedSavedViewId === null ? null : h('div', { class: 'inbox-saved-views__actions' }, [
      button({ label: t(state, 'تحديث', 'Update'), act: 'dialog', arg: 'saved-inbox-view:update', variant: 'ghost', small: true }),
      button({ label: t(state, 'حذف', 'Delete'), act: 'live-inbox-saved-view-retire', arg: live.selectedSavedViewId, variant: 'danger', small: true }),
    ]),
  ]);
}

function queueList(state: AppState, live: LiveState): Child {
  return listBody(
    state,
    live.unassigned,
    {
      title: t(state, 'لا توجد محادثات بانتظار الاستلام', 'Nothing waiting to be claimed'),
      body: t(state, 'ستظهر هنا المحادثات الجديدة في صناديقك.', 'New conversations in your inboxes appear here.'),
    },
    (cards) => h('div', { class: 'convlist', role: 'list' }, cards.map((card) => queueRow(state, live, card))),
  );
}

function mineList(state: AppState, live: LiveState): Child {
  return listBody(
    state,
    live.conversations,
    archivedView(live)
      ? {
          title: t(state, 'لا توجد محادثات مؤرشفة', 'No archived conversations'),
          body: t(state, 'تظهر هنا المحادثات بعد أرشفتها، ويمكنك إرجاعها إلى الصندوق من هنا.', 'Conversations appear here once archived, and can be brought back to the inbox from here.'),
        }
      : {
          title: state.inboxQueue === 'all' ? t(state, 'لا توجد محادثات في هذا العرض', 'No conversations in this view') : t(state, 'لا توجد محادثات مسندة إليك', 'Nothing assigned to you'),
          body: state.inboxQueue === 'all' ? t(state, 'ستظهر هنا المحادثات المسموح لك برؤيتها عبر صناديقك.', 'Conversations you may access across your inboxes appear here.') : t(state, 'استلم محادثة من «غير مسندة» لتبدأ.', 'Claim one from Unassigned to start.'),
        },
    (rows) => h('div', { class: 'convlist', role: 'list' }, [
      ...(archivedView(live) ? archivedRows(state, live, rows) : rows.map((conversation) => conversationRow(state, live, conversation))),
      live.inboxNextCursor === null ? null : h('div', { class: 'inbox-more' }, [
        button({ label: t(state, 'تحميل المزيد', 'Load more'), act: 'live-inbox-load-more', variant: 'ghost', small: true, busy: live.busy === 'inbox-load-more' }),
      ]),
    ]),
  );
}

function archivedView(live: LiveState): boolean {
  return live.inboxQuery.filters.some((filter) => filter.key === 'status' && filter.value === 'archived');
}

/**
 * The archive, worked through in bulk: each row can be ticked, all of them at
 * once, and the ticked ones brought back into the inbox — or deleted, by
 * those who hold the retention key.
 */
function archivedRows(state: AppState, live: LiveState, rows: readonly Conversation[]): readonly Child[] {
  const chosen = live.archivedSelection.filter((id) => rows.some((row) => row.id === id));
  const all = chosen.length === rows.length;
  const tick = (checked: boolean | 'mixed', arg: string, label: string): HTMLElement => h('button', {
    type: 'button',
    class: 'archived__tick',
    role: 'checkbox',
    'aria-checked': String(checked),
    'aria-label': label,
    'data-act': 'live-archived-tick',
    'data-arg': arg,
  }, [checked === true ? icon('check', 12) : checked === 'mixed' ? h('span', { class: 'archived__dash' }) : null]);
  return [
    h('div', { class: 'archived__bar', role: 'toolbar', 'aria-label': t(state, 'المحادثات المؤرشفة', 'Archived conversations') }, [
      tick(all ? true : chosen.length === 0 ? false : 'mixed', all ? '' : rows.map((row) => row.id).join(','), t(state, 'تحديد الكل', 'Select all')),
      h('span', { class: 'archived__count' }, [chosen.length === 0
        ? t(state, 'حدّد محادثات', 'Select conversations')
        : t(state, `${String(chosen.length)} محددة`, `${String(chosen.length)} selected`)]),
      button({ label: t(state, 'إرجاع للصندوق', 'Back to inbox'), icon: 'restore', act: 'live-archived-restore', small: true, disabled: chosen.length === 0, busy: live.busy === 'archived-restore' }),
      hasPermission(live, 'retention.manage')
        ? button({ label: t(state, 'حذف', 'Delete'), icon: 'trash', act: 'dialog', arg: 'archived-delete', small: true, variant: 'danger', disabled: chosen.length === 0 })
        : null,
    ]),
    ...rows.map((conversation) => h('div', { class: 'archived__row' }, [
      tick(chosen.includes(conversation.id), toggled(chosen, conversation.id), t(state, 'تحديد المحادثة', 'Select conversation')),
      conversationRow(state, live, conversation),
    ])),
  ];
}

function listBody<T>(
  state: AppState,
  resource: Resource<readonly T[]>,
  empty: { title: string; body: string },
  render: (rows: readonly T[]) => Child,
): Child {
  if (resource.status === 'idle' || resource.status === 'loading') {
    return skeleton(state, 6);
  }
  if (resource.status === 'error') {
    return errorState(state, resource.error, 'live-inbox-reload');
  }
  if (resource.value.length === 0) {
    return emptyState({ icon: 'inboxEmpty', title: empty.title, body: empty.body });
  }
  return render(resource.value);
}

/**
 * The cue a row carries for priority: nothing for ordinary work. A priority
 * this build has no word for is shown as itself rather than hidden.
 */
function priorityCue(state: AppState, priority: string): Child {
  return priority === 'normal' || priority === 'low' ? null : priorityBadge(state, priority);
}

/** A Meta sender ID is an opaque routing key, never a customer name. */
function customerLabel(state: AppState, channel: string, peerIdentity: string, name?: string | null): string {
  if (channel === 'messenger' || channel === 'instagram') {
    if (name && name !== peerIdentity) return name;
    return channel === 'messenger'
      ? t(state, 'عميل ماسنجر', 'Messenger customer')
      : t(state, 'عميل إنستجرام', 'Instagram customer');
  }
  return name || peerIdentity;
}

/**
 * A queue card. Everything on it came from the server's projection; there is
 * no snippet because there is no snippet to render.
 */
function queueRow(state: AppState, live: LiveState, card: QueueCard): HTMLElement {
  return h('article', { class: 'convrow convrow--card', role: 'listitem', 'data-conversation': card.id }, [
    avatar({ initials: initials(card.contactDisplayName ?? ''), channel: card.channel, seed: card.contactDisplayName ?? card.id }),
    h('div', { class: 'convrow__main' }, [
      h('div', { class: 'convrow__line' }, [
        h('span', { class: 'convrow__name' }, [isolated(card.contactDisplayName || (card.channel === 'messenger' ? t(state, 'عميل ماسنجر', 'Messenger customer') : card.channel === 'instagram' ? t(state, 'عميل إنستجرام', 'Instagram customer') : card.maskedLabel))]),
        h('span', { class: 'convrow__time' }, [
          // A conversation opened by an outbound message has nobody waiting on
          // it, and the row says so rather than showing a made-up duration.
          card.waitingSinceAt === null
            ? t(state, 'لم ينتظر بعد', 'Not waiting')
            : relativeTime(card.waitingSinceAt, state.clock, state.lang),
        ]),
      ]),
      h('div', { class: 'convrow__line convrow__meta' }, [
        h('span', { class: 'convrow__where' }, [`${phrase(state, CHANNEL_NAMES, card.channel)} · ${card.inboxLabel}`]),
        // Pending and snoozed work also waits here once nobody holds it.
        card.status === 'open' ? null : statusBadge(state, card.status),
        priorityCue(state, card.priority),
      ]),
    ]),
    card.readable ? button({
      icon: 'eye', title: t(state, 'فتح المحادثة', 'View conversation'),
      act: 'live-inbox-open', arg: card.id, variant: 'ghost', small: true,
    }) : null,
    !card.claimable && card.readable ? null : button({
      label: t(state, 'استلام', 'Claim'),
      act: 'live-inbox-claim',
      // The version travels with the click, so the claim carries the version
      // this agent actually saw (IAM-13).
      arg: `${card.id}:${String(card.version)}`,
      small: true,
      busy: live.busy === `claim:${card.id}`,
      disabled: !card.claimable,
      extraClass: 'convrow__claim',
    }),
  ]);
}

function conversationRow(state: AppState, live: LiveState, conversation: Conversation): HTMLElement {
  const open = live.openConversationId === conversation.id;
  const customerName = customerLabel(state, conversation.channel, conversation.peerIdentity, conversation.contactDisplayName);
  // `unread` is this caller's own bookkeeping. A row with no answer is not
  // marked: absent is not the same as read.
  const unread = conversation.unread === true;
  return h(
    'button',
    {
      type: 'button',
      class: unread ? 'convrow convrow--record convrow--unread' : 'convrow convrow--record',
      role: 'listitem',
      'data-act': 'live-inbox-open',
      'data-arg': conversation.id,
      'data-conversation': conversation.id,
      'aria-current': open ? 'true' : 'false',
    },
    [
      avatar({ initials: initials(customerName), channel: conversation.channel, seed: customerName }),
      h('span', { class: 'convrow__main' }, [
        h('span', { class: 'convrow__line' }, [
          h('span', { class: 'convrow__name' }, [isolated(customerName)]),
          h('span', { class: 'convrow__time' }, [relativeTime(conversation.lastActivityAt, state.clock, state.lang)]),
        ]),
        // What the customer said comes first: it is what decides which row to open.
        conversation.lastMessagePreview
          ? h('span', { class: 'convrow__preview' }, [isolated(conversation.lastMessagePreview)])
          : null,
        h('span', { class: 'convrow__line convrow__meta' }, [
          h('span', { class: 'convrow__where' }, [`${phrase(state, CHANNEL_NAMES, conversation.channel)} · ${conversation.inboxLabel}`]),
          conversation.status === 'open' ? null : statusBadge(state, conversation.status),
          priorityCue(state, conversation.priority),
          unread
            ? h('span', { class: 'convrow__dot' }, [h('span', { class: 'visually-hidden' }, [t(state, 'غير مقروءة', 'Unread')])])
            : null,
        ]),
        h('span', { class: 'convrow__assignee' }, [icon('user', 12), conversation.assigneeMembershipId === null ? t(state,'غير مسندة','Unassigned') : t(state,`مسندة إلى ${conversation.assigneeName || 'موظف'}`,`Assigned to ${conversation.assigneeName || 'an agent'}`)]),
      ]),
    ],
  );
}

/* ----------------------------------------------------------------- thread -- */

function threadZone(state: AppState, children: readonly Child[]): HTMLElement {
  return h('section', { class: 'zone zone--thread thread', 'aria-label': t(state, 'المحادثة', 'Conversation') }, children);
}

function listToggle(state: AppState): HTMLElement {
  return button({
    icon: 'inbox',
    act: 'list',
    variant: 'ghost',
    small: true,
    expanded: state.listOpen,
    title: t(state, 'قائمة المحادثات', 'Conversation list'),
    extraClass: 'thread__listtoggle',
  });
}

function renderThreadZone(state: AppState, live: LiveState): HTMLElement {
  if (live.openConversationId === null) {
    return threadZone(state, [
      h('div', { class: 'thread__placeholder' }, [
        emptyState({
          icon: 'chat',
          title: t(state, 'اختر محادثة', 'Choose a conversation'),
          body: t(state, 'افتح محادثة من القائمة لقراءة سجلها والرد عليها.', 'Open one from the list to read its history and reply.'),
          action: { label: t(state, 'عرض المحادثات', 'Show conversations'), act: 'list' },
        }),
      ]),
    ]);
  }
  if (live.openConversation.status === 'error') {
    return threadZone(state, [
      h('div', { class: 'thread__placeholder' }, [
        // A permission loss here is a normal outcome of routing — a handoff or
        // a reassignment moves a conversation away — so it is named as such.
        live.lostAccess && isDenial(live.openConversation.error)
          ? movedAway(state)
          : errorState(state, live.openConversation.error, 'live-inbox-reload'),
      ]),
    ]);
  }
  if (live.openConversation.status !== 'ready') {
    return threadZone(state, [h('div', { class: 'thread__body' }, [messageSkeleton(state)])]);
  }

  const conversation = live.openConversation.value;
  const supervisorMode = live.supervisorAgentId !== null;
  return threadZone(state, [
    threadHeader(state, live, conversation, supervisorMode),
    supervisorMode ? null : lifecycleForm(state, live, conversation),
    lifecycleNotice(state, conversation),
    timelineView(state, live, conversation),
    // An archived conversation is immutable, so it gets no composer. The notice
    // above says why; a disabled box would say only that something is wrong.
    conversation.status === 'archived' || supervisorMode ? null : composer(state, live, conversation),
  ]);
}

function threadHeader(state: AppState, live: LiveState, conversation: Conversation, supervisorMode: boolean): HTMLElement {
  const customerName = customerLabel(state, conversation.channel, conversation.peerIdentity,
    conversation.contactDisplayName || (live.openContact.status === 'ready' ? live.openContact.value.displayName : null));
  return h('header', { class: 'thread__header' }, [
    listToggle(state),
    avatar({ initials: initials(customerName), channel: conversation.channel, seed: customerName }),
    h('div', { class: 'thread__names' }, [
      h('h2', { class: 'thread__name' }, [isolated(customerName)]),
      h('p', { class: 'thread__sub' }, [
        `${phrase(state, CHANNEL_NAMES, conversation.channel)} · ${conversation.inboxLabel}`,
        conversation.assigneeName ? h('span', {class:'thread__assignee'},[t(state,`مسندة إلى ${conversation.assigneeName}`,`Assigned to ${conversation.assigneeName}`)]) : null,
      ]),
    ]),
    h('div', { class: 'thread__badges' }, [
      statusBadge(state, conversation.status),
      conversation.priority === 'normal' ? null : priorityBadge(state, conversation.priority),
    ]),
    h('div', { class: 'thread__toolbar' }, [
      supervisorMode || conversation.capabilities?.close === false ? h('span', { class: 'badge badge--neutral' }, [t(state, 'قراءة فقط', 'Read-only')]) : lifecycleControls(state, live, conversation),
      supervisorMode ? null : button({
        icon: 'mail', act: 'live-inbox-mark-unread', variant: 'ghost', small: true,
        title: t(state, 'تحديد كغير مقروءة', 'Mark unread'),
      }),
      button({
        icon: 'panel',
        act: 'panel',
        variant: 'ghost',
        small: true,
        pressed: state.panelOpen,
        title: t(state, 'تفاصيل العميل', 'Customer details'),
        extraClass: 'thread__paneltoggle thread__paneltoggle--inline',
      }),
      button({
        icon: 'panel',
        act: 'panel-drawer',
        variant: 'ghost',
        small: true,
        expanded: state.panelDrawer,
        title: t(state, 'تفاصيل العميل', 'Customer details'),
        extraClass: 'thread__paneltoggle thread__paneltoggle--drawer',
      }),
    ]),
  ]);
}

function timelineView(state: AppState, live: LiveState, conversation: Conversation): Child {
  const channel = conversation.channel;
  const timeline = live.timeline;
  if (timeline.status === 'idle' || timeline.status === 'loading') {
    return h('div', { class: 'thread__body' }, [messageSkeleton(state)]);
  }
  if (timeline.status === 'error') {
    return h('div', { class: 'thread__body' }, [errorState(state, timeline.error, 'live-inbox-reload')]);
  }
  if (timeline.value.length === 0) {
    return h('div', { class: 'thread__body' }, [
      emptyState({
        icon: 'chat',
        title: t(state, 'لا توجد رسائل بعد', 'No messages yet'),
        body: t(state, 'ستظهر الرسائل هنا فور وصولها.', 'Messages appear here as they arrive.'),
      }),
    ]);
  }
  const inferredReadIds = inferredWhatsAppReadIds(channel, timeline.value);
  const canQuote = channel === 'whatsapp' && conversation.serviceWindow?.status === 'open'
    && conversation.status !== 'archived' && conversation.assigneeMembershipId !== null
    && conversation.capabilities?.reply !== false && live.supervisorAgentId === null
    && live.attachmentDraft === null && voiceDraft(live) === null;
  const items: Child[] = [];
  let lastDay = '';
  for (const message of timeline.value) {
    const day = dayLabel(message.at, state.clock, state.lang);
    if (day !== lastDay) {
      items.push(h('div', { class: 'daysep', role: 'separator' }, [h('span', {}, [day])]));
      lastDay = day;
    }
    items.push(messageBubble(state, message, channel, inferredReadIds.has(message.id), canQuote));
  }
  return h(
    'div',
    {
      class: 'thread__body',
      // A scrollable region has to be reachable by keyboard, and a conversation
      // that grows while it is on screen is a log.
      role: 'log',
      tabindex: '0',
      'data-scroll': 'timeline',
      // Opens at the latest message, follows new ones while the reader is at
      // the end, and keeps their place when older ones load (app.ts).
      'data-scroll-end': 'true',
      'data-scroll-key': live.openConversationId,
      'data-scroll-anchor': (timeline.value[0] as TimelineMessage).id,
      'aria-label': t(state, 'سجل المحادثة', 'Conversation log'),
    },
    [
      live.timelineCursor === null
        ? null
        : h('div', { class: 'thread__older' }, [
            button({
              label: t(state, 'تحميل الرسائل الأقدم', 'Load older messages'),
              act: 'live-inbox-older',
              small: true,
              variant: 'ghost',
              busy: live.busy === 'load-older',
            }),
          ]),
      ...items,
    ],
  );
}

function messageBubble(state: AppState, message: TimelineMessage, channel: string, inferredRead: boolean, canQuote: boolean): HTMLElement {
  if (message.direction === 'reaction') {
    const removed = message.reaction_action === 'unreact';
    return h('article', { class: 'msg msg--reaction', 'data-message': message.id }, [
      h('span', { class: 'msg__reaction', dir: 'auto' }, [
        removed
          ? t(state, `أزال العميل تفاعله ${message.text ?? ''}`, `Customer removed reaction ${message.text ?? ''}`)
          : t(state, `تفاعل العميل ${message.text ?? ''}`, `Customer reacted ${message.text ?? ''}`),
      ]),
      h('time', { datetime: message.at, class: 'msg__reaction-time' }, [clockTime(message.at, state.lang)]),
    ]);
  }
  const stored = message.direction === 'out' && Array.isArray(message.attachments)
    ? message.attachments.find((item): item is { storedMedia: true; filename: string; type: string; isVoice: boolean } =>
        item !== null && typeof item === 'object' && 'storedMedia' in item && item.storedMedia === true)
    : undefined;
  const tenantId = currentTenantId(state.live);
  const mediaBase = stored !== undefined && tenantId !== null && state.live.openConversationId !== null && /^[0-9a-f-]{36}$/i.test(message.id)
    ? `/api/v1/tenants/${tenantId}/conversations/${state.live.openConversationId}` : null;
  const attachmentUrl = mediaBase === null ? null : `${mediaBase}/attachments/${message.id}`;
  const voiceUrl = mediaBase !== null && stored?.isVoice === true ? `${mediaBase}/voice-messages/${message.id}/audio` : null;
  const held = providerMedia(state, message);
  const imageUrl = (stored?.type === 'image' ? attachmentUrl : null) ?? trustedMetaImage(message.attachments) ?? held.find((item) => item.kind === 'image')?.url ?? null;
  const heardUrl = voiceUrl ?? held.find((item) => item.kind === 'audio')?.url ?? null;
  const body = message.template_preview ?? message.text;
  return h('article', { class: message.direction === 'out' ? 'msg msg--out' : 'msg msg--in', 'data-message': message.id }, [
    message.template_name === undefined || message.template_name === null ? null : h('div', { class: 'msg__template-label' }, [t(state, `قالب واتساب · ${message.template_name}`, `WhatsApp template · ${message.template_name}`)]),
    h('div', { class: heardUrl === null ? 'msg__bubble' : 'msg__bubble msg__bubble--voice' }, [
      message.quoted_reply === undefined ? null : quotedMessage(state, message.quoted_reply.text),
      body,
      heardUrl === null ? null : voiceNote(state, heardUrl, message.direction === 'out' ? 'out' : 'in', t(state, 'رسالة صوتية', 'Voice message'), stored?.filename ?? t(state, 'رسالة-صوتية', 'voice-note')),
      imageUrl === null ? null : h('img', {
        class: 'msg__attachment-image', src: imageUrl,
        alt: message.direction === 'out'
          ? t(state, 'صورة مرسلة للعميل', 'Image sent to customer')
          : t(state, 'صورة أرسلها العميل', 'Image sent by customer'),
        loading: 'lazy', referrerpolicy: 'no-referrer',
      }),
      ...held.filter((item) => item.kind === 'video').map((item) => h('video', { class: 'msg__attachment-video', controls: true, preload: 'metadata', src: item.url, 'aria-label': t(state, 'فيديو', 'Video') })),
      ...held.filter((item) => item.kind === 'file').map((item) => h('a', { class: 'msg__attachment-link', href: item.url, download: item.name }, [icon('download', 16), item.name])),
      attachmentUrl !== null && voiceUrl === null && imageUrl === null
        ? h('a', { class: 'msg__attachment-link', href: attachmentUrl, download: stored!.filename }, [icon('download', 16), stored!.filename]) : null,
      body === null && imageUrl === null && heardUrl === null && attachmentUrl === null && held.length === 0 && Array.isArray(message.attachments) && message.attachments.length > 0
        ? (message.direction === 'out' ? t(state, 'مرفق مرسل', 'Attachment sent') : t(state, 'مرفق من العميل', 'Customer attachment')) : null,
    ]),
    h('div', { class: 'msg__meta' }, [
      message.author_name ? h('span',{class:'msg__author'},[t(state,`أرسلها ${message.author_name}`,`Sent by ${message.author_name}`)]) : null,
      h('time', { datetime: message.at }, [clockTime(message.at, state.lang)]),
      ...deliveryNote(state, message, channel, inferredRead),
      canQuote && message.direction === 'in' && message.provider_message_id ? button({
        label: t(state, 'رد على الرسالة', 'Reply to message'), icon: 'reply', act: 'live-quote-reply', arg: message.id,
        variant: 'ghost', small: true, extraClass: 'msg__reply', disabled: state.live.busy === 'send-reply',
      }) : null,
    ]),
    message.seen_by && message.seen_by.length > 0 ? h('div',{class:'msg__team-seen',title:message.seen_by.map(reader=>`${reader.name} · ${clockTime(reader.seenAt,state.lang)}`).join('\n')},[icon('eye',12),t(state,`شاهدها ${message.seen_by.map(reader=>reader.name).join('، ')}`,`Seen by ${message.seen_by.map(reader=>reader.name).join(', ')}`)]) : null,
  ]);
}

function quotedMessage(state: AppState, text: string | null): HTMLElement {
  return h('blockquote', { class: 'msg__quote' }, [
    h('strong', {}, [t(state, 'رد على رسالة العميل', 'Reply to customer message')]),
    h('span', { dir: 'auto' }, [text?.trim() || t(state, 'رسالة العميل', 'Customer message')]),
  ]);
}

interface HeldMedia {
  readonly kind: 'image' | 'audio' | 'video' | 'file';
  readonly url: string;
  readonly name: string;
}

/**
 * What the provider still holds for this message, by our own URL for it: the
 * server checks access and fetches it, because the browser can reach neither a
 * WhatsApp media id nor, under this page's policy, a Meta media link.
 *
 * An image with a link is left to `trustedMetaImage`, which loads it directly. One
 * only comes through here when it is an id, as WhatsApp's are.
 */
function providerMedia(state: AppState, message: TimelineMessage): readonly HeldMedia[] {
  const tenantId = currentTenantId(state.live);
  const conversationId = state.live.openConversationId;
  if (tenantId === null || conversationId === null || !/^[0-9a-f-]{36}$/i.test(message.id) || !Array.isArray(message.attachments)) return [];
  const label = t(state, 'مرفق', 'Attachment');
  return (message.attachments as readonly unknown[]).flatMap((raw, index): readonly HeldMedia[] => {
    const attachment = raw as { readonly type?: unknown; readonly providerId?: unknown; readonly caption?: unknown } | null;
    const providerId = attachment?.providerId;
    if (typeof providerId !== 'string' || providerId === '') return [];
    const url = `/api/v1/tenants/${tenantId}/conversations/${conversationId}/inbound-media/${message.id}/${String(index)}`;
    const type = attachment?.type;
    if (type === 'image' || type === 'sticker') return /^[0-9]+$/.test(providerId) ? [{ kind: 'image', url, name: label }] : [];
    if (type === 'audio' || type === 'voice') return [{ kind: 'audio', url, name: label }];
    if (type === 'video') return [{ kind: 'video', url, name: label }];
    return [{ kind: 'file', url, name: typeof attachment?.caption === 'string' && attachment.caption !== '' ? attachment.caption : label }];
  });
}

/** Provider URLs are untrusted input. Only Meta's HTTPS image CDN may load in the Inbox. */
function trustedMetaImage(attachments: unknown): string | null {
  if (!Array.isArray(attachments)) return null;
  for (const attachment of attachments) {
    if (typeof attachment !== 'object' || attachment === null || Array.isArray(attachment)) continue;
    const value = attachment as Record<string, unknown>;
    if (value['type'] !== 'image' && value['type'] !== 'sticker') continue;
    if (typeof value['providerId'] !== 'string' || value['providerId'].length > 8192) continue;
    try {
      const url = new URL(value['providerId']);
      if (url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === '' &&
        (url.hostname.endsWith('.fbcdn.net') || url.hostname.endsWith('.cdninstagram.com'))) {
        return url.href;
      }
    } catch {
      // A malformed provider URL is still recorded, but never loaded by the browser.
    }
  }
  return null;
}

/**
 * What we know about an outbound message, said plainly.
 *
 * Two facts, not one: what we asked the provider to do and what it later said
 * happened. Acceptance is only a step towards a receipt, so a receipt replaces it;
 * every other command state says something the receipt does not.
 *
 * Receipts arrive out of order as a matter of course, and a `delivered` after a
 * `read` changes nothing for the agent reading this. It stays recorded, and the
 * person who has to explain it finds it on the label, not as a warning on the row.
 */
function inferredWhatsAppReadIds(channel: string | null, messages: readonly TimelineMessage[]): ReadonlySet<string> {
  const inferredReadIds = new Set<string>();
  if (channel !== 'whatsapp') return inferredReadIds;

  let latestAcceptedOutbound: TimelineMessage | null = null;
  for (const message of messages) {
    if (message.direction === 'out') {
      if (message.command_state === 'provider_accepted' && message.delivery_state !== 'failed') {
        latestAcceptedOutbound = message;
      }
      continue;
    }
    if (message.direction !== 'in' || latestAcceptedOutbound === null) continue;

    const sentAt = Date.parse(latestAcceptedOutbound.at);
    const replyAt = Date.parse(message.at);
    if (Number.isFinite(sentAt) && Number.isFinite(replyAt) && replyAt > sentAt) {
      if (latestAcceptedOutbound.delivery_state !== 'read') inferredReadIds.add(latestAcceptedOutbound.id);
      latestAcceptedOutbound = null;
    }
  }
  return inferredReadIds;
}

function deliveryNote(state: AppState, message: TimelineMessage, channel: string, inferredRead: boolean): readonly Child[] {
  if (message.direction === 'in') {
    return [];
  }
  const parts: Child[] = [];
  if (message.command_state !== null && !(message.command_state === 'provider_accepted' && (message.delivery_state !== null || inferredRead))) {
    const label = channel === 'whatsapp' && message.command_state === 'provider_accepted'
      ? t(state, 'بانتظار تأكيد التسليم', 'Awaiting delivery confirmation')
      : phrase(state, COMMAND_LABEL, message.command_state);
    parts.push(h('span', { class: `msg__state msg__state--${message.command_state}` }, [label]));
  }
  if (inferredRead) {
    parts.push(h('span', {
      class: 'msg__delivery msg__delivery--read msg__delivery--inferred',
      title: t(state, 'استُنتجت القراءة من رد العميل اللاحق؛ لم يصل إيصال قراءة من Meta.', 'Read inferred from the customer’s later reply; Meta did not send a read receipt.'),
      'data-read-source': 'customer-reply',
    }, [icon('checkDouble', 14), t(state, 'قُرئت', 'Read')]));
  } else if (message.delivery_state !== null) {
    parts.push(
      h('span', {
        class: `msg__delivery msg__delivery--${message.delivery_state}`,
        title: message.delivery_anomaly === null ? undefined : t(state, `إيصالات متعارضة: ${message.delivery_anomaly}`, `Conflicting receipts: ${message.delivery_anomaly}`),
      }, [
        icon(message.delivery_state === 'failed' ? 'alert' : message.delivery_state === 'sent' ? 'check' : 'checkDouble', 14),
        phrase(state, DELIVERY_LABEL, message.delivery_state),
      ]),
    );
  }
  return parts;
}

/* --------------------------------------------------------------- composer -- */

/**
 * The composer, with the reply and the private note as two separate tabs.
 *
 * Separate drafts, separate controls and a different surface, because one field
 * that sends to two places is how an internal remark reaches a customer.
 *
 * Laid out the way people already know from WhatsApp and their mail: which
 * surface this is on top, the text in the middle, and one row underneath with
 * the tools at the start and Send at the end. The tabs used to share that row
 * with the tools, the hint, Templates and Send, and nothing on it had a place.
 */
function composer(state: AppState, live: LiveState, conversation: Conversation): HTMLElement {
  if(conversation.capabilities?.reply === false && conversation.capabilities.note === false) return h('div',{class:'composer composer--readonly',role:'status'},[icon('eye',16),h('span',{},[t(state,'عرض للقراءة فقط — المحادثة مع مسؤولها الحالي.','Read-only — this conversation stays with its current assignee.')])]);
  const mode = state.composerTab;
  const tabs = h('div', { class: 'composer__tabs', role: 'tablist', 'aria-label': t(state, 'نوع الرسالة', 'Message type') }, [
    composerTab(state, 'reply', t(state, 'رد', 'Reply'), 'reply'),
    composerTab(state, 'note', t(state, 'ملاحظة داخلية', 'Private note'), 'note'),
  ]);
  const blocked = mode === 'note' && conversation.capabilities?.note === false || mode === 'reply' && conversation.capabilities?.reply === false;
  return h('div', { class: `composer composer--${mode}` }, [
    h('div', { class: 'composer__head' }, [
      tabs,
      mode === 'note'
        ? h('span', { class: 'composer__hint' }, [icon('lock', 12), t(state, 'مرئية لفريقك فقط', 'Visible to your team only')])
        : h('span', { class: 'composer__hint' }, [t(state, 'Enter للإرسال · Shift+Enter لسطر جديد', 'Enter to send · Shift+Enter for a new line')]),
    ]),
    h('div', { class: 'composer__panel', role: 'tabpanel', id: 'composer-panel', 'aria-labelledby': `composer-tab-${mode}` }, [
      blocked
        ? h('p', { class: 'composer__blocked' }, [t(state, 'دورك يسمح بقراءة هذه المحادثة فقط.', 'Your role allows reading this conversation only.')])
        : mode === 'note' ? noteComposer(state, live) : replyComposer(state, live, conversation),
    ]),
  ]);
}

function composerTab(state: AppState, value: 'reply' | 'note', label: string, iconName: 'reply' | 'note'): HTMLElement {
  const selected = state.composerTab === value;
  return h(
    'button',
    {
      type: 'button',
      class: 'composer__tab',
      role: 'tab',
      id: `composer-tab-${value}`,
      'aria-selected': String(selected),
      'aria-controls': 'composer-panel',
      tabindex: selected ? '0' : '-1',
      'data-act': 'composer-tab',
      'data-arg': value,
    },
    [icon(iconName, 14), label],
  );
}

/** A failed send, said where the operator is looking: right above Send. */
function composerError(live: LiveState): Child {
  return live.error === null ? null : h('p', { class: 'composer__error', role: 'alert' }, [icon('alert', 14), live.error.message]);
}

/**
 * The reply box, present only when the caller may actually send. An unclaimed
 * conversation gets a Claim button instead: it is not that replying is
 * unavailable, it is that the conversation is not this agent's yet.
 */
function replyComposer(state: AppState, live: LiveState, conversation: Conversation): HTMLElement {
  if (conversation.assigneeMembershipId === null) {
    return h('div', { class: 'composer__toolbar composer__toolbar--claim' }, [
      h('p', { class: 'composer__blocked' }, [
        t(state, 'استلم المحادثة لتتمكن من الرد.', 'Claim the conversation to reply.'),
      ]),
      button({
        label: t(state, 'استلام', 'Claim'),
        act: 'live-inbox-claim',
        arg: `${conversation.id}:${String(conversation.version)}`,
        variant: 'primary',
        small: true,
        busy: live.busy === `claim:${conversation.id}`,
      }),
    ]);
  }
  // Fail closed if the server could not determine the WhatsApp window. Sending
  // free-form text is only legal when current conversation evidence says open.
  if (conversation.channel === 'whatsapp' && conversation.serviceWindow?.status !== 'open') {
    const unknown = conversation.serviceWindow?.status === 'unknown' || conversation.serviceWindow === undefined;
    return h('div', { class: 'composer__closed-window' }, [
      h('div', { class: 'composer__closed-window-copy', role: 'status', 'aria-live': 'polite' }, [
        h('strong', {}, [unknown
          ? t(state, 'تعذّر التحقق من نافذة خدمة واتساب', 'We cannot verify an active WhatsApp customer service window')
          : t(state, 'انتهت نافذة المحادثة لمدة 24 ساعة', '24-hour messaging window closed')]),
        h('p', {}, [t(state, 'استخدم قالبًا معتمدًا لمتابعة المحادثة.', 'Use an approved template to continue this conversation.')]),
      ]),
      whatsappTemplateButton(state, conversation),
    ]);
  }
  const attachment = live.attachmentDraft;
  if (attachment !== null && attachment.conversationId === conversation.id) {
    const canSend = attachment.file.size > 0 && attachment.file.size <= chatFileSizeLimit(conversation.channel, attachment.file.type) &&
      chatFileTypes(conversation.channel).includes(attachment.file.type);
    return h('div', { class: 'composer__box composer__voice' }, [
      h('div', { class: 'composer__voice-status', dir: 'auto' }, [icon('paperclip', 18), attachment.file.name]),
      attachment.error === null ? null : h('p', { class: 'field__error', role: 'alert' }, [attachment.error]),
      h('div', { class: 'composer__bar' }, [
        h('div', { class: 'composer__tools' }, [
          button({ label: t(state, 'إلغاء المرفق', 'Remove attachment'), act: 'live-attachment-cancel', variant: 'ghost', small: true, disabled: attachment.sending }),
        ]),
        button({ label: t(state, 'إرسال المرفق', 'Send attachment'), icon: 'send', act: 'live-attachment-send',
          variant: 'primary', small: true, disabled: !canSend, busy: attachment.sending, extraClass: 'composer__send' }),
      ]),
    ]);
  }
  const voice = voiceDraft(live);
  if (voice !== null) return voiceComposer(state, voice);
  const suggestions = slashSuggestions(state);
  const quote = live.quotedReply?.conversationId === conversation.id ? live.quotedReply : null;
  return h('div', { class: 'composer__box' }, [
    // Always present, so opening the list never shifts the textarea to a new
    // position: the redraw matches children by position, and a moved textarea
    // would be rebuilt under the keystroke that opened the list.
    h('div', { class: 'composer__slash' }, [suggestions]),
    quote === null ? null : h('div', { class: 'composer__quote' }, [
      quotedMessage(state, quote.text),
      button({ icon: 'close', act: 'live-quote-cancel', variant: 'ghost', small: true,
        ariaLabel: t(state, 'إلغاء الاقتباس', 'Cancel quoted reply'), disabled: live.busy === 'send-reply' }),
    ]),
    // The text is the element's **content**, not a `value` attribute: a textarea
    // ignores that attribute, so rendering it that way would empty the composer
    // on every re-render — and a realtime event mid-sentence is a re-render.
    h(
      'textarea',
      {
        class: 'composer__input',
        rows: '1',
        dir: 'auto',
        'data-act': 'live-composer',
        'data-enables': 'live-inbox-send',
        'aria-label': t(state, 'نص الرد', 'Reply text'),
        'aria-controls': suggestions === null ? undefined : 'slash-list',
        'aria-activedescendant': suggestions === null ? undefined : 'slash-active',
        placeholder: t(state, 'اكتب ردًا للعميل… أو / لرد سريع', 'Write a reply to the customer… or / for a quick reply'),
      },
      [live.composer],
    ),
    composerError(live),
    serviceWindowHint(state, conversation),
    h('div', { class: 'composer__bar' }, [
      h('div', { class: 'composer__tools', role: 'group', 'aria-label': t(state, 'أدوات الرسالة', 'Message tools') }, [
        emojiPicker(state),
        quickReplyPicker(state),
        quote === null ? attachmentPicker(state, conversation.channel) : null,
        quote === null && conversation.channel === 'whatsapp' ? button({ icon: 'mic', act: 'live-voice-start', variant: 'ghost', small: true,
          title: t(state, 'تسجيل رسالة صوتية', 'Record voice message'), ariaLabel: t(state, 'تسجيل رسالة صوتية', 'Record voice message'), extraClass: 'composer__tool' }) : null,
        quote === null ? whatsappTemplateButton(state, conversation) : null,
      ]),
      button({
        label: t(state, 'إرسال', 'Send'),
        icon: 'send',
        act: 'live-inbox-send',
        variant: 'primary',
        small: true,
        busy: live.busy === 'send-reply',
        disabled: live.composer.trim() === '',
        extraClass: 'composer__send',
      }),
    ]),
  ]);
}

/**
 * How long free-form replies stay allowed on WhatsApp. Meta accepts ordinary
 * messages only within 24 hours of the customer's last message; the closed
 * state is handled above, so this only ever says how much time is left.
 */
function serviceWindowHint(state: AppState, conversation: Conversation): HTMLElement | null {
  const expires = conversation.serviceWindow?.serviceWindowExpiresAt;
  if (conversation.channel !== 'whatsapp' || typeof expires !== 'string') return null;
  const minutes = Math.max(0, Math.round((Date.parse(expires) - state.clock.getTime()) / 60_000));
  const left = minutes >= 60 ? t(state, `${String(Math.floor(minutes / 60))} ساعة`, `${String(Math.floor(minutes / 60))}h`) : t(state, `${String(minutes)} دقيقة`, `${String(minutes)} min`);
  return h('p', { class: minutes < 60 ? 'composer__window composer__window--ending' : 'composer__window' }, [
    icon('clock', 12),
    t(state, `نافذة الرد الحر مفتوحة · تُغلق بعد ${left}`, `Free-form window open · closes in ${left}`),
  ]);
}

function clockOf(seconds: number): string {
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * Recording a voice message, as one strip that keeps the composer's place: while
 * it records, a timer and a meter that shows the microphone is really hearing;
 * afterwards, the same player the thread uses, so what you check is what they get.
 */
function voiceComposer(state: AppState, voice: NonNullable<ReturnType<typeof voiceDraft>>): HTMLElement {
  const reviewing = voice.status === 'ready' || voice.status === 'sending';
  return h('div', { class: 'composer__box composer__voice' }, [
    h('div', { class: 'recorder', 'data-state': voice.status }, [
      voice.status === 'requesting' ? h('span', { class: 'recorder__status', role: 'status' }, [t(state, 'جارٍ فتح الميكروفون…', 'Opening microphone…')]) : null,
      voice.status === 'recording' ? h('div', { class: 'recorder__live', role: 'status', 'aria-label': t(state, 'جارٍ التسجيل', 'Recording') }, [
        h('span', { class: 'recorder__dot' }),
        h('span', { class: 'recorder__time', dir: 'ltr' }, [`${clockOf(voice.seconds)} / ${clockOf(VOICE_MAX_SECONDS)}`]),
        h('div', { class: 'recorder__meter', dir: 'ltr', 'aria-hidden': 'true' }, voice.levels.map((level) => h('i', { style: `--level:${level.toFixed(2)}` }))),
      ]) : null,
      reviewing ? voiceNote(state, voice.url as string, 'draft', t(state, 'معاينة التسجيل', 'Recording preview'), null) : null,
      voice.status === 'error' ? h('p', { class: 'recorder__error', role: 'alert' }, [voice.error]) : null,
    ]),
    reviewing && voice.error !== null ? h('p', { class: 'field__error recorder__send-error', role: 'alert' }, [voice.error]) : null,
    h('div', { class: 'composer__bar' }, [
      h('div', { class: 'composer__tools' }, [
        button({
          label: t(state, 'إلغاء التسجيل', 'Discard recording'), icon: 'trash', act: 'live-voice-cancel', variant: 'ghost', small: true,
          disabled: voice.status === 'sending',
        }),
      ]),
      voice.status === 'recording' ? button({ label: t(state, 'إيقاف التسجيل', 'Stop recording'), icon: 'stop', act: 'live-voice-stop', small: true, variant: 'primary' }) : null,
      voice.status === 'error' ? button({ label: t(state, 'جرّب تاني', 'Try again'), icon: 'mic', act: 'live-voice-retry', small: true, variant: 'primary' }) : null,
      reviewing ? button({ label: t(state, 'إرسال التسجيل', 'Send recording'), icon: 'send', act: 'live-voice-send', variant: 'primary', busy: voice.status === 'sending', small: true, extraClass: 'composer__send' }) : null,
    ]),
  ]);
}

function whatsappTemplateButton(state: AppState, conversation: Conversation): HTMLElement | null {
  // The composer already checks reply access. Agents cannot read the channel
  // management catalogue; template discovery and sending use the scoped thread API.
  if (conversation.channel !== 'whatsapp') return null;
  return button({ label: t(state, 'قوالب واتساب', 'WhatsApp Templates'), icon: 'template', act: 'live-whatsapp-template-open', arg: conversation.id, variant: 'ghost', small: true, title: t(state, 'قوالب واتساب', 'WhatsApp Templates'), extraClass: 'composer__templates' });
}

function noteComposer(state: AppState, live: LiveState): HTMLElement {
  // The composer is only drawn beside an open conversation.
  const busy = live.busy === `note:${String(live.openConversationId)}`;
  return h('div', { class: 'composer__box composer__box--note' }, [
    h(
      'textarea',
      {
        class: 'composer__input composer__input--note',
        rows: '1',
        dir: 'auto',
        maxlength: '4000',
        'data-act': 'live-note-draft',
        'data-enables': 'live-note-add',
        'aria-label': t(state, 'ملاحظة داخلية جديدة', 'New private note'),
        placeholder: t(state, 'ملاحظة لفريقك — لا يراها العميل', 'A note for your team — the customer never sees it'),
      },
      [live.noteDraft],
    ),
    h('div', { class: 'composer__bar' }, [
      h('div', { class: 'composer__tools', role: 'group', 'aria-label': t(state, 'أدوات الملاحظة', 'Note tools') }, [emojiPicker(state)]),
      button({
        label: t(state, 'إضافة ملاحظة', 'Add note'),
        icon: 'note',
        act: 'live-note-add',
        small: true,
        busy,
        disabled: live.noteDraft.trim() === '',
        extraClass: 'composer__send composer__send--note',
      }),
    ]),
  ]);
}

function attachmentPicker(state: AppState, channel: string): HTMLElement | null {
  const types = chatFileTypes(channel);
  if (types.length === 0) return null;
  const label = t(state, 'إرفاق ملف', 'Attach a file');
  return h('label', { class: 'composer__file-picker composer__tool', title: label }, [
    icon('paperclip', 18),
    h('input', { type: 'file', accept: types.join(','), 'aria-label': label, 'data-act': 'live-attachment-file' }),
  ]);
}
