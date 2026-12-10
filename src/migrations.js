// Small, idempotent data fixes run at every start. Each finds only records
// that still need the change, so after the first run they cost one query.
import { config } from './config.js';
import { Campaign, Message, Suppression, User } from './models/index.js';

export async function runMigrations() {
  // Ownership (per-person data): messages and do-not-email entries made before it existed.
  const campaignsMissing = await Message.distinct('campaign', { owner: { $exists: false } });
  for (const id of campaignsMissing) {
    const c = await Campaign.findById(id, 'createdBy').lean();
    if (c) await Message.updateMany({ campaign: id, owner: { $exists: false } }, { owner: c.createdBy });
  }

  const orphans = await Suppression.collection.find({ owner: { $exists: false } }).toArray();
  if (orphans.length) {
    const fallback =
      (config.adminEmails[0] && (await User.findOne({ email: config.adminEmails[0] }, '_id').lean())) ||
      (await User.findOne({}, '_id').sort({ createdAt: 1 }).lean());
    for (const s of orphans) {
      const c = s.campaign ? await Campaign.findById(s.campaign, 'createdBy').lean() : null;
      const owner = c?.createdBy || fallback?._id;
      if (owner) await Suppression.collection.updateOne({ _id: s._id }, { $set: { owner } });
    }
  }
  // The old list was one per organisation (unique email); drop that index for the per-person one.
  await Promise.all([Suppression.syncIndexes(), Message.syncIndexes()]);
  return { messagesFixed: campaignsMissing.length, suppressionsFixed: orphans.length };
}
