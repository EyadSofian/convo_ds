import { createHmac } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { ApiHttpError } from '../http-error.js';

const blocked = new BlockList();
const nonPublic: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
];
for (const [address, prefix] of nonPublic) blocked.addSubnet(address, prefix, 'ipv4');

export function parseWebhookUrl(value: unknown): string {
  const invalid = () => new ApiHttpError(400, 'invalid_webhook_url',
    'Use a public HTTPS webhook hostname on port 443 without credentials, a query, or a fragment.');
  if (typeof value !== 'string' || value.length > 2_048) throw invalid();
  let url: URL;
  try { url = new URL(value); } catch { throw invalid(); }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== ''
      || url.search !== '' || url.hash !== '' || isIP(url.hostname) !== 0
      || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname)) throw invalid();
  return url.href;
}

export function publicWebhookAddress(address: string): boolean {
  return isIP(address) === 4 && !blocked.check(address, 'ipv4');
}

export function webhookSigningSecret(root: string, keyId: string): string {
  return createHmac('sha256', root).update(`crm-inbound-webhook:${keyId}`).digest('base64url');
}

export function webhookSignature(secret: string, timestamp: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
}

export async function postWebhook(url: string, secret: string, body: string, eventId: string): Promise<boolean> {
  const target = new URL(parseWebhookUrl(url));
  const resolver = new Resolver({ timeout: 2_000, tries: 1 });
  const addresses = await resolver.resolve4(target.hostname);
  const address = addresses[0];
  if (address === undefined || addresses.some((candidate) => !publicWebhookAddress(candidate))) return false;
  const timestamp = String(Math.floor(Date.now() / 1_000));
  return new Promise<boolean>((resolve, reject) => {
    // Use the vetted address for the socket, while TLS authenticates the
    // original hostname. A redirect never starts a second request.
    const req = request({
      hostname: address, servername: target.hostname, port: 443, path: target.pathname,
      method: 'POST', agent: false, signal: AbortSignal.timeout(8_000),
      headers: {
        host: target.hostname, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
        'x-omni-event-id': eventId, 'x-omni-timestamp': timestamp,
        'x-omni-signature': webhookSignature(secret, timestamp, body),
      },
    }, (response) => {
      const status = response.statusCode ?? 0;
      resolve(status >= 200 && status < 300);
      response.destroy();
    });
    req.on('error', reject);
    req.end(body);
  });
}
