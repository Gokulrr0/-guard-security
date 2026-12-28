# Guard Security

A production-oriented Discord moderation, anti-nuke, anti-raid, anti-spam, and AutoMod bot with an authenticated React control panel.

Guard is intentionally **transparent and per-server**:

- There is **no hidden bot-owner override**, secret command, or nuke function.
- The Discord application owner has no special access to customer servers.
- Every dashboard user must be a current server member with **Manage Server**, **Administrator**, or server ownership.
- Explicit exemptions in Anti-Nuke (`trustedUserIds`) are configured separately by each server and are visible in its config and change logs.

## Features

### Security and moderation

- **Anti-Nuke** with Discord audit-log attribution and per-actor sliding windows for:
  - member bans and kicks;
  - channel deletions and creations;
  - role deletions and creations;
  - dangerous role additions (`Administrator`, role/channel/server/webhook management, ban/kick/timeout, mentions);
  - dangerous channel permission-overwrite changes;
  - webhook create, update, and delete events.
- **Measured anti-nuke responses:** remove roles (default, stores a recoverable role snapshot), quarantine (honors the Anti-Nuke quarantine role override), or explicit ban. Optional automatic temporary lockdown that never shortens an already-active lockdown.
  - The **5-minute punishment cooldown only starts after a successful punishment**. Failures apply a short **30-second retry cooldown** and send an urgent **Manual Action Required** alert so a failing response never gives an attacker a 5-minute free pass. In-flight per-actor serialization prevents double-punishment races.
  - Ban events are marked so the matching `GuildMemberRemove` departure is never double-counted as a kick. Webhook gateway bursts are coalesced and deduplicated by audit entry ID. Overwrite edits match Discord’s `ChannelOverwrite*` audit event types and ignore harmless cosmetic permission tweaks.
- **Anti-Raid:** join-surge detection with alert, temporary lockdown, or quarantine response, plus optional minimum account-age checks. Active-raid duration is computed in milliseconds, only refreshes on an initial trigger or a fresh surge (not on isolated trickle joins), and resets cleanly when Anti-Raid is disabled.
- **Reversible, crash-safe quarantine:**
  - Saves the recovery snapshot to SQLite **before** changing Discord roles, so a partial Discord failure never leaves a stripped member without a recovery record.
  - Records the exact isolation role IDs applied and excludes all configured quarantine roles (Anti-Raid and Anti-Nuke) from “original roles”, so release never restores an isolation role.
  - Release removes recorded isolation roles first, then restores original roles Guard can manage. If any removal or restoration fails, the quarantine record **stays active** and a `quarantine_release_incomplete` audit entry records the failed role IDs for retry.
- **Temporary lockdown:** blocks non-staff messages outside configured log channels through message deletion (never rewrites channel permission overwrites), persists expiry timestamps in SQLite, restores expiry timers on startup, and uses an atomic database transition so expiry is processed and logged once.
- **Anti-Spam:** message-rate and duplicate-message windows, timeout/warn/quarantine responses, cooldowns against repeated punishment, and channel/moderator exemptions.
- **AutoMod:** invite filtering (optional server-ID allowlist that resolves every unique invite code up to 5 lookups and fails closed above 5), link filtering that parses every URL host against domain allowlists, blocked domains and phrases (zero-width obfuscation characters stripped), mention limits, message-length limits, and caps filtering. Punishment cooldowns (90 seconds) only start after a successful response; failures retry after 15 seconds while violating messages are still deleted.
- **Slash moderation:** ban, unban, kick, timeout, untimeout, warn, warnings, case lookup, message purge, quarantine/unquarantine, lockdown/unlockdown, security status, and ping. All moderation commands verify the acting moderator’s role hierarchy against the target, and `/warn` checks target manageability.
- **Dual logging:** persistent searchable dashboard audit history (LIKE wildcards escaped so searches are literal) plus optional Discord mod/security log channels. SQLite and SSE live events always record immediately; forwarding to Discord channels is spaced per guild (1s for critical, 2.5s otherwise) to respect Discord channel rate limits. Security alert cooldowns start only after a message is successfully sent to Discord. Message content is **not** logged by default.

### Advanced dashboard

