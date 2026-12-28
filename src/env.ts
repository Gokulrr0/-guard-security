import 'dotenv/config';
import path from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  DISCORD_TOKEN: z.string().min(1, 'DISCORD_TOKEN is required'),
  DISCORD_CLIENT_ID: z.string().regex(/^\d{17,20}$/, 'DISCORD_CLIENT_ID must be a Discord application ID'),
  DISCORD_CLIENT_SECRET: z.string().min(1, 'DISCORD_CLIENT_SECRET is required'),
  DASHBOARD_URL: z.string().url().default('http://localhost:3000'),
  DASHBOARD_SESSION_SECRET: z.string().min(32, 'DASHBOARD_SESSION_SECRET must be at least 32 characters'),
  COMMAND_GUILD_ID: z.string().regex(/^\d{17,20}$/).optional().or(z.literal('')),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_PATH: z.string().min(1).default('./data/guard.db'),
  LOG_LEVEL: z.string().default('info'),
  DISCORD_INVITE_URL: z.string().url().optional().or(z.literal('')),
});

export interface AppEnv {
  discordToken: string;
  discordClientId: string;
  discordClientSecret: string;
  dashboardUrl: string;
  sessionSecret: string;
  commandGuildId: string;
  port: number;
  host: string;
  nodeEnv: 'development' | 'test' | 'production';
  databasePath: string;
  logLevel: string;
  inviteUrl: string;
  isProduction: boolean;
}

let cached: AppEnv | null = null;

export function loadEnv(force = false): AppEnv {
  if (cached && !force) return cached;
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `  - ${issue.path.join('.') || 'environment'}: ${issue.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}\nCopy .env.example to .env and fill in the required values.`);
  }
  const data = result.data;
  const dashboardUrl = data.DASHBOARD_URL.replace(/\/$/, '');
  const fallbackInvite = `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(data.DISCORD_CLIENT_ID)}&scope=bot%20applications.commands&permissions=${permissionInteger()}`;
  cached = {
    discordToken: data.DISCORD_TOKEN,
    discordClientId: data.DISCORD_CLIENT_ID,
    discordClientSecret: data.DISCORD_CLIENT_SECRET,
    dashboardUrl,
    sessionSecret: data.DASHBOARD_SESSION_SECRET,
    commandGuildId: data.COMMAND_GUILD_ID || '',
    port: data.PORT,
    host: data.HOST,
    nodeEnv: data.NODE_ENV,
    databasePath: path.resolve(process.cwd(), data.DATABASE_PATH),
    logLevel: data.LOG_LEVEL,
    inviteUrl: data.DISCORD_INVITE_URL || fallbackInvite,
    isProduction: data.NODE_ENV === 'production',
  };
  return cached;
}

// ViewChannels(1024) + SendMessages(2048) + EmbedLinks(16384) + AttachFiles(32768)
// + ReadMessageHistory(65536) + ManageMessages(8192) + AddReactions(64)
// + KickMembers(2) + BanMembers(4) + ManageRoles(268435456) + ModerateMembers(1099511627776)
// + ViewAuditLog(128) — deliberately excludes Administrator.
function permissionInteger(): string {
  return (
    1024n +
    2048n +
    16384n +
    32768n +
    65536n +
    8192n +
    64n +
    2n +
    4n +
    268435456n +
    1099511627776n +
    128n
  ).toString();
}
