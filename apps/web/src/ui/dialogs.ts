import { crmDialog } from './crm-panel.js';
import { contactTemplateContact, contactTemplateLine, contactTemplateNumbers } from '../live/contact-actions.js';
import { normalizeSearchText } from '@convo/domain';
import { templateLibraryDialog } from './template-library.js';
import { quickWhatsAppCountries, quickWhatsAppNumber } from '../live/quick-whatsapp-phone.js';
import { quickWhatsAppCustomer } from './quick-whatsapp-customer.js';
import type { Child } from '../dom';
import { h } from '../dom';
import { rowsOf } from '../live/store';
import { templateDefinition } from '../live/template-binding';
import type { AppState } from '../state';
import { catalogueItem } from './channels-screen';
import { t } from './copy';
import { button, dialogShell, field, inlineError, LITERAL_INPUT, notice, selectControl, textInput } from './parts';
import { channelTile } from './brand';
import { broadcastWizard } from './broadcast-wizard';
import { audienceSection } from './campaign-audience';
import { contactCreateDialog } from './contact-create-dialog';
import { inboxAccessFields } from './inbox-access.js';
import { renderAdminDialog } from './admin-dialogs';
import { currentBulkPreview } from '../live/bulk-assignment.js';
import { quickReplyDeleteDialog, quickReplyDialog } from './quick-replies-panel.js';

function closeButton(state: AppState): HTMLElement {
  return button({ label: t(state, 'إلغاء', 'Cancel'), act: 'close-dialog', variant: 'ghost' });
}

function fieldError(state: AppState, key: string): HTMLElement | null {
  const message = state.formErrors[key];
  return message === undefined ? null : h('p', { class: 'field__error' }, [message]);
}

/** Returns the dialog layer for the current state, or `null` when none is open. */
export function renderDialog(state: AppState): HTMLElement | null {
  const dialog = state.dialog;
  if (dialog === null) return null;
  if (dialog.kind === 'connect-channel') return connectChannel(state, dialog.arg);
  if (dialog.kind === 'disconnect-channel') return disconnectChannel(state, dialog.arg);
  if (dialog.kind === 'campaign-test-send') return campaignTestSend(state, dialog.arg);
  if (dialog.kind === 'campaign-schedule') return campaignSchedule(state, dialog.arg);
  if (dialog.kind === 'campaign' || dialog.kind === 'campaign-edit') return broadcastWizard(state, dialog.kind, dialog.arg);
  if (dialog.kind === 'audience-new') return audienceDialog(state);
  if (dialog.kind === 'archived-delete') return archivedDelete(state);
  if (dialog.kind === 'contact-create') return contactCreateDialog(state);
  if (dialog.kind === 'invite') return invite(state);
  if (dialog.kind === 'crm-key' || dialog.kind === 'crm-revoke') return crmDialog(state, dialog.kind, dialog.arg);
  if (dialog.kind === 'bulk-assignment') return bulkAssignmentDialog(state, dialog.arg);
  if (dialog.kind === 'change-password') return changePasswordDialog(state);
  if (dialog.kind === 'ownership-offer') return ownershipOffer(state, dialog.arg);
  if (dialog.kind === 'saved-inbox-view') return savedInboxView(state, dialog.arg);
  if (dialog.kind === 'workspace-label') return workspaceLabel(state, dialog.arg);
  if (dialog.kind === 'retire-label') return retireLabelDialog(state, dialog.arg);
  if (dialog.kind === 'quick-reply' || dialog.kind === 'quick-reply-location') return quickReplyDialog(state, dialog.arg, dialog.kind === 'quick-reply' ? 'text' : 'location');
  if (dialog.kind === 'quick-reply-delete') return quickReplyDeleteDialog(state, dialog.arg);
  if (dialog.kind === 'inline-label') return inlineLabel(state, dialog.arg);
  if (dialog.kind === 'automation-delete') return automationDelete(state, dialog.arg);
  if (dialog.kind === 'whatsapp-template') return whatsappTemplatePicker(state);
  if (dialog.kind === 'contact-template') return contactTemplatePicker(state, dialog.arg);
  if (dialog.kind === 'template-library') return templateLibraryDialog(state);
  if (dialog.kind === 'quick-whatsapp') return quickWhatsAppDialog(state);
  const admin = renderAdminDialog(state, dialog.kind, dialog.arg);
  if (admin !== null) return admin;
  return dialogShell(
    state,
    t(state, 'غير متاح', 'Not available'),
    [h('p', {}, [t(state, 'لا يوجد محتوى لهذه النافذة.', 'There is nothing to show here.')])],
    [closeButton(state)],
  );
}

function bulkAssignmentDialog(state: AppState, source: string): HTMLElement {
  const current = currentBulkPreview(state);
  const preview = current?.preview;
  const value = state.dialogForm['bulkAssignmentTarget'] ?? '';
  const agents = state.live.supervisorAgents.status === 'ready' ? state.live.supervisorAgents.value : [];
  const name = agents.find((agent) => agent.membershipId === source)?.name;
  const busy = state.live.busy;
  return dialogShell(state, t(state, 'نقل المحادثات المسندة', 'Move assigned conversations'), [
    name === undefined ? null : h('p', {}, [t(state, `الموظف الحالي ${name}`, `Current assignee ${name}`)]),
    h('p', { class: 'muted' }, [t(state, 'ينقل المحادثات النشطة ضمن الإنبوكس المحدد. لو مفيش إنبوكس محدد، يشمل الإنبوكسات المتاحة لك.', 'Move active conversations within the selected inbox, or across your available inboxes if none is selected.')]),
    field(t(state, 'الوجهة', 'Destination'), selectControl({
      act: 'form-toggle', form: 'bulkAssignmentTarget', value,
      options: [
        { value: '', label: t(state, 'اختار الوجهة', 'Choose a destination') },
        { value: 'unassigned', label: t(state, 'بدون مسؤول (Unassigned)', 'Unassigned') },
        ...agents.filter((agent) => agent.membershipId !== source).map((agent) => ({ value: agent.membershipId, label: agent.name })),
      ],
    })),
    preview === undefined ? null : h('div', { class: 'stack stack--sm', role: 'status' }, [
      h('p', {}, [t(state, `الدفعة دي هتنقل ${preview.items.length} من ${preview.eligible} محادثة متاحة للنقل.`, `This batch moves ${preview.items.length} of ${preview.eligible} eligible conversations.`)]),
      preview.incompatible === 0 ? null : h('p', {}, [t(state,
        `${preview.incompatible} محادثة خارج صلاحيات الموظف المختار.`, `${preview.incompatible} conversations are outside the selected assignee’s access.`)]),
    ]),
    inlineError(state, state.live.error),
  ], [
    closeButton(state),
    button({ label: t(state, 'راجع المحادثات', 'Preview conversations'), act: 'live-supervisor-bulk-preview',
      variant: 'ghost', disabled: value === '' || busy !== null, busy: busy === 'bulk-assignment-preview' }),
    button({ label: t(state, 'أكد النقل', 'Confirm move'), act: 'live-supervisor-bulk-apply',
      variant: 'primary', disabled: preview === undefined || preview.items.length === 0 || busy !== null, busy: busy === 'bulk-assignment-apply' }),
  ]);
}

