import { Collection, PermissionsBitField } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Guild, GuildMember, Message } from 'discord.js';
import { AppDatabase } from '../src/database';
import { LockdownService } from '../src/services/lockdown';
import { ModerationService, UserFacingError } from '../src/services/moderation';
import type { AuditService } from '../src/services/audit';
import { AntiRaidService } from '../src/security/antiRaid';
import { SlidingWindowCounter } from '../src/security/window';
import { MessageProtectionService } from '../src/security/protection';
import type { AntiNukeService } from '../src/security/antiNuke';

const GUILD_ID = '123456789012345678';
const OWNER_ID = '999999999999999999';
const BOT_ID = '888888888888888888';
const USER_ID = '111111111111111111';

const ROLE_Q_OVERRIDE = '500000000000000002';
const ROLE_Q_CONFIG = '500000000000000001';
const ROLE_OLD = '500000000000000003';
const ROLE_HIGH = '500000000000000004';

function makeAudit() {
  return { record: vi.fn(), sendSecurityAlert: vi.fn().mockResolvedValue(true) } as unknown as AuditService & { record: ReturnType<typeof vi.fn> };
}

function role(id: string, editable = true) {
  return { id, name: `role-${id}`, editable, position: 1, permissions: { bitfield: 0n } };
}

describe('quarantine recovery and lockdown lifecycle', () => {
  const dbs: AppDatabase[] = [];

  afterEach(() => {
    vi.useRealTimers();
    while (dbs.length) dbs.pop()?.close();
  });

  function makeMemberEnv(options: { failRemoveFor?: string; failInitialRemove?: boolean } = {}) {
    const db = new AppDatabase(':memory:');
    dbs.push(db);
    const audit = makeAudit();
    const moderation = new ModerationService(db, audit);

    const roles = new Collection<string, ReturnType<typeof role>>();
    roles.set(ROLE_OLD, role(ROLE_OLD, true));
    roles.set(ROLE_Q_CONFIG, role(ROLE_Q_CONFIG, true));
    roles.set(ROLE_Q_OVERRIDE, role(ROLE_Q_OVERRIDE, true));
    roles.set(ROLE_HIGH, role(ROLE_HIGH, false)); // Above bot's highest role.

    const memberRoles = new Collection<string, ReturnType<typeof role>>();
    memberRoles.set(ROLE_OLD, roles.get(ROLE_OLD)!);

    const guild = {
      id: GUILD_ID,
      ownerId: OWNER_ID,
      client: { user: { id: BOT_ID, tag: 'Guard' } },
      roles: { cache: roles, fetch: vi.fn(async (id: string) => roles.get(id) ?? null) },
      members: {
        me: { permissions: new PermissionsBitField(['ManageRoles']) },
        fetch: vi.fn(async () => member),
      },
    } as unknown as Guild;

    const member = {
      id: USER_ID,
      user: { id: USER_ID, tag: 'Target#0001' },
      guild,
      client: guild.client,
      moderatable: true,
      roles: {
        cache: memberRoles,
        remove: vi.fn(async (target: { id: string } | Array<{ id: string } | string> | string[]) => {
          const list = Array.isArray(target) ? target : [target];
          for (const item of list) {
            const id = typeof item === 'string' ? item : item.id;
            if (options.failInitialRemove || id === options.failRemoveFor) throw new Error('Discord 50013 Missing Permissions');
            memberRoles.delete(id);
          }
        }),
        add: vi.fn(async (target: { id: string } | Array<{ id: string }>) => {
          const list = Array.isArray(target) ? target : [target];
          for (const item of list) memberRoles.set(item.id, roles.get(item.id) ?? role(item.id));
        }),
      },
    } as unknown as GuildMember & { roles: { remove: ReturnType<typeof vi.fn>; add: ReturnType<typeof vi.fn>; cache: Collection<string, ReturnType<typeof role>> } };

    return { db, audit, moderation, guild, member, roles };
  }

  it('persists the exact applied override role and restores original roles cleanly on release', async () => {
    const ctx = makeMemberEnv();
    // Configure a separate anti-raid quarantine role and put it on the member to verify isolation roles
    // are never snapshotted as original roles or restored on release.
    ctx.db.saveConfig(GUILD_ID, { antiRaid: { quarantineRoleId: ROLE_Q_CONFIG } }, 0);
    ctx.member.roles.cache.set(ROLE_Q_CONFIG, ctx.roles.get(ROLE_Q_CONFIG)!);

    await ctx.moderation.quarantine(ctx.guild, USER_ID, 'test', { id: BOT_ID, tag: 'Guard' }, ROLE_Q_OVERRIDE, 'security');
    const record = ctx.db.getQuarantine(GUILD_ID, USER_ID)!;
    expect(record.active).toBe(true);
    expect(record.quarantineRoleIds.sort()).toEqual([ROLE_Q_CONFIG, ROLE_Q_OVERRIDE].sort());
    expect(record.quarantineRoleIds).not.toContain(ROLE_OLD);
    expect(record.previousRoleIds).toEqual([ROLE_OLD]);
    expect(record.previousRoleIds).not.toContain(ROLE_Q_CONFIG);

    // Release removes the exact override role and any residual configured quarantine roles, restores original roles, closes record.
    const released = await ctx.moderation.releaseQuarantine(ctx.guild, USER_ID, { id: '123456789012345679', tag: 'Admin' });
    expect(released.active).toBe(false);
    expect(ctx.member.roles.remove).toHaveBeenCalledWith(expect.objectContaining({ id: ROLE_Q_OVERRIDE }), expect.any(String));
    expect(ctx.member.roles.cache.has(ROLE_OLD)).toBe(true);
    expect(ctx.member.roles.cache.has(ROLE_Q_OVERRIDE)).toBe(false);
    expect(ctx.member.roles.cache.has(ROLE_Q_CONFIG)).toBe(false);
  });

  it('keeps quarantine record active when release cannot remove a quarantine role or restore roles', async () => {
    const ctx = makeMemberEnv({ failRemoveFor: ROLE_Q_OVERRIDE });
    await ctx.moderation.quarantine(ctx.guild, USER_ID, 'test', { id: BOT_ID, tag: 'Guard' }, ROLE_Q_OVERRIDE, 'security');
    await expect(ctx.moderation.releaseQuarantine(ctx.guild, USER_ID, { id: '123456789012345679', tag: 'Admin' })).rejects.toBeInstanceOf(UserFacingError);
    expect(ctx.db.getQuarantine(GUILD_ID, USER_ID)?.active).toBe(true);
    expect(ctx.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'quarantine_release_incomplete' }));
  });

  it('saves the recovery snapshot BEFORE Discord role changes so partial quarantine failure is recoverable', async () => {
    const ctx = makeMemberEnv({ failInitialRemove: true });
    await expect(ctx.moderation.quarantine(ctx.guild, USER_ID, 'nuke attempt', { id: BOT_ID, tag: 'Guard' }, ROLE_Q_CONFIG, 'security')).rejects.toBeInstanceOf(UserFacingError);
    const record = ctx.db.getQuarantine(GUILD_ID, USER_ID)!;
    expect(record.active).toBe(true);
    expect(record.previousRoleIds).toEqual([ROLE_OLD]);
    expect(record.quarantineRoleIds).toEqual([ROLE_Q_CONFIG]);
  });

  it('restores lockdown timers after restart and fires lockdown_expired exactly once', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    const db = new AppDatabase(':memory:');
    dbs.push(db);
    const audit = makeAudit();
    db.setLockdown(GUILD_ID, true, 'persisted lockdown', Date.now() + 30_000, 'admin');

    // Fresh service instance simulates a process restart.
    const lockdown = new LockdownService(db, audit);
    expect(lockdown.restoreTimers()).toBe(1);
    vi.advanceTimersByTime(29_000);
    expect(audit.record).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_500);
    expect(db.getLockdown(GUILD_ID).enabled).toBe(false);
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'lockdown_expired', guildId: GUILD_ID }));

    // Extending/replacing a lockdown cancels the previous expiry timer.
    audit.record.mockClear();
    lockdown.set(GUILD_ID, true, 'short', 1, 'admin', 'Admin');
    vi.advanceTimersByTime(30_000);
    lockdown.set(GUILD_ID, true, 'extended', 5, 'admin', 'Admin');
    vi.advanceTimersByTime(35_000); // Past original 1-minute timer, well inside 5-minute timer.
    expect(db.getLockdown(GUILD_ID).enabled).toBe(true);
    expect(audit.record).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'lockdown_expired' }));
    lockdown.dispose();
  });
});

