import { describe, expect, it } from 'vitest';
import { guildConfigSchema } from '../src/config/schema';
import { domainMatches, evaluateAutomod, evaluateSpam, extractInviteCodes } from '../src/security/filters';
import { SlidingWindowCounter } from '../src/security/window';
import { grantsDangerousPermissions } from '../src/security/permissions';
import { PermissionFlagsBits } from 'discord.js';

describe('configuration schema', () => {
  it('applies secure defaults and rejects dangerous/unbounded values', () => {
    const defaults = guildConfigSchema.parse({});
    expect(defaults.antiNuke.enabled).toBe(true);
    expect(defaults.antiNuke.punishment).toBe('remove_roles');
    expect(defaults.antiNuke.trustedUserIds).toEqual([]);
    expect(defaults.logging.logMessageContent).toBe(false);
    expect(() => guildConfigSchema.parse({ antiNuke: { bansThreshold: 0 } })).toThrow();
    expect(() => guildConfigSchema.parse({ antiRaid: { joinWindowSeconds: 99999 } })).toThrow();
  });

  it('ignores unknown keys rather than carrying executable or extra settings', () => {
    const config = guildConfigSchema.parse({ hiddenBackdoor: true, antiNuke: { hiddenOwner: true, enabled: true } });
    expect('hiddenBackdoor' in config).toBe(false);
    expect('hiddenOwner' in config.antiNuke).toBe(false);
  });
});

describe('content filters', () => {
  it('extracts and deduplicates invite codes', () => {
    expect(extractInviteCodes('join https://discord.gg/abc123 or discord.com/invite/abc123 and discord.gg/xyz-2')).toEqual(['abc123', 'xyz-2']);
  });

  it('matches subdomains but rejects lookalike domains', () => {
    expect(domainMatches('sub.trusted.com', 'trusted.com')).toBe(true);
    expect(domainMatches('eviltrusted.com', 'trusted.com')).toBe(false);
    expect(domainMatches('https://www.trusted.com/path', 'https://trusted.com/path')).toBe(true);
  });

  it('detects configured links, domains, blocked phrases, mentions and length', () => {
    const config = guildConfigSchema.parse({
      automod: {
        blockLinks: true,
        allowedDomains: ['good.example.com'],
        blockedDomains: ['bad.example.com'],
        blockedWords: ['forbidden phrase'],
        maxMentions: 2,
        maxMessageLength: 120,
        capsFilter: true,
      },
    }).automod;
    const matches = evaluateAutomod({
      content: 'FORBIDDEN PHRASE https://bad.example.com/path https://good.example.com/post https://evilgood.example.com',
      userMentions: 2,
      roleMentions: 2,
      everyoneMention: false,
    }, config);
    expect(matches.map((match) => match.rule)).toEqual(expect.arrayContaining(['blocked_word', 'blocked_domain', 'links', 'mentions']));
  });

  it('allows links only when all extracted domains are allowed', () => {
    const config = guildConfigSchema.parse({ automod: { blockLinks: true, allowedDomains: ['example.com'] } }).automod;
    expect(evaluateAutomod({ content: 'https://sub.example.com/post', userMentions: 0, roleMentions: 0, everyoneMention: false }, config)).toEqual([]);
    expect(evaluateAutomod({ content: 'https://example.com and https://other.test', userMentions: 0, roleMentions: 0, everyoneMention: false }, config).map((m) => m.rule)).toContain('links');
    // Cannot smuggle a non-domain URL (IP literal) alongside an allowlisted domain; repeated checks stay deterministic.
    expect(evaluateAutomod({ content: 'https://example.com and http://203.0.113.5/path', userMentions: 0, roleMentions: 0, everyoneMention: false }, config).map((m) => m.rule)).toContain('links');
    for (let i = 0; i < 5; i++) {
      expect(evaluateAutomod({ content: 'https://sub.example.com/post', userMentions: 0, roleMentions: 0, everyoneMention: false }, config)).toEqual([]);
    }
  });

  it('does not treat caps on short strings as spam', () => {
    const config = guildConfigSchema.parse({ automod: { capsFilter: true, capsPercentage: 50 } }).automod;
    expect(evaluateAutomod({ content: 'LOL OK', userMentions: 0, roleMentions: 0, everyoneMention: false }, config)).toEqual([]);
    expect(evaluateAutomod({ content: 'THIS IS A VERY LONG ALL CAPS MESSAGE', userMentions: 0, roleMentions: 0, everyoneMention: false }, config).map((m) => m.rule)).toContain('caps');
  });

  it('evaluates spam thresholds independently', () => {
    const config = guildConfigSchema.parse({ antiSpam: { messagesPerWindow: 4, duplicateThreshold: 3 } }).antiSpam;
    expect(evaluateSpam({ messageCount: 4, duplicateCount: 1, config })?.rule).toBe('rate');
    expect(evaluateSpam({ messageCount: 1, duplicateCount: 3, config })?.rule).toBe('duplicates');
    expect(evaluateSpam({ messageCount: 3, duplicateCount: 2, config })).toBeNull();
  });
});

describe('sliding windows and permissions', () => {
  it('expires old timestamps and isolates keys', () => {
    const window = new SlidingWindowCounter();
    expect(window.add('a', 1000, 1000)).toBe(1);
    expect(window.add('a', 1000, 1500)).toBe(2);
    expect(window.add('b', 1000, 1500)).toBe(1);
    expect(window.add('a', 1000, 2001)).toBe(2); // timestamp 1000 expires, 1500 stays
    expect(window.peek('a', 1000, 2001)).toBe(2);
  });

  it('detects dangerous additions without flagging unrelated permission changes', () => {
    const oldBits = PermissionFlagsBits.ViewChannel;
    expect(grantsDangerousPermissions(oldBits, oldBits)).toBe(false);
    expect(grantsDangerousPermissions(oldBits | PermissionFlagsBits.Administrator, oldBits)).toBe(true);
    expect(grantsDangerousPermissions(oldBits | PermissionFlagsBits.ManageWebhooks, oldBits)).toBe(true);
    expect(grantsDangerousPermissions(oldBits | PermissionFlagsBits.ViewChannel, oldBits)).toBe(false);
  });
});
