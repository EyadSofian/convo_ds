import type { MetaSpendAccount, MetaSpendAmount, MetaSpendTemplate } from '@convo/contracts';

export type SpendTemplate = Pick<MetaSpendTemplate, 'id' | 'name' | 'language'>;

type Json = Record<string, unknown>;
type GraphRead = (path: string) => Promise<{ readonly ok: true; readonly body: unknown } | { readonly ok: false }>;

function object(value: unknown): Json | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : undefined;
}

function nonnegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function points(payload: unknown): Json[] | null {
  const data = object(payload)?.['data'];
  if (!Array.isArray(data)) return null;
  const result: Json[] = [];
  for (const group of data) {
    const items = object(group)?.['data_points'];
    if (!Array.isArray(items)) return null;
    for (const item of items) {
      const point = object(item);
      if (point === undefined) return null;
      result.push(point);
    }
  }
  return result;
}

function sumComplete(rows: readonly Json[], read: (row: Json) => number | null): number | null {
  if (rows.length === 0) return null;
  let sum = 0;
  for (const row of rows) {
    const value = read(row);
    if (value === null) return null;
    sum += value;
  }
  return nonnegative(sum);
}

function totals(rows: readonly Json[], volume: string, cost: (row: Json) => number | null): MetaSpendAmount {
  return {
    cost: sumComplete(rows, cost),
    delivered: sumComplete(rows, (row) => {
      const count = nonnegative(row[volume]);
      return Number.isSafeInteger(count) ? count : null;
    }),
  };
}

function templateCost(row: Json): number | null {
  const entries = row['cost'];
  return Array.isArray(entries)
    ? nonnegative(object(entries.find((item: unknown) => object(item)?.['type'] === 'amount_spent'))?.['value'])
    : null;
}

async function readPages(read: GraphRead, path: string, query: URLSearchParams, field?: string): Promise<Json[] | null> {
  const result: Json[] = [];
  const seen = new Set<string>();
  for (;;) {
    const response = await read(`${path}?${query}`);
    if (!response.ok) return null;
    const payload = field === undefined ? response.body : object(response.body)?.[field];
    const page = points(payload);
    if (page === null) return null;
    result.push(...page);
    const paging = object(object(payload)?.['paging']);
    if (typeof paging?.['next'] !== 'string' || paging['next'] === '') return result;
    const after = object(paging['cursors'])?.['after'];
    if (typeof after !== 'string' || after === '' || seen.has(after) || seen.size >= 20) return null;
    // Keep the host and parameters fixed. Only the opaque cursor crosses pages.
    seen.add(after);
    query.set('after', after);
  }
}

function byKey(rows: readonly Json[], key: string): Map<string, Json[]> {
  const grouped = new Map<string, Json[]>();
  for (const row of rows) {
    const value = row[key];
    if (typeof value !== 'string' || value === '') continue;
    const group = grouped.get(value) ?? [];
    group.push(row);
    grouped.set(value, group);
  }
  return grouped;
}

export function unavailableSpendAccount(id: string): MetaSpendAccount {
  return { id, name: id, currency: null, total: null, phones: [], templates: [], pricing_status: 'unavailable', template_status: 'unavailable' };
}

export async function readMetaSpend(
  read: GraphRead, id: string, from: number, to: number, templates: readonly SpendTemplate[],
): Promise<MetaSpendAccount> {
  const metadata = await read(`${id}?fields=name,currency,is_enabled_for_insights`);
  const account = metadata.ok ? object(metadata.body) : undefined;
  if (account === undefined) return unavailableSpendAccount(id);
  const name = typeof account['name'] === 'string' ? account['name'] : id;
  const currency = typeof account['currency'] === 'string' && /^[A-Z]{3}$/.test(account['currency']) ? account['currency'] : null;
  const cost = (row: Json) => currency === null ? null : nonnegative(row['cost']);

  const pricing = readPages(read, id, new URLSearchParams({
    fields: `pricing_analytics.start(${from}).end(${to}).granularity(DAILY).dimensions(PHONE).metric_types(COST,VOLUME)`,
  }), 'pricing_analytics');
  const breakdown = readTemplateSpend(read, id, from, to, templates, account['is_enabled_for_insights'], currency !== null);
  const [pricingRows, templateData] = await Promise.all([pricing, breakdown]);
  return {
    id, name, currency,
    total: pricingRows === null ? null : totals(pricingRows, 'volume', cost),
    phones: Array.from(byKey(pricingRows ?? [], 'phone_number'), ([number, rows]) => ({ number, ...totals(rows, 'volume', cost) })),
    pricing_status: pricingRows === null ? 'unavailable' : 'available',
    ...templateData,
  };
}

async function readTemplateSpend(
  read: GraphRead, id: string, from: number, to: number, templates: readonly SpendTemplate[],
  insights: unknown, hasCurrency: boolean,
): Promise<Pick<MetaSpendAccount, 'templates' | 'template_status'>> {
  if (insights === false) return { templates: [], template_status: 'insights_disabled' };
  if (templates.length === 0) return { templates: [], template_status: 'no_templates' };
  const result: MetaSpendTemplate[] = [];
  let failures = 0;
  let batches = 0;
  for (let index = 0; index < templates.length; index += 10) {
    const batch = templates.slice(index, index + 10);
    batches += 1;
    const rows = await readPages(read, `${id}/template_analytics`, new URLSearchParams({
      start: String(from), end: String(to), granularity: 'daily', metric_types: 'cost,delivered',
      template_ids: `[${batch.map((template) => template.id).join(',')}]`,
    }));
    if (rows === null) {
      failures += 1;
      continue;
    }
    const groups = byKey(rows, 'template_id');
    for (const template of batch) {
      const matches = groups.get(template.id);
      if (matches !== undefined) result.push({
        ...template, ...totals(matches, 'delivered', hasCurrency ? templateCost : () => null),
      });
    }
  }
  return {
    templates: result,
    template_status: failures === 0 ? 'available' : failures === batches ? 'unavailable' : 'partial',
  };
}
