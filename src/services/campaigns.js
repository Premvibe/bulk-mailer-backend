import mongoose from 'mongoose';
import { config } from '../config.js';
import { Campaign, EMAIL_STYLES, Message, Sender, User } from '../models/index.js';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { fieldsIn } from '../lib/merge.js';
import { daysFrom } from '../lib/time.js';
import { analyzeRecipients, displayName } from './recipients.js';
import { credentialsFor, remainingToday, senderStatus, senderView, sentToday } from './senders.js';
import { composeEmail } from './compose.js';
import { providerFor } from '../providers/index.js';

const INSERT_CHUNK = 1000;

function campaignView(c, { sender, senderCount = 0, createdBy } = {}) {
  const s = sender || c.sender;
  return {
    id: String(c._id),
    name: c.name,
    subject: c.subject,
    body: c.body,
    status: c.status,
    pauseReason: c.pauseReason || undefined,
    senderId: String(s?._id || c.sender),
    sender: s?.email ? senderView(s, { count: senderCount, status: senderStatus(s, s.user) }) : undefined,
    total: c.counts.total,
    queued: c.counts.queued,
    sent: c.counts.sent,
    failed: c.counts.failed,
    skipped: c.counts.skipped,
    cancelled: c.counts.cancelled,
    unsubscribed: c.counts.unsubscribed,
    bounced: c.counts.bounced,
    opened: c.counts.opened,
    clicked: c.counts.clicked,
    replied: c.counts.replied,
    ratePerMin: c.ratePerMin,
    listName: c.listName,
    columns: c.columns,
    fallbacks: c.fallbacks instanceof Map ? Object.fromEntries(c.fallbacks) : c.fallbacks || {},
    track: c.track,
    style: c.style || 'newsletter',
    startedAt: c.startedAt,
    scheduledFor: c.startAt,
    finishedAt: c.finishedAt,
    createdAt: c.createdAt,
    createdBy: createdBy || undefined,
    ownerId: String(c.createdBy?._id || c.createdBy),
  };
}

// Everyone sees only their own campaigns; admins see all. A 404 rather than 403,
// so nobody can probe which campaign IDs exist.
function assertCanView(campaign, user) {
  if (user.role !== 'admin' && String(campaign.createdBy) !== String(user._id)) throw notFound('Campaign not found');
}

function assertCanManage(campaign, user) {
  if (user.role !== 'admin' && String(campaign.createdBy) !== String(user._id)) {
    throw forbidden('Only the person who created this campaign, or an admin, can change it.');
  }
}

// People send only from mailboxes signed in to their own account, never from someone else's.
async function usableSender(senderId, ownerId) {
  if (!mongoose.isValidObjectId(senderId)) throw badRequest('Choose who the campaign is from.');
  const sender = await Sender.findById(senderId).populate('user', 'tokenStatus');
  if (!sender || !sender.active) throw badRequest('That sender is not available.');
  if (String(sender.user?._id || sender.user) !== String(ownerId)) throw badRequest('You can only send from your own mailbox.');
  const status = senderStatus(sender, sender.user);
  if (status === 'reauth') throw new AppError(409, `${sender.email} must sign in again before it can send.`);
  return sender;
}

function validateContent({ name, subject, body, ratePerMin, style }) {
  if (style !== undefined && !EMAIL_STYLES.includes(style)) throw badRequest('Choose a personal or newsletter email style.');
  if (!name?.trim()) throw badRequest('Give the campaign a name.');
  if (!subject?.trim()) throw badRequest('Add a subject line.');
  if (!body?.trim()) throw badRequest('Write the message.');
  if (ratePerMin !== undefined && !config.sending.allowedRates.includes(Number(ratePerMin))) {
    throw badRequest(`Speed must be one of ${config.sending.allowedRates.join(', ')} a minute.`);
  }
}

