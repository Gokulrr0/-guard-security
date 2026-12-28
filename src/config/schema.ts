import { z } from 'zod';

const snowflake = z.string().regex(/^\d{17,20}$/, 'Must be a valid Discord ID');
const optionalSnowflake = z.union([snowflake, z.literal('')]);
const snowflakeList = z.array(snowflake).max(100);
const shortStringList = z.array(z.string().min(1).max(100)).max(200);
const domainList = z
  .array(z.string().min(3).max(253).regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, 'Invalid domain'))
  .max(200);

export const guildConfigSchema = z.object({
  logging: z.object({
    enabled: z.boolean().default(true),
    modLogChannelId: optionalSnowflake.default(''),
    securityLogChannelId: optionalSnowflake.default(''),
    logMessageContent: z.boolean().default(false),
  }).default({
    enabled: true,
    modLogChannelId: '',
    securityLogChannelId: '',
    logMessageContent: false,
  }),

  moderation: z.object({
    enabled: z.boolean().default(true),
    defaultTimeoutMinutes: z.number().int().min(1).max(40320).default(10),
    maxTimeoutMinutes: z.number().int().min(1).max(40320).default(10080),
    deleteDaysOnBan: z.number().int().min(0).max(7).default(0),
    dmOnAction: z.boolean().default(true),
    requireReason: z.boolean().default(false),
  }).default({
    enabled: true,
    defaultTimeoutMinutes: 10,
    maxTimeoutMinutes: 10080,
    deleteDaysOnBan: 0,
    dmOnAction: true,
    requireReason: false,
  }),

  automod: z.object({
    enabled: z.boolean().default(true),
    blockInvites: z.boolean().default(true),
    allowListedInviteGuildIds: snowflakeList.default([]),
    blockLinks: z.boolean().default(false),
    allowedDomains: domainList.default([]),
    blockedDomains: domainList.default([]),
    blockedWords: shortStringList.default([]),
    maxMentions: z.number().int().min(1).max(50).default(6),
    maxMessageLength: z.number().int().min(100).max(2000).default(2000),
    capsFilter: z.boolean().default(false),
    capsPercentage: z.number().int().min(20).max(100).default(70),
    action: z.enum(['delete', 'warn', 'timeout']).default('delete'),
    timeoutMinutes: z.number().int().min(1).max(10080).default(5),
    ignoreChannelIds: snowflakeList.default([]),
    ignoreRoleIds: snowflakeList.default([]),
    ignoreModerators: z.boolean().default(true),
    sendPublicNotice: z.boolean().default(true),
  }).default({
    enabled: true,
    blockInvites: true,
    allowListedInviteGuildIds: [],
    blockLinks: false,
    allowedDomains: [],
    blockedDomains: [],
    blockedWords: [],
    maxMentions: 6,
    maxMessageLength: 2000,
    capsFilter: false,
    capsPercentage: 70,
    action: 'delete',
    timeoutMinutes: 5,
    ignoreChannelIds: [],
    ignoreRoleIds: [],
    ignoreModerators: true,
    sendPublicNotice: true,
  }),

  antiSpam: z.object({
    enabled: z.boolean().default(true),
    messagesPerWindow: z.number().int().min(2).max(50).default(7),
    windowSeconds: z.number().int().min(2).max(120).default(8),
    duplicateThreshold: z.number().int().min(2).max(20).default(3),
    action: z.enum(['warn', 'timeout', 'quarantine']).default('timeout'),
    timeoutMinutes: z.number().int().min(1).max(10080).default(10),
    ignoreChannelIds: snowflakeList.default([]),
    ignoreModerators: z.boolean().default(true),
  }).default({
    enabled: true,
    messagesPerWindow: 7,
    windowSeconds: 8,
    duplicateThreshold: 3,
    action: 'timeout',
    timeoutMinutes: 10,
    ignoreChannelIds: [],
    ignoreModerators: true,
  }),

  antiRaid: z.object({
    enabled: z.boolean().default(true),
    joinThreshold: z.number().int().min(2).max(200).default(10),
    joinWindowSeconds: z.number().int().min(3).max(300).default(10),
    action: z.enum(['alert', 'lockdown', 'quarantine']).default('lockdown'),
    lockdownMinutes: z.number().int().min(1).max(1440).default(10),
    minAccountAgeEnabled: z.boolean().default(false),
    minAccountAgeDays: z.number().min(0).max(365).default(3),
    quarantineRoleId: optionalSnowflake.default(''),
    alertChannelId: optionalSnowflake.default(''),
    alertRoleId: optionalSnowflake.default(''),
  }).default({
    enabled: true,
    joinThreshold: 10,
    joinWindowSeconds: 10,
    action: 'lockdown',
    lockdownMinutes: 10,
    minAccountAgeEnabled: false,
    minAccountAgeDays: 3,
    quarantineRoleId: '',
    alertChannelId: '',
    alertRoleId: '',
  }),

  antiNuke: z.object({
    enabled: z.boolean().default(true),
    windowSeconds: z.number().int().min(3).max(120).default(10),
    bansThreshold: z.number().int().min(1).max(100).default(3),
    kicksThreshold: z.number().int().min(1).max(100).default(5),
    channelDeletesThreshold: z.number().int().min(1).max(100).default(3),
    roleDeletesThreshold: z.number().int().min(1).max(100).default(3),
    channelCreatesThreshold: z.number().int().min(2).max(100).default(10),
    roleCreatesThreshold: z.number().int().min(2).max(100).default(10),
    permissionChangesThreshold: z.number().int().min(1).max(100).default(5),
    webhookChangesThreshold: z.number().int().min(1).max(100).default(3),
    punishment: z.enum(['remove_roles', 'quarantine', 'ban']).default('remove_roles'),
    quarantineRoleId: optionalSnowflake.default(''),
    alertChannelId: optionalSnowflake.default(''),
    alertRoleId: optionalSnowflake.default(''),
    enableLockdownOnTrigger: z.boolean().default(true),
    lockdownMinutes: z.number().int().min(1).max(1440).default(15),
    trustedUserIds: snowflakeList.default([]),
  }).default({
    enabled: true,
    windowSeconds: 10,
    bansThreshold: 3,
    kicksThreshold: 5,
    channelDeletesThreshold: 3,
    roleDeletesThreshold: 3,
    channelCreatesThreshold: 10,
    roleCreatesThreshold: 10,
    permissionChangesThreshold: 5,
    webhookChangesThreshold: 3,
    punishment: 'remove_roles',
    quarantineRoleId: '',
    alertChannelId: '',
    alertRoleId: '',
    enableLockdownOnTrigger: true,
    lockdownMinutes: 15,
    trustedUserIds: [],
  }),
});

export type GuildConfig = z.infer<typeof guildConfigSchema>;
export type GuildConfigInput = z.input<typeof guildConfigSchema>;

export const lockdownSchema = z.object({
  enabled: z.boolean(),
  minutes: z.number().int().min(1).max(1440).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});

export type AntiNukeMetric =
  | 'bans'
  | 'kicks'
  | 'channelDeletes'
  | 'roleDeletes'
  | 'channelCreates'
  | 'roleCreates'
  | 'permissionChanges'
  | 'webhookChanges';
