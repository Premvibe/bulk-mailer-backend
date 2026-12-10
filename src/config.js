// Every environment variable is read here and nowhere else.
import 'dotenv/config';

const env = process.env.NODE_ENV || 'development';
const isProd = env === 'production';

// Required in production; outside production a safe local default is used
// so `npm run dev` and tests work without a full .env.
function need(key, devDefault) {
  const v = process.env[key];
  if (v) return v;
  if (isProd) throw new Error(`Missing required environment variable ${key}`);
  return devDefault;
}
const num = (key, def) => (process.env[key] ? Number(process.env[key]) : def);
const list = (key) =>
  (process.env[key] || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

// Local-only conveniences (dev login, auto-tick, the Vite redirect) also require the app to be
// running on localhost, so a host that forgets NODE_ENV=production still can't switch them on.
const appUrl = need('APP_URL', 'http://localhost:4000').replace(/\/$/, '');
const isLocal = (() => {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(appUrl).hostname);
  } catch {
    return false;
  }
})();
const localOnly = !isProd && isLocal;

export const config = {
  env,
  isProd,
  isTest: env === 'test',
  port: num('PORT', 4000),

  // Public URL of this server: used for the OAuth callback and unsubscribe links.
  appUrl,
  // Where to send the browser after sign-in (the Vite dev server locally; same as appUrl in production).
  clientUrl: (process.env.CLIENT_URL || (localOnly ? 'http://localhost:5173' : '')).replace(/\/$/, ''),

  mongoUri: need('MONGODB_URI', 'mongodb://127.0.0.1:27017/bulkmailer'),
  sessionSecret: need('SESSION_SECRET', 'dev-session-secret-change-me'),
  // Encrypts Google refresh tokens at rest. Any long random string.
  tokenKey: need('TOKEN_KEY', 'dev-token-key-change-me'),
  tickSecret: need('TICK_SECRET', 'dev-tick-secret'),

  google: {
    clientId: need('GOOGLE_CLIENT_ID', ''),
    clientSecret: need('GOOGLE_CLIENT_SECRET', ''),
    // Phase 1 permissions. Phase 2 adds gmail.compose + spreadsheets.readonly; Phase 4 adds gmail.readonly.
    scopes: ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/gmail.send'],
  },

  // If set, only accounts on this domain may sign in (e.g. yourorg.org).
  // Empty means any Google account can sign in.
  allowedDomain: (process.env.ALLOWED_DOMAIN || '').trim().toLowerCase(),
  adminEmails: list('ADMIN_EMAILS'),
  orgName: process.env.ORG_NAME || 'Your organisation',

  // 'gmail' sends for real. 'fake' records sends in memory: for local dev and tests.
  sendMode: process.env.SEND_MODE || (isProd ? 'gmail' : 'fake'),
  // Local-only shortcut: /auth/dev-login?email=… signs in without Google. Never on in production.
  devLogin: localOnly && process.env.DEV_LOGIN !== 'false',
  // Local only: the server ticks itself, so no cron or `npm run tick` is needed.
  // Never in production: cron-job.org drives ticks there, and two sources would double the pace.
  autoTick: localOnly && process.env.AUTO_TICK === 'true',
  autoTickSeconds: num('AUTO_TICK_SECONDS', 60),

  timezone: process.env.TIMEZONE || 'Asia/Kolkata',
  sending: {
    defaultGmailCap: num('DEFAULT_GMAIL_CAP', 450),
    maxGmailCap: num('MAX_GMAIL_CAP', 2000),
    tickBatchMax: num('TICK_BATCH_MAX', 20),
    maxAttempts: num('MAX_ATTEMPTS', 3),
    staleLockMinutes: num('STALE_LOCK_MINUTES', 5),
    allowedRates: [2, 5, 25],
  },
  messageTtlDays: num('MESSAGE_TTL_DAYS', 60),
  maxRecipients: num('MAX_RECIPIENTS', 20000),
};