function whatsappTemplatePicker(state: AppState): HTMLElement {
  const resource = state.live.conversationTemplates;
  const templates = rowsOf(resource);
  const selectedId = state.dialogForm['whatsappTemplateId'] ?? '';
  const selected = templates.find((item) => item.id === selectedId);
  const parameterValues = Object.fromEntries((selected?.parameters ?? []).map((parameter) => [parameter.key, state.dialogForm[whatsappParameterKey(parameter.key)] ?? '']));
  const direction = selected?.language.toLowerCase().startsWith('ar') ? 'rtl' : 'ltr';
  const statusLabel = (value: string): string => ({ approved: t(state, 'معتمد', 'Approved'), pending: t(state, 'قيد المراجعة', 'Pending'), paused: t(state, 'متوقف مؤقتًا', 'Paused'), rejected: t(state, 'مرفوض', 'Rejected'), disabled: t(state, 'غير متاح', 'Disabled') }[value] ?? value);
  const languages = [...new Set(templates.map((item) => item.language))].sort();
  const categories = [...new Set(templates.map((item) => item.category))].sort();
  const search = h('input', { class: 'input', type: 'search', value: state.dialogForm['whatsappTemplateSearch'] ?? '', placeholder: t(state, 'ابحث بالاسم أو اللغة أو الفئة', 'Search name, language or category'), 'aria-label': t(state, 'بحث القوالب', 'Search templates'), 'data-act': 'form', 'data-form': 'whatsappTemplateSearch' });
  return dialogShell(state, t(state, 'قوالب واتساب', 'WhatsApp Templates'), [
    h('div', { class: 'wa-template-toolbar' }, [
      search,
      selectControl({ act: 'form', form: 'whatsappTemplateLanguage', value: state.dialogForm['whatsappTemplateLanguage'] ?? '', options: [{ value: '', label: t(state, 'كل اللغات', 'All languages') }, ...languages.map((value) => ({ value, label: value }))] }),
      selectControl({ act: 'form', form: 'whatsappTemplateCategory', value: state.dialogForm['whatsappTemplateCategory'] ?? '', options: [{ value: '', label: t(state, 'كل الفئات', 'All categories') }, ...categories.map((value) => ({ value, label: value }))] }),
      selectControl({ act: 'form', form: 'whatsappTemplateStatus', value: state.dialogForm['whatsappTemplateStatus'] ?? 'approved', options: [
        { value: 'approved', label: t(state, 'المعتمد', 'Approved') }, { value: 'pending', label: t(state, 'قيد المراجعة', 'Pending') },
        { value: 'paused', label: t(state, 'متوقف مؤقتًا', 'Paused') }, { value: 'rejected', label: t(state, 'مرفوض', 'Rejected') }, { value: 'disabled', label: t(state, 'غير متاح', 'Disabled') },
      ] }),
      button({ label: t(state, 'بحث', 'Search'), act: 'live-whatsapp-template-search', variant: 'default', small: true }),
      button({ label: t(state, 'تحديث الكتالوج', 'Refresh catalogue'), icon: 'refresh', act: 'live-whatsapp-template-refresh', variant: 'ghost', small: true, busy: state.live.busy === 'whatsapp-template-refresh' }),
    ]),
    state.live.error === null ? null : inlineError(state, state.live.error),
    resource.status === 'loading' || resource.status === 'idle'
      ? h('p', { class: 'field__hint', role: 'status' }, [t(state, 'جارٍ تحميل القوالب المعتمدة…', 'Loading approved templates…')])
      : resource.status === 'error'
        ? notice('warning', 'alert', t(state, 'تعذر تحميل الكتالوج. جرّب التحديث.', 'Could not load the catalogue. Try refreshing.'))
        : null,
    h('div', { class: 'wa-template-layout' }, [
      h('div', { class: 'wa-template-list', role: 'listbox', 'aria-label': t(state, 'القوالب المعتمدة', 'Approved templates') }, [
        ...(templates.length === 0 ? [h('p', { class: 'empty__body' }, [t(state, 'لا توجد قوالب في الكتالوج بعد. حدّثه من Meta.', 'No templates are in the local catalogue yet. Refresh from Meta.')])] : templates.map((template) => h('button', {
            type: 'button', class: `wa-template-option${template.id === selectedId ? ' is-selected' : ''}`, role: 'option', 'aria-selected': String(template.id === selectedId),
            'data-act': 'live-whatsapp-template-select', 'data-arg': template.id,
          }, [
            h('span', { class: 'wa-template-option__title' }, [template.name]),
            h('span', { class: 'wa-template-option__meta' }, [`${template.language} · ${template.category} · ${statusLabel(template.status)}`]),
            h('span', { class: 'wa-template-option__preview', dir: template.language.toLowerCase().startsWith('ar') ? 'rtl' : 'ltr' }, [template.components.find((component) => component.type === 'body')?.text ?? t(state, 'قالب بدون نص', 'Template without text')]),
            template.parameters.length === 0 ? null : h('span', { class: 'wa-template-option__count' }, [t(state, `${template.parameters.length} متغير`, `${template.parameters.length} variables`)]),
          ]))),
        state.live.conversationTemplateCursor === null ? null : button({ label: t(state, 'تحميل المزيد', 'Load more'), act: 'live-whatsapp-template-more', variant: 'ghost', small: true, busy: state.live.busy === 'whatsapp-template-more' }),
      ]),
      h('section', { class: 'wa-template-detail', 'aria-label': t(state, 'معاينة القالب', 'Template preview') }, selected === undefined
        ? [h('p', { class: 'field__hint' }, [t(state, 'اختر قالبًا لمعاينته وإدخال المتغيرات.', 'Select a template to preview it and enter its parameters.')])]
        : [
            h('div', { class: 'wa-template-detail__heading' }, [h('strong', {}, [selected.name]), h('span', { class: `badge ${selected.status === 'approved' ? 'badge--success' : 'badge--neutral'}` }, [statusLabel(selected.status)])]),
            h('div', { class: 'wa-template-preview', dir: direction }, [
              ...selected.components.filter((component) => component.type !== 'buttons').map((component) => component.text === null ? null : h('p', { class: `wa-template-preview__${component.type}` }, templatePreviewChildren(component.text, component.type, parameterValues))),
              ...selected.components.filter((component) => component.type === 'buttons').flatMap((component) => component.buttons.map((buttonInfo) => h('span', { class: 'wa-template-preview__button', 'aria-hidden': 'true' }, [buttonInfo.text]))),
            ]),
            selected.parameters.some((parameter) => parameter.mediaFormat !== undefined)
              ? notice('info', 'info', t(state, 'أدخل رابط HTTPS عام ومباشر لوسائط القالب.', 'Enter a public direct HTTPS URL for the template media.')) : null,
            selected.sendSupported ? null : h('p', { class: 'field__error', role: 'status' }, [selected.unsupportedReason ?? t(state, 'هذا القالب غير مدعوم للإرسال.', 'This template is not supported for sending.')]),
            ...selected.parameters.map((parameter) => {
              const key = whatsappParameterKey(parameter.key);
              const token = parameter.name ?? String(parameter.position);
              const label = parameter.mediaFormat !== undefined ? t(state, 'رابط وسائط HTTPS', 'HTTPS media URL') : parameter.example ? `${parameter.component === 'body' ? t(state, 'النص', 'Body') : parameter.component} · ${token} (${parameter.example})` : `${parameter.component === 'button' ? t(state, 'زر', 'Button') : parameter.component === 'header' ? t(state, 'الرأس', 'Header') : t(state, 'النص', 'Body')} · ${t(state, 'متغير', 'Variable')} ${token}`;
              return h('label', { class: 'field' }, [h('span', { class: 'field__label' }, [label]), h('input', { class: 'input', type: parameter.mediaFormat !== undefined ? 'url' : 'text', maxlength: 1024, value: state.dialogForm[key] ?? '', dir: 'auto', required: true, 'data-act': 'form', 'data-form': key, 'data-wa-parameter': parameter.key })]);
            }),
          ]),
    ]),
  ], [
    closeButton(state),
    button({ label: t(state, 'إرسال القالب', 'Send template'), icon: 'send', act: 'live-whatsapp-template-send', variant: 'primary', busy: state.live.busy === 'send-template', disabled: selected === undefined || selected.status !== 'approved' || !selected.sendSupported }),
  ], { size: 'lg', description: t(state, 'يُرسل كقالب Meta معتمد، ولا يتحول إلى رسالة نصية عادية.', 'Sent as an approved Meta template, never converted into ordinary free-form text.') });
}

