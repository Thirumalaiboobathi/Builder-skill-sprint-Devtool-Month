import { useCallback, useEffect, useState } from 'react';
import { api } from 'aws-blocks';
import { BookmarkForm } from './components/BookmarkForm';
import { BookmarkList } from './components/BookmarkList';
import type { Bookmark, NewBookmark } from './types';

export function BookmarksApp() {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setBookmarks(await api.listBookmarks());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load bookmarks.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const addBookmark = async (input: NewBookmark) => {
    await api.createBookmark(input);
    await load();
  };

  const deleteBookmark = async (bookmarkId: string) => {
    setDeletingId(bookmarkId);
    setError(null);
    try {
      await api.deleteBookmark(bookmarkId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete bookmark.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div>
      <h2>My Bookmarks</h2>
      <BookmarkForm onAdd={addBookmark} />
      {error && <p style={{ color: 'red' }}>{error}</p>}
      {loading ? <p>Loading…</p> : <BookmarkList bookmarks={bookmarks} onDelete={deleteBookmark} deletingId={deletingId} />}
    </div>
  );
}
