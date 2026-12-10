import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge, fieldsIn, textToHtml } from '../src/lib/merge.js';
import { buildMime, encodeHeader, formatAddress } from '../src/lib/mime.js';
import { classifyGmailError } from '../src/lib/errors.js';
import { decrypt, encrypt, safeEqual, sign, verify } from '../src/lib/crypto.js';
import { isValidEmail, normalizeEmail } from '../src/lib/emails.js';
import { dayKey } from '../src/lib/time.js';

test('merge fills fields case-insensitively and uses fallbacks for empty cells', () => {
  const row = { 'First Name': 'Asha', City: '' };
  assert.equal(merge('Hi {{first name}} from {{ City }}', row, { City: 'Pune' }), 'Hi Asha from Pune');
  assert.equal(merge('Hi {{Missing}}!', row), 'Hi !');
  assert.deepEqual(fieldsIn('{{A}} {{B}} {{A}}'), ['A', 'B']);
});

test('merge escapes sheet values when building HTML', () => {
  assert.equal(merge('{{n}}', { n: '<b>x</b>' }, {}, { html: true }), '&lt;b&gt;x&lt;/b&gt;');
  assert.match(textToHtml('a\nb\n\nc'), /<p[^>]*>a<br>b<\/p>\n<p[^>]*>c<\/p>/);
});

test('buildMime has CRLF endings, one-click unsubscribe and encoded non-ASCII headers', () => {
  const raw = buildMime({
    from: 'team@org.org',
    fromName: 'Prerna — Team',
    to: 'a@b.com',
    subject: 'Namaste ₹',
    text: 'hello',
    html: '<p>hello</p>',
    unsubUrl: 'https://x/u/1',
  });
  assert.ok(raw.includes('\r\nList-Unsubscribe: <https://x/u/1>\r\n'));
  assert.ok(raw.includes('List-Unsubscribe-Post: List-Unsubscribe=One-Click'));
  assert.ok(raw.includes('Subject: =?UTF-8?B?'));
  assert.ok(!/[^\r]\n/.test(raw), 'every newline is CRLF');
  assert.throws(() => buildMime({ from: 'a@b.com', to: 'x@y.com\r\nBcc: z@z.com' }), /injection/);
  assert.equal(encodeHeader('plain\r\nBcc: x'), 'plain Bcc: x');
  assert.equal(formatAddress('a@b.com', 'A "Q"'), '"A Q" <a@b.com>');
});

test('buildMime without html sends one plain-text part and no unsubscribe header', () => {
  const raw = buildMime({ from: 'me@org.org', to: 'a@b.com', subject: 'Hi', text: 'Hello\nthere' });
  assert.ok(raw.includes('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\nHello\r\nthere'));
  assert.ok(!raw.includes('multipart') && !raw.includes('List-Unsubscribe') && !raw.includes('text/html'));
  // Non-ASCII text is base64 so it survives every mail server.
  assert.ok(buildMime({ from: 'me@org.org', to: 'a@b.com', subject: 'Hi', text: 'नमस्ते' }).includes('Content-Transfer-Encoding: base64'));
});

test('Gmail errors are labelled for the queue', () => {
  assert.equal(classifyGmailError({ message: 'invalid_grant' }), 'auth');
  assert.equal(classifyGmailError({ code: 401 }), 'auth');
  assert.equal(classifyGmailError({ code: 403, message: 'Daily user sending limit exceeded' }), 'limit');
  assert.equal(classifyGmailError({ code: 429 }), 'rate');
  assert.equal(classifyGmailError({ code: 400, message: 'Invalid To header' }), 'bad');
  assert.equal(classifyGmailError({ code: 503 }), 'retry');
});

test('tokens round-trip and tampered signatures are rejected', () => {
  assert.equal(decrypt(encrypt('1//refresh-token')), '1//refresh-token');
  const t = sign('abc123');
  assert.equal(verify(t), 'abc123');
  assert.equal(verify(t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A')), null);
  assert.equal(verify('nodot'), null);
  assert.ok(safeEqual('x', 'x') && !safeEqual('x', 'xy'));
});

test('emails and IST day keys', () => {
  assert.equal(normalizeEmail('  Asha@Org.ORG '), 'asha@org.org');
  assert.ok(isValidEmail('a.b+c@sub.org.in'));
  assert.ok(!isValidEmail('asha@org') && !isValidEmail('not an email'));
  // 20:00 UTC on 1 March is already 2 March in India.
  assert.equal(dayKey(new Date('2026-03-01T20:00:00Z'), 'Asia/Kolkata'), '2026-03-02');
});
