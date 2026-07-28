import { useState } from 'react';
import { api } from 'aws-blocks';
import { ConversationList, type ConversationSummary } from './ConversationList';
import { ChatPane } from './ChatPane';

/** There is no backend method to list a user's past triage conversations
 * (only createTriageConversation / sendTriageMessage / getTriageChannel /
 * getTriageConversation exist — adding one would be a backend API change,
 * out of scope here). So "past conversations" is scoped to conversations
 * started this browser session, tracked client-side; each one's full
 * message history is still durable server-side via getTriageConversation
 * if the conversationId is known. */
export function TriagePage() {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  const startNew = async () => {
    const { conversationId } = await api.createTriageConversation();
    setConversations((prev) => [{ conversationId, preview: 'New conversation' }, ...prev]);
    setActiveId(conversationId);
  };

  const handleFirstMessage = (text: string) => {
    if (!activeId) return;
    const preview = text.length > 60 ? `${text.slice(0, 60)}…` : text;
    setConversations((prev) => prev.map((c) => (c.conversationId === activeId ? { ...c, preview } : c)));
  };

  return (
    <div className="triage-pane">
      <ConversationList conversations={conversations} activeId={activeId} onSelect={setActiveId} onNew={startNew} />
      <ChatPane conversationId={activeId} onFirstMessage={handleFirstMessage} />
    </div>
  );
}
