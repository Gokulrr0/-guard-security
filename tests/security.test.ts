import { EventEmitter } from 'node:events';
import { AuditLogEvent, Collection, PermissionFlagsBits } from 'discord.js';
import { hasDangerousOverwriteChange } from '../src/security/permissions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Guild } from 'discord.js';
import { AppDatabase } from '../src/database';
import { AuditAttributor } from '../src/security/attribution';
import { AntiNukeService, entryAddsAnyRole, isDangerousRolePermissionEntry } from '../src/security/antiNuke';
import { SlidingWindowCounter } from '../src/security/window';
import type { AuditService } from '../src/services/audit';
import type { LockdownService } from '../src/services/lockdown';
import type { ModerationService } from '../src/services/moderation';

const GUILD_ID = '123456789012345678';
const OWNER_ID = '999999999999999999';
const BOT_ID = '888888888888888888';
const ACTOR_A = '111111111111111111';
const ACTOR_B = '222222222222222222';
const TRUSTED = '333333333333333333';
const ROLE_DANGEROUS = '444444444444444444';
const ROLE_NORMAL = '555555555555555555';

function makeAuditMock() {
  return {
    record: vi.fn(),
    events: new EventEmitter(),
    sendSecurityAlert: vi.fn().mockResolvedValue(true),
  };
}

