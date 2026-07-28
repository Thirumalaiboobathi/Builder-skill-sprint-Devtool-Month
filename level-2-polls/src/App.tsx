import { useEffect, useRef, useState } from 'react';
import { api, authApi } from 'aws-blocks';
import { AccountMenuBar, Authenticator, onAuthChange } from '@aws-blocks/blocks/ui';
import { PollCreateForm } from './components/PollCreateForm';
import { PollPage } from './components/PollPage';

type User = { username: string; userId: string };

function pollIdFromHash(): string | null {
  const match = /^#poll\/(.+)$/.exec(window.location.hash);
  return match ? decodeURIComponent(match[1]) : null;
}

function navigateToPoll(pollId: string) {
  window.location.hash = `poll/${encodeURIComponent(pollId)}`;
}

function JoinPollForm() {
  const [pollId, setPollId] = useState('');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pollId.trim();
    if (trimmed) navigateToPoll(trimmed);
  };
  return (
    <form onSubmit={submit} style={{ display: 'flex', gap: 'var(--space-2)' }}>
      <input
        value={pollId}
        onChange={(e) => setPollId(e.target.value)}
        placeholder="Paste a poll ID to open it"
        style={{
          flex: 1,
          background: 'var(--ink-0)',
          border: '1px solid var(--hairline)',
          borderRadius: 'var(--radius)',
          padding: 'var(--space-2)',
          fontFamily: 'var(--font-mono)',
          fontSize: 'var(--text-sm)',
        }}
      />
      <button type="submit">Open</button>
    </form>
  );
}

function Home() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
      <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <h2 style={{ fontSize: 'var(--text-lg)', margin: 0, color: 'var(--text-mid)' }}>Create a poll</h2>
        <PollCreateForm
          onCreate={async (question, options, closesAt) => {
            const poll = await api.createPoll(question, options, closesAt);
            navigateToPoll(poll.pollId);
          }}
        />
      </section>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <h2 style={{ fontSize: 'var(--text-lg)', margin: 0, color: 'var(--text-mid)' }}>Open a poll</h2>
        <JoinPollForm />
      </section>
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [pollId, setPollId] = useState<string | null>(() => pollIdFromHash());
  const menuRef = useRef<HTMLDivElement>(null);
  const authRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (menuRef.current && !menuRef.current.hasChildNodes()) {
      menuRef.current.appendChild(AccountMenuBar(authApi));
    }
  }, []);

  useEffect(() => {
    return onAuthChange(authApi, (u) => setUser(u));
  }, []);

  // Render the provider-agnostic Authenticator directly as the primary
  // sign-in surface when signed out (AccountMenuBar's modal is still there
  // as a header convenience).
  useEffect(() => {
    if (!user && authRef.current && !authRef.current.hasChildNodes()) {
      authRef.current.appendChild(Authenticator(authApi));
    }
    if (user && authRef.current) {
      authRef.current.replaceChildren();
    }
  }, [user]);

  useEffect(() => {
    const onHashChange = () => setPollId(pollIdFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  return (
    <div>
      <div ref={menuRef} className="account-bar-wrap" />
      <main
        style={{
          maxWidth: 720,
          margin: '0 auto',
          padding: 'var(--space-6) var(--space-4)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-5)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <h1
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: 'var(--text-3xl)',
              fontWeight: 600,
              margin: 0,
              cursor: pollId ? 'pointer' : 'default',
            }}
            onClick={() => {
              if (pollId) window.location.hash = '';
            }}
          >
            Live Polls
          </h1>
          {pollId && (
            <button onClick={() => { window.location.hash = ''; }} style={{ fontSize: 'var(--text-xs)' }}>
              ← All polls
            </button>
          )}
        </div>

        {!user && <div ref={authRef} className="authenticator-wrap" />}

        {user && (pollId ? <PollPage key={pollId} pollId={pollId} /> : <Home />)}
      </main>
    </div>
  );
}
