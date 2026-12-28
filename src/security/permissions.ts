import { PermissionFlagsBits, type GuildChannel } from 'discord.js';

const DANGEROUS_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.MentionEveryone,
] as const;

export function grantsDangerousPermissions(newBitfield: bigint, oldBitfield = 0n): boolean {
  const added = newBitfield & ~oldBitfield;
  return DANGEROUS_PERMISSIONS.some((flag) => (added & BigInt(flag)) !== 0n);
}

const OVERWRITE_DANGEROUS_ALLOW =
  PermissionFlagsBits.Administrator |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.ManageWebhooks |
  PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.MentionEveryone;

const EVERYONE_DANGEROUS_ALLOW = OVERWRITE_DANGEROUS_ALLOW | PermissionFlagsBits.SendMessages;

interface OverwriteSnapshot {
  id: string;
  allow: bigint;
  deny: bigint;
}

function snapshotOverwrites(channel: GuildChannel): Map<string, OverwriteSnapshot> {
  const map = new Map<string, OverwriteSnapshot>();
  for (const overwrite of channel.permissionOverwrites.cache.values()) {
    map.set(overwrite.id, {
      id: overwrite.id,
      allow: BigInt(overwrite.allow.bitfield.toString()),
      deny: BigInt(overwrite.deny.bitfield.toString()),
    });
  }
  return map;
}

/**
 * Detects meaningful security-relevant channel overwrite changes while ignoring harmless
 * cosmetic/no-op overwrite edits (so legitimate admin adjustments don't trigger Anti-Nuke).
 */
export function hasDangerousOverwriteChange(oldChannel: GuildChannel, newChannel: GuildChannel): boolean {
  if (oldChannel.id !== newChannel.id) return false;
  const before = snapshotOverwrites(oldChannel);
  const after = snapshotOverwrites(newChannel);
  const everyoneId = newChannel.guild.id;

  for (const [id, next] of after) {
    const prev = before.get(id) ?? { id, allow: 0n, deny: 0n };
    const addedAllow = next.allow & ~prev.allow;
    const addedDeny = next.deny & ~prev.deny;
    if (id === everyoneId) {
      if ((addedAllow & EVERYONE_DANGEROUS_ALLOW) !== 0n) return true;
      // Hiding a public channel from @everyone is also a common destructive sabotage move.
      if ((addedDeny & PermissionFlagsBits.ViewChannel) !== 0n) return true;
    } else if ((addedAllow & OVERWRITE_DANGEROUS_ALLOW) !== 0n) {
      return true;
    }
  }
  return false;
}
