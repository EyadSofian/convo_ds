import type { TemplateBindings } from '@convo/domain';
import type { Campaign } from '../api/campaigns.js';
import type { Child } from '../dom.js';
import { h } from '../dom.js';
import { dateFormat, formatNumber } from '../format.js';
import { icon } from '../icons.js';
import { LEAD_SHEET_HEADERS } from '../lead-sheet.js';
import { hasPermission } from '../live/ability.js';
import { editorAudience, previewKey } from '../live/audience.js';
import { BROADCAST_PREFIX, broadcastName, broadcastStep, broadcastTemplate, whatsappNumbers } from '../live/broadcast.js';
import { broadcastUpload, uploadKey } from '../live/broadcast-import.js';
import { bindingsFromForm, templateDefinition } from '../live/template-binding.js';
import { rowsOf } from '../live/store.js';
import type { AppState } from '../state.js';
import { audienceSection } from './campaign-audience.js';
import { channelMark } from './channel-mark.js';
import { CHANNEL_NAMES, phrase, t } from './copy.js';
import { button, dialogShell, emptyState, inlineError, isolated, notice, textInput } from './parts.js';
import { templateComposer } from './template-composer.js';

/**
 * A WhatsApp broadcast, set up the way broadcast tools lay it out: the number
 * it goes from, the approved template and where each of its variables comes
 * from — beside a preview of the message — who receives it, and whether it
 * goes now or at a time. Each step is checked before the next opens, and the
 * last one reads everything back before anything is sent.
 */

const STEPS: readonly (readonly [string, string, 'settings' | 'template' | 'users' | 'send'])[] = [
  ['الإعداد', 'Setup', 'settings'],
  ['الرسالة', 'Message', 'template'],
  ['الجمهور', 'Audience', 'users'],
  ['الإرسال', 'Send', 'send'],
];

export function broadcastWizard(state: AppState, kind: string, campaignId: string): HTMLElement {
  const live = state.live;
  const campaign = kind === 'campaign-edit' ? rowsOf(live.campaigns).find((entry) => entry.id === campaignId) : undefined;
  const title = campaign === undefined ? t(state, 'بث واتساب جديد', 'New WhatsApp broadcast') : t(state, 'تعديل البث', 'Edit broadcast');
  if (kind === 'campaign-edit' && campaign === undefined) {
    return dialogShell(state, title, [notice('warning', 'alert', t(state, 'لم تعد الحملة موجودة. حدّث القائمة.', 'The campaign no longer exists. Refresh the list.'))], [closeButton(state)]);
  }
  // The wizard opens whatever is connected, so every step can be seen; the
  // inboxes that cannot broadcast say why.
  const numbers = whatsappNumbers(state, campaign?.connection_id);
  const step = broadcastStep(state);
  const busy = live.busy === 'broadcast-submit';
  return dialogShell(state, title, [
    h('div', { class: 'broadcast' }, [
      stepper(state, step),
      inlineError(state, live.error),
      step === 0 ? setupStep(state, campaign, numbers)
        : step === 1 ? messageStep(state, campaign)
          : step === 2 ? audienceStep(state)
            : sendStep(state, campaign),
    ]),
  ], [
    step === 0 ? closeButton(state) : button({ label: t(state, 'السابق', 'Back'), icon: 'chevronStart', act: 'live-broadcast-step', arg: String(step - 1), variant: 'ghost' }),
    step < 3
      ? button({ label: t(state, 'التالي', 'Next'), icon: 'chevronEnd', act: 'live-broadcast-step', arg: String(step + 1), variant: 'primary' })
      : h('div', { class: 'broadcast__finish' }, [
          button({ label: t(state, 'حفظ كمسودة', 'Save as draft'), act: 'live-broadcast-submit', arg: 'draft', variant: 'ghost', busy: busy && state.dialogForm['broadcastMode'] === 'draft' }),
          sendButton(state, busy),
        ]),
  ], { size: 'lg' });
}

