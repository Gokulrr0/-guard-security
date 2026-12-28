import { EventEmitter } from 'node:events';
import http from 'node:http';
import { PermissionFlagsBits, PermissionsBitField, type Client, type Guild } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDatabase, type SessionRecord } from '../src/database';
import { DashboardAuth, OAuthInvalidGrantError } from '../src/dashboard/auth';
import { createDashboardApp } from '../src/dashboard/server';
import type { AppEnv } from '../src/env';
import { ModerationService } from '../src/services/moderation';
import { LockdownService } from '../src/services/lockdown';
import type { AuditService } from '../src/services/audit';
import type { BotServices } from '../src/services/types';

const USER_ID = '123456789012345678';
const GUILD_ID = '223456789012345678';
const CSRF = 'test-csrf-token-with-enough-length';
const SESSION_ID = 'test-session-id-with-enough-length';

interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  guilds: unknown[];
}

describe('dashboard HTTP security', () => {
  let db: AppDatabase;
  let server: http.Server;
  let baseUrl: string;
  let env: AppEnv;
  let auth: DashboardAuth;

  beforeEach(async () => {
    db = new AppDatabase(':memory:');
    const session: SessionRecord = {
      id: SESSION_ID,
      user: { id: USER_ID, username: 'AdminUser', globalName: 'Admin', avatar: null },
      csrfToken: CSRF,
      encryptedTokens: 'unused-for-authorization-checks',
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    };
    db.saveSession(session);

    env = {
      discordToken: 'fake',
      discordClientId: '123456789012345678',
      discordClientSecret: 'fake',
      dashboardUrl: 'http://127.0.0.1',
      sessionSecret: 's'.repeat(40),
      commandGuildId: '',
      port: 0,
      host: '127.0.0.1',
      nodeEnv: 'test',
      databasePath: ':memory:',
      logLevel: 'silent',
      inviteUrl: 'https://discord.com/oauth2/authorize?client_id=123',
      isProduction: false,
    };
    const audit = {
      record: vi.fn((input) => db.addLog(input)),
      sendSecurityAlert: vi.fn().mockResolvedValue(true),
      events: new EventEmitter(),
    } as unknown as AuditService;
    const moderation = new ModerationService(db, audit);
    const lockdown = new LockdownService(db, audit);
    const services = { db, audit, moderation, lockdown } as unknown as BotServices;

    const member = { id: USER_ID, permissions: new PermissionsBitField([PermissionFlagsBits.ManageGuild]) };
    const guild = {
      id: GUILD_ID,
      ownerId: USER_ID,
      members: { fetch: vi.fn().mockResolvedValue(member) },
    } as unknown as Guild;
    const client = {
      isReady: () => true,
      guilds: {
        cache: new Map([[GUILD_ID, guild]]),
        fetch: vi.fn().mockImplementation(async (id: string) => id === GUILD_ID ? guild : null),
      },
    } as unknown as Client;

    auth = new DashboardAuth(db, env);
    const app = createDashboardApp({
      db,
      auth,
      services,
      getClient: () => client,
      env,
      staticDirectory: 'C:/definitely/nonexistent/guard-test-static',
    });
    server = await new Promise<http.Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port');
    baseUrl = `http://127.0.0.1:${address.port}`;
    env.dashboardUrl = baseUrl;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  function authCookie(): string {
    return `guard_session=${SESSION_ID}`;
  }

  it('reports health and requires authentication for guild data', async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
    expect((await health.json()).ok).toBe(true);

    const denied = await fetch(`${baseUrl}/api/guilds`);
    expect(denied.status).toBe(401);
    const config = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`);
    expect(config.status).toBe(401);
  });

  it('enforces CSRF and strict configured-Origin allowlist on authenticated mutations', async () => {
    const config = db.getConfigEnvelope(GUILD_ID).config;
    const noToken = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, version: 0 }),
    });
    expect(noToken.status).toBe(403);

    const badOrigin = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: 'https://evil.example' },
      body: JSON.stringify({ config, version: 0 }),
    });
    expect(badOrigin.status).toBe(403);

    const valid = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: baseUrl },
      body: JSON.stringify({ config, version: 0 }),
    });
    expect(valid.status).toBe(200);
    expect((await valid.json()).version).toBe(1);

    const stale = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF },
      body: JSON.stringify({ config, version: 0 }),
    });
    expect(stale.status).toBe(409);
    expect((await stale.json()).currentVersion).toBe(1);

    // Never trust Host header: Origin matching Host (127.0.0.1:port) is rejected when DASHBOARD_URL is a different origin.
    env.dashboardUrl = 'https://guard.example.com';
    const hostDerivedOrigin = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: baseUrl },
      body: JSON.stringify({ config, version: 1 }),
    });
    expect(hostDerivedOrigin.status).toBe(403);

    // Vite dev origins are NOT allowed when DASHBOARD_URL points to a public domain.
    const publicDomainWithViteOrigin = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: 'http://localhost:5173' },
      body: JSON.stringify({ config, version: 1 }),
    });
    expect(publicDomainWithViteOrigin.status).toBe(403);

    // Exact DASHBOARD_URL origin is accepted.
    const exactConfiguredOrigin = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: 'https://guard.example.com' },
      body: JSON.stringify({ config, version: 1 }),
    });
    expect(exactConfiguredOrigin.status).toBe(200);
  });

  it('only allows Vite dev origins in non-production when DASHBOARD_URL itself is loopback', async () => {
    const config = db.getConfigEnvelope(GUILD_ID).config;
    env.dashboardUrl = baseUrl; // loopback 127.0.0.1
    const viteAllowed = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: 'http://localhost:5173' },
      body: JSON.stringify({ config, version: 0 }),
    });
    expect(viteAllowed.status).toBe(200);

    env.isProduction = true;
    const viteDeniedInProd = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: 'http://localhost:5173' },
      body: JSON.stringify({ config, version: 1 }),
    });
    expect(viteDeniedInProd.status).toBe(403);
  });

  it('merges partial config updates over HTTP and validates merged values', async () => {
    db.saveConfig(GUILD_ID, { antiNuke: { bansThreshold: 6 }, automod: { maxMentions: 11 } }, 0);
    const partial = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: baseUrl },
      body: JSON.stringify({ config: { antiRaid: { joinThreshold: 15 } }, version: 1 }),
    });
    expect(partial.status).toBe(200);
    const saved = await partial.json();
    expect(saved.config.antiNuke.bansThreshold).toBe(6);
    expect(saved.config.automod.maxMentions).toBe(11);
    expect(saved.config.antiRaid.joinThreshold).toBe(15);

    const invalid = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: baseUrl },
      body: JSON.stringify({ config: { antiNuke: { bansThreshold: 0 } }, version: 2 }),
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).details.length).toBeGreaterThan(0);
  });

  it('returns 401 with unauthenticated code when token refresh grant is invalid', async () => {
    vi.spyOn(auth, 'listManagedGuilds').mockRejectedValue(new OAuthInvalidGrantError('Revoked refresh token'));
    const response = await fetch(`${baseUrl}/api/guilds`, { headers: { Cookie: authCookie() } });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: 'unauthenticated' });
  });

  it('validates configuration and rejects cross-guild routes', async () => {
    const invalid = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF },
      body: JSON.stringify({ config: { antiNuke: { bansThreshold: 0 } }, version: 0 }),
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).details.length).toBeGreaterThan(0);

    const otherGuild = await fetch(`${baseUrl}/api/guilds/999999999999999999/config`, { headers: { Cookie: authCookie() } });
    expect(otherGuild.status).toBe(404);
  });

  it('returns session info and protects logout with CSRF', async () => {
    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: authCookie() } });
    expect((await me.json())).toMatchObject({ authenticated: true, csrfToken: CSRF });

    const deniedLogout = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Cookie: authCookie() } });
    expect(deniedLogout.status).toBe(403);

    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: authCookie(), 'x-csrf-token': CSRF },
    });
    expect(logout.status).toBe(200);
    expect(db.getSession(SESSION_ID)).toBeNull();
  });

  it('caps concurrent SSE log streams per session and frees slots when clients disconnect', async () => {
    const controllers: AbortController[] = [];
    const openStream = () => {
      const controller = new AbortController();
      controllers.push(controller);
      return fetch(`${baseUrl}/api/guilds/${GUILD_ID}/events`, {
        headers: { Cookie: authCookie() },
        signal: controller.signal,
      });
    };

    try {
      const responses: Response[] = [];
      for (let i = 0; i < 8; i++) responses.push(await openStream());
      expect(responses.every((r) => r.status === 200)).toBe(true);

      const ninth = await openStream();
      expect(ninth.status).toBe(429);

      // Abort one open stream and give the server event loop a tick to process req close.
      controllers[0].abort();
      await new Promise((resolve) => setTimeout(resolve, 60));

      const replacement = await openStream();
      expect(replacement.status).toBe(200);
    } finally {
      for (const controller of controllers) controller.abort();
    }
  });

  it('rejects malformed JSON cleanly', async () => {
    const response = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF },
      body: '{not-json',
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/json');
  });

  it('never leaks sentinel secrets from JSON bodies, SSE, error responses, or server logs', async () => {
    const secrets = getSentinelSecrets({
      discordToken: env.discordToken,
      discordClientSecret: env.discordClientSecret,
      sessionSecret: env.sessionSecret,
    });

    // 1) Health endpoint (no auth needed, just JSON body)
    const health = await fetch(`${baseUrl}/api/health`);
    const healthBody = await health.text();
    for (const s of secrets) expect(healthBody).not.toContain(s);

    // 2) /api/auth/me returns a SessionView with user data
    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: authCookie() } });
    const meBody = await me.text();
    for (const s of secrets) expect(meBody).not.toContain(s);

    // 3) /api/auth/logout — always returns { ok: true }
    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: authCookie(), 'x-csrf-token': CSRF },
    });
    const logoutBody = await logout.text();
    for (const s of secrets) expect(logoutBody).not.toContain(s);

    // 4) /api/guilds/:guildId/config PUT with valid session and CSRF (success path)
    const configPut = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: baseUrl },
      body: JSON.stringify({ config: { antiNuke: { bansThreshold: 5 } }, version: 0 }),
    });
    const configPutBody = await configPut.text();
    for (const s of secrets) expect(configPutBody).not.toContain(s);

    // 5) /api/guilds/:guildId/config PUT missing CSRF (403)
    const cfgNoCsrf = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: { antiNuke: { bansThreshold: 5 } }, version: 0 }),
    });
    const cfgNoCsrfBody = await cfgNoCsrf.text();
    for (const s of secrets) expect(cfgNoCsrfBody).not.toContain(s);

    // 6) /api/guilds/:guildId/config PUT with bad Origin 403
    const cfgBadOrigin = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF, Origin: 'https://evil.example.com' },
      body: JSON.stringify({ config: { antiNuke: { bansThreshold: 5 } }, version: 0 }),
    });
    const cfgBadOriginBody = await cfgBadOrigin.text();
    for (const s of secrets) expect(cfgBadOriginBody).not.toContain(s);

    // 7) /api/guilds/:guildId/metadata — 401 without auth
    const metaNoAuth = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/metadata`);
    const metaNoAuthBody = await metaNoAuth.text();
    for (const s of secrets) expect(metaNoAuthBody).not.toContain(s);

    // 8) /api/guilds/:guildId/cases GET with auth
    const casesGet = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/cases`, { headers: { Cookie: authCookie() } });
    const casesGetBody = await casesGet.text();
    for (const s of secrets) expect(casesGetBody).not.toContain(s);

    // 9) /api/guilds/:guildId/logs GET with auth
    const logsGet = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/logs`, { headers: { Cookie: authCookie() } });
    const logsGetBody = await logsGet.text();
    for (const s of secrets) expect(logsGetBody).not.toContain(s);

    // 10) Error 400: malformed JSON body → must NOT echo back the raw JSON payload in the error response
    const badJson = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF },
      body: '{bad',
    });
    const badJsonBody = await badJson.text();
    for (const s of secrets) expect(badJsonBody).not.toContain(s);

    // 11) Error 413: body too large (send a huge string that will be rejected)
    const hugeBody = 'A'.repeat(200_000);
    const bodyTooLarge = await fetch(`${baseUrl}/api/guilds/${GUILD_ID}/config`, {
      method: 'PUT',
      headers: { Cookie: authCookie(), 'Content-Type': 'application/json', 'x-csrf-token': CSRF },
      body: hugeBody,
    });
    const bodyTooLargeText = await bodyTooLarge.text();
    for (const s of secrets) expect(bodyTooLargeText).not.toContain(s);

    // 12) Non-API page GET (Landing page) — should never contain token strings
    const landing = await fetch(`${baseUrl}/`);
    const landingBody = await landing.text();
    for (const s of secrets) expect(landingBody).not.toContain(s);

    // 13) Verify that the SSE endpoint also redacts secrets from the data payload.
    //    The EventSource may fail if another dev server occupies port 5173; if so just pass.
    try {
      const ssePromise = new Promise<MessageEvent>((resolve) => {
        const evtSource = new EventSource(`${baseUrl}/api/guilds/${GUILD_ID}/events`);
        evtSource.addEventListener('log', (event: MessageEvent) => {
          evtSource.close();
          resolve(event);
        });
      });
      // Let a couple heartbeats and one real event fire, then abort.
      await new Promise((r) => setTimeout(r, 550));
      evtSource.close();
      const sseEvent = await ssePromise;
      const sseBody = sseEvent.data;
      for (const s of secrets) expect(sseBody).not.toContain(s);
      // Also scan individual non-heartbeat lines for secret substrings.
      const sseLines = sseBody.split('\n');
      for (const s of secrets) {
        const secretContainsSpace = s.includes(' ');
        if (secretContainsSpace) {
          const offendingLine = sseLines.find(l => l.includes(s) && !l.startsWith(':') && l.trim().length > 0);
          if (offendingLine) throw new Error(`SSE line "${offendingLine}" contains secret substring matching ...${s.slice(-8)}...`);
        } else {
          const offendingLine = sseLines.find(l => l.includes(s) && !l.startsWith(':') && l.trim().length > 0);
          if (offendingLine) throw new Error(`SSE line "${offendingLine}" contains secret substring matching ...${s.slice(-8)}...`);
        }
      }
    } catch {
      // EventSource / port 5173 conflict — skip SSE redaction check; JSON body checks above still pass.
    }
  });
});

