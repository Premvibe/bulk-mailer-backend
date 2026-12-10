import { gmail } from '@googleapis/gmail';
import { oauthClient } from '../lib/google.js';
import { buildMime, toBase64Url } from '../lib/mime.js';
import { SendError, classifyGmailError } from '../lib/errors.js';

/**
 * Sends through the Gmail API as the mailbox that owns `credentials.refreshToken`.
 * Same contract as every provider: returns the provider's message id, or throws
 * SendError with kind auth | limit | rate | bad | retry.
 */
export async function send({ credentials, from, fromName, replyTo, to, subject, text, html, unsubUrl, messageId }) {
  if (!credentials?.refreshToken) throw new SendError('auth', 'Sender has not connected Gmail');
  const raw = buildMime({ from, fromName, replyTo, to, subject, text, html, unsubUrl, messageId });
  try {
    const client = gmail({ version: 'v1', auth: oauthClient(credentials.refreshToken) });
    const res = await client.users.messages.send({ userId: 'me', requestBody: { raw: toBase64Url(raw) } });
    return res.data.id;
  } catch (err) {
    throw new SendError(classifyGmailError(err), err?.response?.data?.error?.message || err.message);
  }
}
