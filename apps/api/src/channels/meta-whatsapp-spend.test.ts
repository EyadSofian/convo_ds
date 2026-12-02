import { describe, expect, it, vi } from 'vitest';
import { MetaWhatsAppTransport } from './meta-whatsapp.transport.js';

const metadata = { name: 'Digital School', currency: 'USD', is_enabled_for_insights: true };
const catalog = [{ id: '12345', name: 'welcome', language: 'ar' }, { id: '67890', name: 'follow_up', language: 'en' }];
const series = (data_points: readonly unknown[]) => ({ data: [{ data_points }] });
const delivered = (template_id: string, volume: number, spend: number | null) => ({
  template_id, delivered: volume,
  ...(spend === null ? {} : { cost: [{ type: 'cost_per_delivered', value: 15 }, { type: 'amount_spent', value: spend }] }),
});

function fixture(body: (url: URL) => unknown) {
  const fetchImpl = vi.fn<typeof fetch>(async (url) => Response.json(body(new URL(String(url)))));
  return { fetchImpl, transport: new MetaWhatsAppTransport({ fetchImpl, graphBase: 'https://graph.example/v26.0' }) };
}

describe('Meta WhatsApp spend transport', () => {
  it('reads phone totals and all template pages without following arbitrary paging URLs', async () => {
    const { fetchImpl, transport } = fixture((url) => {
      if (url.pathname.endsWith('/template_analytics')) {
        expect(url.searchParams.get('template_ids')).toBe('[12345,67890]');
        if (url.searchParams.get('after') === 'page2') return series([delivered('12345', 2, 0.125), delivered('67890', 1, 0)]);
        return { ...series([delivered('12345', 1, 0.25)]), paging: { next: 'https://example.invalid', cursors: { after: 'page2' } } };
      }
      if (url.searchParams.get('fields')?.startsWith('pricing_analytics')) {
        return { pricing_analytics: series([
          { phone_number: '201111111111', volume: 2, cost: 0.25 },
          { phone_number: '201111111111', volume: 1, cost: 0.125 },
          { phone_number: '201222222222', volume: 1, cost: 0 },
        ]) };
      }
      return metadata;
    });
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, catalog)).toMatchObject({
      currency: 'USD',
      total: { cost: 0.375, delivered: 4 },
      phones: [
        { number: '201111111111', cost: 0.375, delivered: 3 },
        { number: '201222222222', cost: 0, delivered: 1 },
      ],
      templates: [{ ...catalog[0], cost: 0.375, delivered: 3 }, { ...catalog[1], cost: 0, delivered: 1 }],
      template_status: 'available',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    for (const [url, init] of fetchImpl.mock.calls) {
      expect(new URL(String(url)).host).toBe('graph.example');
      expect(init).toMatchObject({ method: 'GET', headers: { authorization: 'Bearer token' } });
    }
  });

  it('preserves missing costs and avoids presenting partial totals as complete', async () => {
    const { transport } = fixture((url) => {
      if (url.pathname.endsWith('/template_analytics')) return series([delivered('12345', 1, 0.25), delivered('12345', 2, null)]);
      if (url.searchParams.get('fields')?.startsWith('pricing_analytics')) return { pricing_analytics: series([
        { phone_number: '201111111111', volume: 1, cost: 0.25 },
        { phone_number: '201222222222', volume: 2 },
      ]) };
      return metadata;
    });
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, catalog)).toMatchObject({
      total: { cost: null, delivered: 3 },
      phones: [{ cost: 0.25 }, { cost: null }],
      templates: [{ cost: null, delivered: 3 }],
    });
  });

  it('reports disabled template insights without opting the account in', async () => {
    const { fetchImpl, transport } = fixture((url) =>
      url.searchParams.get('fields')?.startsWith('pricing_analytics') ? { pricing_analytics: series([]) } :
        { ...metadata, is_enabled_for_insights: false });
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, catalog)).toMatchObject({
      template_status: 'insights_disabled', templates: [], total: { cost: null, delivered: null },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('Meta spend availability', () => {
  const fields = (url: URL) => url.searchParams.get('fields')?.startsWith('pricing_analytics');
  const template = (url: URL) => url.pathname.endsWith('/template_analytics');

  it.each([null, [], false])('marks refused or malformed account metadata unavailable (%j)', async (body) => {
    const { transport } = fixture(() => body);
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, catalog)).toMatchObject({
      pricing_status: 'unavailable', template_status: 'unavailable', name: '123',
    });
  });

  it('stops at the time budget before a new analytics read', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValueOnce(1).mockReturnValue(100_001);
    const { transport, fetchImpl } = fixture(() => metadata);
    try {
      expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, catalog)).toMatchObject({ pricing_status: 'unavailable' });
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it('marks absent currency and malformed volume unavailable while preserving provider counts', async () => {
    const { transport } = fixture((url) => fields(url) ? { pricing_analytics: series([
      { phone_number: 42, volume: '2', cost: 1 },
      { phone_number: '', volume: 1, cost: 1 },
      { phone_number: '201111111111', volume: 2, cost: 1 },
    ]) } : template(url) ? series([delivered('12345', 2, 1)]) : { currency: 'invalid' });
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, catalog)).toMatchObject({
      name: '123', currency: null, total: { cost: null, delivered: null },
      phones: [{ cost: null, delivered: 2 }], templates: [{ cost: null, delivered: 2 }],
    });
  });

  it.each([null, { data: [null] }, series([null])])('discards malformed analytics pages (%j)', async (body) => {
    const { transport } = fixture((url) => fields(url) ? { pricing_analytics: body } : template(url) ? body : metadata);
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, catalog)).toMatchObject({
      pricing_status: 'unavailable', template_status: 'unavailable',
    });
  });

  it.each(['missing cursor', 'empty cursor', 'repeated cursor', 'page cap'])('stops incomplete paging at %s', async (scenario) => {
    let pages = 0;
    const { transport } = fixture((url) => {
      if (!fields(url)) return metadata;
      pages += 1;
      const cursors = scenario === 'missing cursor' ? undefined :
        { after: scenario === 'empty cursor' ? '' : scenario === 'repeated cursor' ? 'repeat' : String(pages) };
      return { pricing_analytics: { ...series([{ volume: 1, cost: 4 }]), paging: { next: 'https://example.invalid', cursors } } };
    });
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, [])).toMatchObject({
      total: null, template_status: 'no_templates',
    });
    expect(pages).toBe({ 'missing cursor': 1, 'empty cursor': 1, 'repeated cursor': 2, 'page cap': 21 }[scenario]);
  });

  it('keeps the first template batch when another is unavailable', async () => {
    const templates = Array.from({ length: 11 }, (_, i) => ({ ...catalog[0]!, id: String(12345 + i) }));
    const { transport } = fixture((url) => {
      if (fields(url)) return { pricing_analytics: {
        ...series([{ volume: 3, cost: -4 }]), paging: { next: '' },
      } };
      if (template(url)) return url.searchParams.get('template_ids') === '[12355]' ? null : series([
        { template_id: '12345', delivered: 1, cost: [null, { type: 'cost_per_delivered', value: 1 }] },
      ]);
      return metadata;
    });
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, templates)).toMatchObject({
      total: { cost: null, delivered: 3 }, template_status: 'partial',
      templates: [{ id: '12345', cost: null, delivered: 1 }],
    });
  });

  it('marks account reads rejected by the provider unavailable', async () => {
    const transport = new MetaWhatsAppTransport({ fetchImpl: async () => Response.json({ error: { code: 190 } }, { status: 401 }) });
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, catalog)).toMatchObject({
      pricing_status: 'unavailable',
    });
  });
  it('retains metadata when Meta refuses analytics reads', async () => {
    const transport = new MetaWhatsAppTransport({ fetchImpl: async (url) => {
      const query = new URL(String(url)).searchParams;
      return query.get('fields') === 'name,currency,is_enabled_for_insights' ? Response.json(metadata) :
        Response.json({ error: { code: 200 } }, { status: 403 });
    } });
    expect(await transport.fetchWhatsAppSpend('token', '123', 100, 200, catalog)).toMatchObject({
      name: metadata.name, currency: 'USD', pricing_status: 'unavailable', template_status: 'unavailable', total: null,
    });
  });

});