describe('anti-raid windows and message protection cooldowns', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps raid quarantine window in milliseconds and clears active raids when disabled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    const db = new AppDatabase(':memory:');
    const base = db.getConfigEnvelope(GUILD_ID).config;
    const saveRaid = (enabled: boolean) => {
      const env = db.getConfigEnvelope(GUILD_ID);
      db.saveConfig(GUILD_ID, {
        antiRaid: { ...env.config.antiRaid, enabled },
      }, env.version);
    };
    saveRaid(true);
    db.saveConfig(GUILD_ID, {
      antiRaid: {
        ...base.antiRaid,
        enabled: true,
        joinThreshold: 3,
        joinWindowSeconds: 10,
        action: 'quarantine',
        lockdownMinutes: 1,
        quarantineRoleId: '',
      },
    }, db.getConfigEnvelope(GUILD_ID).version);

    const audit = makeAudit();
    const lockdown = { set: vi.fn(), get: vi.fn().mockReturnValue({ enabled: false }) };
    const moderation = { quarantine: vi.fn().mockResolvedValue({ skippedRoleIds: [] }) };
    const antiRaid = new AntiRaidService(db, new SlidingWindowCounter(), audit, lockdown as never, moderation as never);

    const guild = { id: GUILD_ID, ownerId: OWNER_ID, client: { user: { id: BOT_ID, tag: 'Guard' } } } as unknown as Guild;
    let seq = 0;
    const join = () => {
      seq += 1;
      const id = String(7_000_000_000_000_000_000n + BigInt(seq));
      return antiRaid.handleJoin({ id, user: { id, tag: `u${seq}`, createdTimestamp: Date.now() - 10 * 86_400_000 }, guild } as unknown as GuildMember);
    };

    await join(); await join();
    expect(moderation.quarantine).not.toHaveBeenCalled();
    await join(); // 3rd join triggers surge -> quarantines 3rd joiner, active window = max(30s, 60s) = 60s.
    expect(moderation.quarantine).toHaveBeenCalledTimes(1);

    // Inside active window (+40s), even a trickle join is quarantined.
    vi.advanceTimersByTime(40_000);
    await join();
    expect(moderation.quarantine).toHaveBeenCalledTimes(2);

    // After the 60s active window (+65s from surge), trickle joins are NOT quarantined (proves ms math, not *1000 bug).
    vi.advanceTimersByTime(25_000);
    await join();
    expect(moderation.quarantine).toHaveBeenCalledTimes(2);

    // New surge, then disable -> active raid state is cleared immediately; re-enable must not resume stale raid state.
    await join(); await join();
    expect(moderation.quarantine).toHaveBeenCalledTimes(3);
    saveRaid(false);
    await join();
    expect(moderation.quarantine).toHaveBeenCalledTimes(3);
    saveRaid(true);
    await join();
    expect(moderation.quarantine).toHaveBeenCalledTimes(3);
    db.close();
  });

  it('resolves allowlisted invites accurately and fails closed on >5 unique unverified codes', async () => {
    const db = new AppDatabase(':memory:');
    db.saveConfig(GUILD_ID, {
      automod: { enabled: true, blockInvites: true, blockLinks: false, blockCaps: false, blockWords: false, action: 'delete', allowListedInviteGuildIds: ['777777777777777777'] },
      antiSpam: { enabled: false },
    }, 0);

    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const code = String(url).split('/invites/')[1]?.split('?')[0];
      const guildId = code?.startsWith('good') ? '777777777777777777' : '888888888888888888';
      return new Response(JSON.stringify({ guild: { id: guildId } }), { status: 200 });
    }));

    try {
      const audit = makeAudit();
      const lockdown = { get: vi.fn().mockReturnValue({ enabled: false }) };
      const moderation = { warn: vi.fn(), timeout: vi.fn(), quarantine: vi.fn() };
      const protection = new MessageProtectionService(db, new SlidingWindowCounter(), audit, lockdown as never, moderation as never);
      const guild = { id: GUILD_ID, members: { fetch: vi.fn() } } as unknown as Guild;
      const member = { id: USER_ID, guild, permissions: new PermissionsBitField(), roles: { cache: new Collection() } } as unknown as GuildMember;
      (guild.members.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(member);

      const sendMsg = async (text: string) => {
        const msg = {
          inGuild: () => true,
          author: { id: USER_ID, bot: false, tag: 'poster' },
          guild,
          member,
          channelId: 'chan-1',
          content: text,
          mentions: { users: new Map(), roles: new Map(), everyone: false },
          deletable: true,
          delete: vi.fn().mockResolvedValue(undefined),
          client: { user: { id: BOT_ID } },
          channel: { isSendable: () => false },
        } as unknown as Message & { delete: ReturnType<typeof vi.fn> };
        await protection.handleMessage(msg);
        return msg;
      };

      expect((await sendMsg('discord.gg/good1 and https://discord.gg/good2')).delete).not.toHaveBeenCalled();
      expect((await sendMsg('discord.gg/good1 discord.gg/good1 discord.gg/good1')).delete).not.toHaveBeenCalled();
      expect((await sendMsg('discord.gg/good1 discord.gg/bad1')).delete).toHaveBeenCalled();
      expect((await sendMsg('discord.gg/good1 discord.gg/good2 discord.gg/good3 discord.gg/good4 discord.gg/good5 discord.gg/good6')).delete).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      db.close();
    }
  });

  it('retries failed AutoMod/anti-spam punishment after a short cooldown instead of locking it out for 90s', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    const db = new AppDatabase(':memory:');
    db.saveConfig(GUILD_ID, {
      automod: { enabled: false },
      antiSpam: { enabled: true, messagesPerWindow: 2, windowSeconds: 30, duplicateThreshold: 5, action: 'timeout', timeoutMinutes: 5, ignoreModerators: false },
    }, 0);

    const audit = makeAudit();
    const lockdown = { get: vi.fn().mockReturnValue({ enabled: false }) };
    const moderation = {
      timeout: vi.fn().mockRejectedValueOnce(new Error('hierarchy')).mockResolvedValue({}),
    };
    const protection = new MessageProtectionService(db, new SlidingWindowCounter(), audit, lockdown as never, moderation as never);

    const guild = { id: GUILD_ID, members: { fetch: vi.fn() } } as unknown as Guild;
    const member = {
      id: USER_ID,
      guild,
      permissions: new PermissionsBitField(),
      roles: { cache: new Collection() },
    } as unknown as GuildMember;
    (guild.members.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(member);

    const sendMsg = async (text: string) => {
      const msg = {
        inGuild: () => true,
        author: { id: USER_ID, bot: false, tag: 'spammer' },
        guild,
        member,
        channelId: 'chan-1',
        content: text,
        mentions: { users: new Map(), roles: new Map(), everyone: false },
        deletable: true,
        delete: vi.fn().mockResolvedValue(undefined),
        client: { user: { id: BOT_ID } },
        channel: { isSendable: () => false },
      } as unknown as Message & { delete: ReturnType<typeof vi.fn> };
      await protection.handleMessage(msg);
      return msg;
    };

    const m1 = await sendMsg('message one');
    const m2 = await sendMsg('message two'); // count=2 triggers timeout -> fails -> 15s retry cooldown
    expect(moderation.timeout).toHaveBeenCalledTimes(1);
    const m3 = await sendMsg('message three'); // cooling down -> deleted, no new timeout call
    expect(moderation.timeout).toHaveBeenCalledTimes(1);
    expect(m2.delete).toHaveBeenCalled();
    expect(m3.delete).toHaveBeenCalled();
    expect(m1.delete).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'automod_punishment_failed' }));

    // 16s later retry cooldown expired while 30s spam window is still active -> retries punishment successfully.
    vi.advanceTimersByTime(16_000);
    await sendMsg('message four retry');
    expect(moderation.timeout).toHaveBeenCalledTimes(2);
    db.close();
  });
});

// Keep type import referenced for helper clarity.
export type _Unused = AntiNukeService;
