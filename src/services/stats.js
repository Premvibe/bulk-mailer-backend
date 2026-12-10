import { config } from '../config.js';
import { Campaign, Message, Sender, Suppression, User } from '../models/index.js';
import { dayKey, daysFrom } from '../lib/time.js';
import { scoped } from '../middleware/scope.js';

// `owner` everywhere below: a user id for one person's numbers, or null for all accounts.
const countSent = (owner, from, to) => Message.countDocuments({ ...scoped(owner), status: 'sent', sentAt: { $gte: from, $lt: to } });
const countEvent = (owner, field, from, to) => Message.countDocuments({ ...scoped(owner), [`events.${field}`]: { $gte: from, $lt: to } });
const countFailed = (owner, from, to) => Message.countDocuments({ ...scoped(owner), status: 'failed', doneAt: { $gte: from, $lt: to } });

// Sent/opened/clicked per day for the last `days` days, zero-filled.
async function dailySeries(owner, days, now) {
  const from = daysFrom(-days + 1, now);
  from.setUTCHours(0, 0, 0, 0);
  const rows = await Message.aggregate([
    { $match: { ...scoped(owner), status: 'sent', sentAt: { $gte: from } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$sentAt', timezone: config.timezone } },
        sent: { $sum: 1 },
        opened: { $sum: { $cond: [{ $ifNull: ['$events.openedAt', false] }, 1, 0] } },
        clicked: { $sum: { $cond: [{ $ifNull: ['$events.clickedAt', false] }, 1, 0] } },
      },
    },
  ]);
  const byDay = new Map(rows.map((r) => [r._id, r]));
  return Array.from({ length: days }, (_, i) => {
    const day = dayKey(daysFrom(i - days + 1, now));
    const r = byDay.get(day);
    return { day, sent: r?.sent || 0, opened: r?.opened || 0, clicked: r?.clicked || 0 };
  });
}

/**
 * Dashboard numbers. Message records are deleted after MESSAGE_TTL_DAYS (60),
 * so ranges here stay within 30 days and compare against the 30 before.
 */
export async function overview(owner, now = new Date()) {
  const from = daysFrom(-30, now);
  const prevFrom = daysFrom(-60, now);
  const [sent, prevSent, failed, prevFailed, unsubscribed, prevUnsub, opened, prevOpened, clicked, daily] = await Promise.all([
    countSent(owner, from, now),
    countSent(owner, prevFrom, from),
    countFailed(owner, from, now),
    countFailed(owner, prevFrom, from),
    countEvent(owner, 'unsubscribedAt', from, now),
    countEvent(owner, 'unsubscribedAt', prevFrom, from),
    countEvent(owner, 'openedAt', from, now),
    countEvent(owner, 'openedAt', prevFrom, from),
    countEvent(owner, 'clickedAt', from, now),
    dailySeries(owner, 30, now),
  ]);

  // Month to date, with the month boundary in the organisation's timezone.
  const thisMonth = dayKey(now).slice(0, 7);
  const bySenderRaw = await Message.aggregate([
    { $match: { ...scoped(owner), status: 'sent', sentAt: { $gte: daysFrom(-32, now) } } },
    { $match: { $expr: { $eq: [{ $dateToString: { format: '%Y-%m', date: '$sentAt', timezone: config.timezone } }, thisMonth] } } },
    { $group: { _id: '$sender', value: { $sum: 1 } } },
    { $sort: { value: -1 } },
  ]);
  const senders = await Sender.find({ _id: { $in: bySenderRaw.map((r) => r._id) } }, 'email provider').lean();
  const senderById = new Map(senders.map((s) => [String(s._id), s]));

  const rate = (n, d) => (d ? n / d : 0);
  return {
    windowDays: 30,
    totals: { sent, prevSent, failed, unsubscribed, opened, clicked },
    rates: {
      delivered: rate(sent, sent + failed),
      prevDelivered: rate(prevSent, prevSent + prevFailed),
      open: rate(opened, sent),
      prevOpen: rate(prevOpened, prevSent),
      click: rate(clicked, sent),
      unsubscribe: rate(unsubscribed, sent),
      prevUnsubscribe: rate(prevUnsub, prevSent),
    },
    daily,
    bySender: bySenderRaw.map((r) => {
      const s = senderById.get(String(r._id));
      return { senderId: String(r._id), email: s?.email || 'removed sender', provider: s?.provider, value: r.value };
    }),
  };
}

