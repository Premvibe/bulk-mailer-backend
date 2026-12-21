import { config } from '../config.js';
import { DailyCount, Sender, User } from '../models/index.js';
import { badRequest, notFound } from '../lib/errors.js';
import { isValidEmail, normalizeEmail } from '../lib/emails.js';
import { dayKey } from '../lib/time.js';
import { decrypt, encrypt } from '../lib/crypto.js';

// Whether a sender can send right now, and if not, why.
export function senderStatus(sender, user) {
  if (!sender.active) return 'inactive';
  if (sender.provider === 'ses') return 'verified';
  if (config.sendMode === 'fake') return 'connected';
  const tokenStatus = sender.linked ? sender.tokenStatus : user?.tokenStatus;
  return tokenStatus === 'ok' ? 'connected' : 'reauth';
}

export async function sentToday(senderId, now = new Date()) {
  const doc = await DailyCount.findOne({ sender: senderId, day: dayKey(now) }).lean();
  return doc ? { count: doc.count, limitHit: doc.limitHit } : { count: 0, limitHit: false };
}

// How many more emails this sender may send today.
export async function remainingToday(sender, now = new Date()) {
  const { count, limitHit } = await sentToday(sender._id, now);
  return limitHit ? 0 : Math.max(0, sender.dailyCap - count);
}

export function senderView(sender, { count = 0, status }) {
  return {
    id: String(sender._id),
    name: sender.name,
    email: sender.email,
    provider: sender.provider,
    dailyCap: sender.dailyCap,
    sentToday: count,
    status,
    active: sender.active,
    // A mailbox connected to this login (can be reconnected or disconnected), not the login's own.
    linked: Boolean(sender.linked),
    ownerId: sender.user ? String(sender.user._id || sender.user) : null,
  };
}

// `owner`: only senders signed in to that account; null for all (admins).
export async function listSenders({ owner, includeInactive = false } = {}) {
  const senders = await Sender.find({ ...(owner ? { user: owner } : {}), ...(includeInactive ? {} : { active: true }) }).populate('user', 'tokenStatus').sort({ createdAt: 1 }).lean();
  const counts = await DailyCount.find({ day: dayKey(), sender: { $in: senders.map((s) => s._id) } }).lean();
  const byId = new Map(counts.map((c) => [String(c.sender), c.count]));
  return senders.map((s) => senderView(s, { count: byId.get(String(s._id)) || 0, status: senderStatus(s, s.user) }));
}

// Every person who signs in can send from their own mailbox (Phase 1).
export async function ensureOwnSender(user) {
  const existing = await Sender.findOne({ email: user.email });
  if (existing) {
    if (!existing.user) {
      existing.user = user._id;
      await existing.save();
    }
    return existing;
  }
  return Sender.create({ name: user.name || user.email, email: user.email, provider: 'gmail', user: user._id, dailyCap: config.sending.defaultGmailCap });
}

export async function createSender({ name, email, provider = 'gmail', dailyCap }) {
  email = normalizeEmail(email);
  if (!isValidEmail(email)) throw badRequest('Enter a valid email address.');
  if (!name?.trim()) throw badRequest('Give the sender a display name.');
  if (await Sender.exists({ email })) throw badRequest('That sender already exists.');
  const cap = validCap(provider, dailyCap ?? config.sending.defaultGmailCap);
  // A Gmail sender sends as that mailbox, so link it to the account if it has signed in.
  const user = provider === 'gmail' ? await User.findOne({ email }) : null;
  const s = await Sender.create({ name: name.trim(), email, provider, dailyCap: cap, user: user?._id });
  return senderView(s, { count: 0, status: senderStatus(s, user) });
}

export async function updateSender(id, patch) {
  const s = await Sender.findById(id).populate('user', 'tokenStatus');
  if (!s) throw notFound('Sender not found');
  if (patch.name !== undefined) {
    if (!String(patch.name).trim()) throw badRequest('Name cannot be empty.');
    s.name = String(patch.name).trim();
  }
  if (patch.dailyCap !== undefined) s.dailyCap = validCap(s.provider, patch.dailyCap);
  if (patch.active !== undefined) s.active = Boolean(patch.active);
  await s.save();
  const { count } = await sentToday(s._id);
  return senderView(s, { count, status: senderStatus(s, s.user) });
}

function validCap(provider, value) {
  const cap = Number(value);
  if (!Number.isInteger(cap) || cap < 1) throw badRequest('Daily limit must be a whole number above 0.');
  if (provider === 'gmail' && cap > config.sending.maxGmailCap) {
    throw badRequest(`Gmail senders can't go above ${config.sending.maxGmailCap} a day.`);
  }
  return cap;
}

// Credentials the provider needs to send as this sender.
export async function credentialsFor(sender) {
  if (sender.provider !== 'gmail') return {};
  if (sender.linked) {
    const s = await Sender.findById(sender._id).select('+refreshToken');
    return s?.refreshToken ? { refreshToken: decrypt(s.refreshToken) } : {};
  }
  if (!sender.user) return {};
  const user = await User.findById(sender.user._id || sender.user).select('+refreshToken tokenStatus');
  if (!user?.refreshToken) return {};
  return { refreshToken: decrypt(user.refreshToken), userId: user._id };
}

export async function markNeedsReauth(sender) {
  if (sender.linked) return Sender.updateOne({ _id: sender._id }, { tokenStatus: 'reauth' });
  if (sender.user) await User.updateOne({ _id: sender.user._id || sender.user }, { tokenStatus: 'reauth' });
}

/**
 * "Connect another Gmail": `user` just proved access to the mailbox `account` by signing in to
 * it with Google, so it becomes a sender they can pick. Connecting a mailbox that another login
 * had moves it to this one (Google sign-in is the proof of access). Reconnecting refreshes access.
 */
export async function connectMailbox(user, { email, name, refreshToken }) {
  email = normalizeEmail(email);
  if (!refreshToken) throw badRequest('Google did not grant sending access. Please try again and allow “Send email on your behalf”.');
  if (email === user.email) {
    // Their own mailbox: same as signing in again.
    await User.updateOne({ _id: user._id }, { refreshToken: encrypt(refreshToken), tokenStatus: 'ok' });
    return ensureOwnSender(user);
  }
  const access = { user: user._id, linked: true, refreshToken: encrypt(refreshToken), tokenStatus: 'ok', active: true };
  const existing = await Sender.findOne({ email });
  if (existing) {
    Object.assign(existing, access);
    return existing.save();
  }
  return Sender.create({ name: name || email, email, provider: 'gmail', dailyCap: config.sending.defaultGmailCap, ...access });
}

// Removes a connected mailbox from this login. Its campaigns pause; history stays.
export async function disconnectSender(id, user) {
  const s = mongooseId(id) && (await Sender.findById(id));
  if (!s) throw notFound('Sender not found');
  if (user.role !== 'admin' && String(s.user) !== String(user._id)) throw notFound('Sender not found');
  if (!s.linked) throw badRequest('This is the account’s own mailbox. It can’t be disconnected here.');
  s.active = false;
  s.linked = false;
  s.tokenStatus = 'none';
  s.refreshToken = undefined;
  await s.save();
  return { ok: true };
}

const mongooseId = (id) => /^[a-f\d]{24}$/i.test(String(id));
