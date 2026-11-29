import { MAX_CHAT_FILE_BYTES, type OutboundMedia } from '@convo/domain';
import { ApiHttpError } from '../http-error.js';

export function parseChatAttachment(body: unknown, mimeType: unknown, encodedName: unknown): OutboundMedia {
  if (!Buffer.isBuffer(body) || body.length === 0 || body.length > MAX_CHAT_FILE_BYTES ||
      typeof mimeType !== 'string' || typeof encodedName !== 'string') {
    throw new ApiHttpError(422, 'file_invalid', 'Choose a non-empty attachment and provide its file type and name.');
  }
  let filename: string;
  // eslint-disable-next-line no-control-regex -- Strip control bytes before using the name in a response header.
  try { filename = decodeURIComponent(encodedName).replace(/[\x00-\x1f\x7f/\\]/g, '_').trim().slice(0, 180); }
  catch { throw new ApiHttpError(422, 'file_invalid', 'The filename is invalid.'); }
  if (filename === '') throw new ApiHttpError(422, 'file_invalid', 'The filename is invalid.');
  return { data: body, filename, mimeType, isVoice: false };
}
