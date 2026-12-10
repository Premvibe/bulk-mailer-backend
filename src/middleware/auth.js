import mongoose from 'mongoose';
import { User } from '../models/index.js';
import { AppError, forbidden } from '../lib/errors.js';

// Loads the signed-in person from the session cookie, or answers 401.
export async function requireUser(req, res, next) {
  const id = req.session?.userId;
  const user = id && mongoose.isValidObjectId(id) ? await User.findById(id) : null;
  if (!user) {
    req.session = null;
    return next(new AppError(401, 'Please sign in.'));
  }
  req.user = user;
  next();
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return next(forbidden('Only admins can do this.'));
  next();
}