function closeButton(state: AppState): HTMLElement {
  return button({ label: t(state, 'إلغاء', 'Cancel'), act: 'close-dialog', variant: 'ghost' });
}

function sendButton(state: AppState, busy: boolean): HTMLElement {
  const later = state.dialogForm['campaignWhen'] === 'later';
  const mayLaunch = hasPermission(state.live, 'campaign.launch') && hasPermission(state.live, 'campaign.approve');
  return button({
    label: !mayLaunch ? t(state, 'إرسال للاعتماد', 'Submit for approval')
      : later ? t(state, 'جدولة البث', 'Schedule broadcast') : t(state, 'إرسال الآن', 'Send now'),
    icon: later ? 'calendar' : 'send',
    act: 'live-broadcast-submit',
    arg: later ? 'schedule' : 'now',
    variant: 'primary',
    busy: busy && state.dialogForm['broadcastMode'] !== 'draft',
  });
}

function stepper(state: AppState, current: number): HTMLElement {
  return h('ol', { class: 'broadcast__steps', 'aria-label': t(state, 'مراحل البث', 'Broadcast steps') }, STEPS.map(([ar, en, name], index) =>
    h('li', { class: `broadcast__step${index < current ? ' is-done' : index === current ? ' is-current' : ''}` }, [
      h('button', {
        type: 'button',
        class: 'broadcast__step-button',
        'aria-current': index === current ? 'step' : undefined,
        // The tabs move freely, to look around; Next and sending check the steps.
        'data-act': 'live-broadcast-jump',
        'data-arg': String(index),
      }, [
        h('span', { class: 'broadcast__step-mark', 'aria-hidden': 'true' }, [index < current ? icon('check', 14) : icon(name === 'settings' ? 'settings' : name === 'template' ? 'template' : name === 'users' ? 'users' : 'send', 14)]),
        h('span', { class: 'broadcast__step-label' }, [t(state, ar, en)]),
      ]),
    ])));
}

function fieldError(state: AppState, key: string): HTMLElement | null {
  const message = state.formErrors[key];
  return message === undefined ? null : h('p', { class: 'field__error', role: 'alert' }, [message]);
}

