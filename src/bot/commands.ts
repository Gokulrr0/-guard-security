import {
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type PermissionResolvable,
} from 'discord.js';

const manageMessages = PermissionFlagsBits.ManageMessages;
const manageGuild = PermissionFlagsBits.ManageGuild;

export const commandBuilders = [
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check Guard bot latency and online status.'),

  new SlashCommandBuilder()
    .setName('security')
    .setDescription('View this server’s active security protections.')
    .setDMPermission(false),

  new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a member from this server.')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .setDMPermission(false)
    .addUserOption((option) => option.setName('user').setDescription('Member to ban').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason recorded in the audit log').setMaxLength(500))
    .addIntegerOption((option) => option.setName('delete_days').setDescription('Delete message history from 0 to 7 days').setMinValue(0).setMaxValue(7)),

  new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Unban a user by Discord user ID.')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .setDMPermission(false)
    .addStringOption((option) => option.setName('user_id').setDescription('Discord user ID').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(500)),

  new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a member from this server.')
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
    .setDMPermission(false)
    .addUserOption((option) => option.setName('user').setDescription('Member to kick').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(500)),

  new SlashCommandBuilder()
    .setName('timeout')
    .setDescription('Temporarily time out a member.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false)
    .addUserOption((option) => option.setName('user').setDescription('Member to time out').setRequired(true))
    .addIntegerOption((option) => option.setName('minutes').setDescription('Duration in minutes (maximum 28 days)').setMinValue(1).setMaxValue(40320).setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(500)),

  new SlashCommandBuilder()
    .setName('untimeout')
    .setDescription('Remove a member’s timeout.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false)
    .addUserOption((option) => option.setName('user').setDescription('Member').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(500)),

  new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Issue a recorded warning to a member.')
    .setDefaultMemberPermissions(manageMessages)
    .setDMPermission(false)
    .addUserOption((option) => option.setName('user').setDescription('Member to warn').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(500)),

  new SlashCommandBuilder()
    .setName('warnings')
    .setDescription('View warning cases for a member.')
    .setDMPermission(false)
    .addUserOption((option) => option.setName('user').setDescription('Member (defaults to yourself)')),



  new SlashCommandBuilder()
    .setName('case')
    .setDescription('View a moderation case by its numeric ID.')
    .setDefaultMemberPermissions(manageMessages)
    .setDMPermission(false)
    .addIntegerOption((option) => option.setName('id').setDescription('Case ID').setMinValue(1).setRequired(true)),

  new SlashCommandBuilder()
    .setName('clear')
    .setDescription('Delete recent messages (up to 100, less than 14 days old).')
    .setDefaultMemberPermissions(manageMessages)
    .setDMPermission(false)
    .addIntegerOption((option) => option.setName('amount').setDescription('Number of messages').setMinValue(1).setMaxValue(100).setRequired(true)),

  new SlashCommandBuilder()
    .setName('quarantine')
    .setDescription('Remove manageable roles and record a reversible quarantine.')
    .setDefaultMemberPermissions(manageGuild)
    .setDMPermission(false)
    .addUserOption((option) => option.setName('user').setDescription('Member to quarantine').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(500)),

  new SlashCommandBuilder()
    .setName('unquarantine')
    .setDescription('Release a quarantine and restore roles recorded at quarantine time.')
    .setDefaultMemberPermissions(manageGuild)
    .setDMPermission(false)
    .addUserOption((option) => option.setName('user').setDescription('Member to release').setRequired(true)),

  new SlashCommandBuilder()
    .setName('lockdown')
    .setDescription('Block non-staff messages temporarily. Expires automatically.')
    .setDefaultMemberPermissions(manageGuild)
    .setDMPermission(false)
    .addIntegerOption((option) => option.setName('minutes').setDescription('Duration in minutes (default 15)').setMinValue(1).setMaxValue(1440))
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(500)),

  new SlashCommandBuilder()
    .setName('unlockdown')
    .setDescription('Lift an active server lockdown.')
    .setDefaultMemberPermissions(manageGuild)
    .setDMPermission(false),
] as const;

export function hasPermission(interaction: ChatInputCommandInteraction, permission: PermissionResolvable): boolean {
  return interaction.memberPermissions?.has(permission) ?? false;
}