export async function navCounts(owner) {
  const [campaigns, sending] = await Promise.all([
    Campaign.countDocuments(scoped(owner, 'createdBy')),
    Campaign.countDocuments({ ...scoped(owner, 'createdBy'), status: 'sending' }),
  ]);
  return { campaigns, sending };
}

export async function attention(owner) {
  const [reauthUsers, capPaused, authPaused] = await Promise.all([
    User.find({ ...(owner ? { _id: owner } : {}), tokenStatus: 'reauth' }, 'email name').lean(),
    Campaign.find({ ...scoped(owner, 'createdBy'), status: 'paused', pauseReason: 'cap' }, 'name sender').lean(),
    Campaign.find({ ...scoped(owner, 'createdBy'), status: 'paused', pauseReason: 'auth' }, 'name sender').lean(),
  ]);
  return {
    reauth: reauthUsers.map((u) => ({ email: u.email, name: u.name })),
    capPaused: capPaused.map((c) => ({ id: String(c._id), name: c.name })),
    authPaused: authPaused.map((c) => ({ id: String(c._id), name: c.name })),
  };
}

// Admin "Accounts" page: one row of insights per person who has signed in.
export async function accountInsights(now = new Date()) {
  const since = daysFrom(-30, now);
  const perOwner = (rows) => new Map(rows.map((r) => [String(r._id), r]));
  const [users, campaigns, sent, unsubs, failed, lists] = await Promise.all([
    User.find({}, 'name email picture role tokenStatus lastLoginAt createdAt').sort({ lastLoginAt: -1 }).lean(),
    Campaign.aggregate([{ $group: { _id: '$createdBy', total: { $sum: 1 }, sending: { $sum: { $cond: [{ $eq: ['$status', 'sending'] }, 1, 0] } }, last: { $max: '$createdAt' } } }]),
    Message.aggregate([{ $match: { status: 'sent', sentAt: { $gte: since } } }, { $group: { _id: '$owner', n: { $sum: 1 } } }]),
    Message.aggregate([{ $match: { 'events.unsubscribedAt': { $gte: since } } }, { $group: { _id: '$owner', n: { $sum: 1 } } }]),
    Message.aggregate([{ $match: { status: 'failed', doneAt: { $gte: since } } }, { $group: { _id: '$owner', n: { $sum: 1 } } }]),
    Suppression.aggregate([{ $group: { _id: '$owner', n: { $sum: 1 } } }]),
  ]);
  const [c, s, u, f, l] = [campaigns, sent, unsubs, failed, lists].map(perOwner);
  return users.map((user) => {
    const id = String(user._id);
    const sent30 = s.get(id)?.n || 0;
    return {
      id,
      name: user.name || user.email,
      email: user.email,
      picture: user.picture,
      role: user.role,
      status: config.sendMode === 'fake' || user.tokenStatus === 'ok' ? 'connected' : 'reauth',
      lastLoginAt: user.lastLoginAt || user.createdAt,
      campaigns: c.get(id)?.total || 0,
      sending: c.get(id)?.sending || 0,
      lastCampaignAt: c.get(id)?.last || null,
      sent30,
      failed30: f.get(id)?.n || 0,
      unsubscribed30: u.get(id)?.n || 0,
      unsubscribeRate30: sent30 ? (u.get(id)?.n || 0) / sent30 : 0,
      doNotEmail: l.get(id)?.n || 0,
    };
  });
}