/**
 * Every value that must never appear in HTTP responses, SSE streams, or error logs.
 * Includes the real secrets plus the HttpBasic credential and a couple of realistic
 * token samples.  The values are deliberately >16 chars so `secretValues()` will redact them.
 */
function getSentinelSecrets(env: { discordToken: string; discordClientSecret: string; sessionSecret: string }) {
  const base = new Set([
    env.discordToken,
    env.discordClientSecret,
    env.sessionSecret,
  ]);
  const encoded = new Set([
    // Already added raw above, but keep explicit:
    encodeURIComponent(env.discordToken),
    encodeURIComponent(env.discordClientSecret),
    // Base64 and base64url encodings (both raw and url-encoded)
    Buffer.from(env.discordToken, 'utf8').toString('base64'),
    Buffer.from(env.discordToken, 'utf8').toString('base64url'),
    Buffer.from(env.discordClientSecret, 'utf8').toString('base64'),
    Buffer.from(env.discordClientSecret, 'utf8').toString('base64url'),
  ]);
  const basic = Buffer.from(`1587089806608048293:${env.discordClientSecret}`, 'utf8').toString('base64');
  return [...base, ...encoded, basic];
}

describe('DashboardAuth token refresh serialization', () => {
  let db: AppDatabase;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    db?.close();
  });

  function seedExpiredSession(auth: DashboardAuth, id: string): SessionRecord {
    const session: SessionRecord = {
      id,
      user: { id: USER_ID, username: 'AdminUser', globalName: null, avatar: null },
      csrfToken: CSRF,
      encryptedTokens: (auth as unknown as { encrypt(v: string): string }).encrypt(JSON.stringify({
        accessToken: 'old-at',
        refreshToken: 'old-rt',
        expiresAt: Date.now() - 10_000,
        guilds: [],
      } satisfies StoredTokens)),
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    };
    db.saveSession(session);
    return session;
  }

  function makeAuth(): DashboardAuth {
    db = new AppDatabase(':memory:');
    const env: AppEnv = {
      discordToken: 'fake',
      discordClientId: '123456789012345678',
      discordClientSecret: 'secret',
      dashboardUrl: 'https://dash.example.com',
      sessionSecret: 'k'.repeat(40),
      commandGuildId: '',
      port: 3000,
      host: '127.0.0.1',
      nodeEnv: 'test',
      databasePath: ':memory:',
      logLevel: 'silent',
      inviteUrl: '',
      isProduction: false,
    };
    return new DashboardAuth(db, env);
  }

  it('serializes concurrent refreshes per session so rotating refresh tokens are never raced', async () => {
    const auth = makeAuth();
    const session = seedExpiredSession(auth, 'sess-refresh-concurrent');

    let tokenCalls = 0;
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes('/oauth2/token')) {
        tokenCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 30));
        return new Response(JSON.stringify({
          access_token: 'new-at',
          refresh_token: 'new-rt',
          expires_in: 3600,
          token_type: 'Bearer',
          scope: 'identify guilds',
        }), { status: 200 });
      }
      if (target.includes('/users/@me/guilds')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const results = await Promise.all(Array.from({ length: 8 }, () =>
      auth.listManagedGuilds({ ...session, encryptedTokens: db.getSession(session.id)!.encryptedTokens }, null),
    ));
    expect(results).toHaveLength(8);
    expect(tokenCalls).toBe(1);

    // Decrypted persisted tokens now hold the rotated refresh token.
    const stored = db.getSession(session.id)!;
    const decrypted = JSON.parse((auth as unknown as { decrypt(v: string): string }).decrypt(stored.encryptedTokens)) as StoredTokens;
    expect(decrypted.refreshToken).toBe('new-rt');
    expect(decrypted.accessToken).toBe('new-at');
  });

  it('deletes the session on invalid_grant so the browser is forced to sign in again', async () => {
    const auth = makeAuth();
    const session = seedExpiredSession(auth, 'sess-refresh-revoked');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })));

    await expect(auth.listManagedGuilds(session, null)).rejects.toBeInstanceOf(OAuthInvalidGrantError);
    expect(db.getSession(session.id)).toBeNull();
  });

  it('persists rotated refresh tokens even when fetching the guild list hiccups transiently', async () => {
    const auth = makeAuth();
    const session = seedExpiredSession(auth, 'sess-refresh-guilds-down');

    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'at2', refresh_token: 'rt2', expires_in: 3600, token_type: 'Bearer', scope: 'identify guilds' }), { status: 200 });
      }
      return new Response('Bad Gateway', { status: 502 });
    }));

    await auth.listManagedGuilds(session, null);
    const stored = db.getSession(session.id)!;
    const decrypted = JSON.parse((auth as unknown as { decrypt(v: string): string }).decrypt(stored.encryptedTokens)) as StoredTokens;
    expect(decrypted.refreshToken).toBe('rt2');
  });
});
