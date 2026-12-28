import crypto from 'node:crypto';
import { PermissionFlagsBits, type Message } from 'discord.js';
import type { AppDatabase } from '../database';
import type { AuditService } from '../services/audit';
import type { LockdownService } from '../services/lockdown';
import type { ModerationService } from '../services/moderation';
import { evaluateAutomod, evaluateSpam, extractInviteCodes, type FilterMatch } from './filters';
import type { SlidingWindowCounter } from './window';

export class MessageProtectionService {
  private readonly actionCooldown = new Map<string, number>();
  private readonly inFlightActions = new Set<string>();
  private readonly lockdownLogCooldown = new Map<string, number>();

  constructor(
    private readonly db: AppDatabase,
    private readonly window: SlidingWindowCounter,
    private readonly audit: AuditService,
    private readonly lockdown: LockdownService,
    private readonly moderation: ModerationService,
  ) {}

  async handleMessage(message: Message): Promise<void> {
    if (!message.inGuild() || message.author.bot || !message.guild) return;
    const fullConfig = this.db.getConfigEnvelope(message.guild.id).config;
    const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
    if (!member) return;

    if (this.lockdown.get(message.guild.id).enabled) {
      const isModerator = member.permissions.has(PermissionFlagsBits.ManageMessages) || member.permissions.has(PermissionFlagsBits.Administrator);
      const exemptChannel = message.channelId === fullConfig.logging.modLogChannelId || message.channelId === fullConfig.logging.securityLogChannelId;
      if (!isModerator && !exemptChannel) {
        if (message.deletable) await message.delete().catch(() => undefined);
        const lastLog = this.lockdownLogCooldown.get(message.guild.id) ?? 0;
        if (Date.now() - lastLog > 30_000) {
          this.lockdownLogCooldown.set(message.guild.id, Date.now());
          this.audit.record({
            guildId: message.guild.id,
            category: 'security',
            action: 'lockdown_message_blocked',
            severity: 'warning',
            actorId: message.author.id,
            actorTag: message.author.tag,
            reason: 'A non-staff message was blocked while lockdown is active',
          }, { forwardToDiscord: false });
        }
        return;
      }
    }

    const actorKey = `${message.guild.id}:${message.author.id}`;
    const actionCoolingDown = (this.actionCooldown.get(actorKey) ?? 0) > Date.now();
    const isModerator = member.permissions.has(PermissionFlagsBits.ManageMessages) || member.permissions.has(PermissionFlagsBits.Administrator);
    const hasIgnoredRole = [...member.roles.cache.keys()].some((roleId) => fullConfig.automod.ignoreRoleIds.includes(roleId));

    const shouldSkipSpam = fullConfig.antiSpam.ignoreModerators && isModerator;
    const shouldSkipAutomod = fullConfig.automod.ignoreModerators && isModerator;
    const spamIgnoredChannel = fullConfig.antiSpam.ignoreChannelIds.includes(message.channelId);
    const automodIgnoredChannel = fullConfig.automod.ignoreChannelIds.includes(message.channelId) || hasIgnoredRole;

    const automodMatches = shouldSkipAutomod || automodIgnoredChannel
      ? []
      : evaluateAutomod({
          content: message.content,
          userMentions: message.mentions.users.size,
          roleMentions: message.mentions.roles.size,
          everyoneMention: message.mentions.everyone,
        }, fullConfig.automod);

    await this.resolveAllowedInvites(message.content, automodMatches, fullConfig.automod.allowListedInviteGuildIds);

    let spamMatch: FilterMatch | null = null;
    if (fullConfig.antiSpam.enabled && !shouldSkipSpam && !spamIgnoredChannel) {
      const windowMs = fullConfig.antiSpam.windowSeconds * 1000;
      const messageCount = this.window.add(`${actorKey}:messages`, windowMs);
      let duplicateCount = 0;
      if (message.content.trim()) {
        const hash = crypto.createHash('sha256').update(message.content.trim().toLowerCase()).digest('hex').slice(0, 20);
        duplicateCount = this.window.add(`${actorKey}:dup:${hash}`, windowMs);
      }
      spamMatch = evaluateSpam({ messageCount, duplicateCount, config: fullConfig.antiSpam });
    }

    if (!automodMatches.length && !spamMatch) return;
    if (actionCoolingDown) {
      if ((automodMatches.length || spamMatch) && message.deletable) await message.delete().catch(() => undefined);
      return;
    }

    if (this.inFlightActions.has(actorKey)) {
      if (message.deletable) await message.delete().catch(() => undefined);
      return;
    }
    this.inFlightActions.add(actorKey);

    const systemActor = { id: message.client.user?.id ?? '0', tag: message.client.user?.tag ?? 'Guard' };
    const reasons = [...automodMatches.map((match) => match.reason), ...(spamMatch ? [spamMatch.reason] : [])];
    const reason = reasons.join('; ').slice(0, 900);

    if (message.deletable) await message.delete().catch(() => undefined);

    let action: 'delete' | 'warn' | 'timeout' | 'quarantine' = 'delete';
    if (spamMatch && !automodMatches.length) action = fullConfig.antiSpam.action;
    else if (automodMatches.length) action = fullConfig.automod.action;

    try {
      if (action === 'warn') {
        await this.moderation.warn(message.guild, message.author.id, reason, systemActor, 'automod');
      } else if (action === 'timeout') {
        await this.moderation.timeout(member, spamMatch && !automodMatches.length ? fullConfig.antiSpam.timeoutMinutes : fullConfig.automod.timeoutMinutes, reason, systemActor, 'automod');
      } else if (action === 'quarantine') {
        await this.moderation.quarantine(message.guild, message.author.id, reason, systemActor, undefined, 'automod');
      } else {
        this.audit.record({
          guildId: message.guild.id,
          category: 'automod',
          action: 'message_filtered',
          severity: 'info',
          actorId: message.author.id,
          actorTag: message.author.tag,
          targetId: message.author.id,
          targetTag: message.author.tag,
          reason,
          details: {
            channelId: message.channelId,
            rules: [...automodMatches.map((match) => match.rule), ...(spamMatch ? [spamMatch.rule] : [])],
            ...(fullConfig.logging.logMessageContent ? { contentPreview: message.content.slice(0, 300) } : { contentLength: message.content.length }),
          },
        });
      }

      if (fullConfig.automod.sendPublicNotice && message.channel.isSendable()) {
        const notice = await message.channel.send({
          content: `<@${message.author.id}> your message was removed by AutoMod: ${reason.slice(0, 200)}`,
          allowedMentions: { users: [message.author.id] },
        }).catch(() => null);
        if (notice) {
          const timer = setTimeout(() => void notice.delete().catch(() => undefined), 5_000);
          timer.unref();
        }
      }
      // Only successful action earns the 90s punishment cooldown.
      this.actionCooldown.set(actorKey, Date.now() + 90_000);
    } catch (error) {
      // Short retry window on failure: keep filtering messages, retry punishment after 15s, don't hammer Discord.
      this.actionCooldown.set(actorKey, Date.now() + 15_000);
      this.audit.record({
        guildId: message.guild.id,
        category: 'automod',
        action: 'automod_punishment_failed',
        severity: 'warning',
        actorId: message.author.id,
        actorTag: message.author.tag,
        reason: error instanceof Error ? error.message : 'Unknown error',
        details: { attemptedAction: action },
      });
    } finally {
      this.inFlightActions.delete(actorKey);
    }
  }

  private async resolveAllowedInvites(content: string, matches: FilterMatch[], allowedGuildIds: string[]): Promise<void> {
    const inviteIndex = matches.findIndex((match) => match.rule === 'invite');
    if (inviteIndex < 0 || !allowedGuildIds.length) return;
    // extractInviteCodes already deduplicates codes (up to 10 unique codes).
    const codes = extractInviteCodes(content);
    if (!codes.length) return;
    const results = await Promise.all(codes.slice(0, 5).map(async (code) => {
      try {
        const response = await fetch(`https://discord.com/api/v10/invites/${encodeURIComponent(code)}?with_counts=false`, { signal: AbortSignal.timeout(3_500) });
        if (!response.ok) return false;
        const invite = await response.json() as { guild?: { id?: string } };
        return Boolean(invite?.guild?.id && allowedGuildIds.includes(invite.guild.id));
      } catch {
        return false;
      }
    }));
    // Only clear the invite match when EVERY unique code was resolved and allowlisted; >5 unique codes fail closed.
    if (codes.length <= 5 && results.every(Boolean)) matches.splice(inviteIndex, 1);
  }
}
