import type { GuildConfig } from '../config/schema';

export interface ApiUser {
  id: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
}

export interface SessionView {
  authenticated: boolean;
  user?: ApiUser;
  csrfToken?: string;
}

export interface ManagedGuild {
  id: string;
  name: string;
  icon: string | null;
  iconUrl: string | null;
  owner: boolean;
  botPresent: boolean;
}

export interface ConfigEnvelope {
  config: GuildConfig;
  version: number;
  updatedAt: number;
}

export type LogCategory = 'moderation' | 'security' | 'automod' | 'system' | 'dashboard';
export type LogSeverity = 'info' | 'success' | 'warning' | 'critical';

export interface AuditLogEntry {
  id: number;
  guildId: string;
  category: LogCategory;
  action: string;
  severity: LogSeverity;
  actorId: string | null;
  actorTag: string | null;
  targetId: string | null;
  targetTag: string | null;
  reason: string | null;
  details: Record<string, unknown>;
  createdAt: number;
}

export interface ModerationCase {
  id: number;
  guildId: string;
  action: string;
  userId: string;
  userTag: string | null;
  moderatorId: string;
  moderatorTag: string | null;
  reason: string;
  active: boolean;
  metadata: Record<string, unknown>;
  createdAt: number;
}

export interface QuarantineRecord {
  guildId: string;
  userId: string;
  previousRoleIds: string[];
  quarantineRoleIds?: string[];
  reason: string;
  createdAt: number;
  active: boolean;
}

export interface LockdownState {
  enabled: boolean;
  reason: string;
  endsAt: number | null;
  updatedBy: string | null;
}

export interface OverviewResponse {
  guild: {
    id: string;
    name: string;
    iconUrl: string | null;
    memberCount: number;
    channelCount: number;
    roleCount: number;
  };
  config: ConfigEnvelope;
  securityScore: number;
  securityChecks: Array<{ label: string; passed: boolean; detail: string }>;
  lockdown: LockdownState;
  stats: {
    casesTotal: number;
    activeWarnings: number;
    securityEvents24h: number;
    automodActions24h: number;
    activeQuarantines: number;
  };
  activity: Array<{ date: string; count: number }>;
  recentLogs: AuditLogEntry[];
  botHealth: {
    online: boolean;
    latencyMs: number;
    highestRoleName: string;
    canManageRoles: boolean;
    canBanMembers: boolean;
    canKickMembers: boolean;
    canModerateMembers: boolean;
    canViewAuditLog: boolean;
    missingRecommendedPermissions: string[];
  };
}

export interface GuildMetadata {
  channels: Array<{ id: string; name: string; type: string }>;
  roles: Array<{ id: string; name: string; color: string; position: number; managed: boolean }>;
}

export interface PaginatedLogs {
  items: AuditLogEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface PaginatedCases {
  items: ModerationCase[];
  total: number;
  limit: number;
  offset: number;
}
