// Usage: npm run tick            (one tick, like cron-job.org does every minute)
//        npm run tick -- --loop  (one tick a minute until you press Ctrl+C)
// For local testing only: in production cron-job.org calls /api/tick.
import { config } from '../src/config.js';

const TICK_EVERY_MS = 60_000;
const url = `http://localhost:${config.port}/api/tick`;

async function tick() {
  const res = await fetch(url, { method: 'POST', headers: { 'x-tick-key': config.tickSecret } }).catch(() => null);
  if (!res) return console.log(`Can't reach ${url}. Is npm run dev running?`);
  const r = await res.json();
  if (!res.ok) return console.log(`Tick refused: ${r.error}`);
  const time = new Date().toLocaleTimeString('en-IN');
  if (r.skipped) return console.log(`${time}  previous tick still running`);
  console.log(`${time}  sent ${r.sent} · failed ${r.failed} · skipped ${r.skipped} · retry later ${r.requeued} · finished ${r.finished} campaign(s)`);
  for (const c of r.campaigns) if (c.stopped) console.log(`          campaign ${c.id}: ${c.stopped}`);
}

await tick();
if (process.argv.includes('--loop')) setInterval(tick, TICK_EVERY_MS);
