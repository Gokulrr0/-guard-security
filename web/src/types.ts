import type { SessionView } from '../../src/shared/types';

export type { GuildConfig, GuildConfigInput, AntiNukeMetric } from '../../src/config/schema';
export type {
  ApiUser,
  SessionView,
  ManagedGuild,
  ConfigEnvelope,
  LogCategory,
  LogSeverity,
  AuditLogEntry,
  ModerationCase,
  QuarantineRecord,
  LockdownState,
  OverviewResponse,
  GuildMetadata,
  PaginatedLogs,
  PaginatedCases,
} from '../../src/shared/types';

export type Section = 'overview' | 'security' | 'automod' | 'moderation' | 'logs' | 'cases';

export interface AuthContextValue {
  session: SessionView;
  logout: () => Promise<void>;
  loggingOut: boolean;
}
