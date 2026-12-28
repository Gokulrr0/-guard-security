import { useState } from 'react';
import { ArrowRight, CheckCircle2, Gavel, Lock, ScrollText, ShieldAlert, ShieldCheck, SlidersHorizontal, Users, X } from 'lucide-react';
import { Brand, IconButton } from '../components';
import { api } from '../api';

function loginErrorMessage(raw: string | null): string | null {
  if (!raw) return null;
  const value = raw.toLowerCase();
  if (value.includes('denied') || value.includes('cancel')) {
    return 'Discord sign-in was cancelled. You can try again whenever you are ready.';
  }
  if (value.includes('guild') || value.includes('permission')) {
    return 'Guard could not access that server. Make sure you are a server administrator and approve the requested permissions.';
  }
  if (value.includes('state') || value.includes('expired')) {
    return 'Your sign-in session expired. Start a fresh Discord login to continue.';
  }
  return 'Sign-in did not complete. Please retry with Discord, or contact your server administrator if it keeps happening.';
}

const FEATURES = [
  {
    icon: ShieldAlert,
    title: 'Anti-nuke protection',
    body: 'Set per-action thresholds for bans, kicks, role and channel changes, webhooks and permission edits. Choose a measured response — remove roles, quarantine, or ban.',
    tag: 'Configurable response',
  },
  {
    icon: Users,
    title: 'Anti-raid controls',
    body: 'Detect sudden join spikes, require a minimum account age, and automatically alert, lock down, or quarantine suspicious accounts.',
    tag: 'Join surge detection',
  },
  {
    icon: Gavel,
    title: 'Transparent moderation',
    body: 'Consistent timeouts, warnings and cases with reasons, moderators and revocation history — all visible in one place.',
    tag: 'Accountable actions',
  },
  {
    icon: ScrollText,
    title: 'Complete audit trail',
    body: 'Every automated and dashboard action is logged with actor, target, reason, severity and structured details. No black boxes.',
    tag: 'Full visibility',
  },
];

export function Landing({ loginError }: { loginError: string | null }) {
  const [dismissed, setDismissed] = useState(false);
  const message = dismissed ? null : loginErrorMessage(loginError);

  return (
    <div className="landing">
      <div className="landing__glow" aria-hidden="true" />
      <header className="landing__nav">
        <Brand size="md" />
        <a className="btn btn--primary btn--md" href={api.loginUrl}>
          <span>Sign in with Discord</span>
          <ArrowRight size={15} aria-hidden="true" />
        </a>
      </header>

      <main className="landing__main">
        {message && (
          <div className="landing__banner" role="alert">
            <ShieldAlert size={18} aria-hidden="true" />
            <p>{message}</p>
            <IconButton label="Dismiss notice" onClick={() => setDismissed(true)}>
              <X size={16} />
            </IconButton>
          </div>
        )}

        <section className="hero">
          <div className="hero__eyebrow">
            <span className="hero__eyebrow-dot" aria-hidden="true" />
            Per-server security control plane
          </div>
          <h1 className="hero__title">
            Defend your server<br />
            <span className="hero__title-accent">without losing control.</span>
          </h1>
          <p className="hero__subtitle">
            Guard gives server administrators a clear, configurable line of defense against nukes, raids and spam —
            with every threshold, exemption and action visible before it ever runs.
          </p>
          <div className="hero__actions">
            <a className="btn btn--primary btn--md" href={api.loginUrl}>
              <span>Add Guard with Discord</span>
              <ArrowRight size={16} aria-hidden="true" />
            </a>
            <a className="btn btn--secondary btn--md" href="#capabilities">Explore the controls</a>
          </div>
          <div className="hero__trust">
            <CheckCircle2 size={15} aria-hidden="true" />
            <span>Only server administrators explicitly approve permissions when inviting Guard.</span>
          </div>
        </section>

        <section id="capabilities" className="landing__section">
          <div className="landing__section-head">
            <span className="eyebrow">Capabilities</span>
            <h2>Security you can inspect, tune and reverse.</h2>
            <p>Everything is scoped to the servers you choose. No hidden global rules, no opaque automation.</p>
          </div>
          <div className="feature-grid">
            {FEATURES.map((feature) => {
              const Icon = feature.icon;
              return (
                <article className="feature-card" key={feature.title}>
                  <div className="feature-card__top">
                    <span className="feature-card__icon" aria-hidden="true"><Icon size={20} /></span>
                    <span className="feature-card__tag">{feature.tag}</span>
                  </div>
                  <h3>{feature.title}</h3>
                  <p>{feature.body}</p>
                </article>
              );
            })}
          </div>
        </section>

        <section className="permissions-section">
          <div className="permissions-section__copy">
            <span className="eyebrow">Explicit by design</span>
            <h2>Your server, your approval.</h2>
            <p>
              Discord asks you to review and approve Guard&apos;s bot permissions for each server before it is added.
              Configuration lives per server, exemptions are ones you enter yourself, and every protective action
              produces an audit log entry you can read at any time.
            </p>
            <ul className="check-list">
              <li><CheckCircle2 size={16} aria-hidden="true" /> Per-server configuration — no cross-server rules</li>
              <li><CheckCircle2 size={16} aria-hidden="true" /> Explicit admin approval via Discord OAuth</li>
              <li><CheckCircle2 size={16} aria-hidden="true" /> Trusted-user exemptions configured only by you</li>
              <li><CheckCircle2 size={16} aria-hidden="true" /> Reversible quarantines, cases and audit history</li>
            </ul>
          </div>
          <div className="permissions-section__panel">
            <div className="permissions-panel__header">
              <ShieldCheck size={18} aria-hidden="true" />
              <span>Control surfaces</span>
            </div>
            <div className="permissions-panel__rows">
              <div><Lock size={16} aria-hidden="true" /><span>Anti-nuke &amp; anti-raid thresholds</span></div>
              <div><SlidersHorizontal size={16} aria-hidden="true" /><span>Anti-spam &amp; content filters</span></div>
              <div><Gavel size={16} aria-hidden="true" /><span>Moderation defaults &amp; case history</span></div>
              <div><ScrollText size={16} aria-hidden="true" /><span>Searchable, detailed audit logs</span></div>
            </div>
          </div>
        </section>

        <section className="landing__cta">
          <h2>Ready to harden your server?</h2>
          <p>Sign in with Discord, pick a server you administer, and review the controls at your own pace.</p>
          <a className="btn btn--primary btn--md" href={api.loginUrl}>
            <span>Continue with Discord</span>
            <ArrowRight size={16} aria-hidden="true" />
          </a>
        </section>
      </main>

      <footer className="landing__footer">
        <Brand size="sm" />
        <span>Transparent Discord security &amp; moderation</span>
      </footer>
    </div>
  );
}
