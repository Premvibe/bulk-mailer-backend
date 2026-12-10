import { randomUUID } from 'node:crypto';
import { buildMime } from '../lib/mime.js';
import { SendError, SEND_ERROR_KINDS } from '../lib/errors.js';

// Local/test provider: builds the real MIME (so formatting bugs still surface)
// but keeps it in memory instead of sending. An address like
// "fail-limit@example.com" makes it throw that kind of error, to test the queue.
export const outbox = [];

export async function send(msg) {
  const kind = /^fail-(\w+)@/.exec(msg.to)?.[1];
  if (kind && SEND_ERROR_KINDS.includes(kind)) throw new SendError(kind, `Simulated ${kind} error`);
  const raw = buildMime(msg);
  const id = `fake-${randomUUID()}`;
  outbox.push({ id, to: msg.to, from: msg.from, subject: msg.subject, text: msg.text, raw });
  if (outbox.length > 1000) outbox.shift();
  return id;
}
