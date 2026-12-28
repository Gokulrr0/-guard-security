import { AuditLogEvent, type AuditLogChange, type Guild, type GuildAuditLogsEntry, type GuildChannel, type GuildMember } from 'discord.js';
import { grantsDangerousPermissions, hasDangerousOverwriteChange } from './permissions';
import type { AntiNukeMetric, GuildConfig } from '../config/schema';
import type { SlidingWindowCounter } from './window';
import type { AuditAttributor, AttributionResult } from './attribution';
import type { AuditService } from '../services/audit';
import type { LockdownService } from '../services/lockdown';
import type { ModerationService } from '../services/moderation';
import type { AppDatabase } from '../database';

const SINGLE_EVENT_TYPE: Partial<Record<AntiNukeMetric, AuditLogEvent>> = {
  bans: AuditLogEvent.MemberBanAdd,
  kicks: AuditLogEvent.MemberKick,
  channelDeletes: AuditLogEvent.ChannelDelete,
  roleDeletes: AuditLogEvent.RoleDelete,
  channelCreates: AuditLogEvent.ChannelCreate,
  roleCreates: AuditLogEvent.RoleCreate,
};

const OVERWRITE_AUDIT_TYPES: readonly AuditLogEvent[] = [
  AuditLogEvent.ChannelOverwriteCreate,
  AuditLogEvent.ChannelOverwriteUpdate,
  AuditLogEvent.ChannelOverwriteDelete,
  AuditLogEvent.ChannelUpdate,
];

const METRIC_LABEL: Record<AntiNukeMetric, string> = {
  bans: 'member bans',
  kicks: 'member kicks',
  channelDeletes: 'channel deletions',
  roleDeletes: 'role deletions',
  channelCreates: 'channel creations',
  roleCreates: 'role creations',
  permissionChanges: 'dangerous permission changes',
  webhookChanges: 'webhook changes',
};

const SUCCESS_COOLDOWN_MS = 5 * 60_000;
const FAILURE_RETRY_COOLDOWN_MS = 30_000;

export class AntiNukeService {
  private readonly punishmentCooldown = new Map<string, number>();
  private readonly inFlightResponses = new Set<string>();
  private readonly unattributedCooldown = new Map<string, number>();
  private readonly recentBanTargets = new Map<string, number>();

  constructor(
    private readonly db: AppDatabase,
    private readonly window: SlidingWindowCounter,
    private readonly attributor: AuditAttributor,
    private readonly audit: AuditService,
    private readonly lockdown: LockdownService,
    private readonly moderation: ModerationService,
  ) {}

  /** Records a ban event so GuildMemberRemove from that ban is never miscounted as a kick. */
  noteBan(guildId: string, userId: string): void {
    const now = Date.now();
    this.recentBanTargets.set(`${guildId}:${userId}`, now + 20_000);
    if (this.recentBanTargets.size > 500) {
      for (const [key, expires] of this.recentBanTargets) if (expires < now) this.recentBanTargets.delete(key);
    }
  }

  async handleMetric(
    guild: Guild,
    metric: AntiNukeMetric,
    targetId?: string,
    targetTag?: string,
    options: { reportUnattributed?: boolean } = {},
  ): Promise<void> {
    const { config } = this.db.getConfigEnvelope(guild.id);
    if (!config.antiNuke.enabled) return;

    if (metric === 'kicks' && targetId && (this.recentBanTargets.get(`${guild.id}:${targetId}`) ?? 0) > Date.now()) {
      return; // This departure is a ban already tracked by the bans metric.
    }

    const eventType = SINGLE_EVENT_TYPE[metric] ?? AuditLogEvent.RoleUpdate;
    let attribution = await this.attributor.find(guild, eventType, { targetId });
    if (!attribution) {
      await new Promise((resolve) => setTimeout(resolve, 750));
      attribution = await this.attributor.find(guild, eventType, { targetId });
    }
    if (!attribution?.executorId) {
      if (options.reportUnattributed !== false) await this.noteUnattributed(guild.id, metric, targetId);
      return;
    }
    await this.processAttributed(guild, metric, attribution, targetId, targetTag);
  }