describe('AntiNukeService thresholds and exemptions', () => {
  const dbs: AppDatabase[] = [];

  afterEach(() => {
    vi.useRealTimers();
    while (dbs.length) dbs.pop()?.close();
  });

  function setup(punishment: 'ban' | 'remove_roles' | 'quarantine' = 'ban', attributorOverride?: AuditAttributor) {
    const db = new AppDatabase(':memory:');
    dbs.push(db);
    const base = db.getConfigEnvelope(GUILD_ID).config;
    db.saveConfig(GUILD_ID, {
      ...base,
      antiNuke: {
        ...base.antiNuke,
        bansThreshold: 3,
        windowSeconds: 10,
        punishment,
        quarantineRoleId: ROLE_DANGEROUS,
        enableLockdownOnTrigger: true,
        trustedUserIds: [TRUSTED],
      },
    }, 0);

    const attributor = attributorOverride ?? {
      find: vi.fn(),
      consume: vi.fn(),
    };
    const audit = makeAuditMock();
    const lockdown = { set: vi.fn(), get: vi.fn().mockReturnValue({ enabled: false }) };
    const moderation = {
      ban: vi.fn().mockResolvedValue({}),
      quarantine: vi.fn().mockResolvedValue({ skippedRoleIds: [] }),
      createCase: vi.fn().mockReturnValue({ id: 1 }),
    };
    const service = new AntiNukeService(
      db,
      new SlidingWindowCounter(),
      attributor as unknown as AuditAttributor,
      audit as unknown as AuditService,
      lockdown as unknown as LockdownService,
      moderation as unknown as ModerationService,
    );

    const guild = {
      id: GUILD_ID,
      ownerId: OWNER_ID,
      client: {
        user: { id: BOT_ID, tag: 'Guard#0001' },
        users: { fetch: vi.fn().mockResolvedValue({ tag: 'Actor' }) },
      },
      members: { fetch: vi.fn().mockRejectedValue(new Error('No member mock')) },
      fetchAuditLogs: vi.fn(),
    } as unknown as Guild;

    const dbThresholdOne = (targetDb: AppDatabase) => {
      const env = targetDb.getConfigEnvelope(GUILD_ID);
      targetDb.saveConfig(GUILD_ID, { antiNuke: { ...env.config.antiNuke, bansThreshold: 1 } }, env.version);
    };

    return { db, service, attributor, audit, lockdown, moderation, guild, dbThresholdOne };
  }

  it('triggers once per actor cooldown and does not combine different actors', async () => {
    const ctx = setup('ban');
    for (let index = 0; index < 4; index++) {
      (ctx.attributor as { find: ReturnType<typeof vi.fn> }).find.mockResolvedValueOnce({ auditId: `audit-${index}`, executorId: ACTOR_A, executorTag: 'Alice', reason: null });
      await ctx.service.handleMetric(ctx.guild, 'bans', `target-${index}`);
    }
    expect(ctx.moderation.ban).toHaveBeenCalledTimes(1);
    expect(ctx.lockdown.set).toHaveBeenCalledTimes(1);

    for (let index = 0; index < 2; index++) {
      (ctx.attributor as { find: ReturnType<typeof vi.fn> }).find.mockResolvedValueOnce({ auditId: `b-${index}`, executorId: ACTOR_B, executorTag: 'Bob', reason: null });
      await ctx.service.handleMetric(ctx.guild, 'bans');
    }
    expect(ctx.moderation.ban).toHaveBeenCalledTimes(1);
  });

  it('sets the 5-minute cooldown only on success and retries failed punishment after a short delay', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    const ctx = setup('ban');
    // Threshold 1 isolates cooldown behavior from window accumulation in processAttributed.
    ctx.dbThresholdOne(ctx.db);
    ctx.moderation.ban.mockRejectedValueOnce(new Error('Missing Permissions')).mockResolvedValue({});

    // First burst fails to ban -> failure cooldown (~30s), manual action alert, lockdown still enabled.
    await ctx.service.processAttributed(ctx.guild, 'bans', { auditId: 'f1', executorId: ACTOR_A, executorTag: 'Alice', reason: null });
    expect(ctx.moderation.ban).toHaveBeenCalledTimes(1);
    expect(ctx.audit.sendSecurityAlert).toHaveBeenCalledWith(GUILD_ID, expect.objectContaining({
      title: expect.stringContaining('Manual Action Required'),
    }));
    expect(ctx.lockdown.set).toHaveBeenCalledTimes(1);

    // Within 30s failure retry window, further events don't hammer Discord ban API.
    await ctx.service.processAttributed(ctx.guild, 'bans', { auditId: 'f2', executorId: ACTOR_A, executorTag: 'Alice', reason: null });
    expect(ctx.moderation.ban).toHaveBeenCalledTimes(1);

    // After 31s (well before 5 minutes), it retries and succeeds.
    vi.advanceTimersByTime(31_000);
    await ctx.service.processAttributed(ctx.guild, 'bans', { auditId: 'f3', executorId: ACTOR_A, executorTag: 'Alice', reason: null });
    expect(ctx.moderation.ban).toHaveBeenCalledTimes(2);

    // Success now starts the 5-minute cooldown.
    await ctx.service.processAttributed(ctx.guild, 'bans', { auditId: 'f4', executorId: ACTOR_A, executorTag: 'Alice', reason: null });
    vi.advanceTimersByTime(60_000);
    await ctx.service.processAttributed(ctx.guild, 'bans', { auditId: 'f5', executorId: ACTOR_A, executorTag: 'Alice', reason: null });
    expect(ctx.moderation.ban).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(4 * 60_000 + 1_000);
    await ctx.service.processAttributed(ctx.guild, 'bans', { auditId: 'f6', executorId: ACTOR_A, executorTag: 'Alice', reason: null });
    expect(ctx.moderation.ban).toHaveBeenCalledTimes(3);
  });

  it('never exempts a configured bot-owner identity implicitly, only guild owner and explicit guild trusted IDs', async () => {
    const ctx = setup('ban');
    for (const actorId of [OWNER_ID, BOT_ID, TRUSTED]) {
      for (let index = 0; index < 4; index++) {
        (ctx.attributor as { find: ReturnType<typeof vi.fn> }).find.mockResolvedValueOnce({ auditId: `${actorId}-${index}`, executorId: actorId, executorTag: 'Actor', reason: null });
        await ctx.service.handleMetric(ctx.guild, 'bans');
      }
    }
    expect(ctx.moderation.ban).not.toHaveBeenCalled();
    expect(ctx.lockdown.set).not.toHaveBeenCalled();
  });

  it('does not double-count ban departures as kicks', async () => {
    const ctx = setup('ban');
    ctx.service.noteBan(GUILD_ID, ACTOR_B);
    await ctx.service.handleMetric(ctx.guild, 'kicks', ACTOR_B, 'BannedUser');
    expect(ctx.attributor.find).not.toHaveBeenCalled();
    expect(ctx.audit.record).not.toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ metric: 'kicks' }) }));
  });

  it('deduplicates repeated webhook audit polls so one webhook edit is never counted twice', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    const ctx = setup('ban');
    const env = ctx.db.getConfigEnvelope(GUILD_ID);
    ctx.db.saveConfig(GUILD_ID, { antiNuke: { ...env.config.antiNuke, webhookChangesThreshold: 2 } }, env.version);
    ctx.service = new AntiNukeService(
      ctx.db,
      new SlidingWindowCounter(),
      new AuditAttributor(),
      ctx.audit as unknown as AuditService,
      ctx.lockdown as unknown as LockdownService,
      ctx.moderation as unknown as ModerationService,
    );
    const webhookEntry = (id: string) => ({
      id,
      createdTimestamp: Date.now(),
      targetId: 'wh-target',
      executorId: ACTOR_A,
      executor: null,
      reason: null,
    }) as never;

    // Simulate the same audit log entry returned by three consecutive WebhooksUpdate poll batches.
    await ctx.service.handleWebhookAuditEntry(ctx.guild, webhookEntry('wh-1'));
    await ctx.service.handleWebhookAuditEntry(ctx.guild, webhookEntry('wh-1'));
    await ctx.service.handleWebhookAuditEntry(ctx.guild, webhookEntry('wh-1'));
    expect(ctx.moderation.ban).not.toHaveBeenCalled();

    // A genuinely distinct second webhook change reaches threshold 2 and triggers punishment once.
    await ctx.service.handleWebhookAuditEntry(ctx.guild, webhookEntry('wh-2'));
    expect(ctx.moderation.ban).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite an existing active lockdown timer when anti-nuke triggers', async () => {
    const ctx = setup('ban');
    (ctx.lockdown.get as ReturnType<typeof vi.fn>).mockReturnValue({ enabled: true, endsAt: Date.now() + 600_000 });
    ctx.dbThresholdOne(ctx.db);
    await ctx.service.processAttributed(ctx.guild, 'bans', { auditId: 'lk-1', executorId: ACTOR_A, executorTag: 'Alice', reason: null });
    expect(ctx.moderation.ban).toHaveBeenCalledTimes(1);
    expect(ctx.lockdown.set).not.toHaveBeenCalled();
  });

  it('filters cosmetic channel overwrite edits out of dangerous permission changes', () => {
    const everyoneId = GUILD_ID;
    const mkChannel = (entries: Array<{ id: string; allow: bigint; deny: bigint }>) => ({
      id: 'chan-1',
      guild: { id: GUILD_ID },
      permissionOverwrites: { cache: new Collection(entries.map((e) => [e.id, { ...e, allow: { bitfield: e.allow }, deny: { bitfield: e.deny } }])) },
    }) as never;

    const base = mkChannel([]);
    // Cosmetic: granting ViewChannel to @everyone or adding a role overwrite for ReadMessageHistory is not dangerous.
    expect(hasDangerousOverwriteChange(base, mkChannel([{ id: everyoneId, allow: PermissionFlagsBits.ViewChannel, deny: 0n }]))).toBe(false);
    expect(hasDangerousOverwriteChange(base, mkChannel([{ id: ROLE_NORMAL, allow: PermissionFlagsBits.ReadMessageHistory, deny: 0n }]))).toBe(false);
    // Dangerous: allowing ManageChannels on a role, or hiding a channel from @everyone.
    expect(hasDangerousOverwriteChange(base, mkChannel([{ id: ROLE_NORMAL, allow: PermissionFlagsBits.ManageChannels, deny: 0n }]))).toBe(true);
    expect(hasDangerousOverwriteChange(base, mkChannel([{ id: everyoneId, allow: 0n, deny: PermissionFlagsBits.ViewChannel }]))).toBe(true);
  });

  it('passes the configured quarantine role override to quarantine punishment', async () => {
    const ctx = setup('quarantine');
    for (let index = 0; index < 3; index++) {
      (ctx.attributor as { find: ReturnType<typeof vi.fn> }).find.mockResolvedValueOnce({ auditId: `q-${index}`, executorId: ACTOR_A, executorTag: 'Alice', reason: null });
      await ctx.service.handleMetric(ctx.guild, 'bans', `t-${index}`);
    }
    expect(ctx.moderation.quarantine).toHaveBeenCalledTimes(1);
    expect(ctx.moderation.quarantine).toHaveBeenCalledWith(
      ctx.guild,
      ACTOR_A,
      expect.stringContaining('Anti-nuke'),
      expect.objectContaining({ id: BOT_ID }),
      ROLE_DANGEROUS,
      'security',
    );
  });

  it('fails safe when audit attribution is missing', async () => {
    const ctx = setup('ban');
    (ctx.attributor as { find: ReturnType<typeof vi.fn> }).find.mockResolvedValue(null);
    vi.useFakeTimers();
    const pending = ctx.service.handleMetric(ctx.guild, 'bans');
    await vi.runAllTimersAsync();
    await pending;
    expect(ctx.moderation.ban).not.toHaveBeenCalled();
    expect(ctx.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'audit_attribution_unavailable' }));
  });

  it('matches only audit entries whose changes actually added the dangerous role or permission', async () => {
    const ctx = setup('ban');
    const now = Date.now();
    const makeEntry = (id: string, changes: unknown[], offsetMs: number) => ({
      id,
      createdTimestamp: now - offsetMs,
      targetId: ACTOR_A,
      executorId: ACTOR_B,
      executor: null, // Simulate uncached executor user object (executorId still present).
      reason: null,
      changes,
    });

    const entries = [
      makeEntry('unrelated-remove', [{ key: '$remove', new: [{ id: ROLE_DANGEROUS }] }], 100),
      makeEntry('unrelated-role', [{ key: '$add', new: [{ id: ROLE_NORMAL }] }], 200),
      makeEntry('matching-add', [{ key: '$add', new: [{ id: ROLE_DANGEROUS }] }], 300),
    ];
    const fetchAuditLogs = vi.fn().mockResolvedValue({ entries: new Collection(entries.map((e) => [e.id, e])) });
    const guild = { ...ctx.guild, fetchAuditLogs } as unknown as Guild;
    const attributor = new AuditAttributor();
    const predicate = (entry: { changes: Parameters<typeof entryAddsAnyRole>[0] }) => entryAddsAnyRole(entry.changes, [ROLE_DANGEROUS]);

    const found = await attributor.find(guild, AuditLogEvent.MemberRoleUpdate, { targetId: ACTOR_A, predicate });
    expect(found?.auditId).toBe('matching-add');
    expect(found?.executorId).toBe(ACTOR_B);
    // Same entry cannot be consumed twice; earlier unrelated entries remain un-consumed by this match.
    expect(await attributor.find(guild, AuditLogEvent.MemberRoleUpdate, { targetId: ACTOR_A, predicate })).toBeNull();
  });

  it('attributes ChannelOverwrite* audit event types for dangerous channel permission changes', async () => {
    const fetchedTypes: number[] = [];
    const entry = {
      id: 'ow-1',
      createdTimestamp: Date.now() - 500,
      targetId: 'channel-1',
      executorId: ACTOR_A,
      executor: null,
      reason: null,
      changes: [{ key: 'allow', new: PermissionFlagsBits.ManageChannels.toString() }],
    };
    const guild = {
      fetchAuditLogs: vi.fn(async ({ type }: { type: number }) => {
        fetchedTypes.push(type);
        return { entries: new Collection(type === AuditLogEvent.ChannelOverwriteUpdate ? [[entry.id, entry]] : []) };
      }),
    } as unknown as Guild;

    const attributor = new AuditAttributor();
    const types = [AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelUpdate];
    const found = await attributor.find(guild, types, {
      targetId: 'channel-1',
      predicate: (item) => item.changes.some((change) => change.key === 'allow'),
    });
    expect(found?.executorId).toBe(ACTOR_A);
    expect(fetchedTypes).toEqual(expect.arrayContaining(types as number[]));
  });
});

