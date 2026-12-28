import { Guild, GuildMember, User, type GuildTextBasedChannel } from 'discord.js';
import type { AppDatabase, NewCase } from '../database';
import type { AuditService } from './audit';

export class UserFacingError extends Error {
  constructor(message: string, public statusCode = 400) {
    super(message);
    this.name = 'UserFacingError';
  }
}

export interface ActorContext {
  id: string;
  tag: string;
}

function displayUser(user: User): string {
  return user.tag || user.username;
}

export class ModerationService {
  constructor(
    private readonly db: AppDatabase,
    private readonly audit: AuditService,
  ) {}

  async resolveMember(guild: Guild, userId: string): Promise<GuildMember> {
    if (!/^\d{17,20}$/.test(userId)) throw new UserFacingError('User ID must be a valid Discord snowflake.');
    return guild.members.fetch(userId).catch(() => {
      throw new UserFacingError('That user could not be found in this server.');
    });
  }

  assertMemberTarget(member: GuildMember, action: string): void {
    if (member.id === member.guild.ownerId) throw new UserFacingError(`The server owner cannot be ${action}.`);
    if (member.id === member.client.user?.id) throw new UserFacingError('I cannot take that action on myself.');
  }

  createCase(input: NewCase) {
    return this.db.addCase(input);
  }

  private logCase(
    moderationCase: ReturnType<ModerationService['createCase']>,
    options: { category?: 'moderation' | 'security' | 'automod'; severity?: 'info' | 'success' | 'warning' | 'critical'; actionLabel?: string } = {},
  ): void {
    this.audit.record({
      guildId: moderationCase.guildId,
      category: options.category ?? 'moderation',
      action: options.actionLabel ?? `case_${moderationCase.action}`,
      severity: options.severity ?? 'info',
      actorId: moderationCase.moderatorId,
      actorTag: moderationCase.moderatorTag,
      targetId: moderationCase.userId,
      targetTag: moderationCase.userTag,
      reason: moderationCase.reason,
      details: { caseId: moderationCase.id, ...moderationCase.metadata },
    });
  }

  async warn(guild: Guild, userId: string, reason: string, actor: ActorContext, category: 'moderation' | 'automod' = 'moderation') {
    const cleanReason = reason.trim().slice(0, 1000) || 'No reason provided';
    const member = await this.resolveMember(guild, userId);
    this.assertMemberTarget(member, 'warned');
    const moderationCase = this.createCase({
      guildId: guild.id,
      action: 'warn',
      userId: member.id,
      userTag: displayUser(member.user),
      moderatorId: actor.id,
      moderatorTag: actor.tag,
      reason: cleanReason,
      metadata: { category },
    });
    this.logCase(moderationCase, { category });
    return moderationCase;
  }

  async ban(guild: Guild, userId: string, reason: string, deleteDays: number, actor: ActorContext) {
    if (!guild.members.me?.permissions.has('BanMembers')) throw new UserFacingError('I need the Ban Members permission.');
    const config = this.db.getConfigEnvelope(guild.id).config;
    const safeDays = Math.max(0, Math.min(7, Number.isFinite(deleteDays) ? deleteDays : config.moderation.deleteDaysOnBan));
    const member = await guild.members.fetch(userId).catch(() => null);
    if (member) {
      this.assertMemberTarget(member, 'banned');
      if (!member.bannable) throw new UserFacingError('That member is higher in the role hierarchy or cannot be banned by me.');
    }
    const targetUser = member?.user ?? await guild.client.users.fetch(userId).catch(() => null);
    await guild.members.ban(userId, {
      reason: `${reason.slice(0, 450)} | Moderator: ${actor.tag}`,
      deleteMessageSeconds: safeDays * 86_400,
    });
    const moderationCase = this.createCase({
      guildId: guild.id,
      action: 'ban',
      userId,
      userTag: targetUser ? displayUser(targetUser) : null,
      moderatorId: actor.id,
      moderatorTag: actor.tag,
      reason: reason || 'No reason provided',
      metadata: { deleteDays: safeDays },
    });
    this.logCase(moderationCase, { severity: 'warning' });
    return moderationCase;
  }

