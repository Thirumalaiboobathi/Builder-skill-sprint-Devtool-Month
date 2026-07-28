import type { Bookmark } from '../types';

type Props = {
  bookmarks: Bookmark[];
  onDelete: (bookmarkId: string) => void;
  deletingId: string | null;
};

export function BookmarkList({ bookmarks, onDelete, deletingId }: Props) {
  if (bookmarks.length === 0) {
    return <p style={{ color: '#888' }}>No bookmarks yet. Add your first one above.</p>;
  }

  return (
    <ul style={{ listStyle: 'none', padding: 0 }}>
      {bookmarks.map((b) => (
        <li
          key={b.bookmarkId}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 0',
            borderBottom: '1px solid #eee',
          }}
        >
          <span
            style={{
              fontSize: '0.75em',
              background: '#eef',
              borderRadius: 4,
              padding: '2px 8px',
              whiteSpace: 'nowrap',
            }}
          >
            {b.tag}
          </span>
          <a href={b.url} target="_blank" rel="noopener noreferrer" style={{ flex: 1, minWidth: 0 }}>
            {b.title}
          </a>
          <button onClick={() => onDelete(b.bookmarkId)} disabled={deletingId === b.bookmarkId}>
            {deletingId === b.bookmarkId ? 'Deleting…' : '×'}
          </button>
        </li>
      ))}
    </ul>
  );
}
