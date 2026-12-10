import mongoose from 'mongoose';

// Each person's do-not-email list. Someone who unsubscribes from one person's
// emails is removed from that person's campaigns only. Checked when a campaign
// is created and again just before each send.
const suppressionSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  reason: { type: String, enum: ['unsubscribed', 'bounce', 'complaint', 'manual'], required: true },
  campaign: { type: mongoose.Schema.Types.ObjectId, ref: 'Campaign' },
  campaignName: String,
  addedBy: String,
  createdAt: { type: Date, default: Date.now },
});

suppressionSchema.index({ owner: 1, email: 1 }, { unique: true });
suppressionSchema.index({ owner: 1, createdAt: -1 });

export const Suppression = mongoose.model('Suppression', suppressionSchema);
