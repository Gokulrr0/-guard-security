import type { GuildConfig } from '../config/schema';

type AutomodConfig = GuildConfig['automod'];

export interface FilterInput {
  content: string;
  userMentions: number;
  roleMentions: number;
  everyoneMention: boolean;
}

export interface FilterMatch {
  rule: string;
  reason: string;
}

const INVITE_REGEX = /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([a-zA-Z0-9-]+)/gi;
// No `g` flag on LINK_REGEX so `.test` is stateless and order-independent.
const LINK_REGEX = /(?:https?:\/\/|www\.)[^\s<>]+/i;
const DOMAIN_REGEX = /(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:\/[^\s]*)?/gi;

export function extractInviteCodes(content: string): string[] {
  const codes = new Set<string>();
  for (const match of content.matchAll(INVITE_REGEX)) {
    if (match[1]) codes.add(match[1]);
  }
  return [...codes].slice(0, 10);
}

export function domainMatches(candidate: string, allowedDomain: string): boolean {
  const normalize = (value: string) => value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/^\*\./, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  const host = normalize(candidate);
  const allowed = normalize(allowedDomain);
  if (!host || !allowed) return false;
  return host === allowed || host.endsWith(`.${allowed}`);
}

function extractDomains(content: string): string[] {
  return [...content.matchAll(DOMAIN_REGEX)].map((match) => match[1].toLowerCase());
}

function extractLinkHosts(content: string): string[] {
  const hosts: string[] = [];
  const regex = new RegExp(LINK_REGEX.source, 'gi');
  for (const match of content.matchAll(regex)) {
    const raw = match[0];
    try {
      hosts.push(new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname);
    } catch {
      hosts.push(''); // Unparseable link never satisfies an allowlist.
    }
  }
  return hosts;
}

export function evaluateAutomod(input: FilterInput, config: AutomodConfig): FilterMatch[] {
  if (!config.enabled) return [];
  const matches: FilterMatch[] = [];
  // Ignore zero-width joiners/spaces when matching blocked phrases so trivial obfuscation fails.
  const lowerContent = input.content.replace(/[\u200B-\u200D\uFEFF]/g, '').toLowerCase();

  if (config.blockInvites && extractInviteCodes(input.content).length > 0) {
    // Invite allow-list verification is completed asynchronously by the caller.
    matches.push({ rule: 'invite', reason: 'Server invite links are not allowed' });
  }

  if (config.blockLinks) {
    const linkHosts = extractLinkHosts(input.content);
    if (linkHosts.length > 0) {
      const allAllowed = linkHosts.every((host) => host.length > 0 && config.allowedDomains.some((allowed) => domainMatches(host, allowed)));
      if (!allAllowed) matches.push({ rule: 'links', reason: 'Links are not allowed here' });
    }
  }

  const domains = extractDomains(input.content);
  const blockedDomain = config.blockedDomains.find((blocked) => domains.some((domain) => domainMatches(domain, blocked)));
  if (blockedDomain) matches.push({ rule: 'blocked_domain', reason: `Blocked domain: ${blockedDomain}` });

  const matchedWord = config.blockedWords.find((word) => word.trim() && lowerContent.includes(word.toLowerCase().trim()));
  if (matchedWord) matches.push({ rule: 'blocked_word', reason: 'Message contains a blocked phrase' });

  const mentions = input.userMentions + input.roleMentions + (input.everyoneMention ? 1 : 0);
  if (mentions > config.maxMentions) {
    matches.push({ rule: 'mentions', reason: `Too many mentions (${mentions} > ${config.maxMentions})` });
  }

  if (input.content.length > config.maxMessageLength) {
    matches.push({ rule: 'length', reason: `Message exceeds ${config.maxMessageLength} characters` });
  }

  if (config.capsFilter) {
    const letters = input.content.replace(/[^a-zA-Z]/g, '');
    if (letters.length >= 20) {
      const uppercase = letters.replace(/[^A-Z]/g, '').length;
      if ((uppercase / letters.length) * 100 >= config.capsPercentage) {
        matches.push({ rule: 'caps', reason: 'Excessive capital letters' });
      }
    }
  }

  return matches;
}

export interface SpamCheckInput {
  messageCount: number;
  duplicateCount: number;
  config: GuildConfig['antiSpam'];
}

export function evaluateSpam(input: SpamCheckInput): FilterMatch | null {
  if (!input.config.enabled) return null;
  if (input.duplicateCount >= input.config.duplicateThreshold) {
    return { rule: 'duplicates', reason: `Repeated identical messages (${input.duplicateCount} in window)` };
  }
  if (input.messageCount >= input.config.messagesPerWindow) {
    return { rule: 'rate', reason: `Message rate exceeded (${input.messageCount} in window)` };
  }
  return null;
}
