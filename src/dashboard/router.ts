import { Router, type Request } from 'express';
import { ChannelType, type Client, type Guild } from 'discord.js';
import rateLimit from 'express-rate-limit';
import { z, ZodError } from 'zod';
import { ConfigConflictError, type AppDatabase, type SessionRecord } from '../database';
import { lockdownSchema } from '../config/schema';
import type { AppEnv } from '../env';
import type { BotServices } from '../services/types';
import { UserFacingError } from '../services/moderation';
import type { OverviewResponse } from '../shared/types';
import { OAuthInvalidGrantError, type DashboardAuth } from './auth';
import { redactErrorForLog, redactSecrets, secretValues } from './redact';

interface RouterDependencies {
  db: AppDatabase;
  auth: DashboardAuth;
  services: BotServices;
  getClient: () => Client | null;
  env: AppEnv;
}

export function createDashboardRouter(deps: RouterDependencies): Router {
  const router = Router();
  const { db, auth, services, env } = deps;
  const lastTestAlert = new Map<string, number>();
  const sseSessionCounts = new Map<string, number>();
  const sseGuildCounts = new Map<string, number>();

  const mutationLimiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many configuration requests. Please wait a minute.' },
  });

  router.get('/health', (_req, res) => {
    const client = deps.getClient();
    res.json({ ok: true, botReady: Boolean(client?.isReady()), uptimeSeconds: Math.floor(process.uptime()), version: '1.0.0' });
  });

  router.use(auth.requireAuth.bind(auth));
  router.use((req, res, next) => {
    res.locals.discordClient = deps.getClient();
    next();
  });

  router.get('/guilds', async (req, res, next) => {
    try {
      const session = res.locals.session as SessionRecord;
      const guilds = await auth.listManagedGuilds(session, deps.getClient());
      res.json({ guilds, inviteUrl: env.inviteUrl });
    } catch (error) {
      next(error);
    }
  });

  router.get('/guilds/:guildId/overview', auth.requireGuildAccess.bind(auth), async (_req, res, next) => {
    try {
      const guild = res.locals.guild as Guild;
      const envelope = db.getConfigEnvelope(guild.id);
      const me = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
      const permissions = me?.permissions;
      const checks = buildSecurityChecks(envelope.config, Boolean(permissions?.has('ViewAuditLog')), Boolean(envelope.config.antiNuke.quarantineRoleId || envelope.config.antiRaid.quarantineRoleId));
      const missingRecommendedPermissions: string[] = [];
      if (!permissions?.has('ManageRoles')) missingRecommendedPermissions.push('Manage Roles');
      if (!permissions?.has('BanMembers')) missingRecommendedPermissions.push('Ban Members');
      if (!permissions?.has('KickMembers')) missingRecommendedPermissions.push('Kick Members');
      if (!permissions?.has('ModerateMembers')) missingRecommendedPermissions.push('Moderate Members');
      if (!permissions?.has('ManageMessages')) missingRecommendedPermissions.push('Manage Messages');
      if (!permissions?.has('ViewAuditLog')) missingRecommendedPermissions.push('View Audit Log');

      const response: OverviewResponse = {
        guild: {
          id: guild.id,
          name: guild.name,
          iconUrl: guild.iconURL({ size: 128 }),
          memberCount: guild.memberCount,
          channelCount: guild.channels.cache.size,
          roleCount: guild.roles.cache.size,
        },
        config: envelope,
        securityScore: checks.filter((check) => check.passed).reduce((sum, check) => sum + check.weight, 0),
        securityChecks: checks.map(({ label, passed, detail }) => ({ label, passed, detail })),
        lockdown: services.lockdown.get(guild.id),
        stats: db.getDashboardStats(guild.id),
        activity: db.getActivity(guild.id, 7),
        recentLogs: db.listLogs({ guildId: guild.id, limit: 10 }).items,
        botHealth: {
          online: Boolean(deps.getClient()?.isReady()),
          latencyMs: Math.round(deps.getClient()?.ws.ping ?? 0),
          highestRoleName: me?.roles.highest.name ?? 'Unknown',
          canManageRoles: Boolean(permissions?.has('ManageRoles')),
          canBanMembers: Boolean(permissions?.has('BanMembers')),
          canKickMembers: Boolean(permissions?.has('KickMembers')),
          canModerateMembers: Boolean(permissions?.has('ModerateMembers')),
          canViewAuditLog: Boolean(permissions?.has('ViewAuditLog')),
          missingRecommendedPermissions,
        },
      };
      res.json(response);
    } catch (error) {
      next(error);
    }
  });

  router.get('/guilds/:guildId/metadata', auth.requireGuildAccess.bind(auth), async (_req, res, next) => {
    try {
      const guild = res.locals.guild as Guild;
      await guild.roles.fetch().catch(() => null);
      await guild.channels.fetch().catch(() => null);
      const channels = [...guild.channels.cache.values()]
        .filter((channel) => channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)
        .sort((a, b) => a.rawPosition - b.rawPosition)
        .map((channel) => ({ id: channel.id, name: channel.name, type: String(channel.type) }));
      const roles = [...guild.roles.cache.values()]
        .filter((role) => role.id !== guild.id)
        .sort((a, b) => b.position - a.position)
        .map((role) => ({ id: role.id, name: role.name, color: role.hexColor, position: role.position, managed: role.managed }));
      res.json({ channels, roles });
    } catch (error) {
      next(error);
    }
  });

  router.get('/guilds/:guildId/config', auth.requireGuildAccess.bind(auth), (req, res) => {
    res.json(db.getConfigEnvelope(req.params.guildId));
  });

  router.put('/guilds/:guildId/config', auth.requireGuildAccess.bind(auth), mutationLimiter, auth.requireCsrf.bind(auth), (req, res, next) => {
    try {
      // Accept full envelopes or partial sections; saveConfig merges onto current settings and validates
      // with guildConfigSchema so omitted fields keep their saved values rather than resetting to defaults.
      const body = z.object({ config: z.record(z.unknown()), version: z.number().int().min(0) }).parse(req.body);
      const before = db.getConfigEnvelope(req.params.guildId);
      const saved = db.saveConfig(req.params.guildId, body.config, body.version);
      const session = res.locals.session as SessionRecord;
      const changedSections = Object.keys(saved.config).filter((section) => JSON.stringify(before.config[section as keyof typeof before.config]) !== JSON.stringify(saved.config[section as keyof typeof saved.config]));
      services.audit.record({
        guildId: req.params.guildId,
        category: 'dashboard',
        action: 'configuration_updated',
        severity: 'info',
        actorId: session.user.id,
        actorTag: session.user.globalName || session.user.username,
        reason: changedSections.length ? `Updated sections: ${changedSections.join(', ')}` : 'Saved unchanged configuration',
        details: { previousVersion: before.version, version: saved.version, changedSections },
      });
      res.json(saved);
    } catch (error) {
      if (error instanceof ConfigConflictError) {
        res.status(409).json({ error: error.message, currentVersion: error.currentVersion });
        return;
      }
      next(error);
    }
  });

  router.get('/guilds/:guildId/logs', auth.requireGuildAccess.bind(auth), (req, res) => {
    res.json(db.listLogs({
      guildId: req.params.guildId,
      limit: intQuery(req.query.limit, 50, 1, 100),
      offset: intQuery(req.query.offset, 0, 0, 10_000_000),
      category: stringQuery(req.query.category),
      severity: stringQuery(req.query.severity),
      search: stringQuery(req.query.search),
    }));
  });

  router.get('/guilds/:guildId/cases', auth.requireGuildAccess.bind(auth), (req, res) => {
    res.json(db.listCases({
      guildId: req.params.guildId,
      limit: intQuery(req.query.limit, 25, 1, 100),
      offset: intQuery(req.query.offset, 0, 0, 10_000_000),
      action: stringQuery(req.query.action),
      search: stringQuery(req.query.search),
    }));
  });

  router.post('/guilds/:guildId/cases/:caseId/revoke', auth.requireGuildAccess.bind(auth), mutationLimiter, auth.requireCsrf.bind(auth), (req, res, next) => {
    try {
      const caseId = Number(req.params.caseId);
      if (!Number.isInteger(caseId) || caseId < 1) throw new UserFacingError('Invalid case ID.');
      const session = res.locals.session as SessionRecord;
      const revoked = services.moderation.revokeWarning(req.params.guildId, caseId, {
        id: session.user.id,
        tag: session.user.globalName || session.user.username,
      });
      res.json({ ok: true, case: revoked });
    } catch (error) {
      next(error);
    }
  });

  router.get('/guilds/:guildId/quarantines', auth.requireGuildAccess.bind(auth), (req, res) => {
    res.json({ items: db.listActiveQuarantines(req.params.guildId) });
  });

  router.post('/guilds/:guildId/quarantines/:userId/release', auth.requireGuildAccess.bind(auth), mutationLimiter, auth.requireCsrf.bind(auth), async (req, res, next) => {
    try {
      const userId = req.params.userId;
      if (!/^\d{17,20}$/.test(userId)) throw new UserFacingError('Invalid Discord user ID.');
      const session = res.locals.session as SessionRecord;
      const record = await services.moderation.releaseQuarantine(res.locals.guild as Guild, userId, {
        id: session.user.id,
        tag: session.user.globalName || session.user.username,
      });
      res.json({ ok: true, quarantine: record });
    } catch (error) {
      next(error);
    }
  });

  router.post('/guilds/:guildId/lockdown', auth.requireGuildAccess.bind(auth), mutationLimiter, auth.requireCsrf.bind(auth), (req, res, next) => {
    try {
      const input = lockdownSchema.parse(req.body);
      const session = res.locals.session as SessionRecord;
      const state = services.lockdown.set(
        req.params.guildId,
        input.enabled,
        input.reason || (input.enabled ? 'Enabled by server administrator' : 'Lifted by server administrator'),
        input.minutes ?? 15,
        session.user.id,
        session.user.globalName || session.user.username,
      );
      res.json({ ok: true, lockdown: state });
    } catch (error) {
      next(error);
    }
  });

  router.post('/guilds/:guildId/test-alert', auth.requireGuildAccess.bind(auth), mutationLimiter, auth.requireCsrf.bind(auth), async (req, res, next) => {
    try {
      const guildId = req.params.guildId;
      const previous = lastTestAlert.get(guildId) ?? 0;
      if (Date.now() - previous < 10_000) {
        res.status(429).json({ error: 'Please wait a few seconds between test alerts.' });
        return;
      }
      const config = db.getConfigEnvelope(guildId).config;
      const channelId = config.logging.securityLogChannelId || config.logging.modLogChannelId || config.antiNuke.alertChannelId;
      if (!channelId) {
        res.status(400).json({ error: 'Configure a security log channel in AutoMod → Logging before sending a test alert.' });
        return;
      }
      lastTestAlert.set(guildId, Date.now());
      const sent = await services.audit.sendSecurityAlert(guildId, {
        channelId,
        title: 'Guard Test Alert',
        description: 'Your security alert channel is connected correctly. Automated anti-nuke and anti-raid alerts can appear here.',
        color: 0x14b8a6,
        fields: [{ name: 'Triggered by', value: (res.locals.session as SessionRecord).user.username, inline: true }],
      });
      if (!sent) {
        res.status(400).json({ error: 'I could not send to that channel. Verify the channel still exists and I have View Channel, Send Messages, and Embed Links there.' });
        return;
      }
      const session = res.locals.session as SessionRecord;
      services.audit.record({
        guildId,
        category: 'dashboard',
        action: 'test_alert_sent',
        severity: 'success',
        actorId: session.user.id,
        actorTag: session.user.globalName || session.user.username,
        details: { channelId },
      }, { forwardToDiscord: false });
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.get('/guilds/:guildId/events', auth.requireGuildAccess.bind(auth), (req, res) => {
    const guildId = req.params.guildId;
    const session = res.locals.session as SessionRecord;
    const sessionKey = `${session.id}:${guildId}`;
    const sessionStreams = sseSessionCounts.get(sessionKey) ?? 0;
    const guildStreams = sseGuildCounts.get(guildId) ?? 0;
    if (sessionStreams >= 8 || guildStreams >= 150) {
      res.status(429).json({ error: 'Too many live log streams are open. Close another dashboard tab and try again.' });
      return;
    }

    sseSessionCounts.set(sessionKey, sessionStreams + 1);
    sseGuildCounts.set(guildId, guildStreams + 1);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    let closed = false;
    const listener = (entry: { guildId: string }) => {
      if (closed || res.writableEnded || entry.guildId !== guildId) return;
      res.write(`event: log\ndata: ${redactSecrets(JSON.stringify(entry), secretValues(env))}\n\n`);
    };
    services.audit.events.on('log', listener);
    const heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 25_000);
    heartbeat.unref();
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      services.audit.events.off('log', listener);
      const remainingSession = (sseSessionCounts.get(sessionKey) ?? 1) - 1;
      if (remainingSession <= 0) sseSessionCounts.delete(sessionKey);
      else sseSessionCounts.set(sessionKey, remainingSession);
      const remainingGuild = (sseGuildCounts.get(guildId) ?? 1) - 1;
      if (remainingGuild <= 0) sseGuildCounts.delete(guildId);
      else sseGuildCounts.set(guildId, remainingGuild);
      res.end();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  router.use((error: unknown, _req: Request, res: import('express').Response, _next: import('express').NextFunction) => {
    if (error instanceof OAuthInvalidGrantError) {
      res.status(401).json({ error: error.message, code: 'unauthenticated' });
      return;
    }
    if (error instanceof ZodError) {
      res.status(400).json({
        error: 'Request validation failed. Review the highlighted values and ranges.',
        details: error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      });
      return;
    }
    if (error instanceof UserFacingError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    console.error('Dashboard API error:', redactErrorForLog(error, secretValues(env)));
    res.status(500).json({ error: 'An unexpected dashboard error occurred. Please try again.' });
  });

  return router;
}

function stringQuery(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.slice(0, 100) : undefined;
}

function intQuery(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.floor(parsed))) : fallback;
}

function buildSecurityChecks(config: import('../config/schema').GuildConfig, canViewAuditLog: boolean, hasQuarantineRole: boolean) {
  return [
    { label: 'Anti-Nuke protection enabled', passed: config.antiNuke.enabled, detail: config.antiNuke.enabled ? `Watching destructive events over ${config.antiNuke.windowSeconds}s windows.` : 'Enable Anti-Nuke to monitor destructive bursts.', weight: 25 },
    { label: 'Audit attribution available', passed: canViewAuditLog, detail: canViewAuditLog ? 'I can read audit logs to identify who performed protected actions.' : 'Grant View Audit Log so Anti-Nuke can attribute actions safely.', weight: 15 },
    { label: 'Anti-Raid protection enabled', passed: config.antiRaid.enabled, detail: config.antiRaid.enabled ? `Triggers at ${config.antiRaid.joinThreshold} joins per ${config.antiRaid.joinWindowSeconds}s.` : 'Enable Anti-Raid to detect coordinated join surges.', weight: 12 },
    { label: 'Anti-Spam protection enabled', passed: config.antiSpam.enabled, detail: config.antiSpam.enabled ? `Limit: ${config.antiSpam.messagesPerWindow} messages / ${config.antiSpam.windowSeconds}s.` : 'Enable Anti-Spam to stop message floods.', weight: 10 },
    { label: 'Content AutoMod enabled', passed: config.automod.enabled, detail: config.automod.enabled ? 'Content and mention filters are active.' : 'Enable AutoMod to filter unwanted content.', weight: 8 },
    { label: 'Audit channel configured', passed: Boolean(config.logging.enabled && (config.logging.securityLogChannelId || config.logging.modLogChannelId)), detail: 'Persistent dashboard logs work regardless, but Discord alerts need a log channel.', weight: 10 },
    { label: 'Dedicated quarantine role set', passed: hasQuarantineRole, detail: hasQuarantineRole ? 'A dedicated role is available for isolated members.' : 'Role removal works without it, but a low-permission quarantine role makes recovery clearer.', weight: 8 },
    { label: 'Conservative anti-nuke thresholds', passed: config.antiNuke.bansThreshold <= 5 && config.antiNuke.channelDeletesThreshold <= 5, detail: 'Bans threshold ≤ 5 and channel-delete threshold ≤ 5 catch bursts early.', weight: 7 },
  ];
}
