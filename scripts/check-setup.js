// Usage: npm run check
// Checks .env step by step and says exactly what to fix. Sends no email.
import mongoose from 'mongoose';
import { config } from '../src/config.js';
import { callbackUrl } from '../src/lib/google.js';

const ok = (msg) => console.log(`  ✔ ${msg}`);
const bad = (msg, fix) => {
  console.log(`  ✖ ${msg}${fix ? `\n      → ${fix}` : ''}`);
  failures++;
};
let failures = 0;

console.log('\n1. MongoDB Atlas');
const uri = process.env.MONGODB_URI || '';
if (!uri) {
  bad('MONGODB_URI is empty', 'Paste the Atlas connection string into Backend/.env');
} else if (/<password>|<db_password>/i.test(uri)) {
  bad('The connection string still contains the <password> placeholder', 'Replace it with the database user’s password');
} else {
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
    const db = mongoose.connection.db.databaseName;
    ok(`Connected (database "${db}")`);
    if (db === 'test') bad('Using the default "test" database', 'Add /bulkmailer before the "?" in the connection string');
    await mongoose.disconnect();
  } catch (e) {
    const m = e.message;
    if (/bad auth|authentication failed/i.test(m)) bad('Wrong username or password', 'Atlas → Database Access: check the user, or reset its password. Special characters like @ : / # must be URL-encoded (or use letters and digits only)');
    else if (/ENOTFOUND|querySrv/i.test(m)) bad('Cluster address not found', 'Copy the connection string again from Atlas → Connect → Drivers');
    else if (/timed out|Server selection/i.test(m)) bad('Timed out reaching the cluster', 'Atlas → Network Access: add 0.0.0.0/0 (Allow access from anywhere). It takes a minute to apply');
    else bad(`Could not connect: ${m}`);
  }
}

console.log('\n2. Google OAuth client');
const { clientId, clientSecret } = config.google;
if (!clientId) bad('GOOGLE_CLIENT_ID is empty', 'Google Cloud → Google Auth Platform → Clients → your Web client');
else if (!/^\d+-[\w]+\.apps\.googleusercontent\.com$/.test(clientId)) bad('GOOGLE_CLIENT_ID doesn’t look right', 'It ends in .apps.googleusercontent.com');
else ok('Client ID looks right');
if (!clientSecret) bad('GOOGLE_CLIENT_SECRET is empty', 'Shown when you create the client (or add a new secret on the client page)');
else if (!clientSecret.startsWith('GOCSPX-')) bad('GOOGLE_CLIENT_SECRET doesn’t look right', 'It starts with GOCSPX-');
else ok('Client secret looks right');
console.log(`  ℹ The client’s "Authorized redirect URIs" must include exactly:\n      ${callbackUrl()}`);

if (clientId && clientSecret) {
  // Asking Google for a token with a dummy code tells us if the ID/secret pair is valid
  // without signing anyone in: "invalid_client" means wrong pair, "invalid_grant" means fine.
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: 'check', client_id: clientId, client_secret: clientSecret, redirect_uri: callbackUrl(), grant_type: 'authorization_code' }),
  }).catch(() => null);
  const body = res ? await res.json().catch(() => ({})) : {};
  if (!res) bad('Could not reach Google to check the client');
  else if (body.error === 'invalid_client') bad('Google rejected the client ID/secret pair', 'Copy both again from the same client; a deleted or reset secret no longer works');
  else if (body.error === 'redirect_uri_mismatch') bad('Redirect URI not registered on the client', `Add ${callbackUrl()} under Authorized redirect URIs`);
  else ok('Google accepts the client ID and secret');
}

console.log('\n3. Organisation');
if (!config.allowedDomain) console.log('  ℹ ALLOWED_DOMAIN is empty: any Google account can sign in and see every campaign. The Google app must be set to External.');
else ok(`Only @${config.allowedDomain} accounts can sign in`);
if (!config.adminEmails.length) bad('ADMIN_EMAILS is empty', 'Add your own email so you are an admin');
else ok(`Admins: ${config.adminEmails.join(', ')}`);

console.log('\n4. Sending');
if (config.sendMode === 'fake') {
  console.log('  ℹ SEND_MODE=fake: nothing is really sent. Set SEND_MODE=gmail once Google sign-in works.');
} else ok('SEND_MODE=gmail: campaigns really send');

console.log(failures ? `\n${failures} thing${failures > 1 ? 's' : ''} to fix.\n` : '\nAll good.\n');
process.exit(failures ? 1 : 0);
