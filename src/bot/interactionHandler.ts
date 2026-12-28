import {
  EmbedBuilder,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Client,
  type GuildMember,
} from 'discord.js';
import type { AppDatabase } from '../database';
import { commandBuilders } from './commands';
import { UserFacingError, type ModerationService } from '../services/moderation';
import type { LockdownService } from '../services/lockdown';

export class InteractionHandler {
  constructor(
    private readonly db: AppDatabase,
    private readonly moderation: ModerationService,
    private readonly lockdown: LockdownService,
    private readonly client: Client,
  ) {}

  async handle(interaction: ChatInputCommandInteraction): Promise<void> {
    const command = interaction.commandName;
    if (command === 'ping') {
      const sent = await interaction.reply({ content: 'Checking gateway latency…', ephemeral: true, fetchReply: true });
      const latency = sent.createdTimestamp - interaction.createdTimestamp;
      await interaction.editReply(`🏓 **Pong!** Round trip: **${Math.max(0, latency)}ms** · WebSocket: **${Math.round(interaction.client.ws.ping)}ms**`);
      return;
    }

    if (!interaction.inGuild() || !interaction.guild) {
      await interaction.reply({ content: 'This command can only be used inside a server.', ephemeral: true });
      return;
    }

    const guild = interaction.guild;
    const config = this.db.getConfigEnvelope(guild.id).config;
    const actor = { id: interaction.user.id, tag: interaction.user.tag };
    const reason = interaction.options.getString('reason')?.trim() || 'No reason provided';

    if (config.moderation.requireReason && ['ban', 'unban', 'kick', 'timeout', 'warn', 'quarantine'].includes(command) && !interaction.options.getString('reason')?.trim()) {
      throw new UserFacingError('This server requires a reason for moderation actions.');
    }

    switch (command) {
      case 'security': {
        const enabled = (value: boolean) => value ? 'Enabled' : 'Disabled';
        const embed = new EmbedBuilder()
          .setColor(0x14b8a6)
          .setTitle('Guard Security Status')
          .setDescription('Protection settings are controlled explicitly by this server’s administrators.')
          .addFields(
            { name: 'Anti-Nuke', value: `${enabled(config.antiNuke.enabled)} · Action: **${config.antiNuke.punishment}**`, inline: true },
            { name: 'Anti-Raid', value: `${enabled(config.antiRaid.enabled)} · ${config.antiRaid.joinThreshold} joins / ${config.antiRaid.joinWindowSeconds}s`, inline: true },
            { name: 'Anti-Spam', value: `${enabled(config.antiSpam.enabled)} · ${config.antiSpam.messagesPerWindow} msgs / ${config.antiSpam.windowSeconds}s`, inline: true },
            { name: 'AutoMod', value: enabled(config.automod.enabled), inline: true },
            { name: 'Moderation', value: enabled(config.moderation.enabled), inline: true },
            { name: 'Lockdown', value: this.lockdown.get(guild.id).enabled ? '**Active**' : 'Inactive', inline: true },
          )
          .setFooter({ text: `Configuration version ${this.db.getConfigEnvelope(guild.id).version} · Guard` });
        await interaction.reply({ embeds: [embed], ephemeral: true });
        return;
      }

      case 'ban': {
        this.assertPermission(interaction, PermissionFlagsBits.BanMembers, 'Ban Members');
        this.assertModerationEnabled(config.moderation.enabled);
        const user = interaction.options.getUser('user', true);
        await this.assertActorHierarchy(interaction, user.id);
        const moderationCase = await this.moderation.ban(guild, user.id, reason, interaction.options.getInteger('delete_days') ?? config.moderation.deleteDaysOnBan, actor);
        if (config.moderation.dmOnAction) await this.dmSafely(user.id, `You were banned from **${guild.name}**.\nReason: ${reason}`);
        await interaction.reply({ content: `✅ Banned **${user.tag}**. Case **#${moderationCase.id}** recorded.`, ephemeral: true });
        return;
      }

      case 'unban': {
        this.assertPermission(interaction, PermissionFlagsBits.BanMembers, 'Ban Members');
        const moderationCase = await this.moderation.unban(guild, interaction.options.getString('user_id', true), reason, actor);
        await interaction.reply({ content: `✅ Unbanned user. Case **#${moderationCase.id}** recorded.`, ephemeral: true });
        return;
      }

      case 'kick': {
        this.assertPermission(interaction, PermissionFlagsBits.KickMembers, 'Kick Members');
        this.assertModerationEnabled(config.moderation.enabled);
        const user = interaction.options.getUser('user', true);
        await this.assertActorHierarchy(interaction, user.id);
        const member = await this.moderation.resolveMember(guild, user.id);
        const moderationCase = await this.moderation.kick(member, reason, actor);
        if (config.moderation.dmOnAction) await this.dmSafely(user.id, `You were kicked from **${guild.name}**.\nReason: ${reason}`);
        await interaction.reply({ content: `✅ Kicked **${user.tag}**. Case **#${moderationCase.id}** recorded.`, ephemeral: true });
        return;
      }

      case 'timeout': {
        this.assertPermission(interaction, PermissionFlagsBits.ModerateMembers, 'Moderate Members');
        this.assertModerationEnabled(config.moderation.enabled);
        const user = interaction.options.getUser('user', true);
        await this.assertActorHierarchy(interaction, user.id);
        const minutes = interaction.options.getInteger('minutes', true);
        const member = await this.moderation.resolveMember(guild, user.id);
        const moderationCase = await this.moderation.timeout(member, minutes, reason, actor);
        if (config.moderation.dmOnAction) await this.dmSafely(user.id, `You were timed out in **${guild.name}** for ${minutes} minute(s).\nReason: ${reason}`);
        await interaction.reply({ content: `✅ Timed out **${user.tag}** for **${minutes}m**. Case **#${moderationCase.id}** recorded.`, ephemeral: true });
        return;
      }

      case 'untimeout': {
        this.assertPermission(interaction, PermissionFlagsBits.ModerateMembers, 'Moderate Members');
        const user = interaction.options.getUser('user', true);
        await this.assertActorHierarchy(interaction, user.id);
        const member = await this.moderation.resolveMember(guild, user.id);
        await this.moderation.removeTimeout(member, reason, actor);
        await interaction.reply({ content: `✅ Removed timeout from **${user.tag}**.`, ephemeral: true });
        return;
      }

      case 'warn': {
        this.assertPermission(interaction, PermissionFlagsBits.ManageMessages, 'Manage Messages');
        this.assertModerationEnabled(config.moderation.enabled);
        const user = interaction.options.getUser('user', true);
        await this.assertActorHierarchy(interaction, user.id);
        const moderationCase = await this.moderation.warn(guild, user.id, reason, actor);
        const count = this.db.countActiveWarnings(guild.id, user.id);
        if (config.moderation.dmOnAction) await this.dmSafely(user.id, `You received a warning in **${guild.name}**.\nReason: ${reason}`);
        await interaction.reply({ content: `⚠️ Warned **${user.tag}**. Case **#${moderationCase.id}** recorded (${count} active warning(s)).`, ephemeral: true });
        return;
      }

      case 'warnings': {
        const target = interaction.options.getUser('user') ?? interaction.user;
        if (target.id !== interaction.user.id) this.assertPermission(interaction, PermissionFlagsBits.ManageMessages, 'Manage Messages');
        const cases = this.db.listActiveWarnings(guild.id, target.id, 10);
        const embed = new EmbedBuilder()
          .setColor(cases.length ? 0xf59e0b : 0x10b981)
          .setTitle(`Active warnings for ${target.tag}`)
          .setDescription(cases.length ? cases.map((item) => `**#${item.id}** · <t:${Math.floor(item.createdAt / 1000)}:d> · ${escapeInline(item.reason.slice(0, 160))}`).join('\n\n') : 'No active warnings found.')
          .setFooter({ text: `Showing up to 10 most recent · ${cases.length} displayed` });
        await interaction.reply({ embeds: [embed], ephemeral: true });
        return;
      }

      case 'case': {
        this.assertPermission(interaction, PermissionFlagsBits.ManageMessages, 'Manage Messages');
        const id = interaction.options.getInteger('id', true);
        const moderationCase = this.db.getCaseById(id);
        if (!moderationCase || moderationCase.guildId !== guild.id) throw new UserFacingError('That case was not found in this server.', 404);
        const embed = new EmbedBuilder()
          .setColor(0x38bdf8)
          .setTitle(`Moderation Case #${moderationCase.id}`)
          .setFields(
            { name: 'Action', value: moderationCase.action, inline: true },
            { name: 'Status', value: moderationCase.action === 'warn' ? moderationCase.active ? 'Active' : 'Revoked' : 'Recorded', inline: true },
            { name: 'User', value: `<@${moderationCase.userId}> (${escapeInline(moderationCase.userTag ?? 'Unknown')})`, inline: false },
            { name: 'Moderator', value: `<@${moderationCase.moderatorId}>`, inline: false },
            { name: 'Reason', value: escapeInline(moderationCase.reason).slice(0, 1024) || '—', inline: false },
          )
          .setTimestamp(moderationCase.createdAt);
        await interaction.reply({ embeds: [embed], ephemeral: true });
        return;
      }

      case 'clear': {
        this.assertPermission(interaction, PermissionFlagsBits.ManageMessages, 'Manage Messages');
        this.assertModerationEnabled(config.moderation.enabled);
        const channel = interaction.channel;
        if (!channel || channel.isDMBased() || !('bulkDelete' in channel) || typeof channel.bulkDelete !== 'function') {
          throw new UserFacingError('This command must be used in a text channel.');
        }
        await interaction.deferReply({ ephemeral: true });
        const amount = interaction.options.getInteger('amount', true);
        const count = await this.moderation.clearMessages(channel as Parameters<ModerationService['clearMessages']>[0], amount, actor);
        await interaction.editReply(`🧹 Deleted **${count}** recent message(s) (messages older than 14 days are skipped).`);
        return;
      }

      case 'quarantine': {
        this.assertPermission(interaction, PermissionFlagsBits.ManageGuild, 'Manage Server');
        const user = interaction.options.getUser('user', true);
        await this.assertActorHierarchy(interaction, user.id);
        const result = await this.moderation.quarantine(guild, user.id, reason, actor, undefined, 'moderation');
        const note = result.skippedRoleIds.length ? ` ${result.skippedRoleIds.length} role(s) above my role could not be removed—review them.` : '';
        await interaction.reply({ content: `🔒 Quarantined **${user.tag}**. Case **#${result.case.id}**.${note}`, ephemeral: true });
        return;
      }

      case 'unquarantine': {
        this.assertPermission(interaction, PermissionFlagsBits.ManageGuild, 'Manage Server');
        const user = interaction.options.getUser('user', true);
        await this.assertActorHierarchy(interaction, user.id);
        await this.moderation.releaseQuarantine(guild, user.id, actor);
        await interaction.reply({ content: `🔓 Quarantine released for **${user.tag}** and recorded roles were restored.`, ephemeral: true });
        return;
      }

      case 'lockdown': {
        this.assertPermission(interaction, PermissionFlagsBits.ManageGuild, 'Manage Server');
        const minutes = interaction.options.getInteger('minutes') ?? 15;
        this.lockdown.set(guild.id, true, reason, minutes, actor.id, actor.tag);
        await interaction.reply({ content: `🚨 **Lockdown enabled for ${minutes} minutes.** Non-staff messages outside configured log channels will be removed. Use \`/unlockdown\` or the dashboard to lift it early.`, ephemeral: true });
        return;
      }

      case 'unlockdown': {
        this.assertPermission(interaction, PermissionFlagsBits.ManageGuild, 'Manage Server');
        this.lockdown.set(guild.id, false, '', undefined, actor.id, actor.tag);
        await interaction.reply({ content: '✅ Lockdown lifted.', ephemeral: true });
        return;
      }

      default:
        await interaction.reply({ content: 'Unknown command.', ephemeral: true });
    }
  }