function contactTemplatePicker(state: AppState, contactId: string): HTMLElement {
  const contact = contactTemplateContact(state, contactId);
  const numbers = contact === null ? [] : contactTemplateNumbers(contact);
  const resource = state.live.quickWhatsAppOptions;
  const options = resource.status === 'ready' ? resource.value : null;
  const connections = options?.connections ?? [];
  const connectionId = contactTemplateLine(state.dialogForm, connections);
  const templates = options?.templates.filter((entry) => entry.connectionId === connectionId && entry.status === 'approved') ?? [];
  const templateId = state.dialogForm['contactTemplateId'] ?? '';
  const selected = templates.find((entry) => entry.id === templateId);
  const definition = selected === undefined ? null : templateDefinition(selected);
  return dialogShell(state, t(state, 'إرسال قالب للعميل', 'Send template to contact'), [
    contact === null ? notice('warning', 'alert', t(state, 'ملف العميل غير متاح. أعد فتحه.', 'Contact no longer available. Reopen it.')) : null,
    contact?.suppressed.includes('whatsapp') ? notice('warning', 'alert', t(state, 'ألغى العميل الاشتراك في واتساب؛ لا ترسل له.', 'This contact opted out of WhatsApp; do not send.')) : null,
    numbers.length === 0 ? notice('warning', 'alert', t(state, 'لا يوجد رقم واتساب صالح لهذا العميل.', 'No valid WhatsApp number for this contact.')) : null,
    numbers.length > 0 ? field(t(state, 'رقم العميل', 'Contact number'), selectControl({
      act: 'form-toggle', form: 'contactTemplateIdentity', value: state.dialogForm['contactTemplateIdentity'] ?? numbers[0]!,
      options: numbers.map((number) => ({ value: number, label: `+${number}` })),
    })) : null,
    resource.status === 'loading' ? h('p', { role: 'status' }, [t(state, 'جارٍ تحميل صناديق الإرسال والقوالب…', 'Loading sending inboxes and templates…')]) : null,
    resource.status === 'error' ? inlineError(state, resource.error) : null,
    options !== null && connections.length === 0 ? notice('warning', 'alert', t(state, 'لا يوجد صندوق واتساب متاح للإرسال.', 'No WhatsApp inbox is available for sending.')) : null,
    connections.length > 0 ? field(t(state, 'إرسال من Inbox', 'Send from inbox'), selectControl({
      act: 'form-toggle', form: 'contactTemplateConnection', value: connectionId, options: [
        { value: '', label: t(state, 'اختر صندوق الإرسال', 'Choose a sending inbox') },
        ...connections.map((entry) => ({ value: entry.id, label: entry.displayName })),
      ],
    })) : null,
    connectionId !== '' && templates.length === 0 ? notice('info', 'info', t(state, 'لا توجد قوالب معتمدة متاحة لهذا الصندوق.', 'No approved templates available for this inbox.')) : null,
    templates.length > 0 ? selectControl({ act: 'form-toggle', form: 'contactTemplateId', value: templateId, ariaLabel: t(state, 'القالب', 'Template'), options: [{ value: '', label: t(state, 'اختر قالبًا', 'Choose a template') }, ...templates.map((entry) => ({ value: entry.id, label: `${entry.templateName} · ${entry.language}${templateDefinition(entry).sendSupported ? '' : ' (unsupported)'}` }))] }) : null,
    definition !== null && !definition.sendSupported ? notice('warning', 'alert', definition.unsupportedReason!) : null,
    state.formErrors['contactTemplate'] ? notice('warning', 'alert', state.formErrors['contactTemplate']) : null,
    ...(definition?.parameters ?? []).map((parameter) => h('label', { class: 'field' }, [
      h('span', { class: 'field__label' }, [parameter.mediaFormat === undefined ? `${parameter.component} {{${parameter.name ?? String(parameter.position)}}}` : t(state, 'رابط وسائط HTTPS', 'HTTPS media URL')]),
      h('input', { class: 'input', type: parameter.mediaFormat === undefined ? 'text' : 'url', maxlength: 1024, value: state.dialogForm[`contactTemplateParam_${parameter.key.replaceAll(':', '_')}`] ?? '', placeholder: parameter.example ?? (parameter.mediaFormat === undefined ? '' : 'https://example.com/media.jpg'), 'data-act': 'form', 'data-form': `contactTemplateParam_${parameter.key.replaceAll(':', '_')}` }),
    ])),
    state.live.error === null ? null : inlineError(state, state.live.error),
  ], [
    closeButton(state),
    button({ label: t(state, 'إرسال القالب', 'Send template'), icon: 'send', act: 'live-contact-template-send', variant: 'primary', busy: state.live.busy === 'contact-template-send', disabled: contact === null || contact.suppressed.includes('whatsapp') || numbers.length === 0 || connectionId === '' || definition === null || !definition.sendSupported }),
  ], { description: t(state, 'يُرسل كقالب معتمد فقط، وتظهر نتيجة التسليم بعد رد Meta.', 'Queued as an approved template; delivery status follows Meta’s response.') });
}

