import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { PermissionFlagsBits } from 'discord.js';
import type { AppDatabase, SessionRecord } from '../database';
import type { AppEnv } from '../env';
import type { ApiUser, SessionView } from '../shared/types';

interface OAuthTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

interface OAuthGuild {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  permissions: string;
}

interface StoredTokenData {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  guilds: OAuthGuild[];
}

interface DiscordUserResponse {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

const SESSION_COOKIE = 'guard_session';
const STATE_COOKIE = 'guard_oauth_state';
const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const managerBits = BigInt(PermissionFlagsBits.ManageGuild | PermissionFlagsBits.Administrator);

export class OAuthInvalidGrantError extends Error {
  constructor(message = 'Discord OAuth grant is invalid or revoked.') {
    super(message);
    this.name = 'OAuthInvalidGrantError';
  }
}

export class DashboardAuth {
  private readonly key: Buffer;
  private readonly oauthStates = new Map<string, number>();
  private readonly refreshInFlight = new Map<string, Promise<StoredTokenData>>();

  constructor(
    private readonly db: AppDatabase,
    private readonly env: AppEnv,
  ) {
    this.key = crypto.createHash('sha256').update(env.sessionSecret, 'utf8').digest();
  }

  handleLogin(_req: Request, res: Response): void {
    const state = randomToken(32);
    const now = Date.now();
    for (const [stored, expires] of this.oauthStates) if (expires < now) this.oauthStates.delete(stored);
    while (this.oauthStates.size >= 5_000) {
      const oldest = this.oauthStates.keys().next().value;
      if (oldest === undefined) break;
      this.oauthStates.delete(oldest);
    }
    this.oauthStates.set(state, now + 10 * 60_000);
    setCookie(res, STATE_COOKIE, state, 600, this.env.isProduction, 'lax');
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.env.discordClientId,
      redirect_uri: this.redirectUri(),
      scope: 'identify guilds',
      state,
    });
    res.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
  }

  async handleCallback(req: Request, res: Response): Promise<void> {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const stateCookie = parseCookies(req.headers.cookie)[STATE_COOKIE] ?? '';
    const expectedExpiry = this.oauthStates.get(state);
    this.oauthStates.delete(state);
    clearCookie(res, STATE_COOKIE, this.env.isProduction);

    const stateValid = code.length > 0 && state.length >= 32 && state === stateCookie && expectedExpiry !== undefined && expectedExpiry > Date.now();
    if (!stateValid) {
      res.redirect(`${this.env.dashboardUrl}/?login=invalid_state`);
      return;
    }

    try {
      const tokens = await this.exchangeCode(code);
      const [user, guilds] = await Promise.all([
        this.fetchDiscordUser(tokens.access_token),
        this.fetchAllGuilds(tokens.access_token),
      ]);
      const now = Date.now();
      const session: SessionRecord = {
        id: randomToken(32),
        user,
        csrfToken: randomToken(32),
        encryptedTokens: this.encrypt(JSON.stringify({
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
          expiresAt: now + tokens.expires_in * 1000,
          guilds,
        } satisfies StoredTokenData)),
        expiresAt: now + SESSION_DURATION_MS,
        createdAt: now,
      };
      this.db.saveSession(session);
      setCookie(res, SESSION_COOKIE, session.id, Math.floor(SESSION_DURATION_MS / 1000), this.env.isProduction, 'lax');
      res.redirect(`${this.env.dashboardUrl}/`);
    } catch (error) {
      console.error('OAuth callback failed:', error instanceof Error ? error.message : error);
      res.redirect(`${this.env.dashboardUrl}/?login=oauth_failed`);
    }
  }

  handleMe(req: Request, res: Response): void {
    const session = this.getSession(req);
    const view: SessionView = session
      ? { authenticated: true, user: session.user, csrfToken: session.csrfToken }
      : { authenticated: false };
    res.json(view);
  }

  handleLogout(req: Request, res: Response): void {
    const session = this.getSession(req);
    if (session) this.db.deleteSession(session.id);
    clearCookie(res, SESSION_COOKIE, this.env.isProduction);
    res.json({ ok: true });
  }

  requireAuth(req: Request, res: Response, next: NextFunction): void {
    const session = this.getSession(req);
    if (!session) {
      res.status(401).json({ error: 'Authentication required. Sign in with Discord again.', code: 'unauthenticated' });
      return;
    }
    res.locals.session = session as SessionRecord;
    next();
  }

  requireCsrf(req: Request, res: Response, next: NextFunction): void {
    const session = res.locals.session as SessionRecord | undefined;
    if (!session) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const supplied = req.headers['x-csrf-token'];
    const token = Array.isArray(supplied) ? supplied[0] : supplied;
    if (!token || !safeEqual(token, session.csrfToken)) {
      res.status(403).json({ error: 'Invalid CSRF token. Refresh the page and try again.' });
      return;
    }

    const origin = req.headers.origin;
    if (origin) {
      // Allow only the exact configured public dashboard origin — never derive trust from Host/X-Forwarded-Host.
      const dashboardUrl = new URL(this.env.dashboardUrl);
      const allowed = new Set<string>([dashboardUrl.origin]);
      // Vite dev origins are only permitted when DASHBOARD_URL itself points at local loopback and not production.
      const isLocalDashboard = dashboardUrl.hostname === 'localhost' || dashboardUrl.hostname === '127.0.0.1' || dashboardUrl.hostname === '::1' || dashboardUrl.hostname === '[::1]';
      if (!this.env.isProduction && isLocalDashboard) {
        allowed.add('http://localhost:5173');
        allowed.add('http://127.0.0.1:5173');
      }
      if (!allowed.has(origin)) {
        res.status(403).json({ error: 'Request origin is not allowed.' });
        return;
      }
    }
    next();
  }

  async requireGuildAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const session = res.locals.session as SessionRecord;
      const guildId = req.params.guildId;
      if (!guildId || !/^\d{17,20}$/.test(guildId)) {
        res.status(400).json({ error: 'Invalid server ID.' });
        return;
      }
      const client = res.locals.discordClient as import('discord.js').Client | null;
      if (!client?.isReady()) {
        res.status(503).json({ error: 'The Discord bot is still starting. Try again shortly.' });
        return;
      }
      const guild = client.guilds.cache?.get(guildId) ?? await client.guilds.fetch(guildId).catch(() => null);
      if (!guild) {
        res.status(404).json({ error: 'Guard is not installed in this server.' });
        return;
      }
      const member = await guild.members.fetch(session.user.id).catch(() => null);
      if (!member) {
        res.status(403).json({ error: 'You are not a current member of this server.' });
        return;
      }
      const isManager = member.id === guild.ownerId || member.permissions.has(PermissionFlagsBits.Administrator) || member.permissions.has(PermissionFlagsBits.ManageGuild);
      if (!isManager) {
        res.status(403).json({ error: 'You need Manage Server or Administrator permission to manage Guard here.' });
        return;
      }
      res.locals.guild = guild;
      next();
    } catch {
      res.status(500).json({ error: 'Could not verify server permissions.' });
    }
  }

  async listManagedGuilds(session: SessionRecord, client: import('discord.js').Client | null): Promise<Array<{ id: string; name: string; icon: string | null; iconUrl: string | null; owner: boolean; botPresent: boolean }>> {
    const tokens = await this.getValidTokens(session);

    const candidates = tokens.guilds.filter((guild) => {
      if (guild.owner) return true;
      try {
        return (BigInt(guild.permissions) & managerBits) !== 0n;
      } catch {
        return false;
      }
    }).slice(0, 200);

    const result = await Promise.all(candidates.map(async (candidate) => {
      // Guild cache is synchronized by the Guilds intent; avoid one API request per user guild.
      const guild = client?.guilds.cache.get(candidate.id) ?? null;
      const botPresent = Boolean(guild);
      let authorized = guild ? false : true; // Preserve users’ ability to invite Guard to servers where it is absent.

      if (guild) {
        const member = guild.members.cache.get(session.user.id) ?? await guild.members.fetch(session.user.id).catch(() => null);
        if (!member) {
          authorized = false;
        } else {
          authorized = member.id === guild.ownerId || member.permissions.has(PermissionFlagsBits.Administrator) || member.permissions.has(PermissionFlagsBits.ManageGuild);
        }
      }

      if (!authorized) return null;
      const iconUrl = candidate.icon
        ? `https://cdn.discordapp.com/icons/${candidate.id}/${candidate.icon}.png?size=128`
        : null;
      return {
        id: candidate.id,
        name: candidate.name,
        icon: candidate.icon,
        iconUrl,
        owner: candidate.owner,
        botPresent,
      };
    }));
    return result.filter((guild): guild is NonNullable<typeof guild> => guild !== null);
  }

  private getSession(req: Request): SessionRecord | null {
    const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    return id ? this.db.getSession(id) : null;
  }

  private readTokenData(encrypted: string): StoredTokenData | null {
    try {
      return JSON.parse(this.decrypt(encrypted)) as StoredTokenData;
    } catch {
      return null;
    }
  }

  private getValidTokens(session: SessionRecord): Promise<StoredTokenData> {
    const data = this.readTokenData(session.encryptedTokens);
    if (data && data.expiresAt > Date.now() + 60_000) return Promise.resolve(data);

    // Serialize refresh per session ID: Discord rotates refresh tokens, so concurrent refreshes
    // using the same old refresh token race and invalidate each other.
    const inFlight = this.refreshInFlight.get(session.id);
    if (inFlight) return inFlight;

    const promise = this.refreshSessionTokens(session.id).finally(() => {
      this.refreshInFlight.delete(session.id);
    });
    this.refreshInFlight.set(session.id, promise);
    return promise;
  }

  private async refreshSessionTokens(sessionId: string): Promise<StoredTokenData> {
    // Re-read from SQLite inside the serialized section: another request may already have refreshed.
    const current = this.db.getSession(sessionId);
    if (!current) throw new OAuthInvalidGrantError('This dashboard session no longer exists. Sign in again.');

    const latest = this.readTokenData(current.encryptedTokens);
    if (!latest) {
      this.db.deleteSession(sessionId);
      throw new OAuthInvalidGrantError('Session credentials could not be read. Sign in again.');
    }
    if (latest.expiresAt > Date.now() + 60_000) return latest;

    let response: OAuthTokenResponse;
    try {
      response = await this.tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: latest.refreshToken,
      });
    } catch (error) {
      if (error instanceof OAuthInvalidGrantError) {
        // Revoked or expired refresh token: end this session so the browser must re-authenticate.
        this.db.deleteSession(sessionId);
      }
      throw error;
    }

    // Discord rotates the refresh token immediately on exchange. Persist the new token pair even if
    // fetching the guild list fails transiently (fall back to the previous cached guild list).
    const guilds = await this.fetchAllGuilds(response.access_token).catch(() => latest.guilds);
    const updated: StoredTokenData = {
      accessToken: response.access_token,
      refreshToken: response.refresh_token || latest.refreshToken,
      expiresAt: Date.now() + response.expires_in * 1000,
      guilds,
    };

    // Never resurrect a session the user logged out of while refresh was in flight.
    if (!this.db.getSession(sessionId)) throw new OAuthInvalidGrantError('Session was signed out during token refresh.');
    const updatedSession: SessionRecord = { ...current, encryptedTokens: this.encrypt(JSON.stringify(updated)) };
    this.db.saveSession(updatedSession);
    return updated;
  }

  private async exchangeCode(code: string): Promise<OAuthTokenResponse> {
    return this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri(),
    });
  }

  private async tokenRequest(parameters: Record<string, string>): Promise<OAuthTokenResponse> {
    const basic = Buffer.from(`${this.env.discordClientId}:${this.env.discordClientSecret}`).toString('base64');
    const response = await fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(parameters).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      if ((response.status === 400 || response.status === 401) && body.includes('invalid_grant')) {
        throw new OAuthInvalidGrantError();
      }
      throw new Error(`Discord token endpoint returned ${response.status}`);
    }
    const data = await response.json() as Partial<OAuthTokenResponse>;
    if (!data.access_token || !data.refresh_token || typeof data.expires_in !== 'number') throw new Error('Discord token response was incomplete');
    return data as OAuthTokenResponse;
  }

  private async fetchDiscordUser(accessToken: string): Promise<ApiUser> {
    const response = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error('Could not retrieve Discord profile');
    const data = await response.json() as DiscordUserResponse;
    return { id: data.id, username: data.username, globalName: data.global_name ?? null, avatar: data.avatar ?? null };
  }

  private async fetchAllGuilds(accessToken: string): Promise<OAuthGuild[]> {
    const guilds: OAuthGuild[] = [];
    let after = '';
    for (let page = 0; page < 5; page++) {
      const url = new URL('https://discord.com/api/v10/users/@me/guilds');
      url.searchParams.set('limit', '200');
      if (after) url.searchParams.set('after', after);
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Discord guild endpoint returned ${response.status}`);
      const batch = await response.json() as OAuthGuild[];
      guilds.push(...batch);
      if (batch.length < 200) break;
      after = batch[batch.length - 1].id;
    }
    return guilds;
  }

  private redirectUri(): string {
    return `${this.env.dashboardUrl}/api/auth/callback`;
  }

  private encrypt(value: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [iv, tag, encrypted].map((part) => part.toString('base64url')).join('.');
  }

  private decrypt(value: string): string {
    const [ivText, tagText, dataText] = value.split('.');
    if (!ivText || !tagText || !dataText) throw new Error('Invalid encrypted session data');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivText, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataText, 'base64url')), decipher.final()]).toString('utf8');
  }
}

function randomToken(bytes: number): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    try {
      result[key] = decodeURIComponent(raw);
    } catch {
      result[key] = raw;
    }
  }
  return result;
}

function serializeCookie(name: string, value: string, maxAgeSeconds: number, secure: boolean, sameSite: 'lax' | 'strict'): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Max-Age=${maxAgeSeconds}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${sameSite === 'lax' ? 'Lax' : 'Strict'}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function setCookie(res: Response, name: string, value: string, maxAgeSeconds: number, secure: boolean, sameSite: 'lax' | 'strict'): void {
  appendSetCookie(res, serializeCookie(name, value, maxAgeSeconds, secure, sameSite));
}

function clearCookie(res: Response, name: string, secure: boolean): void {
  appendSetCookie(res, serializeCookie(name, '', 0, secure, 'lax'));
}

function appendSetCookie(res: Response, value: string): void {
  const current = res.getHeader('Set-Cookie');
  const existing = Array.isArray(current) ? current.map(String) : current ? [String(current)] : [];
  res.setHeader('Set-Cookie', [...existing, value]);
}