export async function createCampaign(user, input) {
  validateContent(input);
  const sender = await usableSender(input.senderId, user._id);
  const list = await analyzeRecipients({ ...input, owner: user._id });
  if (!list.ready.length) throw badRequest('Nobody on this list can be emailed (all invalid, duplicate or on the do-not-email list).');

  const unknown = fieldsIn(input.subject + ' ' + input.body).filter(
    (f) => !list.columns.some((c) => c.toLowerCase() === f.toLowerCase()),
  );
  if (unknown.length) throw badRequest(`These fields aren't columns in your list: ${unknown.join(', ')}`);

  let startAt = input.startAt ? new Date(input.startAt) : null;
  if (startAt && Number.isNaN(startAt.getTime())) throw badRequest('The start time is not a valid date.');
  if (startAt && startAt <= new Date()) startAt = null;
  const status = input.draft ? 'draft' : startAt ? 'scheduled' : 'sending';

  const campaign = await Campaign.create({
    name: input.name.trim(),
    subject: input.subject,
    body: input.body,
    sender: sender._id,
    createdBy: user._id,
    status,
    ratePerMin: Number(input.ratePerMin) || 5,
    startAt,
    startedAt: status === 'sending' ? new Date() : undefined,
    listName: input.listName || '',
    columns: list.columns,
    emailColumn: list.emailColumn,
    fallbacks: input.fallbacks || {},
    track: Boolean(input.track),
    style: input.style || 'newsletter',
    counts: { total: list.ready.length, queued: list.ready.length },
  });

  for (let i = 0; i < list.ready.length; i += INSERT_CHUNK) {
    await Message.insertMany(
      list.ready.slice(i, i + INSERT_CHUNK).map(({ email, row }) => ({
        campaign: campaign._id,
        owner: user._id,
        sender: sender._id,
        email,
        name: displayName(row),
        data: row,
      })),
      { ordered: false },
    );
  }

  return { campaign: campaignView(campaign, { sender }), counts: list.counts, invalid: list.invalid };
}

// `owner` null lists every account's campaigns (admins only; the route decides).
export async function listCampaigns({ owner, status, limit = 100 } = {}) {
  const filter = { ...(owner ? { createdBy: owner } : {}), ...(status && status !== 'all' ? { status } : {}) };
  const rows = await Campaign.find(filter, { body: 0, columns: 0 })
    .sort({ createdAt: -1 })
    .limit(Math.min(Number(limit), 500))
    .populate({ path: 'sender', populate: { path: 'user', select: 'tokenStatus' } })
    .populate('createdBy', 'name email')
    .lean();
  return rows.map((c) => campaignView(c, { createdBy: c.createdBy?.name || c.createdBy?.email }));
}

const RECIPIENT_FILTERS = {
  all: {},
  sent: { status: 'sent', 'events.unsubscribedAt': null },
  queued: { status: { $in: ['queued', 'sending'] } },
  failed: { status: 'failed' },
  skipped: { status: 'skipped' },
  unsubscribed: { 'events.unsubscribedAt': { $ne: null } },
};

function recipientView(m) {
  const events = [];
  if (m.events?.openedAt) events.push('opened');
  if (m.events?.clickedAt) events.push('clicked');
  if (m.events?.repliedAt) events.push('replied');
  if (m.events?.unsubscribedAt) events.push('unsubscribed');
  return {
    id: String(m._id),
    name: m.name || '',
    email: m.email,
    status: m.events?.unsubscribedAt ? 'unsubscribed' : m.status === 'sending' ? 'queued' : m.status,
    events,
    at: m.sentAt || null,
    error: m.lastError || undefined,
  };
}

export async function getCampaign(id, user, { filter = 'all', page = 1, pageSize = 50 } = {}) {
  if (!mongoose.isValidObjectId(id)) throw notFound('Campaign not found');
  const c = await Campaign.findById(id).populate({ path: 'sender', populate: { path: 'user', select: 'tokenStatus' } }).lean();
  if (!c) throw notFound('Campaign not found');
  assertCanView(c, user);

  const where = { campaign: c._id, ...(RECIPIENT_FILTERS[filter] || {}) };
  const size = Math.min(Number(pageSize) || 50, 200);
  const [messages, matching, today, creator] = await Promise.all([
    Message.find(where).sort({ _id: 1 }).skip((Math.max(1, Number(page)) - 1) * size).limit(size).lean(),
    Message.countDocuments(where),
    c.sender ? sentToday(c.sender._id) : { count: 0 },
    User.findById(c.createdBy, 'name').lean(),
  ]);

  const view = campaignView(c, { senderCount: today.count, createdBy: creator?.name });
  view.finishEstimate = await estimateFinish(c);
  view.recipients = messages.map(recipientView);
  view.recipientsPage = { filter, page: Number(page), pageSize: size, total: matching };
  view.links = []; // click tracking arrives in v1.9
  return view;
}

