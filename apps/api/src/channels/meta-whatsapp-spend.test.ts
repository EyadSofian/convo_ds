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
