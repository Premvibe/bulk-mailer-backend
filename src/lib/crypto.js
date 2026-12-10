import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

// Derive fixed-length keys from the configured secrets so any string works.
const encKey = () => createHash('sha256').update(`enc:${config.tokenKey}`).digest();
const macKey = () => createHash('sha256').update(`mac:${config.tokenKey}`).digest();

// AES-256-GCM for Google refresh tokens stored in Mongo.
export function encrypt(plain) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encKey(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function decrypt(token) {
  const [iv, tag, data] = String(token).split('.').map((s) => Buffer.from(s, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', encKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

// Signed, unguessable tokens for unsubscribe links: "<id>.<hmac>".
export function sign(value) {
  const mac = createHmac('sha256', macKey()).update(String(value)).digest('base64url').slice(0, 22);
  return `${value}.${mac}`;
}

export function verify(token) {
  const i = String(token).lastIndexOf('.');
  if (i <= 0) return null;
  const value = token.slice(0, i);
  const expected = Buffer.from(sign(value));
  const given = Buffer.from(String(token));
  return expected.length === given.length && timingSafeEqual(expected, given) ? value : null;
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}