describe('AuditAttributor consumption rules', () => {
  it('does not consume entries with unknown executor and falls back to raw executorId', () => {
    const attributor = new AuditAttributor();
    const base = { id: 'entry-1', createdTimestamp: Date.now(), reason: null };
    expect(attributor.consume({ ...base, executorId: null, executor: null })).toBeNull();
    // Still unconsumed -> a later resolution with executorId succeeds, then deduplicates.
    const resolved = attributor.consume({ ...base, executorId: ACTOR_A, executor: null });
    expect(resolved?.executorId).toBe(ACTOR_A);
    expect(attributor.consume({ ...base, executorId: ACTOR_A, executor: { id: ACTOR_A, tag: 'a' } })).toBeNull();
  });

  it('rejects stale audit entries', () => {
    const attributor = new AuditAttributor();
    expect(attributor.consume({ id: 'old', createdTimestamp: Date.now() - 60_000, executorId: ACTOR_A, reason: null }, 12_000)).toBeNull();
  });
});

describe('dangerous change predicates and sliding windows', () => {
  it('detects added dangerous permissions and exact added role IDs', () => {
    expect(isDangerousRolePermissionEntry([{ key: 'permissions', old: '0', new: PermissionFlagsBits.Administrator.toString() } as never])).toBe(true);
    expect(isDangerousRolePermissionEntry([{ key: 'permissions', old: '0', new: PermissionFlagsBits.ViewChannel.toString() } as never])).toBe(false);
    expect(entryAddsAnyRole([{ key: '$add', new: [{ id: 'r1' }] }] as never, ['r2'])).toBe(false);
    expect(entryAddsAnyRole([{ key: '$add', new: [{ id: 'r2' }] }] as never, ['r1', 'r2'])).toBe(true);
  });

  it('never truncates long anti-nuke windows when short anti-spam windows clean up or share keys', () => {
    const window = new SlidingWindowCounter();
    const base = 1_000_000;
    window.add('actor:nuke', 120_000, base);
    window.add('actor:nuke', 120_000, base + 30_000);

    // Trigger cleanup via a short 2s anti-spam bucket (previously pruned every key using 2s).
    for (let step = 31_000; step < 90_000; step += 5_000) {
      window.add('actor:spam', 2_000, base + step);
      window.cleanup(base + step, 2_000);
    }

    // Both nuke timestamps (at t=0 and t=30s) are still inside the 120s window at t=60s.
    expect(window.peek('actor:nuke', 120_000, base + 60_000)).toBe(2);

    // Even a shared key keeps retention of its longest requested window while returning exact per-call counts.
    window.add('shared', 120_000, base);
    window.add('shared', 2_000, base + 50_000);
    expect(window.peek('shared', 120_000, base + 50_000)).toBe(2);
    expect(window.peek('shared', 2_000, base + 50_000)).toBe(1);
  });
});