  async unban(guild: Guild, userId: string, reason: string, actor: ActorContext) {
    if (!guild.members.me?.permissions.has('BanMembers')) throw new UserFacingError('I need the Ban Members permission.');
    if (!/^\d{17,20}$/.test(userId)) throw new UserFacingError('Enter a valid user ID.');
    const user = await guild.members.unban(userId, `${reason.slice(0, 450)} | Moderator: ${actor.tag}`).catch(() => {
      throw new UserFacingError('That user is not banned or could not be unbanned.');
    });
    const moderationCase = this.createCase({
      guildId: guild.id,
      action: 'unban',
      userId,
      userTag: user ? displayUser(user) : 'Unknown user',
      moderatorId: actor.id,
      moderatorTag: actor.tag,
      reason: reason || 'No reason provided',
    });
    this.logCase(moderationCase, { severity: 'success' });
    return moderationCase;
  }

  async kick(member: GuildMember, reason: string, actor: ActorContext) {
    this.assertMemberTarget(member, 'kicked');
    if (!member.kickable) throw new UserFacingError('That member cannot be kicked by me due to role hierarchy.');
    if (!member.guild.members.me?.permissions.has('KickMembers')) throw new UserFacingError('I need the Kick Members permission.');
    await member.kick(`${reason.slice(0, 450)} | Moderator: ${actor.tag}`);
    const moderationCase = this.createCase({
      guildId: member.guild.id,
      action: 'kick',
      userId: member.id,
      userTag: displayUser(member.user),
      moderatorId: actor.id,
      moderatorTag: actor.tag,
      reason: reason || 'No reason provided',
    });
    this.logCase(moderationCase, { severity: 'warning' });
    return moderationCase;
  }

  async timeout(member: GuildMember, minutes: number, reason: string, actor: ActorContext, category: 'moderation' | 'security' | 'automod' = 'moderation') {
    this.assertMemberTarget(member, 'timed out');
    if (!member.moderatable) throw new UserFacingError('That member cannot be timed out due to permissions or role hierarchy.');
    if (!member.guild.members.me?.permissions.has('ModerateMembers')) throw new UserFacingError('I need the Timeout Members permission.');
    const maxMinutes = Math.min(40_320, this.db.getConfigEnvelope(member.guild.id).config.moderation.maxTimeoutMinutes);
    const safeMinutes = Math.max(1, Math.min(maxMinutes, Math.floor(minutes)));
    await member.timeout(safeMinutes * 60_000, `${reason.slice(0, 450)} | Moderator: ${actor.tag}`);
    const moderationCase = this.createCase({
      guildId: member.guild.id,
      action: 'timeout',
      userId: member.id,
      userTag: displayUser(member.user),
      moderatorId: actor.id,
      moderatorTag: actor.tag,
      reason: reason || 'No reason provided',
      metadata: { minutes: safeMinutes, category },
    });
    this.logCase(moderationCase, { category, severity: 'warning' });
    return moderationCase;
  }

  async removeTimeout(member: GuildMember, reason: string, actor: ActorContext) {
    this.assertMemberTarget(member, 'untimed out');
    if (!member.moderatable) throw new UserFacingError('That member cannot be modified due to role hierarchy.');
    await member.timeout(null, `${reason.slice(0, 450)} | Moderator: ${actor.tag}`);
    const moderationCase = this.createCase({
      guildId: member.guild.id,
      action: 'untimeout',
      userId: member.id,
      userTag: displayUser(member.user),
      moderatorId: actor.id,
      moderatorTag: actor.tag,
      reason: reason || 'Timeout removed',
    });
    this.logCase(moderationCase, { severity: 'success' });
    return moderationCase;
  }

