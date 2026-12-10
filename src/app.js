import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cookieSession from 'cookie-session';
import { config } from './config.js';
import { authRouter } from './routes/auth.js';
import { apiRouter } from './routes/api.js';
import { unsubscribeRouter } from './routes/unsubscribe.js';
import { errorHandler, notFoundApi } from './middleware/errors.js';

const SESSION_DAYS = 30;
// A 20,000-row CSV with a few columns is around 2 MB of JSON.
const JSON_LIMIT = '5mb';
const frontendDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../Frontend/dist');

export function createApp() {
  const app = express();
  // Render terminates HTTPS in front of us; needed for secure cookies and req.ip.
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          'default-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          'font-src': ["'self'", 'https://fonts.gstatic.com'],
          'img-src': ["'self'", 'data:', 'https://*.googleusercontent.com'],
          'form-action': ["'self'"],
        },
      },
    }),
  );
  app.use(express.json({ limit: JSON_LIMIT }));
  app.use(
    cookieSession({
      name: 'bm_session',
      keys: [config.sessionSecret],
      maxAge: SESSION_DAYS * 86_400_000,
      httpOnly: true,
      sameSite: 'lax', // lax, not strict: the Google sign-in redirect must carry the cookie back
      secure: config.isProd,
    }),
  );

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use('/auth', authRouter);
  app.use('/u', unsubscribeRouter);
  app.use('/api', apiRouter);
  app.use('/api', notFoundApi);

  // In production the built React app is served from here, so there is one URL and no CORS.
  if (existsSync(frontendDist)) {
    app.use(express.static(frontendDist, { index: false, maxAge: '1h' }));
    app.get('/{*path}', (req, res) => res.sendFile(path.join(frontendDist, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
