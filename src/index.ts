import pino from 'pino';
import type { Server } from 'node:http';
import { AppDatabase } from './database';
import { loadEnv } from './env';
import { AuditService } from './services/audit';
import { LockdownService } from './services/lockdown';
import { ModerationService } from './services/moderation';
import { SlidingWindowCounter } from './security/window';
import { AuditAttributor } from './security/attribution';
import { AntiNukeService } from './security/antiNuke';
import { AntiRaidService } from './security/antiRaid';
import { MessageProtectionService } from './security/protection';
import type { BotServices } from './services/types';
import { GuardBot } from './bot/GuardBot';
import { DashboardAuth } from './dashboard/auth';
import { createDashboardApp } from './dashboard/server';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

async function main(): Promise<void> {
  const env = loadEnv();
  logger.level = env.logLevel;
  const db = new AppDatabase(env.databasePath);
  let bot: GuardBot | null = null;

  const audit = new AuditService(db, () => bot);
  const moderation = new ModerationService(db, audit);
  const lockdown = new LockdownService(db, audit);
  const window = new SlidingWindowCounter();
  const attributor = new AuditAttributor();
  const antiNuke = new AntiNukeService(db, window, attributor, audit, lockdown, moderation);
  const antiRaid = new AntiRaidService(db, window, audit, lockdown, moderation);
  const protection = new MessageProtectionService(db, window, audit, lockdown, moderation);

  const services: BotServices = { db, audit, moderation, lockdown, antiNuke, antiRaid, protection };
  const auth = new DashboardAuth(db, env);
  bot = new GuardBot(services, env);
  const restoredLockdowns = lockdown.restoreTimers();
  if (restoredLockdowns > 0) logger.info({ count: restoredLockdowns }, 'Restored active lockdown timers');
  const app = createDashboardApp({ db, auth, services, getClient: () => bot, env });

  const server = await new Promise<Server>((resolve, reject) => {
    const listening = app.listen(env.port, env.host, () => resolve(listening));
    listening.once('error', reject);
  });
  logger.info({ url: `http://${env.host}:${env.port}`, dashboardUrl: env.dashboardUrl }, 'Guard dashboard server listening');

  const cleanupTimer = setInterval(() => db.cleanupSessions(), 60 * 60_000);
  cleanupTimer.unref();

  try {
    await bot.login(env.discordToken);
  } catch (error) {
    logger.error({ error }, 'Discord login failed. Verify DISCORD_TOKEN and enable required privileged intents.');
    clearInterval(cleanupTimer);
    server.close();
    bot.destroy();
    db.close();
    process.exit(1);
  }

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down Guard');
    clearInterval(cleanupTimer);
    server.close(() => {
      try {
        lockdown.dispose();
        bot?.destroy();
        db.close();
      } finally {
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(0), 8_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  logger.error({ error: error instanceof Error ? error.message : error }, 'Guard failed to start');
  process.exit(1);
});
