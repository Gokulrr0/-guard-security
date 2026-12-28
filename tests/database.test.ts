import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppDatabase, ConfigConflictError } from '../src/database';
import { guildConfigSchema } from '../src/config/schema';

const GUILD = '123456789012345678';
const OTHER_GUILD = '223456789012345678';

describe('AppDatabase', () => {
  const databases: AppDatabase[] = [];
  const createDb = () => {
    const db = new AppDatabase(':memory:');
    databases.push(db);
    return db;
  };

  const tempDirs: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    while (databases.length) databases.pop()?.close();
    while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  it('enforces optimistic config versions and validates payloads', () => {
    const db = createDb();
    expect(db.getConfigEnvelope(GUILD).version).toBe(0);
    const first = db.saveConfig(GUILD, { antiNuke: { bansThreshold: 4 } }, 0);
    expect(first.version).toBe(1);
    expect(first.config.antiNuke.bansThreshold).toBe(4);
    expect(first.config.antiNuke.roleDeletesThreshold).toBe(guildConfigSchema.parse({}).antiNuke.roleDeletesThreshold);

    expect(() => db.saveConfig(GUILD, { antiNuke: { bansThreshold: 9 } }, 0)).toThrow(ConfigConflictError);
    expect(db.getConfigEnvelope(GUILD).config.antiNuke.bansThreshold).toBe(4);
    expect(() => db.saveConfig(GUILD, { antiNuke: { bansThreshold: -1 } }, 1)).toThrow();
  });

  it('merges partial config patches without resetting omitted settings to defaults', () => {
    const db = createDb();
    db.saveConfig(GUILD, { antiNuke: { bansThreshold: 7 }, automod: { maxMentions: 12 } }, 0);
    const second = db.saveConfig(GUILD, { antiRaid: { joinThreshold: 20 } }, 1);
    expect(second.config.antiNuke.bansThreshold).toBe(7);
    expect(second.config.automod.maxMentions).toBe(12);
    expect(second.config.antiRaid.joinThreshold).toBe(20);
    expect(second.version).toBe(2);
    expect(() => db.saveConfig(GUILD, 'not-an-object', 2)).toThrow();
  });

  it('migrates legacy quarantine tables non-destructively and tracks applied quarantine roles', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-legacy-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'legacy.db');
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE quarantines (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        previous_roles_json TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (guild_id, user_id)
      );
    `);
    legacy.prepare(`INSERT INTO quarantines (guild_id, user_id, previous_roles_json, reason, created_at, active) VALUES (?, ?, ?, ?, ?, 1)`)
      .run(GUILD, '333456789012345678', JSON.stringify(['555555555555555555']), 'legacy', Date.now());
    legacy.close();

    const db = new AppDatabase(file);
    databases.push(db);
    const migrated = db.getQuarantine(GUILD, '333456789012345678')!;
    expect(migrated.active).toBe(true);
    expect(migrated.previousRoleIds).toEqual(['555555555555555555']);
    expect(migrated.quarantineRoleIds).toEqual([]);

    const updated = db.saveQuarantine({
      guildId: GUILD,
      userId: '333456789012345678',
      previousRoleIds: ['666666666666666666'],
      quarantineRoleIds: ['777777777777777777'],
      reason: 're-quarantined with override',
    });
    // Original previous roles survive repeat quarantine; applied quarantine roles accumulate for exact cleanup.
    expect(updated.previousRoleIds).toEqual(['555555555555555555']);
    expect(updated.quarantineRoleIds).toEqual(['777777777777777777']);
  });

  it('escapes SQL LIKE wildcards in search queries and expires lockdowns atomically', () => {
    const db = createDb();
    db.addLog({ guildId: GUILD, category: 'moderation', action: 'case_warn', severity: 'info', reason: '100% sure' });
    db.addLog({ guildId: GUILD, category: 'moderation', action: 'case_warn', severity: 'info', reason: 'nothing special' });
    expect(db.listLogs({ guildId: GUILD, search: '100%' }).total).toBe(1);
    expect(db.listLogs({ guildId: GUILD, search: '%' }).total).toBe(1); // literal % in "100% sure" only
    expect(db.listLogs({ guildId: GUILD, search: 'cas_' }).total).toBe(0); // literal "cas_" matches nothing; unescaped _ wildcard would match "case_warn" (2 rows)
    expect(db.listLogs({ guildId: GUILD, search: 'special' }).total).toBe(1);

    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    db.setLockdown(GUILD, true, 'temp', Date.now() + 10_000, 'admin');
    expect(db.expireLockdownIfDue(GUILD)).toBe(false);
    expect(db.listActiveLockdowns()).toHaveLength(1);
    vi.advanceTimersByTime(10_001);
    expect(db.expireLockdownIfDue(GUILD)).toBe(true);
    expect(db.expireLockdownIfDue(GUILD)).toBe(false);
    expect(db.getLockdown(GUILD).enabled).toBe(false);
  });

  it('persists and filters audit logs without cross-guild leakage', () => {
    const db = createDb();
    db.addLog({ guildId: GUILD, category: 'security', action: 'anti_nuke_triggered', severity: 'critical', actorTag: 'Mallory', reason: 'burst' });
    db.addLog({ guildId: GUILD, category: 'moderation', action: 'case_warn', severity: 'info', actorTag: 'Mod', reason: 'spam' });
    db.addLog({ guildId: OTHER_GUILD, category: 'security', action: 'anti_nuke_triggered', severity: 'critical', actorTag: 'Other' });

    expect(db.listLogs({ guildId: GUILD }).total).toBe(2);
    expect(db.listLogs({ guildId: GUILD, category: 'security' }).total).toBe(1);
    expect(db.listLogs({ guildId: GUILD, severity: 'critical' }).total).toBe(1);
    expect(db.listLogs({ guildId: GUILD, search: 'mallory' }).total).toBe(1);
    expect(db.listLogs({ guildId: GUILD, limit: 1, offset: 1 }).items).toHaveLength(1);
  });

  it('records and revokes warnings scoped to their guild', () => {
    const db = createDb();
    const warn = db.addCase({ guildId: GUILD, action: 'warn', userId: '333456789012345678', moderatorId: '443456789012345678', reason: 'first' });
    db.addCase({ guildId: OTHER_GUILD, action: 'warn', userId: '333456789012345678', moderatorId: '443456789012345678', reason: 'other guild' });
    expect(db.countActiveWarnings(GUILD, warn.userId)).toBe(1);
    expect(db.revokeWarningCase(OTHER_GUILD, warn.id)).toBeNull();
    expect(db.revokeWarningCase(GUILD, warn.id)?.active).toBe(false);
    expect(db.revokeWarningCase(GUILD, warn.id)).toBeNull();
    expect(db.countActiveWarnings(GUILD, warn.userId)).toBe(0);
  });

  it('keeps the original role snapshot when quarantine is repeated', () => {
    const db = createDb();
    const userId = '333456789012345678';
    db.saveQuarantine({ guildId: GUILD, userId, previousRoleIds: ['role-a', 'role-b'], reason: 'first' });
    db.saveQuarantine({ guildId: GUILD, userId, previousRoleIds: ['quarantine-role'], reason: 'second' });
    const current = db.getQuarantine(GUILD, userId)!;
    expect(current.active).toBe(true);
    expect(current.previousRoleIds).toEqual(['role-a', 'role-b']);
    expect(current.reason).toBe('second');
    expect(db.listActiveQuarantines(GUILD)).toHaveLength(1);
    expect(db.releaseQuarantine(GUILD, userId)?.active).toBe(false);
    expect(db.releaseQuarantine(GUILD, userId)).toBeNull();
  });

  it('expires timed lockdowns automatically when read', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const db = createDb();
    db.setLockdown(GUILD, true, 'test', Date.now() + 60_000, 'admin');
    expect(db.getLockdown(GUILD).enabled).toBe(true);
    vi.advanceTimersByTime(60_001);
    expect(db.getLockdown(GUILD).enabled).toBe(false);
  });

  it('expires sessions and deletes them on read', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const db = createDb();
    db.saveSession({
      id: 'session-id',
      user: { id: '123456789012345678', username: 'u', globalName: null, avatar: null },
      csrfToken: 'csrf',
      encryptedTokens: 'encrypted',
      expiresAt: Date.now() + 1000,
      createdAt: Date.now(),
    });
    expect(db.getSession('session-id')).not.toBeNull();
    vi.advanceTimersByTime(1001);
    expect(db.getSession('session-id')).toBeNull();
  });
});
