import type { AppEnv } from '../env';

/**
 * Collects every bot-level secret and its common wire encodings so they can never
 * appear in HTTP responses, SSE streams, or server error logs.
 *
 * Short strings (<16 chars) are ignored so placeholder/test values never accidentally
 * redact ordinary words in responses.
 */
export function secretValues(env: Pick<AppEnv, 'discordToken' | 'discordClientSecret' | 'sessionSecret' | 'discordClientId'>): string[] {
  const values = new Set<string>();
  const rawSecrets = [env.discordToken, env.discordClientSecret, env.sessionSecret];
  for (const secret of rawSecrets) {
    if (!secret || secret.length < 16) continue;
    values.add(secret);
    values.add(encodeURIComponent(secret));
    values.add(Buffer.from(secret, 'utf8').toString('base64'));
    values.add(Buffer.from(secret, 'utf8').toString('base64url'));
  }
  if (env.discordClientSecret && env.discordClientId && env.discordClientSecret.length >= 16) {
    // OAuth token requests authenticate with HTTP Basic `client_id:client_secret`.
    const basic = Buffer.from(`${env.discordClientId}:${env.discordClientSecret}`, 'utf8').toString('base64');
    values.add(basic);
  }
  // Replace longer strings first so overlapping encodings cannot partially mask a secret.
  return [...values].sort((a, b) => b.length - a.length);
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (result.includes(secret)) result = result.split(secret).join('[redacted]');
  }
  return result;
}

export function redactErrorForLog(error: unknown, secrets: readonly string[]): string {
  const raw = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
  return redactSecrets(raw, secrets);
}