- Discord OAuth2 sign-in (`identify` and `guilds` scopes only), with bounded single-use OAuth `state` entries (10-minute TTL, max 5,000 pending).
- Server-side sessions with AES-256-GCM encrypted OAuth token storage, expiring sessions, `HttpOnly` cookies, and same-site protection.
  - Token refreshes are **serialized per session** so concurrent dashboard requests never race Discord’s one-time rotating refresh tokens.
  - Rotated tokens are persisted even if fetching the guild list hiccups temporarily, and a session signed out mid-refresh is never resurrected.
  - If Discord returns `invalid_grant` (revoked/expired grant), the session is deleted and the API returns HTTP 401 (`code: "unauthenticated"`). Any non-auth HTTP 401 in the dashboard returns the browser to the sign-in screen with a clear notice.
- CSRF token and **strict Origin allowlist** on mutations, Helmet CSP, API and action rate limits:
  - Only the exact origin of `DASHBOARD_URL` is trusted — `Host` or `X-Forwarded-Host` headers are never used to derive allowed origins.
  - `http://localhost:5173` and `http://127.0.0.1:5173` are allowed **only** outside production and only when `DASHBOARD_URL` itself uses a loopback host (`localhost`, `127.0.0.1`, `::1`).
- **Optimistic concurrency plus partial config merging:**
  - Config `PUT` accepts full configs or partial sections; patches are deep-merged onto current settings and validated with the full schema *after* merging, so omitted fields keep their saved values instead of resetting to defaults. `__proto__`/`constructor`/`prototype` keys are ignored.
  - The `version` field prevents two administrators from silently overwriting each other; conflicts return HTTP 409 with `{ error, currentVersion }`.
- Live audit activity via Server-Sent Events, capped at **8 concurrent streams per session per guild** and **150 per guild** (HTTP 429 above the cap), with listeners and timers cleaned up on disconnect.
- Real security posture checklist and score, bot permission/hierarchy health, 7-day activity chart, server statistics, and one-click test alerts.
- Detailed editors for Anti-Nuke, Anti-Raid, Anti-Spam, AutoMod, Moderation, and Logging.
- Live searchable audit logs, moderation cases, warning revocation, quarantine management, and lockdown controls.
- Responsive dark interface with keyboard-accessible controls, custom confirmation dialogs, loading/error/empty states, and conflict recovery.

## Requirements

- **Node.js 22.12+** (Node 24 recommended). Guard uses built-in `node:sqlite`, so no native SQLite compiler is required.
- A Discord application with bot user. Create one at <https://discord.com/developers/applications>.

## 1. Configure the Discord application

1. Open **Discord Developer Portal → your application**.
2. In **Bot**, enable these **Privileged Gateway Intents**:
   - **Server Members Intent** (`GUILD_MEMBERS`) — required for anti-raid joins and member management.
   - **Message Content Intent** (`MESSAGE_CONTENT`) — required for AutoMod, spam content checks, and lockdown message handling.
3. In **OAuth2 → Redirects**, add the exact callback URL:
   - Local production-style run: `http://localhost:3000/api/auth/callback`
   - Production example: `https://guard.example.com/api/auth/callback`
4. Copy:
   - Application **Client ID**;
   - OAuth2 **Client Secret**;
   - Bot **Token** (reset it if it was ever shared).

> Keep tokens and client secrets private. Never commit `.env` or send it to anyone.

## 2. Install and configure locally

Open PowerShell in this folder (`aegis-security`):

```powershell
npm.cmd install
Copy-Item .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Copy the generated random string into `DASHBOARD_SESSION_SECRET` in `.env`, then fill in:

```dotenv
DISCORD_TOKEN=your_bot_token
DISCORD_CLIENT_ID=your_application_client_id
DISCORD_CLIENT_SECRET=your_oauth2_client_secret
DASHBOARD_URL=http://localhost:3000
DASHBOARD_SESSION_SECRET=the_64_plus_character_random_value
```

Generate a secret with at least 32 characters. Guard refuses to start with a weak or missing session secret.

## 3. Run locally

### Development (hot reload)

```powershell
npm.cmd run dev
```

For a local Vite development session, update `.env`:

```dotenv
DASHBOARD_URL=http://localhost:5173
```

Also register `http://localhost:5173/api/auth/callback` in Discord OAuth2 Redirects (Vite proxies `/api` to port `3000`). Open **<http://localhost:5173>**.

