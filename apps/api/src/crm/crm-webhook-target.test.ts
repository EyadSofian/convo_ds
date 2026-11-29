import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { parseWebhookUrl, postWebhook, publicWebhookAddress, webhookSignature, webhookSigningSecret } from './crm-webhook-target.js';

const { resolve4, request } = vi.hoisted(() => ({ resolve4: vi.fn(), request: vi.fn() }));
vi.mock('node:dns/promises', () => ({ Resolver: class { resolve4 = resolve4; } }));
vi.mock('node:https', () => ({ request }));
const url = 'https://crm.example.com/inbound';

describe('CRM webhook target and signature', () => {
  it('accepts a public HTTPS hostname and rejects ambiguous or unsupported destinations', () => {
    expect(parseWebhookUrl(url)).toBe(url);
    for (const invalid of [null, 'x'.repeat(2049), 'bad', 'http://crm.example.com', url + '?a=1', url + '#x',
      'https://user@crm.example.com', 'https://user:pass@crm.example.com', 'https://crm.example.com:8443',
      'https://127.0.0.1', 'https://[::1]', 'https://localhost']) {
      expect(() => parseWebhookUrl(invalid)).toThrow(/public HTTPS/);
    }
    for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '100.64.1.2', '::1', 'not-ip']) {
      expect(publicWebhookAddress(address)).toBe(false);
    }
    expect(publicWebhookAddress('8.8.8.8')).toBe(true);
  });

  it('binds the HTTPS request to the vetted IP and signs the exact submitted bytes', async () => {
    resolve4.mockResolvedValue(['8.8.8.8']);
    const destroy = vi.fn();
    request.mockImplementation((options, callback) => {
      const req = Object.assign(new EventEmitter(), { end: (raw: string) => {
        expect(options).toMatchObject({ hostname: '8.8.8.8', servername: 'crm.example.com', method: 'POST', path: '/inbound' });
        const time = options.headers['x-omni-timestamp'];
        expect(options.headers['x-omni-signature']).toBe('sha256=' + createHmac('sha256', 'secret').update(time + '.' + raw).digest('hex'));
        callback({ statusCode: 204, destroy });
      } });
      return req;
    });
    await expect(postWebhook(url, 'secret', '{"test":1}', 'event-1')).resolves.toBe(true);
    expect(destroy).toHaveBeenCalledOnce();
    expect(webhookSigningSecret('root', '1')).not.toBe(webhookSigningSecret('root', '2'));
    expect(webhookSignature('secret', '10', '{}')).toMatch(/^sha256=[a-f0-9]{64}$/);
  });

  it('never opens a connection with an empty, private or mixed DNS answer and does not follow redirects', async () => {
    request.mockClear();
    for (const answer of [[], ['127.0.0.1'], ['8.8.8.8', '127.0.0.1']]) {
      resolve4.mockResolvedValue(answer);
      await expect(postWebhook(url, 'secret', '{}', 'event-1')).resolves.toBe(false);
    }
    expect(request).not.toHaveBeenCalled();
    resolve4.mockResolvedValue(['8.8.8.8']);
    for (const statusCode of [undefined, 302, 503]) {
      request.mockImplementation((_options, callback) => Object.assign(new EventEmitter(), {
        end: () => callback({ statusCode, destroy: vi.fn() }),
      }));
      await expect(postWebhook(url, 'secret', '{}', 'event-1')).resolves.toBe(false);
    }
    request.mockImplementation(() => {
      const req = Object.assign(new EventEmitter(), { end: () => req.emit('error', new Error('offline')) });
      return req;
    });
    await expect(postWebhook(url, 'secret', '{}', 'event-1')).rejects.toThrow('offline');
  });
});
