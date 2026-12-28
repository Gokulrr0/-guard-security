import { useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Check, ChevronRight, ExternalLink, LogOut, Plus, Search, Server, ShieldCheck } from 'lucide-react';
import { Brand, Button, EmptyState, GuildAvatar, IconButton, UserAvatar } from '../components';
import { cx, discordIconUrl } from '../utils';
import type { ApiUser, ManagedGuild } from '../types';

export function ServerPicker({
  guilds,
  inviteUrl,
  user,
  onSelect,
  onLogout,
  loggingOut,
}: {
  guilds: ManagedGuild[];
  inviteUrl: string;
  user: ApiUser;
  onSelect: (guild: ManagedGuild) => void;
  onLogout: () => void;
  loggingOut: boolean;
}) {
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(guilds[0]?.id ?? null);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? guilds.filter((g) => g.name.toLowerCase().includes(query) || g.id.includes(query)) : guilds;
  }, [guilds, search]);

  const selected = guilds.find((g) => g.id === selectedId) ?? null;

  const handleCardKeyDown = (event: KeyboardEvent<HTMLButtonElement>, guild: ManagedGuild) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      setSelectedId(guild.id);
      if (guild.botPresent) onSelect(guild);
    }
  };

  const focusSelect = (guild: ManagedGuild) => {
    setSelectedId(guild.id);
  };

  return (
    <div className="picker-page">
      <header className="picker-header">
        <Brand size="md" />
        <div className="picker-header__user">
          <UserAvatar user={user} size={30} />
          <span className="picker-header__name">{user.globalName || user.username}</span>
          <IconButton label="Log out" onClick={onLogout} disabled={loggingOut}>
            <LogOut size={16} />
          </IconButton>
        </div>
      </header>

      <main className="picker-main">
        <div className="picker-heading">
          <div>
            <span className="eyebrow">Select a server</span>
            <h1>Where would you like to defend?</h1>
            <p>Choose a server you administer to view its security posture, controls and audit history.</p>
          </div>
          {inviteUrl && (
            <a className="btn btn--primary btn--md" href={inviteUrl} target="_blank" rel="noopener noreferrer">
              <Plus size={16} aria-hidden="true" />
              <span>Add a server</span>
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          )}
        </div>

        {guilds.length > 0 && (
          <div className="picker-toolbar">
            <div className="search-wrap">
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                className="input input--search"
                placeholder="Search servers by name or ID"
                aria-label="Search servers"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <span className="picker-toolbar__count">{filtered.length} of {guilds.length} servers</span>
          </div>
        )}

        {guilds.length === 0 ? (
          <div className="picker-empty">
            <EmptyState
              icon={<Server size={26} />}
              title="No servers available yet"
              description="Guard only lists servers where you have administrator permissions. Invite the bot to a server to get started."
              action={
                inviteUrl ? (
                  <a className="btn btn--primary btn--md" href={inviteUrl} target="_blank" rel="noopener noreferrer">
                    <Plus size={16} aria-hidden="true" />
                    <span>Invite Guard to a server</span>
                    <ExternalLink size={13} aria-hidden="true" />
                  </a>
                ) : undefined
              }
            />
            <ol className="steps-list">
              <li><strong>Open the invite link</strong> and choose the Discord server you administer.</li>
              <li><strong>Review the requested permissions</strong> — they apply only to that server.</li>
              <li><strong>Return here and refresh</strong> to pick your server and configure its protections.</li>
            </ol>
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Search size={22} />}
            title="No matching servers"
            description={`Nothing matched "${search}". Try a different name or ID.`}
            action={<Button variant="secondary" onClick={() => setSearch('')}>Clear search</Button>}
          />
        ) : (
          <div className="picker-grid" role="group" aria-label="Managed servers">
            {filtered.map((guild) => {
              const isSelected = selectedId === guild.id;
              return (
                <button
                  key={guild.id}
                  type="button"
                  className={cx('guild-card', isSelected && 'guild-card--selected')}
                  aria-pressed={isSelected}
                  onFocus={() => focusSelect(guild)}
                  onClick={() => focusSelect(guild)}
                  onDoubleClick={() => { if (guild.botPresent) onSelect(guild); }}
                  onKeyDown={(e) => handleCardKeyDown(e, guild)}
                >
                  <div className="guild-card__top">
                    <GuildAvatar iconUrl={discordIconUrl(guild)} name={guild.name} size={52} />
                    <span className="guild-card__check" aria-hidden="true">
                      {isSelected && <Check size={13} strokeWidth={3} />}
                    </span>
                  </div>
                  <div className="guild-card__body">
                    <strong title={guild.name}>{guild.name}</strong>
                    <span className="mono guild-card__id">{guild.id}</span>
                  </div>
                  <div className="guild-card__badges">
                    {guild.owner && <span className="mini-badge mini-badge--teal"><ShieldCheck size={11} /> Owner</span>}
                    <span className={cx('mini-badge', guild.botPresent ? 'mini-badge--good' : 'mini-badge--warn')}>
                      {guild.botPresent ? 'Bot present' : 'Invite required'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </main>

      {selected && (
        <div className="picker-actionbar">
          <div className="picker-actionbar__info">
            <GuildAvatar iconUrl={discordIconUrl(selected)} name={selected.name} size={34} />
            <div>
              <strong>{selected.name}</strong>
              <span>{selected.botPresent ? 'Guard is installed' : 'Invite Guard to enable protection'}</span>
            </div>
          </div>
          {selected.botPresent ? (
            <Button variant="primary" icon={<ChevronRight size={16} />} iconPosition="end" onClick={() => onSelect(selected)}>
              Open dashboard
            </Button>
          ) : (
            <a className="btn btn--primary btn--md" href={inviteUrl} target="_blank" rel="noopener noreferrer">
              Invite Guard first
              <ExternalLink size={14} aria-hidden="true" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}