### Production build on one port

```powershell
npm.cmd run build
$env:NODE_ENV = "production"
npm.cmd start
```

With `DASHBOARD_URL=http://localhost:3000`, open **<http://localhost:3000>**.

Set `NODE_ENV=production` in your process manager or hosting environment so cookies receive the `Secure` flag and static caching/security settings are enabled. For `https://` production URLs, `Secure` cookies require HTTPS at the browser.

## 4. Invite Guard and configure permissions

The dashboard generates a least-privilege invite link without `Administrator`. It requests:

- View Channels, Send Messages, Embed Links, Attach Files, Read Message History, Add Reactions
- Manage Messages (AutoMod deletion/purge)
- Kick Members, Ban Members, Timeout Members
- Manage Roles (anti-nuke/quarantine responses)
- View Audit Log (**essential** for Anti-Nuke attribution)

After inviting:

1. Move **Guard’s role above roles it may need to moderate** (below the server owner, as Discord requires). It can never manage the server owner.
2. Put Guard high enough for quarantine roles and member roles it may remove.
3. In a test server, enable only the protections you understand and configure a **Security log channel**.
4. Use **Send test alert** on the Overview or Logging page to verify channel permissions.
5. Test with non-admin volunteer test accounts—not by performing real mass deletions.

### Recommended quarantine role

Create a role named `Guard Quarantine` below Guard’s highest role. Do not give it dangerous permissions. You can optionally deny Send Messages in selected channels, but note that lockdown already handles message blocking globally. Set its role ID in Anti-Nuke/Anti-Raid settings. Quarantine removes roles Guard can edit; roles above Guard cannot be removed and are reported.

## Dashboard and access model

| Area | Who can use it |
|---|---|
| Slash moderation commands | Discord permission specified by command (`Ban Members`, `Kick Members`, `Moderate Members`, `Manage Messages`, or `Manage Server`), plus runtime target hierarchy checks |
| `/security` | Any server member (read-only status) |
| `/warnings` for yourself | The member viewing their own warnings |
| Dashboard sign-in | Discord OAuth2 account |
| Dashboard guild management | Current guild member with `Manage Server`, `Administrator`, or guild ownership, re-checked live on every guild request |

There is **no global dashboard administrator list** and no backdoor by user ID. If your team manages customer servers, make your team normal visible roles on those servers and grant them Discord’s `Manage Server` permission with the server owner’s explicit agreement.

## Anti-Nuke behavior and honest limitations

- Guard reads Discord’s audit log to identify the executor. It does not punish on an unattributed event; instead it logs an attribution warning.
- The guild owner and Guard itself are never actioned. Explicit `trustedUserIds` are per-server opt-outs and should be used sparingly.
- Successful punishments start a 5-minute per-guild/actor cooldown to prevent punishment loops. Failed punishments use a 30-second retry cooldown and send an immediate manual-action security alert. Counts still use the configured rolling window (sliding-window buckets retain their own longest retention so short 2-second spam windows never truncate 120-second anti-nuke windows).
- Thresholds are per metric. The default settings are starting points, not a universal fit for every community. Tune for busy staff teams.
- Discord can rate-limit or delay audit-log availability. Bot restarts clear in-memory burst counters, while configuration, quarantine records, cases, sessions, and timed lockdowns persist in SQLite.
- **Lockdown does not rewrite channel permission overwrites.** It blocks non-staff messages through message deletion, avoiding risky mass permission edits and restoring channels automatically. Moderators and configured log channels remain usable.
- Discord always requires the bot’s role to be higher than roles it removes. Roles above Guard cannot be forcibly stripped by any bot.

## Slash commands

