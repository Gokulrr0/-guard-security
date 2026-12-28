import type { GuildMetadata, LogCategory, LogSeverity } from './types';

export const LOG_CATEGORIES: LogCategory[] = ['moderation', 'security', 'automod', 'system', 'dashboard'];
export const LOG_SEVERITIES: LogSeverity[] = ['info', 'success', 'warning', 'critical'];

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Stable deep comparison for JSON-shaped config objects. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(bObj);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.prototype.hasOwnProperty.call(bObj, key) && deepEqual(aObj[key], bObj[key]));
}

export function formatDateTime(value: number | string | Date | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export function formatShortDate(value: string | number | Date): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
}

export function formatWeekday(value: string | number | Date): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(date);
}

export function formatRelative(value: number | string | Date | null | undefined, now = Date.now()): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  if (Number.isNaN(ms)) return '—';
  const diff = ms - now;
  const abs = Math.abs(diff);
  const future = diff > 0;
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['second', 1000],
    ['minute', 60_000],
    ['hour', 3_600_000],
    ['day', 86_400_000],
    ['week', 604_800_000],
    ['month', 2_592_000_000],
    ['year', 31_536_000_000],
  ];
  let chosen: [Intl.RelativeTimeFormatUnit, number] = units[0];
  for (const unit of units) {
    if (abs >= unit[1]) chosen = unit;
  }
  const amount = Math.round((diff / chosen[1]) * 10) / 10;
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'narrow' });
  return rtf.format(amount, chosen[1] === 1000 && Math.abs(amount) < 5 ? 'second' : chosen[0]);
}

export function formatCountdown(endsAt: number | null, now = Date.now()): string {
  if (!endsAt) return 'No expiry set';
  const ms = endsAt - now;
  if (ms <= 0) return 'Expired';
  const totalMinutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const seconds = Math.floor((ms % 60_000) / 1000);
  if (hours > 0) return `${hours}h ${minutes}m remaining`;
  if (totalMinutes > 1) return `${totalMinutes}m remaining`;
  return `${Math.max(1, seconds)}s remaining`;
}

export function formatNumber(value: number | undefined | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0';
  return new Intl.NumberFormat().format(value);
}

export function discordAvatarUrl(user: { id: string; avatar: string | null }, size = 96): string | null {
  if (!user.avatar) return null;
  return `https://cdn.discordapp.com/avatars/${encodeURIComponent(user.id)}/${encodeURIComponent(user.avatar)}.png?size=${size}`;
}

export function discordIconUrl(guild: { id: string; icon: string | null; iconUrl?: string | null }, size = 128): string | null {
  if (guild.iconUrl) return guild.iconUrl;
  if (!guild.icon) return null;
  return `https://cdn.discordapp.com/icons/${encodeURIComponent(guild.id)}/${encodeURIComponent(guild.icon)}.png?size=${size}`;
}

export function initials(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('') || 'A';
}

export function isSnowflake(value: string): boolean {
  return /^\d{17,20}$/.test(value.trim());
}

export function isDomain(value: string): boolean {
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(value.trim());
}

/** Strip http(s), path, query and trailing dots from user-entered domains. */
export function normalizeDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, '')
    .replace(/\.+$/, '');
}

export interface SelectOption {
  value: string;
  label: string;
  subtitle?: string;
  color?: string;
  kind?: 'channel' | 'role' | 'id';
}

export function isoStringOrUndefined(value: number): string | undefined {
  return Number.isFinite(value) ? new Date(value).toISOString() : undefined;
}

export function channelOptions(metadata: GuildMetadata | undefined, current: string, kind?: 'text' | 'any'): SelectOption[] {
  const textTypes = new Set(['0', '5', 'text', 'news', 'announcement']);
  const channels = (metadata?.channels ?? []).filter((c) =>
    kind === 'text' ? textTypes.has(String(c.type)) : true,
  );
  const options: SelectOption[] = channels.map((c) => ({
    value: c.id,
    label: `#${c.name}`,
    subtitle: c.type === '0' || c.type === 'text' ? undefined : c.type,
    kind: 'channel',
  }));
  if (current && !options.some((o) => o.value === current)) {
    options.unshift({ value: current, label: `Current ID: ${current}`, subtitle: 'Not in server list', kind: 'id' });
  }
  return options;
}

export function roleOptions(metadata: GuildMetadata | undefined, current: string): SelectOption[] {
  const options: SelectOption[] = (metadata?.roles ?? []).map((r) => ({
    value: r.id,
    label: `@${r.name}`,
    color: r.color && r.color !== '#000000' ? r.color : undefined,
    subtitle: r.managed ? 'managed' : undefined,
    kind: 'role',
  }));
  if (current && !options.some((o) => o.value === current)) {
    options.unshift({ value: current, label: `Current ID: ${current}`, subtitle: 'Not in server list', kind: 'id' });
  }
  return options;
}

export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function titleCase(value: string): string {
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function scoreLabel(score: number): { label: string; tone: 'good' | 'warn' | 'danger' } {
  if (score >= 80) return { label: 'Hardened', tone: 'good' };
  if (score >= 50) return { label: 'Needs attention', tone: 'warn' };
  return { label: 'At risk', tone: 'danger' };
}