function quickWhatsAppDialog(state: AppState): HTMLElement {
  const resource = state.live.quickWhatsAppOptions;
  const connections = resource.status === 'ready' ? resource.value.connections : [];
  const connectionId = state.dialogForm['quickConnectionId'] ?? connections[0]?.id ?? '';
  const allTemplates = resource.status === 'ready' ? resource.value.templates.filter((entry) => entry.connectionId === connectionId && entry.status === 'approved') : [];
  const search = normalizeSearchText(state.dialogForm['quickTemplateSearch'] ?? '');
  const templates = allTemplates.filter((entry) => normalizeSearchText(`${entry.templateName} ${JSON.stringify(entry.components)} ${entry.language}`).includes(search));
  const selected = templates.find((entry) => entry.id === state.dialogForm['quickTemplateId']);
  const definition = selected === undefined ? null : templateDefinition(selected);
  const country = state.dialogForm['quickCountry'] ?? 'EG';
  const number = quickWhatsAppNumber(state.dialogForm['quickPeerIdentity'] ?? '', country);
  const lookup = state.live.quickWhatsAppLookup?.result;
  const customer = lookup?.status === 'ready' ? lookup.value.customer : null;
  const existing = customer?.state === 'mine' || customer?.state === 'other';
  return dialogShell(state, t(state, 'رسالة واتساب جديدة', 'New WhatsApp message'), [
    notice('info', 'info', t(state, 'لبدء محادثة مع رقم جديد، استخدم قالبًا معتمدًا. ستُنشأ جهة الاتصال عندما يرد العميل.', 'Start a new number with an approved template. A contact is created when they reply.')),
    resource.status === 'loading' ? h('p', { role: 'status' }, [t(state, 'جارٍ تحميل أرقام واتساب والقوالب…', 'Loading WhatsApp numbers and templates…')]) : null,
    resource.status === 'error' ? inlineError(state, resource.error) : null,
    connections.length === 0 && resource.status === 'ready' ? notice('warning', 'alert', t(state, 'لا يوجد رقم واتساب متاح لك.', 'No WhatsApp number is available to you.')) : null,
    h('div', { class: 'form-grid quick-phone' }, [
      h('label', { class: 'field' }, [h('span', { class: 'field__label' }, [t(state, 'الدولة', 'Country')]), selectControl({ act: 'live-quick-whatsapp-change', form: 'quickCountry', value: country, options: quickWhatsAppCountries(state.lang) })]),
      h('label', { class: 'field' }, [h('span', { class: 'field__label' }, [t(state, 'رقم العميل', 'Customer number')]), h('input', { class: 'input', type: 'tel', dir: 'ltr', autocomplete: 'tel', required: true, inputmode: 'tel', value: state.dialogForm['quickPeerIdentity'] ?? '', placeholder: '01012345678', 'data-act': 'live-quick-whatsapp-change', 'data-form': 'quickPeerIdentity' })]),
    ]),
    h('p', { class: 'field__hint' }, [number === null ? t(state, 'اكتب الرقم المحلي أو الصق الرقم الدولي؛ سنضيف كود الدولة تلقائيًا.', 'Enter a local number or paste an international number; we’ll add the country code automatically.') : t(state, `رقم الإرسال إليه: ${number}`, `Sending to: ${number}`)]),
    fieldError(state, 'quickPeerIdentity'),
    connections.length > 0 ? h('label', { class: 'field' }, [h('span', { class: 'field__label' }, [t(state, 'رقم الإرسال', 'Send from')]), selectControl({ act: 'live-quick-whatsapp-change', form: 'quickConnectionId', value: connectionId, options: connections.map((entry) => ({ value: entry.id, label: entry.displayName })) })]) : null,
    quickWhatsAppCustomer(state),
    !existing && allTemplates.length === 0 && resource.status === 'ready' ? notice('warning', 'alert', t(state, 'لا توجد قوالب معتمدة لهذا الرقم؛ زامن القوالب من القنوات.', 'No approved templates for this number; sync them from Channels.')) : null,
    !existing && allTemplates.length > 0 ? h('label', {class:'field'}, [h('span',{class:'field__label'},[t(state,'ابحث عن القالب','Find a template')]),h('input',{class:'input',type:'search',value:state.dialogForm['quickTemplateSearch'] ?? '',placeholder:t(state,'اسم القالب أو نص الرسالة…','Template name or message text…'),'data-act':'form-toggle','data-form':'quickTemplateSearch'})]) : null,
    !existing && allTemplates.length > 0 && templates.length === 0 ? notice('info','info',t(state,'لا توجد قوالب مطابقة للبحث.','No matching templates.')) : null,
    !existing && templates.length > 0 ? h('label', { class: 'field' }, [h('span', { class: 'field__label' }, [t(state, 'القالب المعتمد', 'Approved template')]), selectControl({ act: 'form-toggle', form: 'quickTemplateId', value: selected?.id ?? '', options: [{ value: '', label: t(state, 'اختر قالبًا', 'Choose a template') }, ...templates.map((entry) => ({ value: entry.id, label: `${entry.templateName} · ${entry.language}${templateDefinition(entry).sendSupported ? '' : ' (unsupported)'}` }))] })]) : null,
    !existing && definition !== null && !definition.sendSupported ? notice('warning', 'alert', definition.unsupportedReason!) : null,
    ...(existing ? [] : definition?.parameters ?? []).map((parameter) => h('label', { class: 'field' }, [
      h('span', { class: 'field__label' }, [parameter.mediaFormat === undefined ? `${parameter.component} {{${parameter.name ?? String(parameter.position)}}}` : t(state, 'رابط وسائط HTTPS', 'HTTPS media URL')]),
      h('input', { class: 'input', type: parameter.mediaFormat === undefined ? 'text' : 'url', maxlength: 1024, value: state.dialogForm[`quickParam_${parameter.key.replaceAll(':', '_')}`] ?? '', placeholder: parameter.example ?? '', 'data-act': 'form', 'data-form': `quickParam_${parameter.key.replaceAll(':', '_')}` }),
    ])),
    state.formErrors['quickWhatsApp'] ? notice('warning', 'alert', state.formErrors['quickWhatsApp']) : null,
    state.live.error === null ? null : inlineError(state, state.live.error),
  ], [closeButton(state), button({ label: t(state, 'إرسال القالب', 'Send template'), icon: 'send', act: 'live-quick-whatsapp-send', variant: 'primary', busy: state.live.busy === 'quick-whatsapp-send', disabled: connectionId === '' || number === null || lookup?.status === 'loading' || lookup?.status === 'error' || existing || (customer?.state === 'unassigned' && customer.connectionId !== connectionId) || definition === null || !definition.sendSupported })], { description: t(state, 'ستظهر المحادثة في صندوق الوارد بعد إضافة الرسالة إلى الطابور. التسليم الفعلي يعتمد على Meta.', 'The conversation appears in Inbox after queueing. Actual delivery depends on Meta.') });
}

function whatsappParameterKey(key: string): string { return `whatsappTemplateParameter_${key.replaceAll(':', '_')}`; }
function templatePreviewChildren(text: string, component: string, values: Readonly<Record<string, string>>): Child[] {
  const result: Child[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/\{\{([^}]+)\}\}/g)) {
    const at = match.index!;
    const token = match[0];
    const position = match[1]!;
    if (at > cursor) result.push(text.slice(cursor, at));
    const key = `${component}:${position}`;
    result.push(h('mark', { class: 'wa-template-preview__variable', 'data-template-preview-key': key }, [values[key] || token]));
    cursor = at + token.length;
  }
  if (cursor < text.length) result.push(text.slice(cursor));
  return result;
}

function automationDelete(state: AppState, automationId: string): HTMLElement {
  const automation = rowsOf(state.live.automations).find((item) => item.id === automationId);
  const title = t(state, 'حذف مسودة الأتمتة؟', 'Delete automation draft?');
  if (automation === undefined || automation.state !== 'draft') {
    return dialogShell(state, title, [notice('warning', 'alert', t(state, 'لم تعد هذه المسودة متاحة للحذف. حدّث القائمة.', 'This draft is no longer available to delete. Refresh the list.'))], [closeButton(state)]);
  }
  return dialogShell(state, title, [
    h('p', {}, [h('strong', {}, [`“${automation.name}”`]), ' ', t(state, 'لم تُشغّل من قبل. حذف هذه المسودة يزيلها نهائيًا.', 'has never run. Deleting this draft permanently removes it.')]),
    inlineError(state, state.live.error),
  ], [
    closeButton(state),
    button({ label: t(state, 'حذف المسودة', 'Delete Draft'), act: 'live-automation-delete-confirm', arg: automation.id, variant: 'danger', busy: state.live.busy === `automation-delete:${automation.id}` }),
  ]);
}

function workspaceLabel(state: AppState, labelId: string): HTMLElement {
  const label = rowsOf(state.live.workspaceLabels).find((item) => item.id === labelId);
  const editing = label !== undefined;
  const busy = state.live.busy === `metadata:${editing ? 'update-label' : 'create-label'}${editing ? `:${label.id}` : ''}`;
  const selectedColor = labelColor(state.dialogForm['labelColor'] ?? label?.color ?? '#3B82F6');
  return dialogShell(state, editing ? t(state, 'تعديل التصنيف', 'Edit label') : t(state, 'تصنيف جديد', 'New label'), [
    inlineError(state, state.live.error),
    h('form', { class: 'form-grid', 'data-submit': editing ? 'live-workspace-label-update' : 'live-workspace-label-create', novalidate: true }, [
      textInput('labelName', state.dialogForm['labelName'] ?? label?.name ?? '', t(state, 'الاسم', 'Name'), { required: true }),
      labelColorPicker(state, selectedColor),
    ]),
  ], [closeButton(state), button({ label: editing ? t(state, 'حفظ', 'Save') : t(state, 'إنشاء', 'Create'), act: editing ? 'live-workspace-label-update' : 'live-workspace-label-create', variant: 'primary', busy })]);
}

