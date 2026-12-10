import { config } from './config.js';
import { connectDb, disconnectDb } from './db.js';
import { createApp } from './app.js';
import { runTick } from './queue/tick.js';
import './models/index.js';

await connectDb();
const server = createApp().listen(config.port, () => {
  console.log(`Bulk Mailer API on ${config.appUrl} (send mode: ${config.sendMode}${config.devLogin ? ', dev login on' : ''})`);
});

let ticker = null;
if (config.autoTick) {
  console.log(`Auto-tick on: sending every ${config.autoTickSeconds} s (local only)`);
  const tick = async () => {
    try {
      const r = await runTick();
      // Quiet when there is nothing to do, so the dev console stays readable.
      if (r.sent || r.failed || r.skipped || r.requeued || r.finished || r.started || r.resumed) {
        const time = new Date().toLocaleTimeString('en-IN');
        console.log(`[tick ${time}] sent ${r.sent} · failed ${r.failed} · skipped ${r.skipped} · retry later ${r.requeued} · finished ${r.finished}`);
        for (const c of r.campaigns) if (c.stopped) console.log(`  campaign ${c.id}: ${c.stopped}`);
      }
    } catch (err) {
      console.error('[tick] failed:', err.message);
    }
  };
  ticker = setInterval(tick, config.autoTickSeconds * 1000);
  tick();
}

// Render sends SIGTERM on deploy; finish in-flight requests, then close Mongo.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    clearInterval(ticker);
    server.close(async () => {
      await disconnectDb();
      process.exit(0);
    });
  });
}
