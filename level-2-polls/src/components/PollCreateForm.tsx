import { useState, type FormEvent } from 'react';

type Props = {
  onCreate: (question: string, options: string[], closesAt: string) => Promise<void>;
};

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 8;

export function PollCreateForm({ onCreate }: Props) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [closesAt, setClosesAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const updateOption = (index: number, value: string) => {
    setOptions((prev) => prev.map((o, i) => (i === index ? value : o)));
  };

  const addOption = () => {
    if (options.length >= MAX_OPTIONS) return;
    setOptions((prev) => [...prev, '']);
  };

  const removeOption = (index: number) => {
    if (options.length <= MIN_OPTIONS) return;
    setOptions((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedQuestion = question.trim();
    const trimmedOptions = options.map((o) => o.trim()).filter((o) => o.length > 0);

    if (!trimmedQuestion) {
      setError('Question is required.');
      return;
    }
    if (trimmedOptions.length < MIN_OPTIONS) {
      setError(`Add at least ${MIN_OPTIONS} non-empty options.`);
      return;
    }
    if (new Set(trimmedOptions).size !== trimmedOptions.length) {
      setError('Options must be unique.');
      return;
    }
    if (!closesAt) {
      setError('Choose when this poll closes.');
      return;
    }
    const closesAtDate = new Date(closesAt);
    if (Number.isNaN(closesAtDate.getTime()) || closesAtDate.getTime() <= Date.now()) {
      setError('Close time must be in the future.');
      return;
    }

    setSubmitting(true);
    try {
      await onCreate(trimmedQuestion, trimmedOptions, closesAtDate.toISOString());
      setQuestion('');
      setOptions(['', '']);
      setClosesAt('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create poll.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      style={{
        border: '1px solid var(--hairline)',
        background: 'var(--ink-1)',
        borderRadius: 'var(--radius)',
        padding: 'var(--space-4)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-3)',
      }}
    >
      <label style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
        <span style={{ color: 'var(--text-mid)', fontSize: 'var(--text-sm)' }}>Question</span>
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="What should we build next?"
          disabled={submitting}
          style={{
            background: 'var(--ink-0)',
            border: '1px solid var(--hairline)',
            borderRadius: 'var(--radius)',
            padding: 'var(--space-2)',
            fontSize: 'var(--text-lg)',
          }}
        />
      </label>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        <span style={{ color: 'var(--text-mid)', fontSize: 'var(--text-sm)' }}>Options</span>
        {options.map((opt, i) => (
          <div key={i} style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <input
              value={opt}
              onChange={(e) => updateOption(i, e.target.value)}
              placeholder={`Option ${i + 1}`}
              disabled={submitting}
              style={{
                flex: 1,
                background: 'var(--ink-0)',
                border: '1px solid var(--hairline)',
                borderRadius: 'var(--radius)',
                padding: 'var(--space-2)',
              }}
            />
            <button
              type="button"
              onClick={() => removeOption(i)}
              disabled={submitting || options.length <= MIN_OPTIONS}
              aria-label={`Remove option ${i + 1}`}
            >
              ×
            </button>
          </div>
        ))}
        <button type="button" onClick={addOption} disabled={submitting || options.length >= MAX_OPTIONS}>
          + Add option
        </button>
      </div>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
        <span style={{ color: 'var(--text-mid)', fontSize: 'var(--text-sm)' }}>Closes at</span>
        <input
          type="datetime-local"
          value={closesAt}
          onChange={(e) => setClosesAt(e.target.value)}
          disabled={submitting}
          style={{
            background: 'var(--ink-0)',
            border: '1px solid var(--hairline)',
            borderRadius: 'var(--radius)',
            padding: 'var(--space-2)',
          }}
        />
      </label>

      {error && <div style={{ color: 'var(--danger)', fontSize: 'var(--text-sm)' }}>{error}</div>}

      <button type="submit" className="btn-accent" disabled={submitting} style={{ alignSelf: 'flex-start' }}>
        {submitting ? 'Creating…' : 'Create poll'}
      </button>
    </form>
  );
}