// Rough finish time given the speed and the sender's daily limit.
async function estimateFinish(c) {
  if (!['sending', 'paused', 'scheduled'].includes(c.status) || !c.sender || !c.counts.queued) return null;
  const start = c.status === 'scheduled' && c.startAt ? new Date(c.startAt) : new Date();
  const left = c.status === 'scheduled' ? c.sender.dailyCap : await remainingToday(c.sender);
  if (c.counts.queued <= left) return new Date(start.getTime() + Math.ceil(c.counts.queued / c.ratePerMin) * 60_000);
  const extraDays = Math.ceil((c.counts.queued - left) / c.sender.dailyCap);
  return daysFrom(extraDays, start);
}

export async function setCampaignStatus(id, action, user) {
  if (!mongoose.isValidObjectId(id)) throw notFound('Campaign not found');
  const c = await Campaign.findById(id);
  if (!c) throw notFound('Campaign not found');
  assertCanManage(c, user);

  if (action === 'pause') {
    if (!['sending', 'scheduled'].includes(c.status)) throw badRequest(`A ${c.status} campaign can't be paused.`);
    c.status = 'paused';
    c.pauseReason = 'manual';
  } else if (action === 'resume') {
    if (c.status !== 'paused' && c.status !== 'draft') throw badRequest(`A ${c.status} campaign can't be resumed.`);
    await usableSender(c.sender, c.createdBy);
    const later = c.startAt && c.startAt > new Date();
    c.status = later ? 'scheduled' : 'sending';
    c.pauseReason = null;
    if (!later && !c.startedAt) c.startedAt = new Date();
  } else if (action === 'cancel') {
    if (['finished', 'cancelled'].includes(c.status)) throw badRequest(`This campaign is already ${c.status}.`);
    const res = await Message.updateMany(
      { campaign: c._id, status: 'queued' },
      { status: 'cancelled', doneAt: new Date(), expireAt: daysFrom(config.messageTtlDays) },
    );
    c.status = 'cancelled';
    c.pauseReason = null;
    c.counts.queued -= res.modifiedCount;
    c.counts.cancelled += res.modifiedCount;
    c.finishedAt = new Date();
  } else {
    throw badRequest('Unknown action.');
  }
  await c.save();
  return getCampaign(id, user);
}

// "Send a test to me": same composition as the real send, to the signed-in person.
export async function sendTest(user, { senderId, subject, body, row = {}, fallbacks = {}, style }) {
  validateContent({ name: 'test', subject, body, style });
  const sender = await usableSender(senderId, user._id);
  const email = composeEmail({ campaign: { subject, body, fallbacks, style }, sender, to: user.email, row, subjectPrefix: '[Test] ' });
  const credentials = await credentialsFor(sender);
  await providerFor(sender).send({ credentials, ...email });
  return { ok: true, to: user.email };
}

// One row per recipient, for opening in Excel/Sheets. Lists are capped at
// MAX_RECIPIENTS, so building the file in memory is fine.
export async function exportCampaignCsv(id, user) {
  if (!mongoose.isValidObjectId(id)) throw notFound('Campaign not found');
  const c = await Campaign.findById(id, 'name createdBy').lean();
  if (!c) throw notFound('Campaign not found');
  assertCanView(c, user);
  const cell = (v) => {
    const s = v instanceof Date ? v.toISOString() : String(v ?? '');
    // Quote everything; a leading = + - @ could run as a formula in Excel.
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const rows = [['Name', 'Email', 'Status', 'Sent at', 'Opened', 'Clicked', 'Replied', 'Unsubscribed', 'Error']];
  const messages = await Message.find({ campaign: c._id }).sort({ _id: 1 }).lean();
  for (const m of messages) {
    const r = recipientView(m);
    rows.push([r.name, r.email, r.status, m.sentAt, m.events?.openedAt, m.events?.clickedAt, m.events?.repliedAt, m.events?.unsubscribedAt, m.lastError]);
  }
  return { filename: `${c.name.replace(/[^\w -]+/g, '').trim() || 'campaign'}.csv`, csv: '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') };
}