const LABEL_COLORS = ['#3B82F6', '#14B8A6', '#22C55E', '#EAB308', '#F97316', '#EF4444', '#EC4899', '#8B5CF6'] as const;

function labelColorPicker(state: AppState, color: string): HTMLElement {
  return h('div', { class: 'field' }, [
    h('span', { class: 'field__label' }, [t(state, 'اللون', 'Color')]),
    h('div', { class: 'button-row', 'aria-label': t(state, 'ألوان مقترحة', 'Suggested colours') }, LABEL_COLORS.map((value) => h('button', { type: 'button', class: 'btn btn--sm label-color-choice', style: `--label-color:${value};background:${value}`, title: value, 'aria-label': value, 'aria-pressed': String(value === color), 'data-act': 'form-toggle', 'data-arg': `labelColor:${value}` }, []))),
    h('div', { class: 'input-affix' }, [
      h('input', { class: 'input input--color', type: 'color', value: color, 'data-act': 'form-toggle', 'data-form': 'labelColor' }),
      h('input', { class: 'input', value: state.dialogForm['labelColor'] ?? color, pattern: '^#[0-9A-Fa-f]{6}$', maxlength: 7, placeholder: '#3B82F6', 'data-act': 'form-toggle', 'data-form': 'labelColor', 'aria-label': t(state, 'رمز اللون HEX', 'HEX color') }),
    ]),
    h('div', { class: 'metadata__label', style: `--label-color:${color}` }, [h('span', { class: 'metadata__swatch', 'aria-hidden': 'true' }), t(state, 'معاينة التصنيف', 'Label preview')]),
    fieldError(state, 'labelColor'),
  ]);
}

