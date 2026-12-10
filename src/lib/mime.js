// Builds the raw RFC 5322 email. Gmail's API (and later SES) take this same string,
// so every provider sends byte-identical messages.
import { randomBytes } from 'node:crypto';

const CRLF = '\r\n';
const isAscii = (s) => /^[\x20-\x7e]*$/.test(s);

// RFC 2047 encoded-word for headers containing non-ASCII (e.g. "₹" or Hindi names).
export function encodeHeader(value) {
  const v = String(value ?? '').replace(/[\r\n]+/g, ' ');
  return isAscii(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`;
}

export function formatAddress(email, name) {
  if (!name) return email;
  const safe = String(name).replace(/[\r\n"\\]/g, '');
  return isAscii(safe) ? `"${safe}" <${email}>` : `${encodeHeader(safe)} <${email}>`;
}

const wrap76 = (b64) => b64.replace(/.{1,76}/g, (line) => line + CRLF).trimEnd();
const b64 = (s) => wrap76(Buffer.from(s, 'utf8').toString('base64'));

export function newMessageId(domain) {
  return `<${Date.now().toString(36)}.${randomBytes(9).toString('hex')}@${domain}>`;
}

const MAX_LINE = 998; // RFC 5322 limit for unencoded lines

// Plain ASCII with short lines goes as-is (like mail typed in Gmail); anything else as base64.
function textPart(text) {
  const body = String(text || '').replace(/\r?\n/g, CRLF);
  const plain = /^[\x20-\x7e\r\n\t]*$/.test(body) && body.split(CRLF).every((l) => l.length <= MAX_LINE);
  return plain
    ? ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 7bit', '', body]
    : ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(text || '')];
}

/**
 * Without `html` the message is a single text/plain part, which reads like a personal email.
 * @returns {string} the full message with CRLF line endings
 */
export function buildMime({ from, fromName, to, replyTo, subject, text, html, unsubUrl, messageId, inReplyTo, date = new Date() }) {
  if (!from || !to) throw new Error('buildMime needs from and to');
  if (/[\r\n]/.test(to) || /[\r\n]/.test(from)) throw new Error('Header injection attempt');
  const boundary = `bm_${randomBytes(12).toString('hex')}`;
  const headers = [
    `From: ${formatAddress(from, fromName)}`,
    `To: ${to}`,
    replyTo && `Reply-To: ${replyTo}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${messageId || newMessageId(from.split('@')[1] || 'localhost')}`,
    inReplyTo && `In-Reply-To: ${inReplyTo}`,
    inReplyTo && `References: ${inReplyTo}`,
    // Gmail and Yahoo require one-click unsubscribe for bulk senders (RFC 8058).
    unsubUrl && `List-Unsubscribe: <${unsubUrl}>`,
    unsubUrl && 'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'MIME-Version: 1.0',
    html && `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ].filter(Boolean);

  if (!html) return [...headers, ...textPart(text), ''].join(CRLF);

  return [
    ...headers,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(text || ''),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(html || ''),
    `--${boundary}--`,
    '',
  ].join(CRLF);
}

export const toBase64Url = (s) => Buffer.from(s, 'utf8').toString('base64url');
