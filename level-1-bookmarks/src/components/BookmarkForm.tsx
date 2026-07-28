import { useState, type FormEvent } from 'react';
import type { NewBookmark } from '../types';

function isValidUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

type Props = {
  onAdd: (bookmark: NewBookmark) => Promise<void>;
};

export function BookmarkForm({ onAdd }: Props) {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [tag, setTag] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFieldError(null);

    const trimmedUrl = url.trim();
    const trimmedTitle = title.trim();
    const trimmedTag = tag.trim();

    if (!isValidUrl(trimmedUrl)) {
      setFieldError('Enter a valid http(s) URL, e.g. https://example.com');
      return;
    }
    if (!trimmedTitle) {
      setFieldError('Title is required.');
      return;
    }
    if (!trimmedTag) {
      setFieldError('Tag is required.');
      return;
    }

    setSubmitting(true);
    try {
      await onAdd({ url: trimmedUrl, title: trimmedTitle, tag: trimmedTag });
      setUrl('');
      setTitle('');
      setTag('');
    } catch (err) {
      setFieldError(err instanceof Error ? err.message : 'Failed to save bookmark.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com"
          style={{ flex: 2, minWidth: 200, padding: 8 }}
          disabled={submitting}
        />
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title"
          style={{ flex: 1, minWidth: 140, padding: 8 }}
          disabled={submitting}
        />
        <input
          value={tag}
          onChange={(e) => setTag(e.target.value)}
          placeholder="Tag"
          style={{ flex: 1, minWidth: 100, padding: 8 }}
          disabled={submitting}
        />
        <button type="submit" disabled={submitting}>
          {submitting ? 'Adding…' : 'Add Bookmark'}
        </button>
      </div>
      {fieldError && <div style={{ color: 'red', fontSize: '0.85em' }}>{fieldError}</div>}
    </form>
  );
}
