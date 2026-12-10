import mongoose from 'mongoose';
import { Campaign, Message, Suppression } from '../models/index.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { isValidEmail, normalizeEmail } from '../lib/emails.js';
import { config } from '../config.js';
import { daysFrom } from '../lib/time.js';
import { scoped } from '../middleware/scope.js';

// Which of these addresses are on this person's do-not-email list.
export async function suppressedSet(emails, owner) {
  const found = await Suppression.find({ owner, email: { $in: emails } }, { email: 1 }).lean();
  return new Set(found.map((s) => s.email));
}

export const isSuppressed = async (email, owner) => Boolean(await Suppression.exists({ owner, email: normalizeEmail(email) }));

/**
 * Adds an address to `owner`'s list and immediately takes it out of that
 * person's queued campaigns, so they never get another email from them.
 */
export async function addSuppression(email, reason, { owner, campaign, addedBy } = {}) {
  if (!owner) throw new Error('addSuppression needs an owner');
  email = normalizeEmail(email);
  if (!isValidEmail(email)) throw badRequest('Enter a full email address, like name@example.com.');

  const existing = await Suppression.findOne({ owner, email });
  if (existing) {
    if (reason === 'manual') throw badRequest('That address is already on the list.');
    // An automatic reason (unsubscribe, bounce) outranks a manual entry.
    if (existing.reason === 'manual') {
      existing.reason = reason;
      await existing.save();
    }
  } else {
    await Suppression.create({ owner, email, reason, campaign: campaign?._id, campaignName: campaign?.name, addedBy });
  }

  const queued = await Message.find({ owner, email, status: 'queued' }, { campaign: 1 }).lean();
  if (queued.length) {
    await Message.updateMany(
      { _id: { $in: queued.map((m) => m._id) } },
      { status: 'skipped', lastError: 'On the do-not-email list', doneAt: new Date(), expireAt: daysFrom(config.messageTtlDays) },
    );
    const perCampaign = queued.reduce((m, q) => m.set(String(q.campaign), (m.get(String(q.campaign)) || 0) + 1), new Map());
    await Promise.all(
      [...perCampaign].map(([id, n]) => Campaign.updateOne({ _id: id }, { $inc: { 'counts.queued': -n, 'counts.skipped': n } })),
    );
  }
  return { email, reason, removedFromQueued: queued.length };
}

// Only hand-added entries can be removed, by their owner or an admin: unsubscribes
// and bounces are permanent, so nobody is emailed against their wishes.
export async function removeSuppression(email, user, ownerId) {
  email = normalizeEmail(email);
  const owner = user.role === 'admin' && ownerId && mongoose.isValidObjectId(ownerId) ? ownerId : user._id;
  const s = await Suppression.findOne({ owner, email });
  if (!s) throw notFound('That address is not on the list.');
  if (user.role !== 'admin' && String(s.owner) !== String(user._id)) throw forbidden();
  if (s.reason !== 'manual') throw badRequest('Unsubscribes, bounces and complaints cannot be removed.');
  await s.deleteOne();
  return { ok: true };
}

// `owner` null means every account (admins only; the route decides).
export async function listSuppressions({ owner, q = '', limit = 100, skip = 0 } = {}) {
  const filter = { ...scoped(owner), ...(q ? { email: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } } : {}) };
  const [items, total] = await Promise.all([
    Suppression.find(filter).sort({ createdAt: -1 }).skip(Number(skip)).limit(Math.min(Number(limit), 500)).populate('owner', 'name email').lean(),
    Suppression.countDocuments(scoped(owner)),
  ]);

  // Bounce/complaint rates over the last 30 days (bounces arrive with SES in v1.7).
  const since = daysFrom(-30);
  const [sent, bounces, complaints] = await Promise.all([
    Message.countDocuments({ ...scoped(owner), status: 'sent', sentAt: { $gte: since } }),
    Suppression.countDocuments({ ...scoped(owner), reason: 'bounce', createdAt: { $gte: since } }),
    Suppression.countDocuments({ ...scoped(owner), reason: 'complaint', createdAt: { $gte: since } }),
  ]);

  return {
    items: items.map((s) => ({
      email: s.email,
      reason: s.reason,
      campaign: s.campaignName || null,
      addedBy: s.addedBy || null,
      addedAt: s.createdAt,
      ownerId: s.owner ? String(s.owner._id) : null,
      ownerName: s.owner?.name || s.owner?.email || null,
    })),
    stats: { total, bounceRate: sent ? bounces / sent : 0, complaintRate: sent ? complaints / sent : 0 },
  };
}