function labelColor(value: string): string { return /^#[0-9A-Fa-f]{6}$/.test(value) ? value.toUpperCase() : '#3B82F6'; }

function retireLabelDialog(state: AppState, labelId: string): HTMLElement {
  const label = rowsOf(state.live.workspaceLabels).find((item) => item.id === labelId);
  const title = t(state, 'إيقاف التصنيف؟', 'Retire label?');
  if (label === undefined || label.state !== 'active') return dialogShell(state, title, [notice('warning', 'alert', t(state, 'لم يعد هذا التصنيف متاحًا للإيقاف. حدّث القائمة.', 'This label is no longer available to retire. Refresh the list.'))], [closeButton(state)]);
  return dialogShell(state, title, [
    h('p', {}, [h('strong', {}, [`“${label.name}”`]), ' ', t(state, 'لن يكون متاحًا لإسنادات جديدة. سيبقى استخدامه التاريخي ظاهرًا.', 'will no longer be available for new assignments. Existing historical usage will remain.')]),
    inlineError(state, state.live.error),
  ], [closeButton(state), button({ label: t(state, 'إيقاف التصنيف', 'Retire label'), act: 'live-workspace-label-retire-confirm', arg: label.id, variant: 'danger', busy: state.live.busy === `metadata:retire-label:${label.id}` })]);
}

function inlineLabel(state: AppState, arg: string): HTMLElement {
  const [target, entityId] = arg.split('|');
  if ((target !== 'contact' && target !== 'conversation') || entityId === undefined) return dialogShell(state, t(state, 'تصنيف جديد', 'New label'), [notice('warning', 'alert', t(state, 'السجل لم يعد متاحًا. أعد فتحه وحاول مرة أخرى.', 'This record is no longer available. Reopen it and try again.'))], [closeButton(state)]);
  const color = labelColor(state.dialogForm['labelColor'] ?? '#3B82F6');
  return dialogShell(state, t(state, 'تصنيف جديد', 'New label'), [
    inlineError(state, state.live.error),
    h('form', { class: 'form-grid', 'data-submit': 'live-inline-label-create', novalidate: true }, [
      textInput('labelName', state.dialogForm['labelName'] ?? '', t(state, 'الاسم', 'Name'), { required: true }),
      labelColorPicker(state, color),
    ]),
  ], [closeButton(state), button({ label: t(state, 'إنشاء وإضافة', 'Create and assign'), act: 'live-inline-label-create', arg, variant: 'primary', busy: state.live.busy === `metadata:${target}:${entityId}` })]);
}

function savedInboxView(state: AppState, mode: string): HTMLElement {
  const editing = mode === 'update';
  const selected = state.live.savedViews.status === 'ready'
    ? state.live.savedViews.value.find((view) => view.id === state.live.selectedSavedViewId)
    : undefined;
  const form = state.dialogForm;
  const visibility = form['savedViewVisibility'] ?? selected?.visibility ?? 'private';
  const teams = rowsOf(state.live.teams).filter((team) => !team.archived);
  const busy = state.live.busy === 'saved-view-create' || state.live.busy === `saved-view-update:${selected?.id ?? ''}`;
  return dialogShell(
    state,
    editing ? t(state, 'تحديث العرض المحفوظ', 'Update saved view') : t(state, 'حفظ عرض', 'Save view'),
    [
      inlineError(state, state.live.error),
      h('form', { class: 'form-grid', 'data-submit': editing ? 'live-inbox-saved-view-update' : 'live-inbox-saved-view-create', novalidate: true }, [
        textInput('savedViewName', form['savedViewName'] ?? selected?.name ?? '', t(state, 'اسم العرض', 'View name'), { required: true }),
        field(t(state, 'الوصول', 'Visibility'), selectControl({ act: 'form', form: 'savedViewVisibility', value: visibility, options: [
          { value: 'private', label: t(state, 'خاص بي', 'Private') },
          { value: 'team', label: t(state, 'الفريق', 'Team') },
          { value: 'workspace', label: t(state, 'مساحة العمل', 'Workspace') },
        ] })),
        visibility === 'team'
          ? field(t(state, 'الفريق', 'Team'), selectControl({ act: 'form', form: 'savedViewTeamId', value: form['savedViewTeamId'] ?? selected?.teamId ?? '', options: [
            { value: '', label: t(state, 'اختر فريقًا', 'Choose a team') },
            ...teams.map((team) => ({ value: team.id, label: team.name })),
          ] }))
          : null,
        h('p', { class: 'field__hint' }, [t(state, 'سيُحفظ الفلتر الحالي فقط. الأرشيف خارج الـInbox التشغيلي.', 'Only the current filters are saved. Archived conversations stay outside the operational Inbox.')]),
      ]),
    ],
    [
      closeButton(state),
      button({ label: editing ? t(state, 'تحديث', 'Update') : t(state, 'حفظ', 'Save'), act: editing ? 'live-inbox-saved-view-update' : 'live-inbox-saved-view-create', variant: 'primary', busy, disabled: editing && selected === undefined }),
    ],
  );
}

function changePasswordDialog(state: AppState): HTMLElement {
  const busy = state.live.busy === 'change-password';
  return dialogShell(
    state,
    t(state, 'تغيير كلمة المرور', 'Change password'),
    [
      inlineError(state, state.live.error),
      h('form', { class: 'form-grid', 'data-submit': 'live-change-password', novalidate: true }, [
        passwordInput(state, 'currentPassword', t(state, 'كلمة المرور الحالية', 'Current password'), 'current-password'),
        passwordInput(state, 'newPassword', t(state, 'كلمة المرور الجديدة', 'New password'), 'new-password'),
        passwordInput(state, 'confirmPassword', t(state, 'تأكيد كلمة المرور الجديدة', 'Confirm new password'), 'new-password'),
        h('p', { class: 'field__hint' }, [t(state, 'استخدم 12 حرفًا على الأقل. ستُنهى كل الجلسات الأخرى.', 'Use at least 12 characters. Every other session will be signed out.')]),
      ]),
    ],
    [
      closeButton(state),
      // The label stays put while busy: the spinner says it is working, and a
      // longer word would widen the button under the pointer.
      button({ label: t(state, 'تحديث كلمة المرور', 'Update password'), act: 'live-change-password', variant: 'primary', busy }),
    ],
    { description: t(state, 'تبقى هذه الجلسة مفتوحة بعد نجاح التغيير.', 'This session stays signed in after a successful change.') },
  );
}

function passwordInput(state: AppState, key: string, label: string, autocomplete: string): HTMLElement {
  const error = state.formErrors[key];
  return h('div', { class: 'field' }, [
    h('label', { class: 'field__label', for: key }, [label]),
    h('div', { class: 'input-affix' }, [
      h('input', {
        id: key,
        class: error === undefined ? 'input' : 'input input--invalid',
        type: state.passwordVisible ? 'text' : 'password',
        autocomplete,
        ...LITERAL_INPUT,
        dir: 'ltr',
        required: true,
        value: state.dialogForm[key] ?? '',
        'data-act': 'form',
        'data-form': key,
      }),
      button({
        icon: state.passwordVisible ? 'eyeOff' : 'eye',
        act: 'password-visibility',
        variant: 'ghost',
        small: true,
        pressed: state.passwordVisible,
        title: state.passwordVisible ? t(state, 'إخفاء كلمات المرور', 'Hide passwords') : t(state, 'إظهار كلمات المرور', 'Show passwords'),
        extraClass: 'input-affix__button',
      }),
    ]),
    fieldError(state, key),
  ]);
}

/* --------------------------------------------------------------- channels -- */

/**
 * Connects one provider asset, using the fields the API actually takes.
 *
 * A Meta channel names a Meta app that must already be configured on the server
 * — the browser never sees or sends an app secret. The token is write-only: it
 * goes out once in this request, is stored encrypted, and never comes back.
 */
function connectChannel(state: AppState, kind: string): HTMLElement {
  const item = catalogueItem(kind);
  const live = state.live;
  const form = state.dialogForm;
  if (item === undefined || item.kind === 'telegram') {
    return dialogShell(
      state,
      t(state, 'القناة غير متاحة', 'Channel not available'),
      [notice('info', 'info', t(state, 'هذه القناة غير مدعومة في هذا الإصدار.', 'This channel is not supported in this version.'))],
      [closeButton(state)],
    );
  }
  const name = t(state, item.name.ar, item.name.en);
  const busy = live.busy === 'connect-channel';
  return dialogShell(
    state,
    t(state, `ربط ${name}`, `Connect ${name}`),
    [
      h('div', { class: 'dialog__lead' }, [
        channelTile(item.kind, 'lg'),
        h('p', {}, [
          item.meta
            ? t(state, 'أدخل بيانات الأصل من Meta Business. تبدأ القناة بحالة «بانتظار التحقق» حتى يقبل المزوّد بيانات الاعتماد.', 'Enter the asset details from Meta Business. The channel starts as “Verification needed” until the provider accepts the credential.')
            : t(state, 'سيوقّع خادمك التسليمات بهذا المفتاح. احتفظ به في نظامك المرسل فقط.', 'Your installation signs deliveries with this key. Keep it only in the sending system.'),
        ]),
      ]),
      item.meta ? metaSetupGuide(state, item.kind) : null,
      inlineError(state, live.error),
      h('form', { class: 'form-grid', 'data-submit': 'live-connect-channel', novalidate: true }, [
        item.meta
          ? h('div', { class: 'field' }, [
              h('label', { class: 'field__label', for: 'channel-app' }, [t(state, 'معرّف تطبيق Meta', 'Meta App ID')]),
              textInput('channelProviderApp', form['channelProviderApp'] ?? '', '123456789012345', { id: 'channel-app', inputmode: 'numeric', required: true }),
              h('p', { class: 'field__hint' }, [t(state, 'استخدم تطبيق Meta نفسه لكل أرقام واتساب والصفحات المرتبطة به؛ لا تنشئ تطبيقًا لكل رقم.', 'Reuse this Meta app for its WhatsApp numbers and linked Pages; do not create one app per number.')]),
              fieldError(state, 'channelProviderApp'),
            ])
          : null,
        kind === 'whatsapp' ? h('div', { class: 'field' }, [
          h('label', { class: 'field__label', for: 'channel-waba' }, [t(state, 'معرّف حساب واتساب للأعمال (WABA ID)', 'WhatsApp Business Account ID (WABA ID)')]),
          textInput('channelWaba', form['channelWaba'] ?? '', '1635676328136908', { id: 'channel-waba', inputmode: 'numeric', required: true }),
          h('p', { class: 'field__hint' }, [t(state, 'الحساب الواحد قد يضم عدة أرقام. نستخدم هذا المعرّف للقوالب والاشتراك في الأحداث.', 'One account may own multiple numbers. This ID identifies its templates and webhook subscription.')]),
          fieldError(state, 'channelWaba'),
        ]) : null,
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label', for: 'channel-asset' }, [t(state, item.asset.ar, item.asset.en)]),
          textInput('channelAsset', form['channelAsset'] ?? '', '', { id: 'channel-asset', required: true }),
          fieldError(state, 'channelAsset'),
        ]),
        kind === 'instagram' ? h('div', { class: 'field' }, [
          h('label', { class: 'field__label', for: 'channel-page' }, [t(state, 'معرّف صفحة فيسبوك المرتبطة', 'Linked Facebook Page ID')]),
          textInput('channelPage', form['channelPage'] ?? '', '123456789012345', { id: 'channel-page', inputmode: 'numeric', required: true }),
          h('p', { class: 'field__hint' }, [t(state, 'استخدم رمز وصول الصفحة نفسها. يتحقق الخادم من ربط الصفحة بحساب إنستجرام.', 'Use the matching Page access token. The server verifies that this Page links to the Instagram account.')]),
          fieldError(state, 'channelPage'),
        ]) : null,
        kind === 'custom' ? h('div', { class: 'field field--wide' }, [
          h('label', { class: 'field__label', for: 'channel-outbound' }, [t(state, 'رابط استقبال الردود', 'Reply URL')]),
          textInput('channelOutboundUrl', form['channelOutboundUrl'] ?? '', 'https://crm.school.example/convo', { id: 'channel-outbound', inputmode: 'url' }),
          h('p', { class: 'field__hint' }, [t(state,
            'يرسل Convo ردود فريقك إلى هذا الرابط موقّعة بنفس المفتاح. بدونه تصل رسائل العملاء، لكن لا يمكن الرد عليها.',
            'Convo posts your team’s replies here, signed with the same key. Without it customer messages still arrive, but nobody can answer them.')]),
          fieldError(state, 'channelOutboundUrl'),
        ]) : null,
        item.meta ? null : h('div', { class: 'field field--wide' }, [
          h('label', { class: 'field__label', for: 'channel-origins' }, [
            kind === 'custom' ? t(state, 'مصادر المتصفح المسموح بها (اختياري)', 'Allowed browser origins (optional)') : t(state, 'المصادر المسموح لها بالإرسال', 'Allowed sending origins'),
          ]),
          h('textarea', {
            id: 'channel-origins',
            class: 'input textarea',
            rows: '2',
            dir: 'ltr',
            ...LITERAL_INPUT,
            placeholder: 'https://school.example',
            'data-act': 'form',
            'data-form': 'channelOrigins',
          }, [form['channelOrigins'] ?? '']),
          h('p', { class: 'field__hint' }, [kind === 'custom'
            ? t(state,
              'خادمك يرسل دون مصدر ولا يحتاج شيئًا هنا. أضف مصدرًا فقط إذا كانت صفحة ويب سترسل إلينا مباشرة.',
              'Your server posts without an Origin and needs nothing here. Add one only if a web page will post to us directly.')
            : t(state,
              'مصدر واحد في كل سطر، مثل https://school.example. أي تسليم من مصدر آخر يُرفض، لذا بدونه لا تصل أي رسالة.',
              'One per line, e.g. https://school.example. Deliveries from anywhere else are refused, so without one no message arrives.')]),
          fieldError(state, 'channelOrigins'),
        ]),
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label', for: 'channel-name' }, [t(state, 'اسم العرض', 'Display name')]),
          textInput('channelName', form['channelName'] ?? '', t(state, 'مثال: خط التسجيل', 'e.g. Admissions line'), { id: 'channel-name', required: true }),
          fieldError(state, 'channelName'),
        ]),
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label', for: 'channel-token' }, [
            item.meta ? t(state, 'رمز الوصول', 'Access token') : t(state, 'مفتاح التوقيع', 'Signing key'),
          ]),
          h('input', {
            id: 'channel-token',
            class: 'input',
            type: 'password',
            autocomplete: 'off',
            ...LITERAL_INPUT,
            dir: 'ltr',
            required: true,
            value: form['channelToken'] ?? '',
            'data-act': 'form',
            'data-form': 'channelToken',
          }),
          h('p', { class: 'field__hint' }, [t(state, 'يُحفظ مشفّرًا ولا يُعرض مرة أخرى.', 'Stored encrypted and never shown again.')]),
          fieldError(state, 'channelToken'),
        ]),
      ]),
    ],
    [
      closeButton(state),
      button({
        label: t(state, 'ربط القناة', 'Connect channel'),
        act: 'live-connect-channel',
        variant: 'primary',
        busy,
      }),
    ],
  );
}