  async quarantine(guild: Guild, userId: string, reason: string, actor: ActorContext, roleIdOverride?: string, category: 'security' | 'automod' | 'moderation' = 'moderation') {
    const member = await this.resolveMember(guild, userId);
    this.assertMemberTarget(member, 'quarantined');
    if (!member.moderatable) throw new UserFacingError('I cannot manage roles for that member. Move my role higher in the role list.');
    if (!guild.members.me?.permissions.has('ManageRoles')) throw new UserFacingError('I need the Manage Roles permission.');

    const config = this.db.getConfigEnvelope(guild.id).config;
    const configuredRoleId = roleIdOverride || config.antiRaid.quarantineRoleId || config.antiNuke.quarantineRoleId;
    const quarantineRole = configuredRoleId ? guild.roles.cache.get(configuredRoleId) ?? await guild.roles.fetch(configuredRoleId).catch(() => null) : null;
    if (configuredRoleId && !quarantineRole) throw new UserFacingError('The configured quarantine role no longer exists.');
    if (quarantineRole && !quarantineRole.editable) throw new UserFacingError('The quarantine role is above my highest role or managed by an integration.');

    const existing = this.db.getQuarantine(guild.id, member.id);
    // All configured quarantine roles (anti-raid, anti-nuke, active override, previously applied) are
    // isolation roles — never snapshot them as "original roles" that would be restored on release.
    const configuredIsolationIds = this.configuredQuarantineRoleIds(guild.id);
    const knownQuarantineRoleIds = new Set([
      ...configuredIsolationIds,
      ...(configuredRoleId ? [configuredRoleId] : []),
      ...(existing?.quarantineRoleIds ?? []),
    ]);

    const previousRoles = member.roles.cache
      .filter((role) => role.id !== guild.id && !knownQuarantineRoleIds.has(role.id))
      .map((role) => role.id);
    const removableIds = member.roles.cache
      .filter((role) => role.id !== guild.id && role.editable && !knownQuarantineRoleIds.has(role.id))
      .map((role) => role.id);
    const skippedRoleIds = previousRoles.filter((id) => !removableIds.includes(id));
    // Track every isolation role currently on the member (or being applied) so release removes them all.
    const trackedQuarantineRoleIds = [...new Set([
      ...(configuredRoleId ? [configuredRoleId] : []),
      ...member.roles.cache.filter((role) => knownQuarantineRoleIds.has(role.id)).map((role) => role.id),
    ])];

    // Persist the recovery snapshot BEFORE mutating Discord roles so a partial failure never
    // leaves a stripped member without a restorable role record.
    this.db.saveQuarantine({
      guildId: guild.id,
      userId: member.id,
      previousRoleIds: previousRoles,
      quarantineRoleIds: trackedQuarantineRoleIds,
      reason: reason || 'Quarantined',
    });

    try {
      if (removableIds.length) await member.roles.remove(removableIds, `Quarantine: ${reason.slice(0, 350)}`);
      if (quarantineRole && !member.roles.cache.has(quarantineRole.id)) {
        await member.roles.add(quarantineRole, `Quarantine: ${reason.slice(0, 350)}`);
      }
    } catch {
      this.audit.record({
        guildId: guild.id,
        category: 'security',
        action: 'quarantine_partial_failure',
        severity: 'warning',
        actorId: actor.id,
        actorTag: actor.tag,
        targetId: member.id,
        targetTag: displayUser(member.user),
        reason: 'Discord rejected part of the quarantine role changes; recovery record kept active.',
        details: { skippedRoleIds },
      });
      throw new UserFacingError('Discord rejected part of the role changes. A recovery record was saved and kept active in Quarantines so you can release or retry once my role hierarchy is fixed.');
    }

    const record = this.db.getQuarantine(guild.id, member.id)!;
    const moderationCase = this.createCase({
      guildId: guild.id,
      action: 'quarantine',
      userId: member.id,
      userTag: displayUser(member.user),
      moderatorId: actor.id,
      moderatorTag: actor.tag,
      reason: reason || 'Quarantined',
      metadata: { previousRoleCount: previousRoles.length, skippedRoleIds, category },
    });
    this.logCase(moderationCase, { category, severity: 'warning' });
    return { record, case: moderationCase, skippedRoleIds };
  }

  private configuredQuarantineRoleIds(guildId: string): string[] {
    const config = this.db.getConfigEnvelope(guildId).config;
    return [...new Set([config.antiRaid.quarantineRoleId, config.antiNuke.quarantineRoleId].filter(Boolean))];
  }

