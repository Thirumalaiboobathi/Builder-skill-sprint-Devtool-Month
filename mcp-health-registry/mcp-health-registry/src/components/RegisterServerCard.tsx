import { useState } from 'react';
import { api } from 'aws-blocks';
import { Field } from './Field';

export function RegisterServerCard({ onRegistered }: { onRegistered: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const register = async () => {
    setBusy(true);
    setError(null);
    const tags = tagsInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 3);
    try {
      await api.registerServer(name, description, endpointUrl, tags);
      setName('');
      setDescription('');
      setEndpointUrl('');
      setTagsInput('');
      onRegistered();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register server');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <h2 className="card-title">Register a new server</h2>
      {error && <p className="auth-modal-error">{error}</p>}
      <form
        className="register-server-form"
        onSubmit={(e) => {
          e.preventDefault();
          register();
        }}
      >
        <Field label="Name" value={name} onChange={setName} />
        <Field label="Description" value={description} onChange={setDescription} />
        <Field label="Endpoint URL" value={endpointUrl} onChange={setEndpointUrl} placeholder="https://your-mcp-server/health" />
        <Field label="Tags" value={tagsInput} onChange={setTagsInput} placeholder="comma, separated (max 3)" />
        <button type="submit" className="btn-primary register-server-submit" disabled={busy}>
          Register server
        </button>
      </form>
    </div>
  );
}
