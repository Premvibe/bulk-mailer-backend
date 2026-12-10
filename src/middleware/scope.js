import mongoose from 'mongoose';
import { badRequest } from '../lib/errors.js';

/**
 * Whose data a request is about. Everyone sees only their own; admins can pass
 * ?owner=all for everyone or ?owner=<userId> for one account.
 * Returns a user id, or null meaning "all accounts".
 */
export function ownerScope(req) {
  const q = req.query.owner;
  if (req.user.role !== 'admin' || !q || q === 'me') return req.user._id;
  if (q === 'all') return null;
  if (!mongoose.isValidObjectId(q)) throw badRequest('Unknown account.');
  return new mongoose.Types.ObjectId(String(q));
}

// Mongo filter on a given field for that scope.
export const scoped = (owner, field = 'owner') => (owner ? { [field]: owner } : {});
