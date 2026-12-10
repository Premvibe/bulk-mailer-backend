import mongoose from 'mongoose';

// An approved From address. Gmail senders send through the linked user's
// mailbox (that person must have signed in once); SES senders arrive in v1.6.
const senderSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    provider: { type: String, enum: ['gmail', 'ses'], default: 'gmail' },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    dailyCap: { type: Number, required: true, min: 1 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export const Sender = mongoose.model('Sender', senderSchema);
