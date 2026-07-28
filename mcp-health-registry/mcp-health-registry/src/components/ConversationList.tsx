export type ConversationSummary = { conversationId: string; preview: string };

export function ConversationList({
  conversations,
  activeId,
  onSelect,
  onNew,
}: {
  conversations: ConversationSummary[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
}) {
  return (
    <div className="conversation-list">
      <button type="button" className="btn-primary" onClick={onNew}>
        New conversation
      </button>
      {conversations.length === 0 ? (
        <p className="conversation-list-empty">No conversations yet this session.</p>
      ) : (
        <ul className="conversation-list-items">
          {conversations.map((c) => (
            <li key={c.conversationId}>
              <button
                type="button"
                className={`conversation-list-item${c.conversationId === activeId ? ' is-active' : ''}`}
                onClick={() => onSelect(c.conversationId)}
              >
                {c.preview}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