function metaSetupGuide(state: AppState, kind: string): HTMLElement {
  const steps: readonly [string, string][] = kind === 'whatsapp'
    ? [
        ['جهّز رقم WhatsApp Business المملوك للمؤسسة', 'Prepare the business-owned WhatsApp number'],
        ['انسخ Phone Number ID من WhatsApp Manager، وليس رقم الهاتف نفسه', 'Copy the Phone Number ID from WhatsApp Manager, not the phone number'],
        ['استخدم رمز وصول مخوّل لهذا الأصل؛ لا تستخدم App Secret أو رمز صفحة أخرى', 'Use a token authorized for this asset; never use an App Secret or a token for another asset'],
      ]
    : kind === 'messenger'
      ? [
          ['تأكد أن صفحة Facebook مملوكة لمساحة الأعمال ومضافة إلى تطبيق Meta', 'Confirm the Facebook Page is owned by the business and added to the Meta app'],
          ['انسخ Page ID واستخدم Page access token لنفس الصفحة', 'Copy the Page ID and use a Page access token for that same Page'],
          ['فعّل استقبال الرسائل والـWebhook في Meta قبل اختبار أول رسالة', 'Enable messaging and the Meta webhook before testing the first inbound message'],
        ]
      : [
          ['استخدم حساب Instagram احترافيًا ومربوطًا بصفحة Facebook التي تملكها', 'Use a professional Instagram account linked to a Facebook Page you control'],
          ['انسخ Instagram Account ID، وليس @username', 'Copy the Instagram Account ID, not the @username'],
          ['انسخ Page ID واستخدم Page access token للصفحة المرتبطة بحساب إنستجرام', 'Copy the linked Page ID and use its Page access token'],
          ['امنح تطبيق Meta صلاحية Instagram Messaging لهذا الأصل وفَعّل الـWebhook', 'Grant the Meta app Instagram Messaging access to this asset and enable its webhook'],
        ];

  return h('section', { class: 'channel-setup-guide', 'aria-label': t(state, 'قبل ربط Meta', 'Before connecting Meta') }, [
    h('h3', { class: 'channel-setup-guide__title' }, [t(state, 'قبل الربط', 'Before you connect')]),
    h('ol', { class: 'channel-setup-guide__steps' }, steps.map(([ar, en]) => h('li', {}, [t(state, ar, en)]))),
    h('p', { class: 'field__hint' }, [t(state, 'بعد الحفظ اضغط «التحقق من الاتصال». ستظل القناة بانتظار الإعداد حتى يؤكد Meta الاعتماد ويصل Webhook حقيقي. لا ترسل بيانات العملاء للاختبار.', 'After saving, run “Verify connection”. The channel remains in setup until Meta accepts the credential and a real webhook arrives. Do not use customer data for testing.')]),
  ]);
}

/** Disconnecting is confirmed, and says what it costs. */
function disconnectChannel(state: AppState, connectionId: string): HTMLElement {
  const live = state.live;
  const connection = rowsOf(live.connections).find((entry) => entry.id === connectionId);
  const title = t(state, 'فصل القناة', 'Disconnect channel');
  if (connection === undefined || connection.disconnected_at !== null) {
    return dialogShell(state, title, [notice('warning', 'alert', t(state, 'هذا الاتصال لم يعد نشطًا. حدّث القائمة.', 'This connection is no longer active. Refresh the list.'))], [closeButton(state)]);
  }
  return dialogShell(
    state,
    title,
    [
      notice('warning', 'alert', h('span', {}, [
        t(state, 'سيُفصل ', 'Disconnecting '),
        h('bdi', {}, [connection.display_name]),
        t(
          state,
          ' وتُلغى بيانات اعتماده المحفوظة. يبقى سجل المحادثات، وتحتاج إلى رمز جديد لإعادة الربط.',
          ' revokes its stored credential. Conversation history is kept; reconnecting needs a new token.',
        ),
      ])),
      inlineError(state, live.error),
    ],
    [
      closeButton(state),
      button({
        label: t(state, 'فصل القناة', 'Disconnect'),
        act: 'live-disconnect-channel',
        arg: connection.id,
        variant: 'danger',
        busy: live.busy === `disconnect-channel:${connection.id}`,
      }),
    ],
  );
}

/* ----------------------------------------------------------------- people -- */

function invite(state: AppState): HTMLElement {
  const live = state.live;
  const roles = rowsOf(live.roles);
  const busy = live.busy === 'invite';
  return dialogShell(
    state,
    t(state, 'دعوة عضو', 'Invite a member'),
    [
      inlineError(state, live.error),
      h('form', { class: 'form-grid', 'data-submit': 'live-invite', novalidate: true }, [
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label', for: 'invite-email' }, [t(state, 'البريد الإلكتروني', 'Email')]),
          textInput('inviteEmail', state.dialogForm['inviteEmail'] ?? '', 'name@company.com', { id: 'invite-email', type: 'email', autocomplete: 'off', required: true }),
          fieldError(state, 'inviteEmail'),
        ]),
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label', for: 'invite-role' }, [t(state, 'الدور', 'Role')]),
          selectControl({
            id: 'invite-role',
            value: state.dialogForm['inviteRole'] ?? '',
            form: 'inviteRole',
            options: [{ value: '', label: t(state, 'اختر دورًا', 'Choose a role') }, ...roles.map((role) => ({ value: role.id, label: role.name }))],
          }),
          fieldError(state, 'inviteRole'),
        ]),
      ]),
      inboxAccessFields(state, 'invite'),
      notice('plain', 'shield', t(state, 'الدعوة رابط يُستخدم مرة واحدة. لا توجد كلمة مرور افتراضية.', 'The invitation is a single-use link. No default password is created.')),
    ],
    [
      closeButton(state),
      button({ label: t(state, 'إنشاء الدعوة', 'Create invitation'), act: 'live-invite', variant: 'primary', busy }),
    ],
  );
}

