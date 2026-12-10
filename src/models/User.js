import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    googleId: { type: String, index: true, sparse: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, default: '' },
    picture: String,
    role: { type: String, enum: ['admin', 'staff'], default: 'staff' },
    // Encrypted with lib/crypto.js. Never returned by the API.
    refreshToken: { type: String, select: false },
    // 'reauth' when Google rejects the token: the UI asks the person to sign in again.
    tokenStatus: { type: String, enum: ['ok', 'reauth', 'none'], default: 'none' },
    lastLoginAt: Date,
  },
  { timestamps: true },
);

export const User = mongoose.model('User', userSchema);
