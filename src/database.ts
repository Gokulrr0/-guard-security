import type { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { ZodError, ZodIssueCode } from 'zod';
import { guildConfigSchema, type GuildConfig } from './config/schema';
import type {
  ApiUser,
  AuditLogEntry,
  LockdownState,
  LogCategory,
  LogSeverity,
  ModerationCase,
  PaginatedCases,
  PaginatedLogs,
  QuarantineRecord,
} from './shared/types';

interface ConfigRow {
  guild_id: string;
  config_json: string;
  version: number;
  updated_at: number;
}

interface LogRow {
  id: number;
  guild_id: string;
  category: string;
  action: string;
  severity: string;
  actor_id: string | null;
  actor_tag: string | null;
  target_id: string | null;
  target_tag: string | null;
  reason: string | null;
  details_json: string;
  created_at: number;
}

interface CaseRow {
  id: number;
  guild_id: string;
  action: string;
  user_id: string;
  user_tag: string | null;
  moderator_id: string;
  moderator_tag: string | null;
  reason: string;
  active: number;
  metadata_json: string;
  created_at: number;
}

interface QuarantineRow {
  guild_id: string;
  user_id: string;
  previous_roles_json: string;
  quarantine_role_ids_json?: string;
  reason: string;
  created_at: number;
  active: number;
}

export interface NewLog {
  guildId: string;
  category: LogCategory;
  action: string;
  severity?: LogSeverity;
  actorId?: string | null;
  actorTag?: string | null;
  targetId?: string | null;
  targetTag?: string | null;
  reason?: string | null;
  details?: Record<string, unknown>;
  createdAt?: number;
}

export interface NewCase {
  guildId: string;
  action: string;
  userId: string;
  userTag?: string | null;
  moderatorId: string;
  moderatorTag?: string | null;
  reason: string;
  active?: boolean;
  metadata?: Record<string, unknown>;
}

export interface SessionRecord {
  id: string;
  user: ApiUser;
  csrfToken: string;
  encryptedTokens: string;
  expiresAt: number;
  createdAt: number;
}

export class ConfigConflictError extends Error {
  constructor(public currentVersion: number) {
    super('Configuration changed elsewhere. Reload the latest version before saving.');
    this.name = 'ConfigConflictError';
  }
}

function safeJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function safeJsonArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function mapLog(row: LogRow): AuditLogEntry {
  return {
    id: row.id,
    guildId: row.guild_id,
    category: row.category as LogCategory,
    action: row.action,
    severity: row.severity as LogSeverity,
    actorId: row.actor_id,
    actorTag: row.actor_tag,
    targetId: row.target_id,
    targetTag: row.target_tag,
    reason: row.reason,
    details: safeJsonObject(row.details_json),
    createdAt: row.created_at,
  };
}

function mapCase(row: CaseRow): ModerationCase {
  return {
    id: row.id,
    guildId: row.guild_id,
    action: row.action,
    userId: row.user_id,
    userTag: row.user_tag,
    moderatorId: row.moderator_id,
    moderatorTag: row.moderator_tag,
    reason: row.reason,
    active: Boolean(row.active),
    metadata: safeJsonObject(row.metadata_json),
    createdAt: row.created_at,
  };
}

function mapQuarantine(row: QuarantineRow): QuarantineRecord {
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    previousRoleIds: safeJsonArray(row.previous_roles_json),
    quarantineRoleIds: safeJsonArray(row.quarantine_role_ids_json ?? '[]'),
    reason: row.reason,
    createdAt: row.created_at,
    active: Boolean(row.active),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function deepMerge(base: Record<string, unknown>, patch: unknown): Record<string, unknown> {
  if (!isPlainObject(patch)) return structuredClone(base);
  const result: Record<string, unknown> = structuredClone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (isPlainObject(value) && isPlainObject(result[key])) result[key] = deepMerge(result[key] as Record<string, unknown>, value);
    else result[key] = value;
  }
  return result;
}

function likePattern(raw: string): string {
  const escaped = raw.trim().slice(0, 100).replace(/[\\%_]/g, (ch) => `\\${ch}`);
  return `%${escaped}%`;
}

export class AppDatabase {
  readonly db: DatabaseSync;

  constructor(databasePath: string) {
    if (databasePath !== ':memory:') fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    // Runtime CommonJS load also works with test runners whose builtin list predates node:sqlite.
    const { DatabaseSync: SqliteDatabase } = require('node:sqlite') as typeof import('node:sqlite');
    this.db = new SqliteDatabase(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS guild_configs (
        guild_id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS moderation_cases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        action TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_tag TEXT,
        moderator_id TEXT NOT NULL,
        moderator_tag TEXT,
        reason TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cases_guild_created ON moderation_cases(guild_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_cases_guild_user ON moderation_cases(guild_id, user_id, active);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        category TEXT NOT NULL,
        action TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'info',
        actor_id TEXT,
        actor_tag TEXT,
        target_id TEXT,
        target_tag TEXT,
        reason TEXT,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_logs_guild_created ON audit_logs(guild_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_logs_guild_category ON audit_logs(guild_id, category, created_at DESC);

      CREATE TABLE IF NOT EXISTS quarantines (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        previous_roles_json TEXT NOT NULL,
        quarantine_role_ids_json TEXT NOT NULL DEFAULT '[]',
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_quarantines_active ON quarantines(guild_id, active);

      CREATE TABLE IF NOT EXISTS lockdowns (
        guild_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        reason TEXT NOT NULL DEFAULT '',
        ends_at INTEGER,
        updated_by TEXT
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_json TEXT NOT NULL,
        csrf_token TEXT NOT NULL,
        encrypted_tokens TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
    `);

    // Non-destructive column migration for databases created before quarantine_role_ids_json existed.
    const quarantineColumns = this.db.prepare('PRAGMA table_info(quarantines)').all() as unknown as Array<{ name: string }>;
    if (!quarantineColumns.some((column) => column.name === 'quarantine_role_ids_json')) {
      this.db.exec("ALTER TABLE quarantines ADD COLUMN quarantine_role_ids_json TEXT NOT NULL DEFAULT '[]'");
    }
  }

  getConfigEnvelope(guildId: string) {
    const row = this.db.prepare('SELECT * FROM guild_configs WHERE guild_id = ?').get(guildId) as unknown as ConfigRow | undefined;
    if (!row) {
      return {
        config: guildConfigSchema.parse({}),
        version: 0,
        updatedAt: 0,
      };
    }
    let parsed: GuildConfig;
    try {
      parsed = guildConfigSchema.parse(JSON.parse(row.config_json));
    } catch {
      parsed = guildConfigSchema.parse({});
    }
    return { config: parsed, version: row.version, updatedAt: row.updated_at };
  }

  saveConfig(guildId: string, input: unknown, expectedVersion: number): ReturnType<AppDatabase['getConfigEnvelope']> {
    const current = this.getConfigEnvelope(guildId);
    if (current.version !== expectedVersion) throw new ConfigConflictError(current.version);
    if (!isPlainObject(input)) throw new ZodError([{ code: ZodIssueCode.custom, message: 'Configuration must be a JSON object.', path: [] }]);
    // Merge partial sections onto current settings so omitted fields are preserved, not reset to defaults.
    // Validate AFTER merging so Zod field defaults never overwrite existing non-default settings.
    const merged = deepMerge(current.config as unknown as Record<string, unknown>, input);
    const config = guildConfigSchema.parse(merged);
    const now = Date.now();
    const nextVersion = current.version + 1;
    this.db.prepare(`
      INSERT INTO guild_configs (guild_id, config_json, version, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(guild_id) DO UPDATE SET config_json = excluded.config_json, version = excluded.version, updated_at = excluded.updated_at
    `).run(guildId, JSON.stringify(config), nextVersion, now);
    return { config, version: nextVersion, updatedAt: now };
  }

  addLog(input: NewLog): AuditLogEntry {
    const createdAt = input.createdAt ?? Date.now();
    const result = this.db.prepare(`
      INSERT INTO audit_logs (guild_id, category, action, severity, actor_id, actor_tag, target_id, target_tag, reason, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.guildId,
      input.category,
      input.action,
      input.severity ?? 'info',
      input.actorId ?? null,
      input.actorTag ?? null,
      input.targetId ?? null,
      input.targetTag ?? null,
      input.reason ?? null,
      JSON.stringify(input.details ?? {}),
      createdAt,
    );
    return this.getLogById(Number(result.lastInsertRowid))!;
  }

  getLogById(id: number): AuditLogEntry | null {
    const row = this.db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(id) as unknown as LogRow | undefined;
    return row ? mapLog(row) : null;
  }

  listLogs(options: {
    guildId: string;
    limit?: number;
    offset?: number;
    category?: string;
    severity?: string;
    search?: string;
  }): PaginatedLogs {
    const limit = Math.min(100, Math.max(1, options.limit ?? 50));
    const offset = Math.max(0, options.offset ?? 0);
    const where: string[] = ['guild_id = ?'];
    const params: Array<string | number> = [options.guildId];
    const categories: LogCategory[] = ['moderation', 'security', 'automod', 'system', 'dashboard'];
    const severities: LogSeverity[] = ['info', 'success', 'warning', 'critical'];
    if (options.category && categories.includes(options.category as LogCategory)) {
      where.push('category = ?');
      params.push(options.category);
    }
    if (options.severity && severities.includes(options.severity as LogSeverity)) {
      where.push('severity = ?');
      params.push(options.severity);
    }
    if (options.search?.trim()) {
      where.push("(action LIKE ? ESCAPE '\\' OR actor_tag LIKE ? ESCAPE '\\' OR target_tag LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\' OR target_id LIKE ? ESCAPE '\\')");
      const term = likePattern(options.search);
      params.push(term, term, term, term, term);
    }
    const whereSql = where.join(' AND ');
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS count FROM audit_logs WHERE ${whereSql}`).get(...params) as unknown as { count: number };
    const rows = this.db
      .prepare(`SELECT * FROM audit_logs WHERE ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as LogRow[];
    return { items: rows.map(mapLog), total: Number(totalRow.count), limit, offset };
  }

  addCase(input: NewCase): ModerationCase {
    const result = this.db.prepare(`
      INSERT INTO moderation_cases (guild_id, action, user_id, user_tag, moderator_id, moderator_tag, reason, active, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.guildId,
      input.action,
      input.userId,
      input.userTag ?? null,
      input.moderatorId,
      input.moderatorTag ?? null,
      input.reason.slice(0, 1000) || 'No reason provided',
      input.active === false ? 0 : 1,
      JSON.stringify(input.metadata ?? {}),
      Date.now(),
    );
    return this.getCaseById(Number(result.lastInsertRowid))!;
  }

  getCaseById(id: number): ModerationCase | null {
    const row = this.db.prepare('SELECT * FROM moderation_cases WHERE id = ?').get(id) as unknown as CaseRow | undefined;
    return row ? mapCase(row) : null;
  }

  listCases(options: { guildId: string; limit?: number; offset?: number; action?: string; search?: string }): PaginatedCases {
    const limit = Math.min(100, Math.max(1, options.limit ?? 25));
    const offset = Math.max(0, options.offset ?? 0);
    const where = ['guild_id = ?'];
    const params: Array<string | number> = [options.guildId];
    if (options.action?.trim()) {
      where.push('action = ?');
      params.push(options.action.trim().slice(0, 40));
    }
    if (options.search?.trim()) {
      where.push("(user_id LIKE ? ESCAPE '\\' OR user_tag LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\' OR CAST(id AS TEXT) LIKE ? ESCAPE '\\')");
      const term = likePattern(options.search);
      params.push(term, term, term, term);
    }
    const whereSql = where.join(' AND ');
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS count FROM moderation_cases WHERE ${whereSql}`).get(...params) as unknown as { count: number };
    const rows = this.db
      .prepare(`SELECT * FROM moderation_cases WHERE ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as CaseRow[];
    return { items: rows.map(mapCase), total: Number(totalRow.count), limit, offset };
  }

  revokeWarningCase(guildId: string, caseId: number): ModerationCase | null {
    const row = this.db.prepare('SELECT * FROM moderation_cases WHERE id = ? AND guild_id = ?').get(caseId, guildId) as unknown as CaseRow | undefined;
    if (!row || row.action !== 'warn' || !row.active) return null;
    this.db.prepare('UPDATE moderation_cases SET active = 0 WHERE id = ? AND guild_id = ?').run(caseId, guildId);
    return this.getCaseById(caseId);
  }

  listActiveWarnings(guildId: string, userId: string, limit = 10): ModerationCase[] {
    const safeLimit = Math.min(100, Math.max(1, limit));
    const rows = this.db.prepare("SELECT * FROM moderation_cases WHERE guild_id = ? AND user_id = ? AND action = 'warn' AND active = 1 ORDER BY id DESC LIMIT ?")
      .all(guildId, userId, safeLimit) as unknown as CaseRow[];
    return rows.map(mapCase);
  }

  countActiveWarnings(guildId: string, userId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM moderation_cases WHERE guild_id = ? AND user_id = ? AND action = 'warn' AND active = 1")
      .get(guildId, userId) as unknown as { count: number };
    return Number(row.count);
  }

  saveQuarantine(input: { guildId: string; userId: string; previousRoleIds: string[]; reason: string; quarantineRoleIds?: string[] }): QuarantineRecord {
    const existing = this.getQuarantine(input.guildId, input.userId);
    const roles = existing?.active ? existing.previousRoleIds : input.previousRoleIds;
    const quarantineRoleIds = [
      ...(existing?.active ? existing.quarantineRoleIds ?? [] : []),
      ...(input.quarantineRoleIds ?? []),
    ];
    const createdAt = existing?.active ? existing.createdAt : Date.now();
    this.db.prepare(`
      INSERT INTO quarantines (guild_id, user_id, previous_roles_json, quarantine_role_ids_json, reason, created_at, active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(guild_id, user_id) DO UPDATE SET
        previous_roles_json = excluded.previous_roles_json,
        quarantine_role_ids_json = excluded.quarantine_role_ids_json,
        reason = excluded.reason,
        created_at = excluded.created_at,
        active = 1
    `).run(
      input.guildId,
      input.userId,
      JSON.stringify([...new Set(roles)]),
      JSON.stringify([...new Set(quarantineRoleIds)]),
      input.reason.slice(0, 500),
      createdAt,
    );
    return this.getQuarantine(input.guildId, input.userId)!;
  }

  getQuarantine(guildId: string, userId: string): QuarantineRecord | null {
    const row = this.db.prepare('SELECT * FROM quarantines WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as unknown as QuarantineRow | undefined;
    return row ? mapQuarantine(row) : null;
  }

  releaseQuarantine(guildId: string, userId: string): QuarantineRecord | null {
    const current = this.getQuarantine(guildId, userId);
    if (!current?.active) return null;
    this.db.prepare('UPDATE quarantines SET active = 0 WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
    return this.getQuarantine(guildId, userId);
  }

  listActiveQuarantines(guildId: string): QuarantineRecord[] {
    const rows = this.db.prepare('SELECT * FROM quarantines WHERE guild_id = ? AND active = 1 ORDER BY created_at DESC LIMIT 200')
      .all(guildId) as unknown as QuarantineRow[];
    return rows.map(mapQuarantine);
  }

  getLockdown(guildId: string): LockdownState {
    const row = this.db.prepare('SELECT * FROM lockdowns WHERE guild_id = ?').get(guildId) as unknown as
      | { enabled: number; reason: string; ends_at: number | null; updated_by: string | null }
      | undefined;
    if (!row) return { enabled: false, reason: '', endsAt: null, updatedBy: null };
    if (row.enabled && row.ends_at !== null && row.ends_at <= Date.now()) {
      this.setLockdown(guildId, false, '', null, row.updated_by);
      return { enabled: false, reason: '', endsAt: null, updatedBy: row.updated_by };
    }
    return {
      enabled: Boolean(row.enabled),
      reason: row.reason,
      endsAt: row.ends_at,
      updatedBy: row.updated_by,
    };
  }

  listActiveLockdowns(): Array<{ guildId: string } & LockdownState> {
    const now = Date.now();
    this.db.prepare('UPDATE lockdowns SET enabled = 0, ends_at = NULL WHERE enabled = 1 AND ends_at IS NOT NULL AND ends_at <= ?').run(now);
    const rows = this.db.prepare('SELECT * FROM lockdowns WHERE enabled = 1').all() as unknown as Array<{
      guild_id: string; reason: string; ends_at: number | null; updated_by: string | null;
    }>;
    return rows.map((row) => ({
      guildId: row.guild_id,
      enabled: true,
      reason: row.reason,
      endsAt: row.ends_at,
      updatedBy: row.updated_by,
    }));
  }

  /** Atomically disables a due timed lockdown and reports whether this caller transitioned it. */
  expireLockdownIfDue(guildId: string): boolean {
    const result = this.db.prepare(`
      UPDATE lockdowns SET enabled = 0, reason = '', ends_at = NULL
      WHERE guild_id = ? AND enabled = 1 AND ends_at IS NOT NULL AND ends_at <= ?
    `).run(guildId, Date.now());
    return Number(result.changes) > 0;
  }

  setLockdown(guildId: string, enabled: boolean, reason: string, endsAt: number | null, updatedBy: string | null): LockdownState {
    this.db.prepare(`
      INSERT INTO lockdowns (guild_id, enabled, reason, ends_at, updated_by)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(guild_id) DO UPDATE SET enabled = excluded.enabled, reason = excluded.reason, ends_at = excluded.ends_at, updated_by = excluded.updated_by
    `).run(guildId, enabled ? 1 : 0, reason.slice(0, 500), endsAt, updatedBy);
    return this.getLockdown(guildId);
  }

  getDashboardStats(guildId: string) {
    const since = Date.now() - 86_400_000;
    const totalRow = this.db.prepare('SELECT COUNT(*) AS count FROM moderation_cases WHERE guild_id = ?').get(guildId) as unknown as { count: number };
    const warningsRow = this.db.prepare("SELECT COUNT(*) AS count FROM moderation_cases WHERE guild_id = ? AND action = 'warn' AND active = 1").get(guildId) as unknown as { count: number };
    const securityRow = this.db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE guild_id = ? AND category = 'security' AND created_at >= ?").get(guildId, since) as unknown as { count: number };
    const automodRow = this.db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE guild_id = ? AND category = 'automod' AND created_at >= ?").get(guildId, since) as unknown as { count: number };
    const quarantineRow = this.db.prepare('SELECT COUNT(*) AS count FROM quarantines WHERE guild_id = ? AND active = 1').get(guildId) as unknown as { count: number };
    return {
      casesTotal: Number(totalRow.count),
      activeWarnings: Number(warningsRow.count),
      securityEvents24h: Number(securityRow.count),
      automodActions24h: Number(automodRow.count),
      activeQuarantines: Number(quarantineRow.count),
    };
  }

  getActivity(guildId: string, days = 7): Array<{ date: string; count: number }> {
    const safeDays = Math.min(31, Math.max(1, Math.floor(days)));
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const start = today.getTime() - (safeDays - 1) * 86_400_000;
    const rows = this.db.prepare(`
      SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS day, COUNT(*) AS count
      FROM audit_logs
      WHERE guild_id = ? AND created_at >= ? AND category IN ('moderation', 'security', 'automod')
      GROUP BY day
    `).all(guildId, start) as unknown as Array<{ day: string; count: number }>;
    const map = new Map(rows.map((row) => [row.day, Number(row.count)]));
    return Array.from({ length: safeDays }, (_, index) => {
      const date = new Date(start + index * 86_400_000).toISOString().slice(0, 10);
      return { date, count: map.get(date) ?? 0 };
    });
  }

  saveSession(session: SessionRecord): void {
    this.db.prepare(`
      INSERT INTO sessions (id, user_json, csrf_token, encrypted_tokens, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET user_json = excluded.user_json, encrypted_tokens = excluded.encrypted_tokens, expires_at = excluded.expires_at
    `).run(session.id, JSON.stringify(session.user), session.csrfToken, session.encryptedTokens, session.expiresAt, session.createdAt);
  }

  getSession(id: string): SessionRecord | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as unknown as
      | { id: string; user_json: string; csrf_token: string; encrypted_tokens: string; expires_at: number; created_at: number }
      | undefined;
    if (!row) return null;
    if (row.expires_at <= Date.now()) {
      this.deleteSession(id);
      return null;
    }
    try {
      return {
        id: row.id,
        user: JSON.parse(row.user_json) as ApiUser,
        csrfToken: row.csrf_token,
        encryptedTokens: row.encrypted_tokens,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
      };
    } catch {
      return null;
    }
  }

  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  cleanupSessions(): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  }

  close(): void {
    this.db.close();
  }
}