function setupStep(state: AppState, campaign: Campaign | undefined, numbers: ReturnType<typeof whatsappNumbers>): HTMLElement {
  const form = state.dialogForm;
  const chosen = form['campaignConnection'] ?? campaign?.connection_id ?? numbers[0]?.id ?? '';
  // Every inbox is listed; a broadcast goes from a WhatsApp number, so only those can be chosen.
  const others = rowsOf(state.live.connections).filter((connection) => connection.disconnected_at === null && !numbers.includes(connection));
  return h('section', { class: 'broadcast__panel', 'aria-label': t(state, 'الإعداد', 'Setup') }, [
    h('div', { class: 'field' }, [
      h('label', { class: 'field__label', for: 'campaign-name' }, [t(state, 'اسم البث', 'Broadcast name')]),
      textInput('campaignName', form['campaignName'] ?? campaign?.name ?? '', t(state, 'مثال: عرض كورسات سبتمبر', 'e.g. September course offer'), { id: 'campaign-name', required: true }),
      h('p', { class: 'field__hint' }, [t(state, 'للفريق فقط، لا يراه العملاء.', 'For your team only; customers never see it.')]),
      fieldError(state, 'campaignName'),
    ]),
    h('div', { class: 'field' }, [
      h('span', { class: 'field__label', id: 'campaign-number-label' }, [t(state, 'يُرسل من صندوق', 'Send from inbox')]),
      numbers.length === 0
        ? notice('warning', 'plug', h('span', {}, [
            t(state, 'لا يوجد رقم واتساب متصل بعد. البث يُرسل من رقم واتساب للأعمال بقوالب معتمدة من Meta. ', 'No WhatsApp number is connected yet. Broadcasts go out from a WhatsApp Business number using templates Meta approved. '),
            h('button', { type: 'button', class: 'link-button', 'data-act': 'nav', 'data-arg': 'channels' }, [t(state, 'ربط واتساب', 'Connect WhatsApp')]),
          ]))
        : null,
      h('div', { class: 'broadcast__numbers', role: 'radiogroup', 'aria-labelledby': 'campaign-number-label' }, [
        ...numbers.map((connection) => h('button', {
          type: 'button',
          class: 'broadcast__number',
          role: 'radio',
          'aria-checked': String(connection.id === chosen),
          'data-act': 'form-toggle',
          'data-arg': `campaignConnection:${connection.id}`,
        }, [
          h('span', { class: 'broadcast__number-icon', 'aria-hidden': 'true' }, [channelMark(connection.kind, 18)]),
          h('span', { class: 'broadcast__number-text' }, [
            h('strong', {}, [connection.display_name]),
            h('span', {}, [isolated(connection.external_asset_id, true)]),
          ]),
          connection.status === 'healthy'
            ? h('span', { class: 'broadcast__number-state is-ready' }, [t(state, 'جاهز', 'Ready')])
            : h('span', { class: 'broadcast__number-state' }, [t(state, 'غير مكتمل الإعداد', 'Setup incomplete')]),
        ])),
        ...others.map((connection) => h('button', {
          type: 'button',
          class: 'broadcast__number',
          role: 'radio',
          'aria-checked': 'false',
          disabled: true,
          title: t(state, 'البث من واتساب فقط', 'Broadcasts go out from WhatsApp only'),
        }, [
          h('span', { class: 'broadcast__number-icon', 'aria-hidden': 'true' }, [channelMark(connection.kind, 18)]),
          h('span', { class: 'broadcast__number-text' }, [
            h('strong', {}, [connection.display_name]),
            h('span', {}, [phrase(state, CHANNEL_NAMES, connection.kind)]),
          ]),
          h('span', { class: 'broadcast__number-state is-off' }, [t(state, 'لا يدعم البث', 'No broadcasts')]),
        ])),
      ]),
      fieldError(state, 'campaignConnection'),
    ]),
    leadSheetCard(state),
    notice('info', 'shield', t(state,
      'واتساب يسمح ببدء المحادثة مع العملاء بالقوالب المعتمدة فقط، ولمن وافق على استقبال رسائلك.',
      'WhatsApp lets a business start a conversation only with an approved template, and only with people who agreed to hear from it.')),
  ]);
}

