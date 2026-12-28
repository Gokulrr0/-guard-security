import {
  AuditLogEvent,
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  type AuditLogEvent as AuditLogEventType,
  type Guild,
  type GuildAuditLogsEntry,
} from 'discord.js';
import pino from 'pino';
import type { AppEnv } from '../env';
import type { BotServices } from '../services/types';
import { commandBuilders } from './commands';
import { grantsDangerousPermissions } from '../security/permissions';
import { InteractionHandler } from './interactionHandler';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

export class GuardBot extends Client {
  private readonly interactionHandler: InteractionHandler;
  private readonly webhookAuditRuns = new Map<string, { dirty: boolean }>();

  constructor(
    private readonly services: BotServices,
    private readonly env: AppEnv,
  ) {
    super({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildModeration,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildWebhooks,
      ],
      partials: [Partials.Channel, Partials.GuildMember],
      allowedMentions: { parse: [], repliedUser: false },
    });
    this.interactionHandler = new InteractionHandler(services.db, services.moderation, services.lockdown, this);
    this.registerEvents();
  }

  private registerEvents(): void {
    this.once(Events.ClientReady, (client) => {
      logger.info({ user: client.user.tag, guilds: client.guilds.cache.size }, 'Guard bot connected to Discord');
      void this.registerSlashCommands().catch((error) => {
        logger.error({ error }, 'Slash command registration failed');
      });
    });

    this.on(Events.GuildCreate, (guild) => {
      this.services.audit.record({
        guildId: guild.id,
        category: 'system',
        action: 'bot_joined_guild',
        severity: 'info',
        actorId: guild.ownerId,
        targetId: guild.id,
        reason: `Guard was added to ${guild.name}`,
      }, { forwardToDiscord: false });
    });

    this.on(Events.GuildDelete, (guild) => {
      logger.warn({ guildId: guild.id }, 'Removed from guild or guild unavailable');
    });

    this.on(Events.MessageCreate, (message) => {
      void this.safely('message protection', () => this.services.protection.handleMessage(message));
    });

    this.on(Events.GuildMemberAdd, (member) => {
      void this.safely('anti-raid', () => this.services.antiRaid.handleJoin(member));
    });

    this.on(Events.GuildBanAdd, (ban) => {
      this.services.antiNuke.noteBan(ban.guild.id, ban.user.id);
      void this.safely('anti-nuke ban', () => this.services.antiNuke.handleMetric(ban.guild, 'bans', ban.user.id, ban.user.tag));
    });

    this.on(Events.GuildMemberRemove, (member) => {
      // Voluntary leaves produce no fresh MemberKick audit entry and are ignored. `reportUnattributed: false` prevents false alerts.
      void this.safely('anti-nuke kick check', () => this.services.antiNuke.handleMetric(member.guild, 'kicks', member.id, member.user.tag, { reportUnattributed: false }));
    });

    this.on(Events.ChannelDelete, (channel) => {
      if ('guild' in channel && channel.guild) {
        void this.safely('anti-nuke channel delete', () => this.services.antiNuke.handleMetric(channel.guild, 'channelDeletes', channel.id, channel.name));
      }
    });

    this.on(Events.ChannelCreate, (channel) => {
      if ('guild' in channel && channel.guild) {
        void this.safely('anti-nuke channel create', () => this.services.antiNuke.handleMetric(channel.guild, 'channelCreates', channel.id, channel.name));
      }
    });

    this.on(Events.GuildRoleDelete, (role) => {
      void this.safely('anti-nuke role delete', () => this.services.antiNuke.handleMetric(role.guild, 'roleDeletes', role.id, role.name));
    });

    this.on(Events.GuildRoleCreate, (role) => {
      void this.safely('anti-nuke role create', () => this.services.antiNuke.handleMetric(role.guild, 'roleCreates', role.id, role.name));
    });

    this.on(Events.GuildRoleUpdate, (oldRole, newRole) => {
      const dangerousAdded = grantsDangerousPermissions(newRole.permissions.bitfield, oldRole.permissions.bitfield);
      if (dangerousAdded) {
        void this.safely('anti-nuke permission change', () => this.services.antiNuke.handleRolePermissionUpdate(newRole.guild, newRole.id, newRole.name));
      }
    });

    this.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
      if (oldMember.partial || newMember.partial) return;
      void this.safely('anti-nuke member role change', () => this.services.antiNuke.handleMemberRoleChange(oldMember, newMember));
    });

    this.on(Events.ChannelUpdate, (oldChannel, newChannel) => {
      if ('permissionOverwrites' in oldChannel && 'permissionOverwrites' in newChannel) {
        void this.safely('anti-nuke channel permissions', () => this.services.antiNuke.handleChannelPermissionChange(oldChannel, newChannel));
      }
    });

    this.on(Events.WebhooksUpdate, (channel) => {
      if (!('guild' in channel) || !channel.guild) return;
      const guild = channel.guild;
      void this.safely('anti-nuke webhooks', () => this.checkWebhookAudits(guild));
    });

    this.on(Events.InteractionCreate, (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      void this.safely('slash command', async () => {
        try {
          await this.interactionHandler.handle(interaction);
        } catch (error) {
          const { UserFacingError } = await import('../services/moderation');
          const message = error instanceof UserFacingError ? error.message : 'The command failed safely. Check my permissions and the dashboard logs.';
          if (!(error instanceof UserFacingError)) logger.error({ error, command: interaction.commandName }, 'Unhandled command error');
          const payload = { content: `❌ ${message}`, ephemeral: true };
          if (interaction.replied || interaction.deferred) await interaction.followUp(payload).catch(() => undefined);
          else await interaction.reply(payload).catch(() => undefined);
        }
      });
    });

    this.on(Events.Error, (error) => logger.error({ error }, 'Discord client error'));
    this.on(Events.Warn, (warning) => logger.warn({ warning }, 'Discord client warning'));
  }

  private async registerSlashCommands(): Promise<void> {
    if (!this.application) return;
    const rest = new REST({ version: '10' }).setToken(this.env.discordToken);
    const body = commandBuilders.map((command) => command.toJSON());
    const route = this.env.commandGuildId
      ? Routes.applicationGuildCommands(this.env.discordClientId, this.env.commandGuildId)
      : Routes.applicationCommands(this.env.discordClientId);
    await rest.put(route, { body });
    logger.info({ scope: this.env.commandGuildId ? `guild ${this.env.commandGuildId}` : 'global' }, `Registered ${body.length} slash commands`);
  }

  /**
   * Coalesces WebhooksUpdate bursts so a mass webhook event triggers bounded audit-log reads
   * instead of 3 Discord REST calls per gateway event (which would exhaust the audit-log bucket).
   */
  private async checkWebhookAudits(guild: Guild): Promise<void> {
    if (!this.services.db.getConfigEnvelope(guild.id).config.antiNuke.enabled) return;
    const active = this.webhookAuditRuns.get(guild.id);
    if (active) {
      active.dirty = true;
      return;
    }

    const state = { dirty: false };
    this.webhookAuditRuns.set(guild.id, state);
    try {
      for (let pass = 0; pass < 3; pass++) {
        state.dirty = false;
        await this.fetchWebhookAuditBatch(guild);
        if (!state.dirty) break;
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
    } finally {
      this.webhookAuditRuns.delete(guild.id);
    }
  }

  private async fetchWebhookAuditBatch(guild: Guild): Promise<void> {
    const types: AuditLogEventType[] = [AuditLogEvent.WebhookCreate, AuditLogEvent.WebhookUpdate, AuditLogEvent.WebhookDelete];
    const batches = await Promise.all(types.map((type) => guild.fetchAuditLogs({ type, limit: 50 }).catch(() => null)));
    const entries = new Map<string, GuildAuditLogsEntry>();
    for (const batch of batches) {
      if (!batch) continue;
      for (const [, entry] of batch.entries) entries.set(entry.id, entry);
    }
    const sorted = [...entries.values()].sort((a, b) => (b.createdTimestamp ?? 0) - (a.createdTimestamp ?? 0));
    for (const entry of sorted) {
      await this.services.antiNuke.handleWebhookAuditEntry(guild, entry);
    }
  }

  private async safely(area: string, task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      logger.error({ error, area }, `Unhandled ${area} error`);
    }
  }
}


