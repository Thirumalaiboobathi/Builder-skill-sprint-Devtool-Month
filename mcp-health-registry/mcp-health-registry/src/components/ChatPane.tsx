import { useEffect, useRef, useState } from 'react';
import { useTriageChat, type ChatEvent } from '../hooks/useTriageChat';
import { useCountdownLabel } from '../hooks/useCountdownLabel';

function ToolBadge({ toolName, phase }: { toolName: string; phase: 'call' | 'result' }) {
  const icon = toolName === 'searchRunbooks' ? '🔧' : toolName === 'fetchRecentProbes' ? '📊' : '🛠';
  return (
    <div className="tool-badge">
      {phase === 'call' && <span className="tool-badge-spinner" aria-hidden="true" />}
      <span aria-hidden="true">{icon}</span>
      <span className="mono tool-badge-name">{toolName}</span>
      <span className="tool-badge-phase">{phase === 'call' ? 'running…' : 'done'}</span>
    </div>
  );
}

function MessageBubble({ event }: { event: ChatEvent }) {
  if (event.kind === 'tool') {
    return <ToolBadge toolName={event.toolName} phase={event.phase} />;
  }
  const isUser = event.kind === 'user';
  return (
    <div className={`chat-row${isUser ? ' chat-row--user' : ' chat-row--assistant'}`}>
      <div className={`chat-bubble${isUser ? ' chat-bubble--user' : ' chat-bubble--assistant'}`}>
        {event.text}
        {!isUser && event.sources.length > 0 && (
          <div className="chat-sources">
            {event.sources.map((s) => (
              <span key={s} className="chat-source-link mono">
                {s}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TypingIndicator() {
  return (
    <div className="chat-row chat-row--assistant">
      <div className="chat-bubble chat-bubble--assistant chat-typing">
        <span className="typing-dot" />
        <span className="typing-dot" />
        <span className="typing-dot" />
      </div>
    </div>
  );
}

const MAX_TEXTAREA_ROWS = 4;

function ChatInput({
  onSend,
  disabled,
  rateLimitLabel,
}: {
  onSend: (text: string) => void;
  disabled: boolean;
  rateLimitLabel: string | null;
}) {
  const [value, setValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight || '20') || 20;
    const maxHeight = lineHeight * MAX_TEXTAREA_ROWS;
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, [value]);

  const submit = () => {
    if (!value.trim() || disabled) return;
    onSend(value);
    setValue('');
  };

  return (
    <div className="chat-input-wrap">
      {rateLimitLabel && (
        <div className="rate-limit-banner">Slow down — 3 messages per 5 minutes per user. Try again in {rateLimitLabel}.</div>
      )}
      <div className="chat-input-row">
        <textarea
          ref={textareaRef}
          className="chat-textarea"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="Why did server X go down?"
          rows={1}
        />
        <button type="button" className="btn-primary chat-send" onClick={submit} disabled={disabled || !value.trim()}>
          Send
        </button>
      </div>
    </div>
  );
}

export function ChatPane({
  conversationId,
  onFirstMessage,
}: {
  conversationId: string | null;
  onFirstMessage: (text: string) => void;
}) {
  const { events, sending, assistantTyping, activeToolCall, rateLimitedUntil, send } = useTriageChat(conversationId);
  const rateLimitLabel = useCountdownLabel(rateLimitedUntil);
  const hasSentFirst = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    hasSentFirst.current = false;
  }, [conversationId]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [events]);

  const handleSend = async (text: string) => {
    if (!hasSentFirst.current) {
      hasSentFirst.current = true;
      onFirstMessage(text);
    }
    await send(text);
  };

  if (!conversationId) {
    return (
      <div className="chat-pane chat-pane--empty">
        <p className="empty-state-subtitle">Start a new conversation to ask about a server's health.</p>
      </div>
    );
  }

  return (
    <div className="chat-pane">
      <div className="chat-message-list" ref={listRef}>
        {events.map((e) => (
          <MessageBubble key={e.id} event={e} />
        ))}
        {assistantTyping && !activeToolCall && <TypingIndicator />}
      </div>
      <ChatInput onSend={handleSend} disabled={sending} rateLimitLabel={rateLimitLabel} />
    </div>
  );
}
