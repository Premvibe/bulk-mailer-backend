# Bulk Mailer: backend

Express 5 + MongoDB (Mongoose). It sends through each person's own Gmail via the Gmail API. Amazon SES is planned for later.

It runs as one Render web service that also serves the built `Frontend/`. An outside cron service calls `POST /api/tick` once a minute, and each call sends that minute's emails. There is no background worker.

## Run locally

```bash
cp .env.example .env      # the defaults work without Google or Atlas
npm install
npm run dev               # http://localhost:4000 (needs a local MongoDB, or set MONGODB_URI)
```

With the default settings:

- **`SEND_MODE=fake`**: emails are built in full but kept in memory instead of sent. An address like `fail-limit@x.com` simulates that kind of error (`auth`, `limit`, `rate`, `bad` or `retry`).
- **`DEV_LOGIN=true`**: open `http://localhost:4000/auth/dev-login?email=you@yourorg.org` to sign in without Google. This is never available in production.
- **Ticks**: nothing calls the tick locally. Trigger one by hand:

  ```bash
  curl -X POST localhost:4000/api/tick -H "x-tick-key: dev-tick-secret"
  ```

Tests use an in-memory MongoDB and need nothing else:

```bash
npm test
```

## How it is organised

```
src/
  config.js          every env var and limit (nothing is hard-coded elsewhere)
  app.js, index.js   Express setup / server start
  routes/            auth (Google sign-in), api (JSON), unsubscribe (/u/:token)
  services/          the rules: campaigns, recipients, senders, suppression, stats, compose
  providers/         gmail.js, fake.js: same send() signature, labelled errors
  queue/tick.js      the per-minute sending loop
  models/            Mongoose schemas
  lib/               merge, MIME, crypto, errors, time (IST days)
```

Each request goes routes → services → providers.

Every provider throws errors labelled with one of these kinds, and the queue handles each kind as follows:

| Kind  | Meaning | What the queue does |
|-------|---------|---------------------|
| auth  | Google access was revoked or has expired | Pauses the campaign (`pauseReason: auth`) and asks the person to sign in again |
| limit | The mailbox hit its daily sending limit | Pauses (`cap`) and resumes automatically the next IST day |
| rate  | Sending too fast | Tries again on the next tick |
| bad   | The address will never work | Marks the message failed |
| retry | A temporary problem | Tries again, up to `MAX_ATTEMPTS` times, then marks it failed |

### Message states

- `queued` → `sending` → `sent` or `failed`
- `queued` → `skipped`: the address was added to the do-not-email list
- `queued` → `cancelled`: the campaign was cancelled

Messages in a paused campaign stay `queued`. A message stuck in `sending` for more than 5 minutes (for example after a restart) goes back to `queued`. Messages are deleted 60 days after they finish, using a MongoDB TTL index.

### Campaign states

`draft`, `scheduled`, `sending`, `paused` (with a reason: `manual`, `cap` or `auth`), `finished`, `cancelled`.

Daily caps are counted per sender per IST day. Campaigns that share a sender share its allowance.

## API

All routes need a session cookie, except tick, auth and unsubscribe.

| Method | Path | |
|---|---|---|
| GET | `/api/me` | the signed-in person, their role and the org name |
| GET | `/api/stats/overview` | 30-day totals and rates, a daily series, sends per sender, items needing attention |
| GET | `/api/campaigns?status=` | list of campaigns |
| POST | `/api/campaigns` | `{name, subject, body, senderId, ratePerMin, csv \| rows, fallbacks, startAt?, draft?}` |
| GET | `/api/campaigns/:id?filter=&page=` | one campaign with a page of its recipients |
| POST | `/api/campaigns/:id/pause\|resume\|cancel` | creator or admin only |
| POST | `/api/campaigns/test` | sends a test of the draft to yourself |
| POST | `/api/recipients/preview` | `{csv}` → the columns, email column, counts and a sample |
| GET / POST / PATCH | `/api/senders` | adding senders and changing caps is admin only |
| GET / POST / DELETE | `/api/suppressions` | the do-not-email list. Only hand-added entries can be deleted, and only by an admin |
| POST / GET | `/api/tick` | the `x-tick-key` header (or `?key=`) must match `TICK_SECRET` |
| GET / POST | `/u/:token` | unsubscribe. GET shows a confirmation button. POST unsubscribes; it is also Gmail's one-click target |
| GET | `/auth/google`, `/auth/google/callback` | Google sign-in; `/auth/google?reconnect=1` forces the consent screen |
| POST | `/auth/logout` | |
| GET | `/healthz` | |

## Deploy

1. **MongoDB Atlas**: create a free M0 cluster and a database user. Under Network Access, allow `0.0.0.0/0`, because Render's free plan has no fixed IP. Copy the connection string.
2. **Google Cloud**:
   1. Create a project and enable the **Gmail API**.
   2. On the OAuth consent screen (Google Auth Platform → Audience), choose who can sign in:
      - **Internal**: only your Workspace accounts. No Google review needed. Set `ALLOWED_DOMAIN` to your domain.
      - **External**: any Google account. Leave `ALLOWED_DOMAIN` empty. While the app is in *Testing*, only the test users you list (up to 100) can sign in, and their access expires every 7 days. After you click *Publish app*, anyone can sign in, but people see a "Google hasn't verified this app" warning, and Google limits it to 100 users until it passes verification of the `gmail.send` permission.
   3. Add these scopes: `openid`, `email`, `profile` and `gmail.send`.
   4. Under Credentials, create an OAuth client ID of type **Web application**, with the authorised redirect URI `https://<your-app>.onrender.com/auth/google/callback`.
3. **Render**:
   1. Choose New → Blueprint and select this repo. `render.yaml` builds the frontend and starts the backend.
   2. Fill in `APP_URL` (the `onrender.com` URL), `MONGODB_URI`, the two Google values, `ADMIN_EMAILS` and `ORG_NAME`, and `ALLOWED_DOMAIN` if you restrict sign-in to one domain.
      Everyone who signs in can see every campaign, recipient list and the do-not-email list. With `ALLOWED_DOMAIN` empty, that means anyone with a Google account who finds the address.
4. **cron-job.org** (free):
   1. Create a job that runs every minute: `POST https://<your-app>.onrender.com/api/tick`.
   2. Add the header `x-tick-key: <TICK_SECRET from Render>`.
   3. These calls also keep the free instance awake.
5. Sign in with an `ADMIN_EMAILS` account. Each person who signs in gets their own address as a sender, with a cap of 450 a day.
   - To make a shared mailbox (such as `team@`) a sender, sign in as that account once.
   - To promote someone without redeploying: `node scripts/set-role.js person@org.org admin`.

Backups: `scripts/backup.sh` (needs `mongodump`). Run it weekly.
# bulk-mailer-backend