  async processAttributed(guild: Guild, metric: AntiNukeMetric, attribution: AttributionResult, targetId?: string, targetTag?: string): Promise<void> {
    const antiNuke = this.db.getConfigEnvelope(guild.id).config.antiNuke;
    if (!antiNuke.enabled || !attribution.executorId) return;
    const actorId = attribution.executorId;
    // Bot owner status is intentionally NOT an exemption. Only the Discord guild owner
    // (who cannot be actioned by the bot) and explicit per-guild trusted IDs are exempt.
    if (actorId === guild.client.user?.id || actorId === guild.ownerId || antiNuke.trustedUserIds.includes(actorId)) return;

    const key = `${guild.id}:${actorId}:${metric}`;
    const count = this.window.add(key, antiNuke.windowSeconds * 1000);
    const threshold = this.getThreshold(antiNuke, metric);
    const actorTag = attribution.executorTag ?? (await guild.client.users.fetch(actorId).catch(() => null))?.tag ?? actorId;

    this.audit.record({
      guildId: guild.id,
      category: 'security',
      action: 'protected_action_observed',
      severity: count >= threshold ? 'warning' : 'info',
      actorId,
      actorTag,
      targetId: targetId ?? null,
      targetTag: targetTag ?? null,
      reason: attribution.reason,
      details: { metric, count, threshold, windowSeconds: antiNuke.windowSeconds, auditId: attribution.auditId },
    }, { forwardToDiscord: count >= threshold });

    if (count < threshold) return;
    const cooldownKey = `${guild.id}:${actorId}`;
    if ((this.punishmentCooldown.get(cooldownKey) ?? 0) > Date.now()) return;
    // Serialize concurrent responses for the same actor so two bursts don't double-punish.
    if (this.inFlightResponses.has(cooldownKey)) return;
    this.inFlightResponses.add(cooldownKey);

    try {
      const succeeded = await this.triggerResponse(guild.id, guild, actorId, actorTag, metric, count, threshold, targetTag);
      // Only successful punishment earns the long cooldown. Failures retry after a short delay
      // and alert admins immediately, so an unstoppable actor is never given a 5-minute free pass.
      this.punishmentCooldown.set(cooldownKey, Date.now() + (succeeded ? SUCCESS_COOLDOWN_MS : FAILURE_RETRY_COOLDOWN_MS));
    } finally {
      this.inFlightResponses.delete(cooldownKey);
    }
  }

  /** Deduplicate and attribute webhook create/update/delete audit entries. */
  async handleWebhookAuditEntry(guild: Guild, auditEntry: GuildAuditLogsEntry): Promise<void> {
    const rawTargetId = auditEntry.targetId ?? (auditEntry as unknown as { targetId?: string | null }).targetId;
    const attribution = this.attributor.consume({
      id: auditEntry.id,
      createdTimestamp: auditEntry.createdTimestamp,
      executorId: auditEntry.executorId ?? auditEntry.executor?.id ?? null,
      executor: auditEntry.executor ? { id: auditEntry.executor.id, tag: auditEntry.executor.tag } : null,
      reason: auditEntry.reason,
    }, 20_000);
    if (!attribution) return;
    await this.processAttributed(guild, 'webhookChanges', attribution, rawTargetId ?? undefined);
  }

  async handleRolePermissionUpdate(guild: Guild, roleId: string, roleName: string): Promise<void> {
    const antiNuke = this.db.getConfigEnvelope(guild.id).config.antiNuke;
    if (!antiNuke.enabled) return;
    const predicate = (entry: GuildAuditLogsEntry) => isDangerousRolePermissionEntry(entry.changes);
    let attribution = await this.attributor.find(guild, AuditLogEvent.RoleUpdate, { targetId: roleId, predicate });
    if (!attribution) {
      await new Promise((resolve) => setTimeout(resolve, 750));
      attribution = await this.attributor.find(guild, AuditLogEvent.RoleUpdate, { targetId: roleId, predicate });
    }
    if (!attribution) {
      await this.noteUnattributed(guild.id, 'permissionChanges', roleId);
      return;
    }
    await this.processAttributed(guild, 'permissionChanges', attribution, roleId, roleName);
  }

  async handleMemberRoleChange(oldMember: GuildMember, newMember: GuildMember): Promise<void> {
    const addedDangerousRoleIds = [...newMember.roles.cache.values()]
      .filter((role) => !oldMember.roles.cache.has(role.id) && grantsDangerousPermissions(role.permissions.bitfield))
      .map((role) => role.id);
    if (!addedDangerousRoleIds.length) return;

    const guild = newMember.guild;
    const antiNuke = this.db.getConfigEnvelope(guild.id).config.antiNuke;
    if (!antiNuke.enabled) return;
    // Only consume audit entries that actually added one of these dangerous role IDs.
    const predicate = (entry: GuildAuditLogsEntry) => entryAddsAnyRole(entry.changes, addedDangerousRoleIds);
    let attribution = await this.attributor.find(guild, AuditLogEvent.MemberRoleUpdate, { targetId: newMember.id, predicate });
    if (!attribution) {
      await new Promise((resolve) => setTimeout(resolve, 750));
      attribution = await this.attributor.find(guild, AuditLogEvent.MemberRoleUpdate, { targetId: newMember.id, predicate });
    }
    if (!attribution) {
      await this.noteUnattributed(guild.id, 'permissionChanges', newMember.id);
      return;
    }
    await this.processAttributed(guild, 'permissionChanges', attribution, newMember.id, newMember.user.tag);
  }

