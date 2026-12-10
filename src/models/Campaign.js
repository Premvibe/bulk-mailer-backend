import mongoose from 'mongoose';

export const EMAIL_STYLES = ['personal', 'newsletter'];

export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'sending', 'paused', 'finished', 'cancelled'];

// Counters are kept on the campaign (updated with $inc as messages change state)
// so lists and dashboards never have to count thousands of messages.
const countsSchema = new mongoose.Schema(
  {
    total: { type: Number, default: 0 },
    queued: { type: Number, default: 0 },
    sent: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    cancelled: { type: Number, default: 0 },
    unsubscribed: { type: Number, default: 0 },
    bounced: { type: Number, default: 0 },
    opened: { type: Number, default: 0 },
    clicked: { type: Number, default: 0 },
    replied: { type: Number, default: 0 },
  },
  { _id: false },
);

const campaignSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 200 },
    subject: { type: String, required: true, maxlength: 400 },
    body: { type: String, required: true, maxlength: 200_000 }, // plain text in Phase 1
    sender: { type: mongoose.Schema.Types.ObjectId, ref: 'Sender', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: CAMPAIGN_STATUSES, default: 'draft', index: true },
    // Why it's paused: 'cap' resumes by itself the next day; the others need a person.
    pauseReason: { type: String, enum: ['cap', 'manual', 'auth', null], default: null },
    ratePerMin: { type: Number, default: 5 },
    startAt: Date,
    startedAt: Date,
    finishedAt: Date,
    listName: { type: String, default: '' },
    columns: [String],
    emailColumn: String,
    fallbacks: { type: Map, of: String, default: {} },
    track: { type: Boolean, default: false },
    // personal: plain text, no List-Unsubscribe header, so Gmail tends to file it in Primary.
    // newsletter: text + HTML with one-click unsubscribe, the norm for large lists.
    style: { type: String, enum: EMAIL_STYLES, default: 'newsletter' },
    counts: { type: countsSchema, default: () => ({}) },
  },
  { timestamps: true },
);

export const Campaign = mongoose.model('Campaign', campaignSchema);
