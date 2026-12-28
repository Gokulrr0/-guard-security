import express, { type Express } from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import type { Client } from 'discord.js';
import type { AppDatabase } from '../database';
import type { AppEnv } from '../env';
import type { BotServices } from '../services/types';
import type { DashboardAuth } from './auth';
import { createDashboardRouter } from './router';
import { redactErrorForLog, redactSecrets, secretValues } from './redact';

export interface DashboardAppOptions {
  db: AppDatabase;
  auth: DashboardAuth;
  services: BotServices;
  getClient: () => Client | null;
  env: AppEnv;
  staticDirectory?: string;
}

export function createDashboardApp(options: DashboardAppOptions): Express {
  const { env, auth } = options;
  const app = express();
  app.disable('x-powered-by');
  if (env.isProduction) app.set('trust proxy', 1);

  app.use(helmet({
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https://cdn.discordapp.com'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'", 'https://discord.com'],
      },
    },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }));

  app.use('/api', rateLimit({
    windowMs: 60_000,
    limit: 600,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down.' },
  }));

  // Defense in depth: redact bot secrets from every JSON body sent to the browser, even if a
  // future code path accidentally includes one in a payload, error, or audit detail.
  app.use((_req, res, next) => {
    res.json = ((body?: unknown) => {
      const serialized = body === undefined ? '' : redactSecrets(JSON.stringify(body), secretValues(env));
      return res.type('application/json').send(serialized);
    }) as typeof res.json;
    next();
  });

  app.use(express.json({ limit: '128kb', strict: true }));

  const oauthLimiter = rateLimit({
    windowMs: 10 * 60_000,
    limit: 40,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many sign-in attempts. Please try again later.' },
  });

  app.get('/api/auth/login', oauthLimiter, (req, res) => auth.handleLogin(req, res));
  app.get('/api/auth/callback', oauthLimiter, (req, res) => {
    void auth.handleCallback(req, res).catch(() => {
      res.redirect(`${env.dashboardUrl}/?login=oauth_failed`);
    });
  });
  app.get('/api/auth/me', (req, res) => auth.handleMe(req, res));
  app.post('/api/auth/logout', auth.requireAuth.bind(auth), auth.requireCsrf.bind(auth), (req, res) => auth.handleLogout(req, res));

  app.use('/api', createDashboardRouter(options));
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const staticDirectory = options.staticDirectory ?? path.resolve(process.cwd(), 'dist', 'public');
  const indexFile = path.join(staticDirectory, 'index.html');

  // Never serve or SPA-render dotfiles (.env, .git, etc.), including percent-encoded dots.
  app.use((req, res, next) => {
    const hasDotSegment = req.path.split('/').some((segment) => {
      const lower = segment.toLowerCase();
      return (lower.startsWith('.') && lower !== '.' && lower !== '..') || lower.includes('%2e');
    });
    if (hasDotSegment) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    next();
  });

  app.use(express.static(staticDirectory, {
    index: false,
    dotfiles: 'deny',
    maxAge: env.isProduction ? '1h' : 0,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }));

  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      res.status(404).json({ error: 'API endpoint not found.' });
      return;
    }
    if (fs.existsSync(indexFile)) {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexFile);
      return;
    }
    if (!env.isProduction) {
      res.redirect('http://localhost:5173' + req.originalUrl);
      return;
    }
    res.status(503).type('text/plain').send('Dashboard assets are not built. Run npm run build before starting the production server.');
  });

  // Terminal error handler registered last: never expose Express default HTML stack traces,
  // and never echo raw error messages (which could embed request data or secrets).
  app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusValue = error && typeof error === 'object'
      ? (error as { status?: unknown }).status ?? (error as { statusCode?: unknown }).statusCode
      : undefined;
    const status = typeof statusValue === 'number' ? statusValue : NaN;
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      const clientMessages: Record<number, string> = {
        400: 'Request body must be valid JSON.',
        403: 'Forbidden.',
        404: 'Not found.',
        413: 'Request body is too large.',
        414: 'Request URL is too long.',
        415: 'Unsupported request encoding.',
      };
      res.status(status).json({ error: clientMessages[status] ?? 'Request could not be processed.' });
      return;
    }
    console.error('Dashboard server error:', redactErrorForLog(error, secretValues(env)));
    if (req.originalUrl === '/api' || req.originalUrl.startsWith('/api/')) {
      res.status(500).json({ error: 'An unexpected server error occurred. Please try again.' });
      return;
    }
    res.status(500).type('text/plain').send('Internal server error');
  });

  return app;
}
