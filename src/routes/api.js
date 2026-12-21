import { Router } from 'express';
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';
import { safeEqual } from '../lib/crypto.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import { ownerScope } from '../middleware/scope.js';
import { runTick } from '../queue/tick.js';
import { analyzeRecipients } from '../services/recipients.js';
import { createCampaign, exportCampaignCsv, getCampaign, listCampaigns, sendTest, setCampaignStatus } from '../services/campaigns.js';
import { createSender, disconnectSender, listSenders, updateSender } from '../services/senders.js';
import { addSuppression, listSuppressions, removeSuppression } from '../services/suppression.js';
import { accountInsights, attention, navCounts, overview } from '../services/stats.js';

export const apiRouter = Router();

// ---- The cron entry point. Authenticated by a shared secret, not a session. ----
async function tickHandler(req, res) {
  const key = req.get('x-tick-key') || req.query.key || '';
  if (!safeEqual(String(key), config.tickSecret)) throw new AppError(401, 'Bad tick key');
  res.json(await runTick());
}
apiRouter.post('/tick', tickHandler);
apiRouter.get('/tick', tickHandler); // some cron services can only send GET

// ---- Everything below needs a signed-in person. ----
apiRouter.use(requireUser);

apiRouter.get('/me', async (req, res) => {
  const u = req.user;
  res.json({
    id: String(u._id),
    name: u.name,
    email: u.email,
    picture: u.picture,
    role: u.role,
    org: config.orgName,
    tokenStatus: config.sendMode === 'fake' ? 'ok' : u.tokenStatus,
    counts: await navCounts(ownerScope(req)),
  });
});

apiRouter.get('/stats/overview', async (req, res) => {
  const owner = ownerScope(req);
  const [stats, alerts] = await Promise.all([overview(owner), attention(owner)]);
  res.json({ ...stats, attention: alerts });
});

apiRouter.get('/campaigns', async (req, res) => {
  res.json(await listCampaigns({ owner: ownerScope(req), status: req.query.status, limit: req.query.limit }));
});

apiRouter.post('/campaigns', async (req, res) => {
  res.status(201).json(await createCampaign(req.user, req.body || {}));
});

apiRouter.post('/campaigns/test', async (req, res) => {
  res.json(await sendTest(req.user, req.body || {}));
});

apiRouter.get('/campaigns/:id', async (req, res) => {
  res.json(await getCampaign(req.params.id, req.user, req.query));
});

apiRouter.get('/campaigns/:id/export.csv', async (req, res) => {
  const { filename, csv } = await exportCampaignCsv(req.params.id, req.user);
  res.attachment(filename).type('text/csv').send(csv);
});

for (const action of ['pause', 'resume', 'cancel']) {
  apiRouter.post(`/campaigns/:id/${action}`, async (req, res) => {
    res.json(await setCampaignStatus(req.params.id, action, req.user));
  });
}

// Step 1 of the wizard: check a pasted/uploaded CSV before anything is saved.
apiRouter.post('/recipients/preview', async (req, res) => {
  const { ready, ...rest } = await analyzeRecipients({ ...(req.body || {}), owner: req.user._id });
  res.json(rest);
});

// ?mine=1: only mailboxes this person can send from (the campaign wizard).
apiRouter.get('/senders', async (req, res) => {
  const owner = req.query.mine === '1' ? req.user._id : ownerScope(req);
  res.json(await listSenders({ owner, includeInactive: req.user.role === 'admin' && req.query.all === '1' }));
});
apiRouter.post('/senders', requireAdmin, async (req, res) => {
  res.status(201).json(await createSender(req.body || {}));
});
apiRouter.patch('/senders/:id', requireAdmin, async (req, res) => {
  res.json(await updateSender(req.params.id, req.body || {}));
});
// Disconnect a mailbox connected with "Connect another Gmail" (its owner or an admin).
apiRouter.delete('/senders/:id', async (req, res) => {
  res.json(await disconnectSender(req.params.id, req.user));
});

apiRouter.get('/suppressions', async (req, res) => {
  res.json(await listSuppressions({ ...req.query, owner: ownerScope(req) }));
});
apiRouter.post('/suppressions', async (req, res) => {
  // Always onto your own list; admins view others' lists but don't add to them.
  res.status(201).json(await addSuppression(req.body?.email, 'manual', { owner: req.user._id, addedBy: req.user.name || req.user.email }));
});
// ?owner=<id> lets an admin remove from someone else's list.
apiRouter.delete('/suppressions/:email', async (req, res) => {
  res.json(await removeSuppression(req.params.email, req.user, req.query.owner));
});

apiRouter.get('/accounts', requireAdmin, async (req, res) => {
  res.json(await accountInsights());
});