/**
 * Offering ownership is confirmed first, and said plainly: it hands the company
 * to somebody else once they accept, and only they can complete it.
 */
function ownershipOffer(state: AppState, membershipId: string): HTMLElement {
  const live = state.live;
  const person = rowsOf(live.people).find((entry) => entry.membership_id === membershipId);
  const title = t(state, 'نقل ملكية مساحة العمل', 'Transfer workspace ownership');
  if (person === undefined) {
    return dialogShell(state, title, [notice('warning', 'alert', t(state, 'لم يعد هذا العضو موجودًا. حدّث القائمة.', 'This member no longer exists. Refresh the list.'))], [closeButton(state)]);
  }
  return dialogShell(
    state,
    title,
    [
      notice('warning', 'shield', h('span', {}, [
        t(state, 'سيُرسل عرض ملكية إلى ', 'An ownership offer will be sent to '),
        h('bdi', {}, [person.email]),
        t(state, '. عند قبوله يصبح المالك، ولا يمكنك التراجع إلا بإلغاء العرض قبل القبول.', '. Once they accept they become the Owner; you can only undo it by cancelling before they accept.'),
      ])),
      inlineError(state, live.error),
    ],
    [
      closeButton(state),
      button({
        label: t(state, 'إرسال العرض', 'Send offer'),
        act: 'live-offer-ownership',
        arg: person.membership_id,
        variant: 'danger',
        busy: live.busy === 'offer-ownership',
      }),
    ],
  );
}

/* -------------------------------------------------------------- campaigns -- */

function missingCampaign(state: AppState, title: string): HTMLElement {
  return dialogShell(
    state,
    title,
    [notice('warning', 'alert', t(state, 'لم تعد الحملة موجودة. حدّث القائمة.', 'The campaign no longer exists. Refresh the list.'))],
    [closeButton(state)],
  );
}

function campaignTestSend(state: AppState, campaignId: string): HTMLElement {
  const live = state.live;
  const title = t(state, 'إرسال تجريبي', 'Send a test');
  const campaign = rowsOf(live.campaigns).find((entry) => entry.id === campaignId);
  if (campaign === undefined) return missingCampaign(state, title);
  const recipients = rowsOf(live.testRecipients).filter((entry) => entry.connection_id === campaign.connection_id);
  const selected = state.dialogForm['campaignTestRecipient'] ?? recipients[0]?.id ?? '';
  const status: Child = live.testRecipients.status === 'loading' || live.testRecipients.status === 'idle'
    ? notice('plain', 'clock', t(state, 'جارٍ تحميل المستلمين المصرّح لهم…', 'Loading authorized recipients…'))
    : live.testRecipients.status === 'error'
      ? inlineError(state, live.testRecipients.error)
      : recipients.length === 0
        ? notice('warning', 'shield', t(state, 'لا يوجد مستلم تجريبي مصرّح له على هذه القناة. أضفه من شاشة القنوات.', 'No test recipient is authorized on this channel. Add one from Channels.'))
        : null;
  return dialogShell(
    state,
    title,
    [
      h('p', { class: 'dialog__subject' }, [campaign.name]),
      status,
      recipients.length === 0
        ? null
        : field(
            t(state, 'المستلم التجريبي', 'Test recipient'),
            selectControl({
              value: selected,
              form: 'campaignTestRecipient',
              options: recipients.map((recipient) => ({ value: recipient.id, label: `${recipient.label} · ${recipient.peer_identity}` })),
            }),
            t(state, 'تُرسل النسخة الحالية إلى هذا المستلم فقط، عبر فحوص القناة نفسها.', 'The current revision goes to this recipient only, through the same channel checks.'),
          ),
      inlineError(state, live.error),
    ],
    [
      closeButton(state),
      button({
        label: t(state, 'إرسال الاختبار', 'Send test'),
        icon: 'send',
        act: 'live-campaign-test-send',
        arg: campaign.id,
        variant: 'primary',
        busy: live.busy === `campaign-test-send:${campaign.id}`,
        disabled: recipients.length === 0 || selected === '',
      }),
    ],
  );
}

function campaignSchedule(state: AppState, campaignId: string): HTMLElement {
  const live = state.live;
  const title = t(state, 'جدولة الإطلاق', 'Schedule launch');
  const campaign = rowsOf(live.campaigns).find((entry) => entry.id === campaignId);
  if (campaign === undefined) return missingCampaign(state, title);
  return dialogShell(
    state,
    title,
    [
      h('p', { class: 'dialog__subject' }, [campaign.name]),
      h('div', { class: 'field' }, [
        h('label', { class: 'field__label', for: 'campaign-schedule' }, [t(state, 'وقت الإطلاق', 'Launch time')]),
        h('input', {
          id: 'campaign-schedule',
          class: 'input',
          type: 'datetime-local',
          value: state.dialogForm['campaignScheduleAt'] ?? '',
          'data-act': 'form',
          'data-form': 'campaignScheduleAt',
        }),
        h('p', { class: 'field__hint' }, [
          t(state, `بتوقيت جهازك. يجب أن يكون وقتًا مستقبليًا.`, `In your device’s time zone. It must be in the future.`),
        ]),
        fieldError(state, 'campaignScheduleAt'),
      ]),
      inlineError(state, live.error),
    ],
    [
      closeButton(state),
      button({
        label: t(state, 'جدولة', 'Schedule'),
        icon: 'calendar',
        act: 'live-campaign-schedule',
        arg: campaign.id,
        variant: 'primary',
        busy: live.busy === `campaign-launch:${campaign.id}`,
      }),
    ],
  );
}

/** Deleting archived conversations is confirmed, and says what it keeps. */
function archivedDelete(state: AppState): HTMLElement {
  const count = state.live.archivedSelection.length;
  return dialogShell(
    state,
    t(state, 'حذف المحادثات المؤرشفة', 'Delete archived conversations'),
    [
      notice('warning', 'alert', t(state,
        `ستُحذف ${String(count)} محادثة من الصندوق والأرشيف والبحث. لا يمكن إرجاعها من الشاشة، ويبقى سجلها محفوظًا للتدقيق.`,
        `${String(count)} conversation(s) will be removed from the inbox, the archive and search. They cannot be brought back from here; their record is kept for audit.`)),
    ],
    [
      closeButton(state),
      button({ label: t(state, 'حذف', 'Delete'), icon: 'trash', act: 'live-archived-delete', variant: 'danger', busy: state.live.busy === 'archived-delete', disabled: count === 0 }),
    ],
  );
}

/** A saved audience made on its own, for broadcasts and automations to reuse. */
function audienceDialog(state: AppState): HTMLElement {
  return dialogShell(
    state,
    t(state, 'جمهور جديد', 'New audience'),
    [
      h('p', { class: 'dialog__lead-text' }, [t(state,
        'اختر من أين يأتي الناس ثم سمِّ الجمهور واحفظه. يمكنك استخدامه في أي بث أو أتمتة، ويُحسب أعضاؤه من جديد في كل مرة.',
        'Choose where the people come from, then name and save it. Any broadcast or automation can use it, and its members are worked out afresh each time.')]),
      inlineError(state, state.live.error),
      audienceSection(state),
    ],
    [closeButton(state)],
    { size: 'lg' },
  );
}