  private assertPermission(interaction: ChatInputCommandInteraction, permission: bigint, label: string): void {
    if (!interaction.memberPermissions?.has(permission)) throw new UserFacingError(`You need the **${label}** permission to use this command.`, 403);
  }

  private assertModerationEnabled(enabled: boolean): void {
    if (!enabled) throw new UserFacingError('Moderation commands are disabled in this server’s Guard configuration.');
  }

  private async assertActorHierarchy(interaction: ChatInputCommandInteraction, targetUserId: string): Promise<void> {
    if (!interaction.guild || targetUserId === interaction.guild.ownerId || targetUserId === interaction.user.id) return;
    const actor = await interaction.guild.members.fetch(interaction.user.id).catch(() => null) as GuildMember | null;
    const target = await interaction.guild.members.fetch(targetUserId).catch(() => null) as GuildMember | null;
    if (!actor || !target) return;
    if (actor.id !== interaction.guild.ownerId && target.roles.highest.position >= actor.roles.highest.position) {
      throw new UserFacingError('You cannot moderate this member because their highest role is equal to or higher than yours.');
    }
  }

  private async dmSafely(userId: string, message: string): Promise<void> {
    try {
      const user = await this.client.users.fetch(userId).catch(() => null);
      await user?.send(message);
    } catch {
      // DMs may be closed; the audit log remains authoritative.
    }
  }
}

function escapeInline(value: string): string {
  return value.replace(/([\\`*_~|<>])/g, '\\$1');
}
