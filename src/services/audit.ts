import { EventEmitter } from 'node:events';
import { EmbedBuilder, type Client, type ColorResolvable, type GuildTextBasedChannel } from 'discord.js';
import { AppDatabase, type NewLog } from '../database';
import type { AuditLogEntry, LogSeverity } from '../shared/types';

export interface SecurityAlertOptions {
  title: string;
  description: string;
  color?: ColorResolvable;
  roleId?: string;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
  cooldownKey?: string;
  cooldownMs?: number;
  channelId?: string;
}

const FAILURE_RETRY_MS = 10_000;

export class AuditService {
  readonly events = new EventEmitter();
  private readonly nextAlertAt = new Map<string, number>();
  private readonly inFlightAlerts = new Set<string>();
  private readonly lastForwardAt = new Map<string, number>();

  constructor(
    private readonly db: AppDatabase,
    private readonly getClient: () => Client | null,
  ) {
    this.events.setMaxListeners(200);
  }

  record(input: NewLog, options: { forwardToDiscord?: boolean } = {}): AuditLogEntry {
    const entry = this.db.addLog(input);
    this.events.emit('log', entry);
    if (options.forwardToDiscord !== false) {
      void this.forward(entry).catch((error) => {
        console.error('Failed to forward audit log to Discord:', error instanceof Error ? error.message : error);
      });
    }
    return entry;
  }

  private async forward(entry: AuditLogEntry): Promise<void> {
    const client = this.getClient();
    if (!client?.isReady()) return;
    const config = this.db.getConfigEnvelope(entry.guildId).config;
    if (!config.logging.enabled) return;

    // Dashboard DB + SSE keep every log; Discord forwarding is rate-spaced per guild to prevent
    // mass-action bursts from exhausting the bot's shared Discord REST rate-limit buckets.
    const now = Date.now();
    const minSpacingMs = entry.severity === 'critical' ? 1_000 : 2_500;
    if (now - (this.lastForwardAt.get(entry.guildId) ?? 0) < minSpacingMs) return;
    this.lastForwardAt.set(entry.guildId, now);

    const guild = client.guilds.cache.get(entry.guildId) ?? await client.guilds.fetch(entry.guildId).catch(() => null);
    if (!guild) return;

    const channelId = entry.category === 'security'
      ? config.logging.securityLogChannelId || config.logging.modLogChannelId
      : config.logging.modLogChannelId || config.logging.securityLogChannelId;
    if (!channelId) return;

    const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
    if (!channel || !canSend(channel)) return;
    const me = channel.guild.members.me;
    if (me && !channel.permissionsFor(me)?.has('SendMessages')) return;

    const color: ColorResolvable = entry.severity === 'critical'
      ? 0xef4444
      : entry.severity === 'warning'
        ? 0xf59e0b
        : entry.severity === 'success'
          ? 0x10b981
          : entry.category === 'security'
            ? 0x38bdf8
            : 0x64748b;
    const fields: Array<{ name: string; value: string; inline?: boolean }> = [];
    if (entry.actorId) fields.push({ name: 'Actor', value: `<@${entry.actorId}>${entry.actorTag ? ` (${escapeMarkdown(entry.actorTag).slice(0, 80)})` : ''}`, inline: true });
    if (entry.targetId) fields.push({ name: 'Target', value: `<@${entry.targetId}>${entry.targetTag ? ` (${escapeMarkdown(entry.targetTag).slice(0, 80)})` : ''}`, inline: true });
    if (entry.reason) fields.push({ name: 'Reason', value: escapeMarkdown(entry.reason).slice(0, 1024) || '—', inline: false });

    const embed = new EmbedBuilder()
      .setColor(color)
      .setTitle(entry.action.replace(/[._]/g, ' ').slice(0, 256))
      .setDescription(`Category: **${entry.category}** · Severity: **${entry.severity}**\nLog ID: \`${entry.id}\``)
      .setFields(fields.slice(0, 10))
      .setTimestamp(entry.createdAt);
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  }

  async sendSecurityAlert(guildId: string, options: SecurityAlertOptions): Promise<boolean> {
    let alertKey: string | null = null;
    const now = Date.now();
    if (options.cooldownKey) {
      alertKey = `${guildId}:${options.cooldownKey}`;
      if (this.inFlightAlerts.has(alertKey) || (this.nextAlertAt.get(alertKey) ?? 0) > now) return false;
      this.inFlightAlerts.add(alertKey);
      // Short failure retry window until proven sendable; full cooldown only after a real Discord send.
      this.nextAlertAt.set(alertKey, now + FAILURE_RETRY_MS);
    }

    try {
      const client = this.getClient();
      if (!client?.isReady()) return false;
      const guild = client.guilds.cache.get(guildId) ?? await client.guilds.fetch(guildId).catch(() => null);
      if (!guild) return false;
      const config = this.db.getConfigEnvelope(guildId).config;
      const preferred = options.cooldownKey?.startsWith('antinuke')
        ? config.antiNuke.alertChannelId
        : options.cooldownKey?.startsWith('antiraid')
          ? config.antiRaid.alertChannelId
          : '';
      const channelId = options.channelId || preferred || config.logging.securityLogChannelId || config.logging.modLogChannelId;
      if (!channelId) return false;
      const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
      if (!channel || !canSend(channel)) return false;
      const me = channel.guild.members.me;
      if (me && !channel.permissionsFor(me)?.has('SendMessages')) return false;

      const embed = new EmbedBuilder()
        .setColor(options.color ?? 0x38bdf8)
        .setTitle(options.title.slice(0, 256))
        .setDescription(options.description.slice(0, 4096))
        .setTimestamp();

      if (options.fields?.length) {
        embed.setFields(options.fields.slice(0, 10).map((field) => ({
          name: field.name.slice(0, 256),
          value: field.value.slice(0, 1024) || '—',
          inline: field.inline,
        })));
      }
      const roleId = options.roleId || (options.cooldownKey?.startsWith('antinuke')
        ? config.antiNuke.alertRoleId
        : options.cooldownKey?.startsWith('antiraid')
          ? config.antiRaid.alertRoleId
          : '');
      await channel.send({
        content: roleId ? `<@&${roleId}>` : undefined,
        embeds: [embed],
        allowedMentions: { roles: roleId ? [roleId] : [], users: [] },
      });
      if (alertKey) this.nextAlertAt.set(alertKey, Date.now() + (options.cooldownMs ?? 60_000));
      return true;
    } catch (error) {
      console.error('Failed to send Discord security alert:', error instanceof Error ? error.message : error);
      return false;
    } finally {
      if (alertKey) this.inFlightAlerts.delete(alertKey);
    }
  }
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_~|[\]()<>])/g, '\\$1');
}

export function canSend(channel: unknown): channel is GuildTextBasedChannel {
  return Boolean(
    channel
    && typeof channel === 'object'
    && 'send' in channel
    && typeof (channel as { send?: unknown }).send === 'function'
    && 'permissionsFor' in channel
    && 'guild' in channel,
  );
}
