// End-to-end through HTTP: in-memory MongoDB, fake sending, dev login.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.SEND_MODE = 'fake';
process.env.TICK_SECRET = 'test-tick';
process.env.ADMIN_EMAILS = 'admin@org.org';
process.env.ORG_NAME = 'Test Org';

let mongo, server, base;
let connectDb, disconnectDb, outbox, models;

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ connectDb, disconnectDb } = await import('../src/db.js'));
  ({ outbox } = await import('../src/providers/fake.js'));
  models = await import('../src/models/index.js');
  const { createApp } = await import('../src/app.js');
  await connectDb(mongo.getUri());
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.close();
  await disconnectDb?.();
  await mongo?.stop();
});

// A tiny cookie-keeping client, one per person.
function client() {
  let cookie = '';
  call.cookie = () => cookie;
  return call;
  async function call(method, path, body, headers = {}) {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie();
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
  }
}
const cookieOf = async (call) => call.cookie();

const tick = () => fetch(`${base}/api/tick`, { method: 'POST', headers: { 'x-tick-key': 'test-tick' } }).then((r) => r.json());
const csv = (emails) => 'Name,Email\n' + emails.map((e, i) => `Person ${i},${e}`).join('\n');

let admin, staff, adminSenderId;

test('sign-in, roles and own sender', async () => {
  admin = client();
  staff = client();
  assert.equal((await admin('GET', '/api/me')).status, 401);

  assert.equal((await admin('POST', '/auth/dev-login', { email: 'admin@org.org', name: 'Ada' })).body.role, 'admin');
  assert.equal((await staff('POST', '/auth/dev-login', { email: 'sam@org.org', name: 'Sam' })).body.role, 'staff');

  const me = await admin('GET', '/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.org, 'Test Org');

  // Admins see their own by default and everyone's with ?owner=all.
  assert.equal((await admin('GET', '/api/senders')).body.length, 1);
  const senders = await admin('GET', '/api/senders?owner=all');
  assert.equal(senders.body.length, 2);
  const mine = senders.body.find((s) => s.email === 'admin@org.org');
  assert.equal(mine.status, 'connected');
  assert.equal(mine.dailyCap, 450);
  adminSenderId = mine.id;

  // Staff can't change caps.
  assert.equal((await staff('PATCH', `/api/senders/${mine.id}`, { dailyCap: 10 })).status, 403);
});

test('tick needs the secret', async () => {
  const res = await fetch(`${base}/api/tick`, { method: 'POST' });
  assert.equal(res.status, 401);
});

test('recipient preview cleans the list', async () => {
  await admin('POST', '/api/suppressions', { email: 'blocked@x.com' });
  const res = await admin('POST', '/api/recipients/preview', {
    csv: csv(['a@x.com', 'A@x.com', 'not-an-email', 'blocked@x.com', 'b@x.com']),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.emailColumn, 'Email');
  assert.deepEqual(res.body.counts, { rows: 5, ready: 2, duplicates: 1, invalid: 1, suppressed: 1 });
  assert.equal(res.body.ready, undefined, 'full list is not echoed back');
});

test('campaign sends at its speed, honours do-not-email, and finishes', async () => {
  const emails = Array.from({ length: 7 }, (_, i) => `p${i}@x.com`);
  const created = await admin('POST', '/api/campaigns', {
    name: 'Newsletter',
    subject: 'Hello {{Name}}',
    body: 'Dear {{Name}},\n\nNews.',
    senderId: adminSenderId,
    ratePerMin: 5,
    csv: csv(emails),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.campaign.id;
  assert.equal(created.body.campaign.status, 'sending');
  assert.equal(created.body.campaign.total, 7);

  // Unknown merge fields are rejected.
  const bad = await admin('POST', '/api/campaigns', { name: 'x', subject: '{{Nope}}', body: 'b', senderId: adminSenderId, csv: csv(['z@x.com']) });
  assert.equal(bad.status, 400);

  outbox.length = 0;
  const first = await tick();
  assert.equal(first.sent, 5);
  assert.equal(outbox[0].subject, 'Hello Person 0');
  assert.match(outbox[0].raw, /List-Unsubscribe: <http:\/\/localhost:4000\/u\/[\w.-]+>/);

  // Someone still queued joins the do-not-email list: they are skipped right away.
  await admin('POST', '/api/suppressions', { email: 'p6@x.com' });
  const second = await tick();
  assert.equal(second.sent, 1);
  assert.equal(second.finished, 1);

  const c = (await admin('GET', `/api/campaigns/${id}`)).body;
  assert.equal(c.status, 'finished');
  assert.equal(c.sent, 6);
  assert.equal(c.skipped, 1);
  assert.equal(c.queued, 0);
  assert.equal(c.recipients.length, 7);

  // Staff can neither see nor change someone else's campaign.
  assert.equal((await staff('GET', `/api/campaigns/${id}`)).status, 404);
  assert.equal((await staff('GET', `/api/campaigns/${id}/export.csv`)).status, 404);
  assert.equal((await staff('POST', `/api/campaigns/${id}/cancel`)).status, 403);
});

test('unsubscribe link: GET confirms, POST unsubscribes once', async () => {
  const msg = await models.Message.findOne({ email: 'p0@x.com' });
  const token = /\/u\/([\w.-]+)>/.exec(outbox.find((o) => o.to === 'p0@x.com').raw)[1];
  const page = await fetch(`${base}/u/${token}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<form method="post">/);
  assert.equal(await models.Suppression.exists({ email: 'p0@x.com' }), null, 'GET alone does not unsubscribe');

  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${base}/u/${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });
    assert.equal(res.status, 200);
  }
  const s = await models.Suppression.findOne({ email: 'p0@x.com' });
  assert.equal(s.reason, 'unsubscribed');
  const c = await models.Campaign.findById(msg.campaign);
  assert.equal(c.counts.unsubscribed, 1);

  assert.equal((await fetch(`${base}/u/${token}x`)).status, 404);
  // Recipient-driven entries can't be removed by hand.
  assert.equal((await admin('DELETE', '/api/suppressions/p0@x.com')).status, 400);
  assert.equal((await admin('DELETE', '/api/suppressions/blocked@x.com')).status, 200);
});

test('pause, resume and cancel', async () => {
  const created = await admin('POST', '/api/campaigns', {
    name: 'Slow',
    subject: 'Hi',
    body: 'Hi',
    senderId: adminSenderId,
    ratePerMin: 2,
    csv: csv(['s1@x.com', 's2@x.com', 's3@x.com', 's4@x.com']),
  });
  const id = created.body.campaign.id;
  assert.equal((await admin('POST', `/api/campaigns/${id}/pause`)).body.status, 'paused');
  assert.equal((await tick()).sent, 0, 'paused campaigns are not sent');
  assert.equal((await admin('POST', `/api/campaigns/${id}/resume`)).body.status, 'sending');
  assert.equal((await tick()).sent, 2);
  const cancelled = (await admin('POST', `/api/campaigns/${id}/cancel`)).body;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelled, 2);
  assert.equal(cancelled.sent, 2);
});

test('daily cap pauses with reason "cap"; a provider limit does too', async () => {
  await admin('PATCH', `/api/senders/${adminSenderId}`, { dailyCap: 15 }); // 8 already sent today
  const created = await admin('POST', '/api/campaigns', {
    name: 'Capped',
    subject: 'Hi',
    body: 'Hi',
    senderId: adminSenderId,
    ratePerMin: 25,
    csv: csv(Array.from({ length: 10 }, (_, i) => `cap${i}@x.com`)),
  });
  const id = created.body.campaign.id;
  assert.equal((await tick()).sent, 7);
  await tick();
  let c = (await admin('GET', `/api/campaigns/${id}`)).body;
  assert.equal(c.status, 'paused');
  assert.equal(c.pauseReason, 'cap');
  assert.ok(c.finishEstimate, 'estimates a finish on a later day');

  // Gmail saying "limit reached" stops the sender for today even under our cap.
  await admin('PATCH', `/api/senders/${adminSenderId}`, { dailyCap: 2000 });
  await admin('POST', `/api/campaigns/${id}/cancel`);
  const limited = await staff('POST', '/api/campaigns', {
    name: 'Limited',
    subject: 'Hi',
    body: 'Hi',
    senderId: (await staff('GET', '/api/senders')).body.find((s) => s.email === 'sam@org.org').id,
    csv: csv(['ok1@x.com', 'fail-limit@x.com', 'ok2@x.com']),
  });
  const r = await tick();
  const mine = r.campaigns.find((x) => x.id === limited.body.campaign.id);
  assert.equal(mine.sent, 1);
  c = (await staff('GET', `/api/campaigns/${limited.body.campaign.id}`)).body;
  assert.equal(c.pauseReason, 'cap');
  assert.equal(c.queued, 2, 'the limited message goes back in the queue');
});

test('bad addresses fail; auth errors pause the campaign', async () => {
  const created = await admin('POST', '/api/campaigns', {
    name: 'Errors',
    subject: 'Hi',
    body: 'Hi',
    senderId: adminSenderId,
    csv: csv(['fail-bad@x.com', 'fine@x.com', 'fail-auth@x.com', 'later@x.com']),
  });
  const id = created.body.campaign.id;
  await tick();
  const c = (await admin('GET', `/api/campaigns/${id}`)).body;
  assert.equal(c.failed, 1);
  assert.equal(c.sent, 1);
  assert.equal(c.status, 'paused');
  assert.equal(c.pauseReason, 'auth');
  assert.equal(c.queued, 2);
});

test('personal style: plain text, no unsubscribe header, opt-out link still works', async () => {
  const bad = await admin('POST', '/api/campaigns', { name: 'x', subject: 'Hi', body: 'b', style: 'fancy', senderId: adminSenderId, csv: csv(['q@x.com']) });
  assert.equal(bad.status, 400);

  const created = await admin('POST', '/api/campaigns', {
    name: 'Personal',
    subject: 'Quick note, {{Name}}',
    body: 'Hi {{Name}},\n\nSee you Saturday.',
    style: 'personal',
    senderId: adminSenderId,
    csv: csv(['personal1@x.com']),
  });
  assert.equal(created.body.campaign.style, 'personal');
  outbox.length = 0;
  await tick();
  const mail = outbox.find((o) => o.to === 'personal1@x.com');
  assert.ok(mail, 'sent');
  assert.ok(!mail.raw.includes('List-Unsubscribe'));
  assert.ok(!mail.raw.includes('text/html') && !mail.raw.includes('multipart'));
  assert.match(mail.text, /^Hi Person 0,\n\nSee you Saturday\.\n\n--\nIf you'd rather not get these emails/);

  const token = /\/u\/([\w.-]+)/.exec(mail.text)[1];
  const res = await fetch(`${base}/u/${token}`, { method: 'POST' });
  assert.equal(res.status, 200);
  assert.ok(await models.Suppression.exists({ email: 'personal1@x.com' }));

  // "Send a test to me" honours the style too.
  outbox.length = 0;
  await admin('POST', '/api/campaigns/test', { senderId: adminSenderId, subject: 'T', body: 'B', style: 'personal' });
  assert.ok(!outbox[0].raw.includes('List-Unsubscribe'));
});

test('stats overview and do-not-email list', async () => {
  const s = (await admin('GET', '/api/stats/overview')).body;
  assert.ok(s.totals.sent >= 10);
  assert.equal(s.daily.length, 30);
  assert.equal(s.daily.at(-1).sent, s.totals.sent, 'everything was sent today');
  assert.ok(s.bySender.length >= 1);

  // p0 unsubscribed from the admin's campaign: on the admin's list, not the staff member's.
  assert.ok(!(await staff('GET', '/api/suppressions')).body.items.some((i) => i.email === 'p0@x.com'));
  const everyone = (await admin('GET', '/api/suppressions?owner=all')).body;
  assert.ok(everyone.items.some((i) => i.email === 'p0@x.com' && i.reason === 'unsubscribed' && i.ownerName === 'Ada'));
  assert.equal((await staff('POST', '/api/suppressions', { email: 'nope' })).status, 400);
});

test('every person sees only their own data; admins can see everyone', async () => {
  const mine = (await staff('GET', '/api/campaigns')).body;
  assert.ok(mine.length > 0 && mine.every((c) => c.name === 'Limited'), 'staff sees only their campaign');
  const adminOwn = (await admin('GET', '/api/campaigns')).body;
  assert.ok(!adminOwn.some((c) => c.name === 'Limited'), 'admin defaults to their own');
  const all = (await admin('GET', '/api/campaigns?owner=all')).body;
  assert.equal(all.length, adminOwn.length + mine.length);
  assert.ok(all.find((c) => c.name === 'Limited').createdBy === 'Sam');

  // Staff asking for everyone still gets only their own.
  assert.equal((await staff('GET', '/api/campaigns?owner=all')).body.length, mine.length);

  // Senders: staff see and use only their own mailbox.
  const staffSenders = (await staff('GET', '/api/senders')).body;
  assert.deepEqual(staffSenders.map((s) => s.email), ['sam@org.org']);
  const bad = await staff('POST', '/api/campaigns', { name: 'x', subject: 'Hi', body: 'b', senderId: adminSenderId, csv: csv(['z@x.com']) });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /your own mailbox/);
  assert.equal((await admin('GET', '/api/senders?mine=1')).body.length, 1);

  // Do-not-email lists are separate: the admin's p0 unsubscribe doesn't block Sam.
  const preview = await staff('POST', '/api/recipients/preview', { csv: csv(['p0@x.com']) });
  assert.equal(preview.body.counts.suppressed, 0);
  await staff('POST', '/api/suppressions', { email: 'shared@x.com' });
  await admin('POST', '/api/suppressions', { email: 'shared@x.com' }); // same address, different list: allowed
  // Staff can remove their own manual entry; admins can remove from anyone's.
  assert.equal((await staff('DELETE', '/api/suppressions/shared@x.com')).status, 200);
  const samId = (await admin('GET', '/api/accounts')).body.find((a) => a.email === 'sam@org.org').id;
  await staff('POST', '/api/suppressions', { email: 'again@x.com' });
  assert.equal((await admin('DELETE', `/api/suppressions/again@x.com?owner=${samId}`)).status, 200);

  // Dashboard numbers per person; admins can look at one account.
  const samStats = (await staff('GET', '/api/stats/overview')).body;
  const viaAdmin = (await admin('GET', `/api/stats/overview?owner=${samId}`)).body;
  assert.equal(viaAdmin.totals.sent, samStats.totals.sent);
  assert.ok((await admin('GET', '/api/stats/overview?owner=all')).body.totals.sent > samStats.totals.sent);

  // Account insights are admin-only.
  assert.equal((await staff('GET', '/api/accounts')).status, 403);
  const accounts = (await admin('GET', '/api/accounts')).body;
  const sam = accounts.find((a) => a.id === samId);
  assert.equal(sam.campaigns, mine.length);
  assert.equal(sam.sent30, samStats.totals.sent);
});

test('connect another Gmail: one login sends from several mailboxes', async () => {
  const { connectMailbox, credentialsFor } = await import('../src/services/senders.js');
  const { User, Sender } = models;

  // Not signed in: nothing to connect to.
  assert.equal((await client()('GET', '/auth/google/connect')).status, 302);
  // Signed in: off to Google's account picker, with consent so Google returns sending access.
  const go = await fetch(`${base}/auth/google/connect?email=info@org.org`, { redirect: 'manual', headers: { cookie: await cookieOf(staff) } });
  const url = new URL(go.headers.get('location'));
  assert.equal(url.hostname, 'accounts.google.com');
  assert.equal(url.searchParams.get('prompt'), 'consent select_account');
  assert.equal(url.searchParams.get('login_hint'), 'info@org.org');

  // What the Google callback does once Sam has signed in to info@ with Google.
  const sam = await User.findOne({ email: 'sam@org.org' });
  await assert.rejects(connectMailbox(sam, { email: 'info@org.org', name: 'Info' }), /did not grant/);
  await connectMailbox(sam, { email: 'Info@org.org', name: 'Info', refreshToken: 'tok-info' });

  const samSenders = (await staff('GET', '/api/senders?mine=1')).body;
  const info = samSenders.find((s) => s.email === 'info@org.org');
  assert.ok(info, 'connected mailbox is offered in the wizard');
  assert.equal(info.linked, true);
  assert.equal(info.status, 'connected');
  assert.equal(samSenders.find((s) => s.email === 'sam@org.org').linked, false);
  assert.deepEqual(await credentialsFor(await Sender.findById(info.id)), { refreshToken: 'tok-info' });
  // Nobody else can send from it.
  const theirs = await admin('POST', '/api/campaigns', { name: 'x', subject: 'Hi', body: 'b', senderId: info.id, csv: csv(['z@x.com']) });
  assert.equal(theirs.status, 400);

  // Sends go out from the connected address; Gmail refusing its access pauses only that mailbox.
  const created = await staff('POST', '/api/campaigns', { name: 'From info', subject: 'Hi', body: 'Hi', senderId: info.id, ratePerMin: 5, csv: csv(['ok1@x.com', 'fail-auth@x.com']) });
  assert.equal(created.status, 201);
  await tick();
  assert.ok(outbox.some((m) => m.to === 'ok1@x.com' && m.from === 'info@org.org'));
  const c = (await staff('GET', `/api/campaigns/${created.body.campaign.id}`)).body;
  assert.equal(c.pauseReason, 'auth');
  assert.equal((await Sender.findById(info.id)).tokenStatus, 'reauth');
  assert.equal((await User.findById(sam._id)).tokenStatus, 'none', "Sam's own sign-in is untouched");
  // Reconnecting restores access.
  await connectMailbox(sam, { email: 'info@org.org', refreshToken: 'tok-info-2' });
  assert.equal((await Sender.findById(info.id)).tokenStatus, 'ok');

  // Connecting your own address just refreshes your own sign-in.
  await connectMailbox(sam, { email: 'sam@org.org', refreshToken: 'tok-sam' });
  assert.equal((await User.findById(sam._id)).tokenStatus, 'ok');

  // Disconnect: only the owner (or an admin), and never the login's own mailbox.
  const own = samSenders.find((s) => s.email === 'sam@org.org');
  assert.equal((await staff('DELETE', `/api/senders/${own.id}`)).status, 400);
  assert.equal((await staff('DELETE', `/api/senders/${adminSenderId}`)).status, 404);
  assert.equal((await staff('DELETE', `/api/senders/${info.id}`)).status, 200);
  assert.ok(!(await staff('GET', '/api/senders?mine=1')).body.some((s) => s.email === 'info@org.org'));
  const gone = await Sender.findById(info.id).select('+refreshToken');
  assert.equal(gone.active, false);
  assert.equal(gone.refreshToken, undefined);
});

test('unknown API routes and logout', async () => {
  assert.equal((await admin('GET', '/api/nothing-here')).status, 404);
  await admin('POST', '/auth/logout');
  assert.equal((await admin('GET', '/api/me')).status, 401);
});