  async handleChannelPermissionChange(oldChannel: GuildChannel, newChannel: GuildChannel): Promise<void> {
    if (!hasDangerousOverwriteChange(oldChannel, newChannel)) return;
    const antiNuke = this.db.getConfigEnvelope(newChannel.guild.id).config.antiNuke;
    if (!antiNuke.enabled) return;
    // Discord logs overwrite changes as ChannelOverwrite* (and sometimes ChannelUpdate permission_overwrites),
    // not plain ChannelUpdate. Match those types and verify permission fields changed.
    const predicate = (entry: GuildAuditLogsEntry) => entry.changes.some((change) =>
      change.key === 'allow' || change.key === 'deny' || change.key === 'permission_overwrites',
    );
    let attribution = await this.attributor.find(newChannel.guild, OVERWRITE_AUDIT_TYPES, { targetId: newChannel.id, predicate });
    if (!attribution) {
      await new Promise((resolve) => setTimeout(resolve, 750));
      attribution = await this.attributor.find(newChannel.guild, OVERWRITE_AUDIT_TYPES, { targetId: newChannel.id, predicate });
    }
    if (!attribution) {
      await this.noteUnattributed(newChannel.guild.id, 'permissionChanges', newChannel.id);
      return;
    }
    await this.processAttributed(newChannel.guild, 'permissionChanges', attribution, newChannel.id, newChannel.name);
  }

  private getThreshold(config: GuildConfig['antiNuke'], metric: AntiNukeMetric): number {
    switch (metric) {
      case 'bans': return config.bansThreshold;
      case 'kicks': return config.kicksThreshold;
      case 'channelDeletes': return config.channelDeletesThreshold;
      case 'roleDeletes': return config.roleDeletesThreshold;
      case 'channelCreates': return config.channelCreatesThreshold;
      case 'roleCreates': return config.roleCreatesThreshold;
      case 'permissionChanges': return config.permissionChangesThreshold;
      case 'webhookChanges': return config.webhookChangesThreshold;
    }
  }

  private async noteUnattributed(guildId: string, metric: AntiNukeMetric, targetId?: string): Promise<void> {
    const key = `${guildId}:${metric}`;
    const now = Date.now();
    if ((this.unattributedCooldown.get(key) ?? 0) > now) return;
    this.unattributedCooldown.set(key, now + 120_000);
    this.audit.record({
      guildId,
      category: 'security',
      action: 'audit_attribution_unavailable',
      severity: 'warning',
      targetId: targetId ?? null,
      reason: 'A protected event occurred, but no matching fresh audit-log entry was available. No automatic punishment was applied.',
      details: { metric },
    });
  }

