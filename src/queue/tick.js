/**
 * The sending loop. cron-job.org calls POST /api/tick every minute; each call
 * sends at most one minute's worth of email per campaign, then returns.
 * No long-running worker is needed, which is what lets this run on Render's free plan.
 *
 * Safe to call concurrently: a message is claimed with an atomic
 * queued→sending update, so two ticks can never send the same email.
 */
import { config } from '../config.js';
import { Campaign, DailyCount, Message, Sender, Suppression } from '../models/index.js';
import { dayKey, daysFrom, minutesAgo } from '../lib/time.js';
import { composeEmail } from '../services/compose.js';
import { credentialsFor, markNeedsReauth, remainingToday, senderStatus } from '../services/senders.js';
import { providerFor } from '../providers/index.js';

let running = false;

export async function runTick({ now = new Date() } = {}) {
  // The same server process never runs two ticks at once (cron can fire while one is slow).
  if (running) return { skipped: 'already running' };
  running = true;
  try {
    return await tick(now);
  } finally {
    running = false;
  }
}

async function tick(now) {
  const summary = { sent: 0, failed: 0, skipped: 0, requeued: 0, campaigns: [], recovered: 0, started: 0, resumed: 0, finished: 0 };

  // 1. A server restart mid-send can leave messages stuck in "sending"; put them back.
  const stale = await Message.updateMany(
    { status: 'sending', lockedAt: { $lt: minutesAgo(config.sending.staleLockMinutes, now) } },
    { status: 'queued', $unset: { lockedAt: 1 } },
  );
  summary.recovered = stale.modifiedCount;

  // 2. Scheduled campaigns whose time has come.
  const started = await Campaign.updateMany({ status: 'scheduled', startAt: { $lte: now } }, { status: 'sending', startedAt: now });
  summary.started = started.modifiedCount;

  // 3. Campaigns paused by yesterday's daily limit resume once the sender has room.
  for (const c of await Campaign.find({ status: 'paused', pauseReason: 'cap' }).populate('sender')) {
    if (c.sender && (await remainingToday(c.sender, now)) > 0) {
      await Campaign.updateOne({ _id: c._id }, { status: 'sending', pauseReason: null });
      summary.resumed++;
    }
  }

  // 4. Send. Campaigns sharing a sender share that sender's remaining allowance.
  const allowance = new Map();
  const campaigns = await Campaign.find({ status: 'sending' }).sort({ startedAt: 1 });
  for (const campaign of campaigns) {
    const result = await sendBatch(campaign, allowance, now);
    summary.campaigns.push({ id: String(campaign._id), ...result });
    summary.sent += result.sent;
    summary.failed += result.failed;
    summary.skipped += result.skipped;
    summary.requeued += result.requeued;
    if (await finishIfDone(campaign._id, now)) summary.finished++;
  }
  return summary;
}

async function sendBatch(campaign, allowance, now) {
  const result = { sent: 0, failed: 0, skipped: 0, requeued: 0, stopped: null };
  const sender = await Sender.findById(campaign.sender).populate('user', 'tokenStatus');
  if (!sender || !sender.active) return pause(campaign, 'manual', result, 'sender removed');
  if (senderStatus(sender, sender.user) === 'reauth') return pause(campaign, 'auth', result, 'sender must sign in again');

  const key = String(sender._id);
  if (!allowance.has(key)) allowance.set(key, await remainingToday(sender, now));
  const budget = Math.min(campaign.ratePerMin, config.sending.tickBatchMax, allowance.get(key));
  if (budget <= 0) return pause(campaign, 'cap', result, 'daily limit reached');

  const provider = providerFor(sender);
  const credentials = await credentialsFor(sender);
  const today = dayKey(now);

  for (let i = 0; i < budget; i++) {
    const msg = await Message.findOneAndUpdate(
      { campaign: campaign._id, status: 'queued' },
      { status: 'sending', lockedAt: now, $inc: { attempts: 1 } },
      { sort: { _id: 1 }, returnDocument: 'after' },
    );
    if (!msg) break;

    // Checked again here: someone may have unsubscribed after the campaign was queued.
    if (await Suppression.exists({ owner: msg.owner || campaign.createdBy, email: msg.email })) {
      await finalize(msg, campaign, 'skipped', { lastError: 'On the do-not-email list' });
      result.skipped++;
      continue;
    }

    const email = composeEmail({ campaign, sender, to: msg.email, row: msg.data, messageId: msg._id });
    try {
      const providerId = await provider.send({ credentials, ...email });
      await finalize(msg, campaign, 'sent', { providerId, messageIdHeader: email.messageId, sentAt: new Date() });
      await DailyCount.updateOne({ sender: sender._id, day: today }, { $inc: { count: 1 } }, { upsert: true });
      allowance.set(key, allowance.get(key) - 1);
      result.sent++;
    } catch (err) {
      const kind = err.kind || 'retry';
      const reason = String(err.message || err).slice(0, 500);
      if (kind === 'bad' || (kind === 'retry' && msg.attempts >= config.sending.maxAttempts)) {
        await finalize(msg, campaign, 'failed', { errorKind: kind, lastError: reason });
        result.failed++;
        continue;
      }
      // Everything else goes back in the queue untouched; it was not this person's fault.
      await Message.updateOne(
        { _id: msg._id },
        { status: 'queued', errorKind: kind, lastError: reason, $unset: { lockedAt: 1 }, ...(kind === 'retry' ? {} : { $inc: { attempts: -1 } }) },
      );
      result.requeued++;
      if (kind === 'auth') {
        await markNeedsReauth(sender);
        return pause(campaign, 'auth', result, reason);
      }
      if (kind === 'limit') {
        // Gmail's own limit can be lower than our cap; trust Gmail and stop for today.
        await DailyCount.updateOne({ sender: sender._id, day: today }, { limitHit: true }, { upsert: true });
        allowance.set(key, 0);
        return pause(campaign, 'cap', result, reason);
      }
      if (kind === 'rate') {
        result.stopped = 'rate limited, will retry next tick';
        break;
      }
    }
  }
  return result;
}

async function finalize(msg, campaign, status, fields) {
  await Message.updateOne(
    { _id: msg._id },
    {
      status,
      ...fields,
      doneAt: new Date(),
      expireAt: daysFrom(config.messageTtlDays),
      // A message that succeeds on a retry shouldn't keep the earlier attempt's error.
      $unset: { lockedAt: 1, ...(status === 'sent' ? { errorKind: 1, lastError: 1 } : {}) },
    },
  );
  await Campaign.updateOne({ _id: campaign._id }, { $inc: { 'counts.queued': -1, [`counts.${status}`]: 1 } });
}

async function pause(campaign, reason, result, why) {
  await Campaign.updateOne({ _id: campaign._id, status: 'sending' }, { status: 'paused', pauseReason: reason });
  result.stopped = why;
  return result;
}

async function finishIfDone(campaignId, now) {
  const pending = await Message.exists({ campaign: campaignId, status: { $in: ['queued', 'sending'] } });
  if (pending) return false;
  const res = await Campaign.updateOne({ _id: campaignId, status: { $in: ['sending', 'paused'] } }, { status: 'finished', finishedAt: now, pauseReason: null });
  // The summary email to the sender arrives in v1.4.
  return res.modifiedCount > 0;
}
