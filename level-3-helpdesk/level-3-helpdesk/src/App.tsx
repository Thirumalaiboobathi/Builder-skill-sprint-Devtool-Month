import { useCallback, useEffect, useRef, useState } from 'react';
import { api, authApi } from 'aws-blocks';
import { Authenticator, AccountMenuBar, onAuthChange } from '@aws-blocks/blocks/ui';

type WhoAmI = { userId: string; username: string; groups: string[] };
type User = { username: string; userId: string };
type Ticket = Awaited<ReturnType<typeof api.listOpenTickets>>[number];
type StagedDoc = Awaited<ReturnType<typeof api.listStagedDocs>>[number];
type ChatEvent =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; text: string }
  | { kind: 'tool'; id: string; toolName: string; phase: 'call' | 'result'; source?: string };

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function AgentTicketList() {
  const [tickets, setTickets] = useState<Ticket[]>([]);

  const loadOpenTickets = useCallback(async () => {
    setTickets(await api.listOpenTickets());
  }, []);

  useEffect(() => {
    let cancelled = false;
    let sub: ReturnType<Awaited<ReturnType<typeof api.joinAgentChannel>>['subscribe']> | undefined;

    (async () => {
      const channel = await api.joinAgentChannel();
      sub = channel.subscribe({
        onMessage: (snapshot) => {
          setTickets((prev) => {
            const idx = prev.findIndex((t) => t.ticketId === snapshot.ticketId);
            // This view only lists open tickets — a snapshot that moved to
            // another status should drop out of it, not linger stale.
            if (snapshot.status !== 'open') {
              return prev.filter((t) => t.ticketId !== snapshot.ticketId);
            }
            if (idx === -1) return [...prev, snapshot];
            const next = [...prev];
            next[idx] = snapshot;
            return next;
          });
        },
        onDisconnect: (reason) => {
          if (reason === 'client') return;
          loadOpenTickets();
        },
      });
      await sub.established;
      if (!cancelled) await loadOpenTickets();
    })();

    return () => {
      cancelled = true;
      sub?.unsubscribe();
    };
  }, [loadOpenTickets]);

  const updateStatus = async (ticketId: string, status: Ticket['status']) => {
    await api.updateTicketStatus(ticketId, status);
  };

  return (
    <div className="card">
      <h2>Open tickets</h2>
      {tickets.length === 0 && <p>No open tickets.</p>}
      {tickets.map((t) => (
        <div className="ticket-row" key={t.ticketId}>
          <StatusBadge status={t.status} />
          <div>
            <div className="ticket-subject">{t.subject}</div>
            <div className="ticket-meta">{t.description} · {t.source}</div>
          </div>
          <PriorityBadge priority={t.priority} />
          <div>
            <button className="secondary" onClick={() => updateStatus(t.ticketId, 'inProgress')}>In progress</button>{' '}
            <button className="secondary" onClick={() => updateStatus(t.ticketId, 'resolved')}>Resolve</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function StagingPanel() {
  const [docs, setDocs] = useState<StagedDoc[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setDocs(await api.listStagedDocs());
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const contentBase64 = await fileToBase64(file);
      await api.stageHelpDoc(file.name, contentBase64);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    }
  };

  const remove = async (key: string) => {
    await api.deleteStagedDoc(key);
    await load();
  };

  return (
    <div className="card">
      <h2>Staged help documents</h2>
      <p className="ticket-meta">
        Staged documents are pending manual review before they enter the search index.
      </p>
      <label className="upload-zone">
        Click to choose a file (.md, .txt)
        <input type="file" accept=".md,.txt" onChange={onFileChange} style={{ display: 'none' }} />
      </label>
      {error && <div className="alert error">{error}</div>}
      {docs.length === 0 && <p>No staged documents.</p>}
      <ul>
        {docs.map((d) => (
          <li key={d.path}>
            {d.path} ({d.size} bytes)
            {' '}<button className="secondary" onClick={() => remove(d.path)}>Delete</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function extractMdSource(text: string | undefined): string | undefined {
  return text ? /([\w.-]+\.md)/.exec(text)?.[1] : undefined;
}

function statusBadgeClass(status: Ticket['status']): string {
  return status === 'inProgress' ? 'in-progress' : status;
}

function StatusBadge({ status }: { status: Ticket['status'] }) {
  return <span className={`badge ${statusBadgeClass(status)}`}>{status === 'inProgress' ? 'In progress' : status}</span>;
}

function PriorityBadge({ priority }: { priority: Ticket['priority'] }) {
  return <span className={`badge priority-${priority}`}>{priority}</span>;
}

function CustomerChat({ onTicketCreated }: { onTicketCreated: () => void }) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const currentAssistantId = useRef<string | null>(null);

  const startConversation = async () => {
    const { conversationId: id } = await api.createConversation();
    currentAssistantId.current = null;
    setEvents([]);
    setRateLimited(false);
    setConversationId(id);
  };

  useEffect(() => {
    if (!conversationId) return;
    let sub: ReturnType<Awaited<ReturnType<typeof api.getChatChannel>>['subscribe']> | undefined;

    (async () => {
      const channel = await api.getChatChannel(conversationId);
      sub = channel.subscribe((chunk) => {
        if (chunk.type === 'text-delta') {
          const text = chunk.text ?? '';
          // Compute/mutate the ref here, in the handler body — not inside the
          // setEvents updater. React (StrictMode, dev) invokes a functional
          // updater twice and keeps only the second result; mutating the ref
          // *inside* the updater made the second invocation see a
          // just-written id with no matching event yet in `prev`, silently
          // dropping the update.
          if (currentAssistantId.current) {
            const id = currentAssistantId.current;
            setEvents((prev) => prev.map((e) => (e.kind === 'assistant' && e.id === id ? { ...e, text: e.text + text } : e)));
          } else {
            const id = `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            currentAssistantId.current = id;
            setEvents((prev) => [...prev, { kind: 'assistant', id, text }]);
          }
        } else if (chunk.type === 'tool-call') {
          setEvents((prev) => [...prev, { kind: 'tool', id: `tool-call-${prev.length}`, toolName: chunk.toolName ?? '', phase: 'call' }]);
        } else if (chunk.type === 'tool-result') {
          if (chunk.toolName === 'createTicket') onTicketCreated();
          setEvents((prev) => [
            ...prev,
            { kind: 'tool', id: `tool-result-${prev.length}`, toolName: chunk.toolName ?? '', phase: 'result', source: extractMdSource(chunk.text) },
          ]);
        } else if (chunk.type === 'done') {
          currentAssistantId.current = null;
          setSending(false);
        } else if (chunk.type === 'error') {
          setEvents((prev) => [...prev, { kind: 'assistant', id: `error-${Date.now()}`, text: `Error: ${chunk.error}` }]);
          currentAssistantId.current = null;
          setSending(false);
        }
      });
      await sub.established;
    })();

    return () => sub?.unsubscribe();
  }, [conversationId, onTicketCreated]);

  const send = async () => {
    if (!conversationId || !input.trim() || sending) return;
    const text = input.trim();
    setInput('');
    setEvents((prev) => [...prev, { kind: 'user', id: `user-${Date.now()}`, text }]);
    setSending(true);
    setRateLimited(false);
    try {
      await api.sendMessage(conversationId, text);
    } catch (err) {
      setSending(false);
      if (err instanceof Error && 'status' in err && (err as { status?: number }).status === 429) {
        setRateLimited(true);
      } else {
        throw err;
      }
    }
  };

  return (
    <div className="card">
      <h2>Chat with support</h2>
      <button className="secondary" onClick={startConversation}>New conversation</button>
      {rateLimited && <div className="alert warn">Slow down — 5 msgs per minute per user</div>}
      <div className="chat-messages">
        {!conversationId && <p>Start a new conversation to chat with support.</p>}
        {events.map((e) => {
          if (e.kind === 'user') return <div key={e.id} className="msg user">{e.text}</div>;
          if (e.kind === 'assistant') return <div key={e.id} className="msg assistant">{e.text}</div>;
          const icon = e.toolName === 'searchHelpDocs' ? '🔧' : '🎫';
          return (
            <div key={e.id} className="tool-badge">
              {icon} {e.toolName} {e.phase === 'call' ? 'called' : 'done'}
              {e.source && ` — source: ${e.source}`}
            </div>
          );
        })}
      </div>
      {conversationId && (
        <div className="chat-input">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send()}
            placeholder="Ask a question..."
          />
          <button onClick={send} disabled={sending}>Send</button>
        </div>
      )}
    </div>
  );
}

function MyTickets({ refreshKey }: { refreshKey: number }) {
  const [tickets, setTickets] = useState<Ticket[]>([]);

  const load = useCallback(async () => {
    setTickets(await api.listMyTickets());
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  return (
    <div className="card">
      <h2>My tickets</h2>
      <button className="secondary" onClick={load}>Refresh</button>
      {tickets.length === 0 && <p>No tickets yet.</p>}
      {tickets.map((t) => (
        <div className="ticket-row" key={t.ticketId}>
          <StatusBadge status={t.status} />
          <div className="ticket-subject">{t.subject}</div>
          <PriorityBadge priority={t.priority} />
          <div className="ticket-meta">{t.source}</div>
        </div>
      ))}
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [me, setMe] = useState<WhoAmI | null>(null);
  const [ticketsRefreshKey, setTicketsRefreshKey] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const authRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (menuRef.current && !menuRef.current.hasChildNodes()) {
      menuRef.current.appendChild(AccountMenuBar(authApi));
    }
  }, []);

  useEffect(() => {
    if (!user && authRef.current && !authRef.current.hasChildNodes()) {
      authRef.current.appendChild(Authenticator(authApi));
    }
  }, [user]);

  useEffect(() => {
    return onAuthChange(authApi, (u) => setUser(u));
  }, []);

  useEffect(() => {
    if (user) {
      api.whoAmI().then(setMe);
    } else {
      setMe(null);
    }
  }, [user]);

  return (
    <div className="app">
      <div className="topbar">
        <span className="brand">Help Desk</span>
        <div className="user" ref={menuRef} />
      </div>
      {!user && <div className="auth-container" ref={authRef} />}
      {user && me && (
        <div>
          <p className="ticket-meta">
            Signed in as <strong>{me.username}</strong> · groups: {me.groups.length ? me.groups.join(', ') : '(none — customer)'}
          </p>
          {me.groups.includes('agent') ? (
            <div style={{ display: 'flex', gap: 24 }}>
              <div style={{ flex: 1 }}>
                <AgentTicketList />
              </div>
              <div style={{ flex: 1 }}>
                <StagingPanel />
              </div>
            </div>
          ) : (
            <div>
              <CustomerChat onTicketCreated={() => setTicketsRefreshKey((k) => k + 1)} />
              <MyTickets refreshKey={ticketsRefreshKey} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
