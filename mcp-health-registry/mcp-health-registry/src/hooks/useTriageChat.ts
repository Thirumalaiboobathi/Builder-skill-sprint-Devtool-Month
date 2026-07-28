import { useEffect, useRef, useState } from 'react';
import { api } from 'aws-blocks';

export type ChatEvent =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; text: string; sources: string[] }
  | { kind: 'tool'; id: string; toolName: string; phase: 'call' | 'result' };

const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;

function extractSources(text: string): string[] {
  const matches = text.match(/[\w.-]+\.md/g);
  return matches ? Array.from(new Set(matches)) : [];
}

export function useTriageChat(conversationId: string | null) {
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [sending, setSending] = useState(false);
  const [assistantTyping, setAssistantTyping] = useState(false);
  const [activeToolCall, setActiveToolCall] = useState<string | null>(null);
  const [rateLimitedUntil, setRateLimitedUntil] = useState<number | null>(null);
  const currentAssistantId = useRef<string | null>(null);

  useEffect(() => {
    setEvents([]);
    setSending(false);
    setAssistantTyping(false);
    setActiveToolCall(null);
    setRateLimitedUntil(null);
    currentAssistantId.current = null;
    if (!conversationId) return;

    let sub: ReturnType<Awaited<ReturnType<typeof api.getTriageChannel>>['subscribe']> | undefined;

    (async () => {
      const channel = await api.getTriageChannel(conversationId);
      sub = channel.subscribe((chunk) => {
        if (chunk.type === 'text-delta') {
          setAssistantTyping(false);
          const text = chunk.text ?? '';
          // Mutate the ref here, in the handler body — not inside the
          // setEvents updater (StrictMode double-invokes functional
          // updaters and keeps only the second result).
          if (currentAssistantId.current) {
            const id = currentAssistantId.current;
            setEvents((prev) =>
              prev.map((e) => {
                if (e.kind !== 'assistant' || e.id !== id) return e;
                const nextText = e.text + text;
                return { ...e, text: nextText, sources: extractSources(nextText) };
              }),
            );
          } else {
            const id = `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            currentAssistantId.current = id;
            setEvents((prev) => [...prev, { kind: 'assistant', id, text, sources: extractSources(text) }]);
          }
        } else if (chunk.type === 'tool-call') {
          setActiveToolCall(chunk.toolName ?? null);
          setEvents((prev) => [...prev, { kind: 'tool', id: `tool-call-${prev.length}`, toolName: chunk.toolName ?? '', phase: 'call' }]);
        } else if (chunk.type === 'tool-result') {
          setActiveToolCall(null);
          setEvents((prev) => [...prev, { kind: 'tool', id: `tool-result-${prev.length}`, toolName: chunk.toolName ?? '', phase: 'result' }]);
        } else if (chunk.type === 'done') {
          currentAssistantId.current = null;
          setSending(false);
          setAssistantTyping(false);
          setActiveToolCall(null);
        } else if (chunk.type === 'error') {
          setEvents((prev) => [...prev, { kind: 'assistant', id: `error-${Date.now()}`, text: `Error: ${chunk.error}`, sources: [] }]);
          currentAssistantId.current = null;
          setSending(false);
          setAssistantTyping(false);
          setActiveToolCall(null);
        }
      });
      await sub.established;
    })();

    return () => sub?.unsubscribe();
  }, [conversationId]);

  const send = async (text: string): Promise<void> => {
    if (!conversationId || !text.trim() || sending) return;
    const trimmed = text.trim();
    setEvents((prev) => [...prev, { kind: 'user', id: `user-${Date.now()}`, text: trimmed }]);
    setSending(true);
    setAssistantTyping(true);
    setRateLimitedUntil(null);
    try {
      await api.sendTriageMessage(conversationId, trimmed);
    } catch (err) {
      setSending(false);
      setAssistantTyping(false);
      if (err instanceof Error && 'status' in err && (err as { status?: number }).status === 429) {
        setRateLimitedUntil(Math.ceil(Date.now() / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS);
      } else {
        throw err;
      }
    }
  };

  return { events, sending, assistantTyping, activeToolCall, rateLimitedUntil, send };
}
