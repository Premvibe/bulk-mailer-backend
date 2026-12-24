import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { config } from '../config.js';
import { User } from '../models/index.js';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { encrypt, safeEqual } from '../lib/crypto.js';
import { authUrl, exchangeCode } from '../lib/google.js';
import { domainOf, isValidEmail, normalizeEmail } from '../lib/emails.js';
import { connectMailbox, ensureOwnSender } from '../services/senders.js';

export const authRouter = Router();

const afterLogin = () => config.clientUrl || '/';

async function signIn(req, { email, name, picture, googleId, refreshToken }) {
  const update = { name, picture, lastLoginAt: new Date() };
  if (googleId) update.googleId = googleId;
  if (refreshToken) Object.assign(update, { refreshToken: encrypt(refreshToken), tokenStatus: 'ok' });

  let user = await User.findOneAndUpdate({ email }, update, { returnDocument: 'after' });
  if (!user) {
    user = await User.create({
      email,
      ...update,
      role: config.adminEmails.includes(email) ? 'admin' : 'staff',
      tokenStatus: refreshToken ? 'ok' : 'none',
    });
  } else if (config.adminEmails.includes(email) && user.role !== 'admin') {
    // ADMIN_EMAILS always wins, so the first admin can never be locked out.
    user.role = 'admin';
    await user.save();
  }
  await ensureOwnSender(user);
  req.session = { userId: String(user._id) };
  return user;
}

// Tells the sign-in screen which buttons to show.
authRouter.get('/config', (req, res) => {
  res.json({ google: Boolean(config.google.clientId), devLogin: config.devLogin, domain: config.allowedDomain || null });
});

authRouter.get('/google', (req, res) => {
  // `state` ties the callback to this browser, so nobody can sign you in as them (CSRF).
  const state = randomBytes(16).toString('hex');
  // `connecting: undefined` drops any half-finished "Connect another Gmail" from this browser.
  req.session = { ...(req.session || {}), oauthState: state, connecting: undefined };
  // Ask for consent again when we have no usable refresh token for this person.
  res.redirect(authUrl({ state, forceConsent: req.query.reconnect === '1' || req.query.consent === '1' }));
});

// "Connect another Gmail": a signed-in person adds a mailbox they can sign in to as a sender.
// Their own Bulk Mailer session is unchanged. ?email= pre-fills Google's picker (reconnecting).
authRouter.get('/google/connect', async (req, res) => {
  const user = req.session?.userId && (await User.findById(req.session.userId).lean());
  if (!user) return res.redirect('/');
  const state = randomBytes(16).toString('hex');
  req.session = { userId: String(user._id), oauthState: state, connecting: true };
  const hint = req.query.email ? normalizeEmail(req.query.email) : '';
  res.redirect(authUrl({ state, chooseAccount: true, loginHint: isValidEmail(hint) ? hint : '' }));
});

authRouter.get('/google/callback', async (req, res, next) => {
  const connecting = Boolean(req.session?.connecting && req.session?.userId);
  try {
    const expected = req.session?.oauthState;
    if (!expected || !req.query.state || !safeEqual(String(req.query.state), expected)) throw badRequest('Sign-in expired. Please try again.');
    if (req.query.error) throw badRequest(`Google sign-in was cancelled (${req.query.error}).`);
    if (!req.query.code) throw badRequest('Missing sign-in code.');

    const g = await exchangeCode(String(req.query.code));
    if (!g.email || !g.emailVerified) throw forbidden('Your Google account email is not verified.');
    if (config.allowedDomain && g.hostedDomain !== config.allowedDomain && domainOf(g.email) !== config.allowedDomain) {
      throw forbidden(`Only ${config.allowedDomain} accounts can use this tool.`);
    }

    if (!g.canSend) {
      // Send them straight back to Google's consent screen, with the box to tick explained first.
      const retry = connecting ? `/auth/google/connect?email=${encodeURIComponent(g.email)}` : '/auth/google?consent=1';
      const keep = connecting ? { userId: req.session.userId } : null;
      req.session = keep;
      return res
        .status(403)
        .type('html')
        .send(
          messagePage(
            'Please allow sending email',
            `Bulk Mailer needs permission to send email from ${g.email}. On Google's screen, tick the box “Send email on your behalf”, then press Continue.`,
            retry,
          ),
        );
    }

    if (connecting) {
      const user = await User.findById(req.session.userId);
      if (!user) throw badRequest('Sign-in expired. Please sign in to Bulk Mailer again.');
      await connectMailbox(user, g);
      req.session = { userId: String(user._id) };
      return res.redirect(`${config.clientUrl || ''}/senders?connected=${encodeURIComponent(g.email)}`);
    }

    const existing = await User.findOne({ email: g.email }, '+refreshToken').lean();
    // Google sends a refresh token only on the consent screen; without one we can't send for them.
    if (!g.refreshToken && !existing?.refreshToken) return res.redirect('/auth/google?consent=1');

    await signIn(req, g);
    res.redirect(afterLogin());
  } catch (err) {
    if (err instanceof AppError) {
      if (connecting) {
        // Keep them signed in to Bulk Mailer; only the connection failed.
        req.session = { userId: req.session.userId };
        return res.status(err.status).type('html').send(messagePage('Could not connect that Gmail', err.message, `${config.clientUrl || ''}/senders`));
      }
      req.session = null;
      return res.status(err.status).type('html').send(messagePage('Could not sign in', err.message, '/auth/google'));
    }
    next(err);
  }
});

authRouter.post('/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

// Local development and tests only: sign in as anyone without Google.
authRouter.all('/dev-login', async (req, res) => {
  if (!config.devLogin) throw notFound();
  const email = normalizeEmail(req.query.email || req.body?.email || 'dev@example.org');
  if (!isValidEmail(email)) throw badRequest('Invalid email');
  const user = await signIn(req, { email, name: req.query.name || req.body?.name || email.split('@')[0] });
  if (req.method === 'GET') return res.redirect(afterLogin());
  res.json({ id: String(user._id), email: user.email, role: user.role });
});

export function messagePage(title, message, retryHref) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>body{font:16px/1.6 system-ui,sans-serif;background:#f5f6fa;color:#111;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:#fff;border-radius:16px;padding:40px;max-width:440px;box-shadow:0 8px 30px rgba(20,20,60,.08)}h1{font-size:22px;margin:0 0 8px}
a,button{display:inline-block;margin-top:16px;background:#5b5bd6;color:#fff;border:0;border-radius:10px;padding:10px 18px;font:inherit;text-decoration:none;cursor:pointer}</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(message)}</p>${retryHref ? `<a href="${esc(retryHref)}">Try again</a>` : ''}</main></body></html>`;
}
