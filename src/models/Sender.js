import mongoose from 'mongoose';

// An approved From address. Gmail senders send through the linked user's
// mailbox (that person must have signed in once); SES senders arrive in v1.6.
const senderSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    provider: { type: String, enum: ['gmail', 'ses'], default: 'gmail' },
    // The Bulk Mailer account allowed to send from this sender.
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // A mailbox connected to someone else's login ("Connect another Gmail") keeps its own
    // Google access here. Unlinked Gmail senders use the linked user's own sign-in instead.
    linked: { type: Boolean, default: false },
    refreshToken: { type: String, select: false }, // encrypted, never returned by the API
    tokenStatus: { type: String, enum: ['ok', 'reauth', 'none'] },
    dailyCap: { type: Number, required: true, min: 1 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export const Sender = mongoose.model('Sender', senderSchema);