  private async triggerResponse(
    guildId: string,
    guild: Guild,
    actorId: string,
    actorTag: string,
    metric: AntiNukeMetric,
    count: number,
    threshold: number,
    targetTag?: string,
  ): Promise<boolean> {
    const antiNuke = this.db.getConfigEnvelope(guildId).config.antiNuke;
    const systemActor = { id: guild.client.user?.id ?? '0', tag: guild.client.user?.tag ?? 'Guard' };
    const reason = `Anti-nuke: ${count} ${METRIC_LABEL[metric]} within ${antiNuke.windowSeconds}s (limit ${threshold})`;

    if (antiNuke.enableLockdownOnTrigger && !this.lockdown.get(guildId).enabled) {
      this.lockdown.set(guildId, true, reason, antiNuke.lockdownMinutes, systemActor.id, systemActor.tag);
    }

    let outcome = 'No member punishment was applied.';
    let punishmentError: string | null = null;
    let punishmentSucceeded = false;
    try {
      if (antiNuke.punishment === 'ban') {
        // Banning by user ID also works if the offender left after the destructive burst.
        await this.moderation.ban(guild, actorId, reason, 0, systemActor);
        outcome = 'Actor banned (explicit server anti-nuke setting).';
        punishmentSucceeded = true;
      } else if (antiNuke.punishment === 'quarantine') {
        const result = await this.moderation.quarantine(guild, actorId, reason, systemActor, antiNuke.quarantineRoleId || undefined, 'security');
        outcome = `Actor quarantined; previous roles stored for recovery (${result.skippedRoleIds.length} unmanaged role(s) skipped).`;
        punishmentSucceeded = true;
      } else {
        const member = await guild.members.fetch(actorId);
        if (!member.moderatable) throw new Error('The actor is above my highest role, so I cannot modify their roles. Move Guard higher or use Ban punishment.');
        const previousRoleIds = member.roles.cache
          .filter((role) => role.id !== guild.id)
          .map((role) => role.id);
        const removableIds = member.roles.cache
          .filter((role) => role.id !== guild.id && role.editable)
          .map((role) => role.id);
        if (!previousRoleIds.length || !removableIds.length) {
          throw new Error(previousRoleIds.length
            ? 'None of the actor’s roles can be removed because they sit above my highest role. Move Guard higher or use Ban punishment.'
            : 'The actor currently has no roles to remove; use Quarantine (with a quarantine role) or Ban for future incidents.');
        }
        await member.roles.remove(removableIds, reason.slice(0, 500));
        this.db.saveQuarantine({ guildId, userId: actorId, previousRoleIds, reason, quarantineRoleIds: [] });
        const moderationCase = this.moderation.createCase({
          guildId,
          action: 'quarantine',
          userId: actorId,
          userTag: actorTag,
          moderatorId: systemActor.id,
          moderatorTag: systemActor.tag,
          reason,
          metadata: { trigger: 'anti_nuke', previousRoleCount: previousRoleIds.length, removableRoleCount: removableIds.length },
        });
        this.audit.record({
          guildId,
          category: 'security',
          action: 'case_quarantine',
          severity: 'warning',
          actorId: systemActor.id,
          actorTag: systemActor.tag,
          targetId: actorId,
          targetTag: actorTag,
          reason,
          details: { caseId: moderationCase.id, trigger: 'anti_nuke' },
        });
        outcome = `Removed ${removableIds.length} role(s) and stored a recoverable role snapshot.`;
        punishmentSucceeded = true;
      }
    } catch (error) {
      punishmentError = error instanceof Error ? error.message : 'Unknown Discord API error';
      outcome = `Automatic punishment failed: ${punishmentError}`;
    }

    this.audit.record({
      guildId,
      category: 'security',
      action: 'anti_nuke_triggered',
      severity: 'critical',
      actorId,
      actorTag,
      targetId: actorId,
      targetTag: actorTag,
      reason,
      details: { metric, count, threshold, windowSeconds: antiNuke.windowSeconds, punishment: antiNuke.punishment, outcome, punishmentSucceeded, lastTargetTag: targetTag },
    });

    await this.audit.sendSecurityAlert(guildId, {
      title: punishmentSucceeded ? '🛡️ Anti-Nuke Protection Triggered' : '🚨 Anti-Nuke Triggered — Manual Action Required',
      description: punishmentSucceeded
        ? `Unusual destructive activity was attributed to <@${actorId}> and the threshold was exceeded.`
        : `Destructive activity was attributed to <@${actorId}>, **but automatic punishment failed**. They may still have elevated permissions—review immediately.`,
      color: punishmentSucceeded ? 0xef4444 : 0xb91c1c,
      roleId: antiNuke.alertRoleId || undefined,
      cooldownKey: `antinuke:trigger:${actorId}:${punishmentSucceeded ? 'ok' : 'fail'}`,
      cooldownMs: punishmentSucceeded ? 60_000 : 30_000,
      fields: [
        { name: 'Detected activity', value: `${METRIC_LABEL[metric]}: **${count}** (limit ${threshold} / ${antiNuke.windowSeconds}s)`, inline: false },
        { name: 'Response', value: outcome.slice(0, 1024), inline: false },
        { name: 'Lockdown', value: antiNuke.enableLockdownOnTrigger ? `Enabled for ${antiNuke.lockdownMinutes} minutes` : 'Not enabled by this rule', inline: true },
        { name: 'Server control', value: 'Use the dashboard Audit Logs and Cases pages to review, release quarantine, or lift lockdown.', inline: false },
      ],
    }).catch(() => false);

    return punishmentSucceeded;
  }
}

/** Returns true when a RoleUpdate audit change added Administrator/Manage* permissions. */
export function isDangerousRolePermissionEntry(changes: AuditLogChange[]): boolean {
  for (const change of changes) {
    if (change.key !== 'permissions') continue;
    try {
      const next = BigInt(String(change.new ?? '0'));
      const prev = BigInt(String(change.old ?? '0'));
      if (grantsDangerousPermissions(next, prev)) return true;
    } catch {
      // Ignore malformed bitfields safely.
    }
  }
  return false;
}

/** Returns true when a MemberRoleUpdate audit change added one of the specified role IDs. */
export function entryAddsAnyRole(changes: AuditLogChange[], roleIds: readonly string[]): boolean {
  const wanted = new Set(roleIds);
  for (const change of changes) {
    if (change.key !== '$add' || !Array.isArray(change.new)) continue;
    for (const item of change.new as Array<{ id?: unknown }>) {
      if (item && typeof item.id === 'string' && wanted.has(item.id)) return true;
    }
  }
  return false;
}