function leadSheetCard(state: AppState): HTMLElement {
  const upload = broadcastUpload(state);
  const preview = upload?.previewKey === uploadKey(state) ? upload.preview : null;
  const stats = preview === null ? [] : [
    [t(state, 'الصفوف', 'Rows'), preview.totalRows],
    [t(state, 'جاهز', 'Ready'), preview.readyToSend],
    [t(state, 'جديد', 'New'), preview.newContacts],
    [t(state, 'موجود', 'Existing'), preview.existingContacts],
    [t(state, 'مكرر', 'Duplicates'), preview.duplicateLeads],
    [t(state, 'رقم غير صالح', 'Invalid mobile'), preview.invalidMobileNumbers],
  ] as const;
  return h('section', { class: 'broadcast__import' }, [
    h('div', { class: 'broadcast__import-head' }, [
      h('span', { class: 'broadcast__import-icon', 'aria-hidden': 'true' }, [icon('contacts', 20)]),
      h('div', {}, [
        h('strong', {}, [t(state, 'ارفع قائمة الليدز', 'Import lead list')]),
        h('p', {}, [t(state, 'ارفع ملف Excel أو CSV. عمود Course Name اختياري، وممكن تسيبه فاضي.', 'Upload an Excel or CSV file. You can omit Course Name or leave it blank.')]),
      ]),
    ]),
    h('div', { class: 'broadcast__finish' }, [
      leadSheetDownload(LEAD_SHEET_HEADERS.withCourse, 'broadcast-leads-with-course.csv', t(state, 'CSV باسم الكورس', 'CSV with course name')),
      leadSheetDownload(LEAD_SHEET_HEADERS.withoutCourse, 'broadcast-leads-without-course.csv', t(state, 'CSV بدون اسم الكورس', 'CSV without course name')),
    ]),
    h('label', { class: 'broadcast__import-picker' }, [
      h('span', {}, [upload?.fileName ?? t(state, 'اختر ملف .xlsx أو .csv', 'Choose .xlsx or .csv')]),
      h('input', { type: 'file', accept: '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'data-act': 'live-broadcast-import-file', 'aria-label': t(state, 'ملف الليدز', 'Lead sheet') }),
    ]),
    h('p', { class: 'field__hint' }, [t(state,
      'اكتب نفس اسم البث في عمود Campaign Name. لو مش هترفع ملف، اختار الجمهور من خطوة الجمهور.',
      'Use the same name in Campaign Name and in broadcast setup. You can also choose an audience without uploading a file.')]),
    upload?.error === null && upload.rows.length > 0 && preview === null ? button({ label: t(state, 'افحص الملف', 'Check file'), act: 'live-broadcast-import-preview', small: true, busy: state.live.busy === 'broadcast-import-preview' }) : null,
    upload !== null && upload.error === null && upload.rows.length === 0
      ? h('p', { class: 'field__hint', role: 'status' }, [t(state, 'جارٍ قراءة ملف الليدز…', 'Reading the lead sheet…')]) : null,
    upload?.error ? notice('danger', 'alert', upload.error) : null,
    preview === null ? null : h('div', { class: 'broadcast__import-stats', 'aria-live': 'polite' }, stats.map(([label, count]) =>
      h('div', {}, [h('strong', {}, [formatNumber(count, state.lang)]), h('span', {}, [label])]))),
    preview !== null && preview.readyToSend === 0
      ? notice('warning', 'alert', t(state,
        `استيراد الملف متوقف لحين تصحيح الأخطاء أدناه. تم التعرف على ${preview.validLeads} رقمًا فريدًا، لكن لن يصبح الملف جاهزًا حتى تنتهي الأخطاء.`,
        `Import is paused until the errors below are fixed. ${preview.validLeads} unique numbers were recognized. Ready will update after all blocking errors are corrected.`))
      : null,
    preview !== null && preview.readyToSend > 0 && preview.invalidMobileNumbers > 0
      ? notice('warning', 'status', t(state,
        `هيتم تخطّي ${formatNumber(preview.invalidMobileNumbers, state.lang)} من الصفوف فيها أرقام غير صالحة. الحملة هتكمّل بالصفوف الجاهزة.`,
        `Rows with invalid mobile numbers will be skipped (${formatNumber(preview.invalidMobileNumbers, state.lang)}). The broadcast can continue with the ready leads.`))
      : null,
    preview?.issues.length ? h('div', { class: 'broadcast__import-issues', role: 'status' }, preview.issues.map((issue) => h('p', {}, [issue.message]))) : null,
    preview?.assignments?.length ? h('div', { class: 'broadcast__assignments' }, [
      h('strong', {}, [t(state, 'مسؤول المتابعة من الملف', 'Follow-up owner from sheet')]),
      h('p', { class: 'field__hint' }, [t(state,
        'المطابقة بالاسم أو البريد الإلكتروني. المحادثة التي لها مسؤول بالفعل تحتفظ بمسؤولها الحالي.',
        'Matched by name or email. A conversation that already has an owner keeps its current owner.')]),
      h('ul', { class: 'broadcast__assignment-list' }, preview.assignments.map((assignment) => h('li', {}, [
        h('span', {}, [assignment.leadName]),
        h('span', { class: assignment.status === 'matched' ? 'text-success' : 'field__hint' }, [
          assignment.status === 'matched' ? `${t(state, 'إسناد إلى', 'Assign to')} ${assignment.matchedName!}`
            : assignment.status === 'unassigned' ? t(state, 'غير مسند للمحادثات الجديدة', 'New conversations go to Unassigned')
              : assignment.status === 'no_access' ? t(state, 'يحتاج صلاحية على الإنبوكس', 'Needs inbox access')
                : `${t(state, 'لم تتم مطابقة', 'No match for')} ${assignment.requested}`,
        ]),
      ]))),
    ]) : null,
    upload === null ? null : button({ label: t(state, 'إزالة الملف', 'Remove file'), act: 'live-broadcast-import-clear', variant: 'ghost', small: true }),
    fieldError(state, 'campaignLeadSheet'),
  ]);
}

function leadSheetDownload(headers: readonly string[], fileName: string, label: string): HTMLElement {
  const csv = encodeURIComponent(`${headers.join(',')}\r\n`);
  return h('a', { class: 'btn btn--sm', href: `data:text/csv;charset=utf-8,${csv}`, download: fileName }, [icon('download', 14), label]);
}

function messageStep(state: AppState, campaign: Campaign | undefined): HTMLElement {
  const { connectionId } = editorAudience(state);
  const templates = rowsOf(state.live.whatsappTemplates).filter((template) => template.connectionId === connectionId);
  const connection = rowsOf(state.live.connections).find((entry) => entry.id === connectionId);
  const templatesState = state.live.whatsappTemplates;
  if (connection === undefined) {
    return h('section', { class: 'broadcast__panel' }, [emptyState({
      icon: 'template',
      title: t(state, 'اختر رقم واتساب أولًا', 'Choose a WhatsApp number first'),
      body: t(state, 'القوالب المعتمدة تخص كل رقم، فتظهر هنا بعد اختيار الرقم في خطوة الإعداد.', 'Approved templates belong to a number, so they appear here once one is chosen in Setup.'),
      action: { label: t(state, 'إلى الإعداد', 'Back to Setup'), act: 'live-broadcast-jump', arg: '0' },
    })]);
  }
  const sync = hasPermission(state.live, 'channel.manage')
    ? button({ label: t(state, 'مزامنة قوالب هذا الرقم', 'Sync this number’s templates'), icon: 'refresh', act: 'live-broadcast-sync', arg: connection.id, small: true, busy: state.live.busy === `sync-channel-templates:${connection.id}` })
    : null;
  if (templatesState.status !== 'ready') {
    return h('section', { class: 'broadcast__panel' }, [h('p', { class: 'field__hint', role: 'status' }, [templatesState.status === 'error'
      ? templatesState.error.message
      : t(state, 'جارٍ تحميل القوالب المعتمدة…', 'Loading approved templates…')])]);
  }
  if (templates.length === 0) {
    return h('section', { class: 'broadcast__panel' }, [
      emptyState({
        icon: 'template',
        title: t(state, 'لا توجد قوالب معتمدة لهذا الرقم', 'No approved templates on this number'),
        body: t(state, 'أنشئ القالب في WhatsApp Manager وانتظر اعتماده، ثم زامن قوالب الرقم.', 'Create the template in WhatsApp Manager and wait for approval, then sync the number’s templates.'),
      }),
      sync,
    ]);
  }
  const { template, stored } = broadcastTemplate(state, campaign);
  const problem = state.formErrors['campaignTemplate'];
  return h('section', { class: 'broadcast__panel', 'aria-label': t(state, 'الرسالة', 'Message') }, [
    h('div', { class: 'broadcast__panel-head' }, [
      h('p', {}, [t(state, `القوالب المعتمدة على ${connection.display_name}`, `Approved templates on ${connection.display_name}`)]),
      sync,
    ]),
    problem === undefined ? null : notice('danger', 'alert', problem),
    templateComposer(state, {
      prefix: BROADCAST_PREFIX,
      pick: 'campaignTemplate',
      templates,
      selectedId: template,
      stored,
      sample: {
        name: broadcastUpload(state)?.rows[0]?.leadName ?? t(state, 'منى', 'Mona'),
        phone: broadcastUpload(state)?.rows[0]?.mobile ?? '+20 100 000 0000',
      },
      sender: connection.display_name,
      showMissing: problem !== undefined,
    }),
  ]);
}

function audienceStep(state: AppState): HTMLElement {
  const upload = broadcastUpload(state);
  if (upload !== null) return h('section', { class: 'broadcast__panel broadcast__panel--audience' }, [
    h('h3', {}, [t(state, 'جمهور هذا الملف فقط', 'Only the leads in this file')]),
    h('p', { class: 'field__hint' }, [t(state, 'لن يُرسل إلا لصفوف الملف الصالحة وغير المكررة. فحص الاستبعاد النهائي يتم قبل الإرسال.', 'Only valid, unique rows from this sheet will be addressed. Final suppression checks run before sending.')]),
    leadSheetCard(state),
  ]);
  return h('section', { class: 'broadcast__panel broadcast__panel--audience', 'aria-label': t(state, 'الجمهور', 'Audience') }, [
    leadSheetCard(state),
    audienceSection(state),
  ]);
}

function sendStep(state: AppState, campaign: Campaign | undefined): HTMLElement {
  const form = state.dialogForm;
  const when = form['campaignWhen'] === 'later' ? 'later' : 'now';
  const { connectionId, filter } = editorAudience(state);
  const connection = rowsOf(state.live.connections).find((entry) => entry.id === connectionId);
  const { template: templateId, stored } = broadcastTemplate(state, campaign);
  const template = rowsOf(state.live.whatsappTemplates).find((entry) => entry.id === templateId);
  const bindings: TemplateBindings = template === undefined ? {} : bindingsFromForm(form, BROADCAST_PREFIX, templateDefinition(template), stored).bindings;
  const preview = state.live.audiencePreview;
  const count = filter !== null && preview !== null && preview.key === previewKey(connectionId, filter) && preview.result.status === 'ready' ? preview.result.value : null;
  const upload = broadcastUpload(state);
  const leadPreview = upload?.previewKey === uploadKey(state) ? upload.preview : null;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scheduled = form['campaignScheduleAt'] ?? '';
  return h('section', { class: 'broadcast__panel', 'aria-label': t(state, 'الإرسال', 'Send') }, [
    h('div', { class: 'broadcast__when', role: 'radiogroup', 'aria-label': t(state, 'متى يُرسل؟', 'When does it go?') }, ([
      ['now', 'send', t(state, 'أرسل الآن', 'Send now'), t(state, 'يبدأ الإرسال فور التأكيد.', 'Sending starts as soon as you confirm.')],
      ['later', 'calendar', t(state, 'جدولة لوقت لاحق', 'Schedule for later'), t(state, 'اختر اليوم والساعة.', 'Pick the day and time.')],
    ] as const).map(([value, name, title, body]) => h('button', {
      type: 'button',
      class: 'broadcast__choice',
      role: 'radio',
      'aria-checked': String(when === value),
      'data-act': 'form-toggle',
      'data-arg': `campaignWhen:${value}`,
    }, [
      h('span', { class: 'broadcast__choice-icon', 'aria-hidden': 'true' }, [icon(name, 18)]),
      h('span', { class: 'broadcast__choice-text' }, [h('strong', {}, [title]), h('span', {}, [body])]),
    ]))),
    when === 'later'
      ? h('div', { class: 'field broadcast__schedule' }, [
          h('label', { class: 'field__label', for: 'campaign-schedule-at' }, [t(state, 'وقت الإرسال', 'Send at')]),
          h('input', { id: 'campaign-schedule-at', class: 'input', type: 'datetime-local', value: scheduled, 'data-act': 'form-toggle', 'data-form': 'campaignScheduleAt' }),
          h('p', { class: 'field__hint' }, [t(state, `بتوقيت ${zone}`, `In ${zone} time`)]),
          fieldError(state, 'campaignScheduleAt'),
        ])
      : null,
    h('dl', { class: 'broadcast__review' }, [
      review(t(state, 'الاسم', 'Name'), broadcastName(state, campaign)),
      review(t(state, 'من رقم', 'From'), connection === undefined ? '—' : `${connection.display_name} · ${connection.external_asset_id}`),
      review(t(state, 'القالب', 'Template'), template === undefined ? '—' : `${template.templateName} · ${template.language}`),
      review(t(state, 'المتغيرات', 'Variables'), Object.keys(bindings).length === 0 ? t(state, 'لا توجد', 'None') : Object.entries(bindings).map(([key, binding]) =>
        `${placeName(state, key)} {{${key.split(':').at(-1)!}}}: ${sourceName(state, binding.source)}`).join(t(state, '، ', ', '))),
      review(t(state, 'الجمهور', 'Audience'), upload !== null
        ? leadPreview === null ? t(state, 'لم يُفحص الملف بعد', 'Sheet not checked yet')
          : t(state, `${formatNumber(leadPreview.readyToSend, state.lang)} ليد صالح للاستيراد؛ الأهلية تُفحص قبل الإرسال`, `${formatNumber(leadPreview.readyToSend, state.lang)} valid leads to import; eligibility is checked before sending`)
        : count === null ? t(state, 'لم يُحسب بعد', 'Not counted yet')
          : t(state, `${formatNumber(count.eligible, state.lang)} سيستلمون من ${formatNumber(count.total, state.lang)}`, `${formatNumber(count.eligible, state.lang)} will receive it, of ${formatNumber(count.total, state.lang)}`)),
      upload === null ? null : review(t(state, 'ملف الليدز', 'Lead sheet'), upload.fileName),
      review(t(state, 'الموعد', 'When'), when === 'now' ? t(state, 'الآن', 'Now') : scheduled === '' ? '—' : dateFormat(state.lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(scheduled))),
    ]),
    count === null && upload === null
      ? button({ label: t(state, 'احسب الجمهور', 'Check audience'), icon: 'users', act: 'live-campaign-audience-preview', small: true })
      : null,
    fieldError(state, 'campaignAudience'),
    notice('info', 'shield', upload === null ? t(state,
      'الإرسال للجمهور الذي اخترته فقط، مع استبعاد من ألغى الاشتراك أو سحب موافقته. واتساب يشترط موافقتهم على مراسلتك.',
      'Only your selected audience receives this broadcast, excluding opt-outs and withdrawn consent. WhatsApp expects them to have agreed to hear from you.') : t(state,
      'الإرسال لليدز الصالحة غير المكررة في هذا الملف فقط، مع استبعاد من ألغى الاشتراك أو سحب موافقته.',
      'Only valid, unique leads in this file are addressed, excluding opt-outs and withdrawn consent.')),
  ]);
}

function placeName(state: AppState, key: string): string {
  if (key.startsWith('header')) return t(state, 'العنوان', 'Header');
  if (key.startsWith('body')) return t(state, 'النص', 'Body');
  return t(state, 'الزر', 'Button');
}

function sourceName(state: AppState, source: string): string {
  if (source === 'display_name') return t(state, 'الاسم', 'name');
  if (source === 'phone') return t(state, 'الرقم', 'number');
  if (source === 'field') return t(state, 'حقل', 'field');
  return t(state, 'نص ثابت', 'fixed text');
}

function review(label: string, value: string): Child {
  return h('div', { class: 'broadcast__review-row' }, [h('dt', {}, [label]), h('dd', {}, [value])]);
}