| Command | Purpose |
|---|---|
| `/ping` | Gateway and round-trip latency |
| `/security` | Current protection status for this server |
| `/ban`, `/unban` | Ban by member/user ID and unban by user ID |
| `/kick` | Kick a member |
| `/timeout`, `/untimeout` | Add/remove timeouts (up to Discord’s 28-day maximum) |
| `/warn`, `/warnings` | Record warnings and inspect active warnings |
| `/case` | View a case by ID in the current server |
| `/clear` | Bulk-delete up to 100 recent messages (skips messages 14+ days old) |
| `/quarantine`, `/unquarantine` | Reversible quarantine and release |
| `/lockdown`, `/unlockdown` | Temporary non-staff message lockdown and manual release |

Commands register globally on bot startup unless `COMMAND_GUILD_ID` is set. Global slash commands can take up to an hour to appear in Discord clients; set `COMMAND_GUILD_ID` during testing for instant guild registration. You can also run:

```powershell
npm.cmd run deploy-commands
```

## Database, backups, and privacy

- Default database path: `./data/guard.db` (SQLite WAL mode).
- Stored data: per-guild configuration, moderation cases, audit metadata, active/inactive quarantine records, timed lockdowns, and encrypted dashboard sessions.
- OAuth access and refresh tokens are encrypted using a key derived from `DASHBOARD_SESSION_SECRET`. Rotating that secret invalidates the ability to decrypt existing tokens/sessions; users must sign in again. Do not rotate it casually in production.
- To back up safely, stop Guard (or use SQLite online backup tooling), copy `guard.db` along with consistent `-wal`/`-shm` state if applicable, and keep `DASHBOARD_SESSION_SECRET` backed up securely.
- `logMessageContent` defaults to off. Leave it off unless your server’s privacy policy and community rules justify message excerpts.

## Docker deployment

Create `.env` with production values, especially a public HTTPS `DASHBOARD_URL` and a strong `DASHBOARD_SESSION_SECRET`.

```powershell
docker compose up -d --build
```

Compose overrides container bind host to `0.0.0.0` and stores SQLite on the named volume `guard-data`. Put a TLS reverse proxy (Caddy, nginx, Traefik, or your hosting platform) in front of port 3000. Forward the standard `Host` and `X-Forwarded-Proto` headers. Guard enables Express `trust proxy` in production.

Example Caddy site:

```caddyfile
guard.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

## Tests and checks

```powershell
npm.cmd run typecheck   # strict server + web TypeScript checks
npm.cmd test            # 53 Vitest cases across filters, DB/migrations, attribution/anti-nuke, quarantine/lockdown lifecycle, anti-raid/spam, and HTTP/OAuth/SSE security
npm.cmd run build       # compiles server and bundles dashboard
```

The test suite never contacts Discord (Discord HTTP and invite lookups are mocked with `fetch`) and uses in-memory or temporary SQLite databases.

## Troubleshooting

- **Guard refuses to start:** check the named environment field in the error. `.env` must have bot token, client ID, client secret, and a session secret of at least 32 characters.
- **Bot token login fails / disallowed intents:** verify the token and enable Server Members and Message Content intents in the Developer Portal.
- **OAuth redirects back with an error:** the redirect URI in Discord must exactly match `${DASHBOARD_URL}/api/auth/callback` (scheme, host, port, and path).
- **Bot is online but dashboard says starting:** wait for the ready event and verify Discord gateway connectivity.
- **Audit attribution unavailable:** grant View Audit Log, ensure Guard is not being rate-limited, and check audit log visibility.
- **Automod does not detect text:** enable Message Content Intent and confirm AutoMod is enabled and the channel is not ignored.
- **Quarantine release reports failed roles:** move Guard above those roles or remove deleted/unmanageable roles manually, then retry release.
- **Changed settings do not save:** another administrator saved first (HTTP 409). Use **Reload latest**, review their changes, and re-apply yours.
- **Redirected to sign-in / “Session expired”:** your Discord refresh token expired or was revoked (`invalid_grant`), or you logged out in another tab. Sign in with Discord again.
- **`Request origin is not allowed` (403):** open the dashboard using the exact origin in `DASHBOARD_URL` (same scheme, hostname, and port). Vite `5173` origins are only accepted outside production when `DASHBOARD_URL` is a localhost/loopback URL.
- **429 on live log streams:** close extra dashboard tabs for that server; each session can hold at most 8 live SSE streams per guild.