  async releaseQuarantine(guild: Guild, userId: string, actor: ActorContext) {
    const current = this.db.getQuarantine(guild.id, userId);
    if (!current?.active) throw new UserFacingError('That member does not have an active quarantine.');
    const member = await this.resolveMember(guild, userId);
    if (!member.moderatable) throw new UserFacingError('I can no longer manage that member’s roles. Move my role higher.');
    if (!guild.members.me?.permissions.has('ManageRoles')) throw new UserFacingError('I need the Manage Roles permission.');

    // Remove exact roles recorded on this quarantine plus any currently configured isolation roles
    // (legacy rows without recorded IDs are covered by the configured fallback).
    const quarantineRoleIds = [...new Set([
      ...(current.quarantineRoleIds ?? []),
      ...this.configuredQuarantineRoleIds(guild.id),
    ])];
    const quarantineRoleSet = new Set(quarantineRoleIds);

    const failedRoleIds: string[] = [];
    const failedQuarantineRoleIds: string[] = [];

    // Remove isolation roles first so restored permissions aren't mixed with quarantine restrictions.
    for (const roleId of quarantineRoleIds) {
      if (!member.roles.cache.has(roleId)) continue;
      const role = guild.roles.cache.get(roleId);
      if (!role || !role.editable) {
        failedQuarantineRoleIds.push(roleId);
        continue;
      }
      try {
        await member.roles.remove(role, `Quarantine released by ${actor.tag}`);
      } catch {
        failedQuarantineRoleIds.push(roleId);
      }
    }

    for (const roleId of current.previousRoleIds) {
      if (roleId === guild.id || quarantineRoleSet.has(roleId) || member.roles.cache.has(roleId)) continue;
      const role = guild.roles.cache.get(roleId);
      if (!role || !role.editable) {
        failedRoleIds.push(roleId);
        continue;
      }
      try {
        await member.roles.add(role, `Quarantine released by ${actor.tag}`);
      } catch {
        failedRoleIds.push(roleId);
      }
    }

    if (failedRoleIds.length || failedQuarantineRoleIds.length) {
      this.audit.record({
        guildId: guild.id,
        category: 'security',
        action: 'quarantine_release_incomplete',
        severity: 'warning',
        actorId: actor.id,
        actorTag: actor.tag,
        targetId: member.id,
        targetTag: displayUser(member.user),
        reason: 'Quarantine release incomplete; record remains active for retry.',
        details: { failedRoleIds, failedQuarantineRoleIds },
      });
      const parts: string[] = [];
      if (failedRoleIds.length) parts.push(`${failedRoleIds.length} previous role(s) could not be restored`);
      if (failedQuarantineRoleIds.length) parts.push(`${failedQuarantineRoleIds.length} quarantine role(s) could not be removed`);
      throw new UserFacingError(`${parts.join(' and ')} (deleted roles or roles above my highest role). The quarantine record remains active so you can retry after fixing role hierarchy.`);
    }

    const released = this.db.releaseQuarantine(guild.id, userId)!;
    const moderationCase = this.createCase({
      guildId: guild.id,
      action: 'unquarantine',
      userId: member.id,
      userTag: displayUser(member.user),
      moderatorId: actor.id,
      moderatorTag: actor.tag,
      reason: 'Quarantine released',
    });
    this.logCase(moderationCase, { category: 'security', severity: 'success' });
    return released;
  }

  revokeWarning(guildId: string, caseId: number, actor: ActorContext) {
    const revoked = this.db.revokeWarningCase(guildId, caseId);
    if (!revoked) throw new UserFacingError('That active warning could not be found.', 404);
    this.audit.record({
      guildId,
      category: 'moderation',
      action: 'warning_revoked',
      severity: 'info',
      actorId: actor.id,
      actorTag: actor.tag,
      targetId: revoked.userId,
      targetTag: revoked.userTag,
      details: { caseId },
    });
    return revoked;
  }

  clearMessages = async (channel: GuildTextBasedChannel, amount: number, actor: ActorContext): Promise<number> => {
    const count = Math.max(1, Math.min(100, Math.floor(amount)));
    const me = channel.guild.members.me;
    if (!me || !channel.permissionsFor(me)?.has('ManageMessages')) throw new UserFacingError('I need Manage Messages in that channel.');
    const messages = await channel.bulkDelete(count, true);
    this.audit.record({
      guildId: channel.guild.id,
      category: 'moderation',
      action: 'messages_purged',
      severity: 'info',
      actorId: actor.id,
      actorTag: actor.tag,
      details: { channelId: channel.id, count: messages.size },
    });
    return messages.size;
  };
}
