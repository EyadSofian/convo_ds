import type { MetaSpendAccount, MetaSpendAmount } from '@convo/contracts';
import type { Child } from '../dom.js';
import { h } from '../dom.js';
import { dateFormat, formatNumber, numberFormat } from '../format.js';
import type { AppState } from '../state.js';
import { t } from './copy.js';
import { inlineError, panel } from './parts.js';

export function renderMetaWhatsAppSpend(state: AppState): HTMLElement | null {
  const resource = state.live.metaWhatsAppSpend;
  if (resource.status === 'idle') return null;
  const title = t(state, 'تكلفة واتساب من Meta', 'WhatsApp costs from Meta');
  if (resource.status === 'loading') {
    return panel(title, [h('p', { role: 'status' }, [t(state, 'جاري تحميل التكلفة من Meta…', 'Loading costs from Meta…')])]);
  }
  if (resource.status === 'error') {
    return panel(title, [resource.error.code === 'meta_spend_period'
      ? h('p', { role: 'alert' }, [t(state, 'اختار فترة من آخر ٩٠ يوم مكتمل حسب توقيت UTC.', 'Choose a period within the last 90 completed UTC days.')])
      : inlineError(state, resource.error)]);
  }

  const report = resource.value;
  const formatDay = dateFormat(state.lang, { dateStyle: 'medium', timeZone: 'UTC' });
  const from = formatDay.format(new Date(report.from));
  const to = formatDay.format(new Date(report.to));
  const fetchedAt = dateFormat(state.lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
    .format(new Date(report.fetched_at));
  return panel(title, [
    h('p', { class: 'freshness' }, [t(state, `من ${from} إلى ${to} (UTC)`, `${from} to ${to} (UTC)`)]),
    h('p', { class: 'freshness' }, [t(state, `آخر جلب من Meta ${fetchedAt} (UTC)`, `Fetched from Meta ${fetchedAt} (UTC)`)]),
    report.accounts.length === 0
      ? h('p', { class: 'empty-copy' }, [t(state, 'اربط حساب واتساب للأعمال لعرض التكلفة.', 'Connect a WhatsApp Business Account to view costs.')])
      : h('div', { class: 'stack' }, report.accounts.map((account) => renderAccount(state, account))),
  ], { description: t(state,
    'تكلفة الاستخدام التقريبية حسب Meta لكل حساب واتساب. تشمل الإرسال من كل أرقام الحساب خلال الفترة.',
    'Approximate usage costs reported by Meta for each WhatsApp account. Includes all sending numbers on the account for the period.') });
}

function renderAccount(state: AppState, account: MetaSpendAccount): HTMLElement {
  const templateStatus = {
    available: account.templates.length === 0
      ? t(state, 'مفيش بيانات للقوالب في الفترة دي.', 'Meta returned no template data for this period.') : null,
    insights_disabled: t(state, 'تحليلات القوالب غير مفعّلة في WhatsApp Manager.', 'Template analytics is disabled in WhatsApp Manager.'),
    no_templates: t(state, 'زامن قوالب واتساب من صفحة القنوات.', 'Sync your WhatsApp templates on the Channels page.'),
    partial: t(state, 'Meta رجّعت بيانات لجزء من القوالب. جرّب تحديث التقرير.', 'Meta returned a partial template breakdown. Try refreshing the report.'),
    unavailable: t(state, 'تعذّر جلب تكلفة القوالب من Meta.', 'Template costs could not be fetched from Meta.'),
  }[account.template_status];
  const info = (message: string): HTMLElement => h('p', { class: 'empty-copy' }, [message]);
  return h('section', { class: 'stack stack--sm' }, [
    h('h3', {}, [account.name]),
    account.total === null
      ? info(t(state, 'تعذّر جلب تكلفة الحساب. راجع اتصال واتساب وصلاحيات Meta.', 'Account costs could not be fetched. Check the WhatsApp connection and Meta permissions.'))
      : spendTable(state, account.currency, t(state, 'رقم الإرسال', 'Sending number'), [
          { label: t(state, 'إجمالي الحساب', 'Account total'), ...account.total },
          ...account.phones.map(({ number, ...amount }) => ({ label: h('bdi', { dir: 'ltr' }, [number]), ...amount })),
        ]),
    h('h4', {}, [t(state, 'الإنفاق لكل قالب', 'Spend by template')]),
    templateStatus === null ? null : info(templateStatus),
    account.templates.length === 0 ? null : spendTable(state, account.currency, t(state, 'القالب واللغة', 'Template and language'),
      account.templates.map((template) => ({ label: h('bdi', {}, [`${template.name} · ${template.language}`]), ...template }))),
  ]);
}

function spendTable(
  state: AppState, currency: string | null, label: string,
  rows: readonly (MetaSpendAmount & { readonly label: Child })[],
): HTMLElement {
  const unavailable = t(state, 'غير متاح', 'Unavailable');
  const money = (value: number | null): string => value === null || currency === null ? unavailable :
    numberFormat(state.lang, { style: 'currency', currency, currencyDisplay: 'code', maximumFractionDigits: 6 }).format(value);
  return h('div', { class: 'tablewrap' }, [h('table', { class: 'table table--compact' }, [
    h('thead', {}, [h('tr', {}, [
      label, t(state, 'رسائل اتسلّمت', 'Delivered'), t(state, 'الإنفاق من Meta', 'Meta spend'),
      t(state, 'متوسط تكلفة الرسالة المستلمة', 'Average cost per delivery'),
    ].map((heading) => h('th', { scope: 'col' }, [heading])))]),
    h('tbody', {}, rows.map((row) => h('tr', {}, [
      h('th', { scope: 'row' }, [row.label]),
      h('td', {}, [row.delivered === null ? unavailable : formatNumber(row.delivered, state.lang)]),
      h('td', {}, [money(row.cost)]),
      h('td', {}, [money(row.cost === null || !row.delivered ? null : row.cost / row.delivered)]),
    ]))),
  ])]);
}
