import type { GuildMember } from 'discord.js';
import type { AppDatabase } from '../database';
import type { AuditService } from '../services/audit';
import type { LockdownService } from '../services/lockdown';
import type { ModerationService } from '../services/moderation';
import type { SlidingWindowCounter } from './window';

export class AntiRaidService {
  private readonly activeRaids = new Map<string, number>();

  constructor(
    private readonly db: AppDatabase,
    private readonly window: SlidingWindowCounter,
    private readonly audit: AuditService,
    private readonly lockdown: LockdownService,
    private readonly moderation: ModerationService,
  ) {}

  async handleJoin(member: GuildMember): Promise<void> {
    const guild = member.guild;
    const config = this.db.getConfigEnvelope(guild.id).config.antiRaid;
    if (!config.enabled) {
      // Reset both active raid state and the join window so re-enabling never triggers on stale joins.
      this.activeRaids.delete(guild.id);
      this.window.clear(`${guild.id}:joins`);
      return;
    }
    const actor = { id: guild.client.user?.id ?? '0', tag: guild.client.user?.tag ?? 'Guard' };

    if (config.minAccountAgeEnabled && member.id !== guild.ownerId) {
      const minimumAgeMs = config.minAccountAgeDays * 86_400_000;
      const accountAgeMs = Date.now() - member.user.createdTimestamp;
      if (accountAgeMs < minimumAgeMs) {
        const ageDays = (accountAgeMs / 86_400_000).toFixed(2);
        const result = await this.moderation.quarantine(
          guild,
          member.id,
          `Anti-raid account age check (${ageDays} days old; minimum ${config.minAccountAgeDays} days)`,
          actor,
          config.quarantineRoleId || undefined,
          'security',
        ).catch((error) => {
          this.audit.record({
            guildId: guild.id,
            category: 'security',
            action: 'account_age_quarantine_failed',
            severity: 'warning',
            targetId: member.id,
            targetTag: member.user.tag,
            reason: error instanceof Error ? error.message : 'Unknown error',
          }, { forwardToDiscord: false });
          return null;
        });
        await this.audit.sendSecurityAlert(guild.id, {
          title: 'Young Account Quarantined' + (result ? '' : ' (Action Needed)'),
          description: `<@${member.id}> joined with an account age of ${ageDays} days.`,
          color: 0xf59e0b,
          roleId: config.alertRoleId || undefined,
          cooldownKey: 'antiraid:account-age',
          cooldownMs: 30_000,
        });
        return;
      }
    }

    const key = `${guild.id}:joins`;
    const now = Date.now();
    const count = this.window.add(key, config.joinWindowSeconds * 1000, now);
    const wasActive = (this.activeRaids.get(guild.id) ?? 0) > now;
    const surge = count >= config.joinThreshold;
    if (!surge && !wasActive) return;

    // Only refresh the active window on a fresh surge or initial trigger, never on isolated trickle joins.
    // Duration values are all converted to milliseconds explicitly.
    if (!wasActive || surge) {
      const durationMs = Math.max(config.joinWindowSeconds * 3 * 1_000, config.lockdownMinutes * 60_000);
      this.activeRaids.set(guild.id, now + durationMs);
    }

    if (!wasActive || surge) {
      this.audit.record({
        guildId: guild.id,
        category: 'security',
        action: 'raid_surge_detected',
        severity: 'critical',
        reason: `${count} member joins within ${config.joinWindowSeconds} seconds`,
        details: { count, threshold: config.joinThreshold, windowSeconds: config.joinWindowSeconds, action: config.action },
      });
    }

    if (config.action === 'lockdown') {
      if (!wasActive) {
        this.lockdown.set(guild.id, true, `Anti-raid surge: ${count} joins in ${config.joinWindowSeconds}s`, config.lockdownMinutes, actor.id, actor.tag);
      }
    } else if (config.action === 'quarantine') {
      await this.moderation.quarantine(guild, member.id, `Anti-raid surge protection (${count} joins in window)`, actor, config.quarantineRoleId || undefined, 'security')
        .catch((error) => {
          this.audit.record({
            guildId: guild.id,
            category: 'security',
            action: 'raid_quarantine_failed',
            severity: 'warning',
            targetId: member.id,
            reason: error instanceof Error ? error.message : 'Unknown error',
          }, { forwardToDiscord: false });
        });
    }

    await this.audit.sendSecurityAlert(guild.id, {
      title: '⚠️ Anti-Raid Surge Detected',
      description: `**${count}** members joined within **${config.joinWindowSeconds} seconds** (threshold: ${config.joinThreshold}).`,
      color: 0xf59e0b,
      roleId: config.alertRoleId || undefined,
      cooldownKey: 'antiraid:surge',
      cooldownMs: 60_000,
      fields: [
        { name: 'Configured response', value: config.action, inline: true },
        { name: 'Current joiner', value: `<@${member.id}>`, inline: true },
        { name: 'Next steps', value: 'Review new members and Audit Logs. Lockdowns expire automatically; quarantines can be released individually from the dashboard.', inline: false },
      ],
    });
  }
}
