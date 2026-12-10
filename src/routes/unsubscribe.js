import { Router, urlencoded } from 'express';
import mongoose from 'mongoose';
import { config } from '../config.js';
import { Campaign, Message } from '../models/index.js';
import { verify } from '../lib/crypto.js';
import { addSuppression } from '../services/suppression.js';
import { messagePage } from './auth.js';

export const unsubscribeRouter = Router();

async function messageFor(token) {
  const id = verify(token);
  if (!id || !mongoose.isValidObjectId(id)) return null;
  return Message.findById(id).populate('campaign', 'name createdBy');
}

// GET shows a button instead of unsubscribing straight away: mail scanners
// open every link in an email, and would otherwise unsubscribe people by accident.
unsubscribeRouter.get('/:token', async (req, res) => {
  const msg = await messageFor(req.params.token);
  if (!msg) return res.status(404).type('html').send(messagePage('Link not recognised', 'This unsubscribe link is invalid or has expired. Reply to the email and we will remove you by hand.'));
  res.type('html').send(
    messagePage('Unsubscribe', `Stop all emails from ${config.orgName} to ${msg.email}?`).replace(
      '</main>',
      `<form method="post"><button type="submit">Unsubscribe</button></form></main>`,
    ),
  );
});

// Also the target of Gmail's one-click "Unsubscribe" (RFC 8058 List-Unsubscribe-Post).
unsubscribeRouter.post('/:token', urlencoded({ extended: false }), async (req, res) => {
  const msg = await messageFor(req.params.token);
  if (!msg) return res.status(404).type('html').send(messagePage('Link not recognised', 'This unsubscribe link is invalid or has expired.'));

  if (!msg.events?.unsubscribedAt) {
    // Goes on the list of the person whose campaign it was.
    const owner = msg.owner || msg.campaign?.createdBy;
    await addSuppression(msg.email, 'unsubscribed', { owner, campaign: msg.campaign, addedBy: 'Recipient' });
    const res2 = await Message.updateOne({ _id: msg._id, 'events.unsubscribedAt': null }, { 'events.unsubscribedAt': new Date() });
    // Only count once, even if the link is clicked twice.
    if (res2.modifiedCount) await Campaign.updateOne({ _id: msg.campaign?._id || msg.campaign }, { $inc: { 'counts.unsubscribed': 1 } });
  }
  res.type('html').send(messagePage('You are unsubscribed', `${msg.email} will not receive any more emails from ${config.orgName}.`));
});
