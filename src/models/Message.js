import mongoose from 'mongoose';

/**
 * One email to one person. Lifecycle (documented in README):
 *   queued → sending → sent | failed
 *   queued → skipped    (on the do-not-email list when its turn came)
 *   queued → cancelled  (campaign cancelled)
 * A paused campaign simply isn't picked up by the tick; its messages stay queued.
 */
export const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'failed', 'skipped', 'cancelled'];

const messageSchema = new mongoose.Schema({
  campaign: { type: mongoose.Schema.Types.ObjectId, ref: 'Campaign', required: true },
  // The person who created the campaign. Copied here so per-person stats need no join.
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  sender: { type: mongoose.Schema.Types.ObjectId, ref: 'Sender', required: true },
  email: { type: String, required: true, lowercase: true },
  name: { type: String, default: '' },
  data: { type: mongoose.Schema.Types.Mixed, default: {} }, // the recipient's row
  status: { type: String, enum: MESSAGE_STATUSES, default: 'queued' },
  attempts: { type: Number, default: 0 },
  lockedAt: Date,
  errorKind: String,
  lastError: String,
  providerId: String,
  messageIdHeader: String,
  sentAt: Date,
  // When it reached a final state (sent, failed, skipped, cancelled).
  doneAt: Date,
  events: {
    openedAt: Date,
    clickedAt: Date,
    repliedAt: Date,
    unsubscribedAt: Date,
  },
  // Set when the message reaches a final state; Mongo deletes it after that date
  // so the free 512 MB cluster doesn't fill up.
  expireAt: Date,
});

// The tick's main query: next queued message of a campaign, oldest first.
messageSchema.index({ campaign: 1, status: 1, _id: 1 });
messageSchema.index({ status: 1, lockedAt: 1 });
messageSchema.index({ email: 1, status: 1 });
messageSchema.index({ sentAt: 1 });
messageSchema.index({ owner: 1, sentAt: 1 });
messageSchema.index({ owner: 1, email: 1, status: 1 });
messageSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const Message = mongoose.model('Message', messageSchema);
