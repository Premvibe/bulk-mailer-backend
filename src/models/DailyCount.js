import mongoose from 'mongoose';

// Emails sent per sender per IST day. One small document per sender-day,
// so checking the cap is a single indexed read.
const dailyCountSchema = new mongoose.Schema({
  sender: { type: mongoose.Schema.Types.ObjectId, ref: 'Sender', required: true },
  day: { type: String, required: true }, // YYYY-MM-DD in config.timezone
  count: { type: Number, default: 0 },
  // Set when Gmail itself says the limit is reached, even if our count is lower.
  limitHit: { type: Boolean, default: false },
  // Old counters aren't needed; let Mongo delete them after 120 days.
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 120 },
});
dailyCountSchema.index({ sender: 1, day: 1 }, { unique: true });

export const DailyCount = mongoose.model('DailyCount', dailyCountSchema);
