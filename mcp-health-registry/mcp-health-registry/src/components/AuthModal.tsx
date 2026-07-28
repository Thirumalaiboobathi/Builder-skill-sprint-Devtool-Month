import { useEffect, useState } from 'react';
import { authApi } from 'aws-blocks';
import { broadcastAuthChange } from '@aws-blocks/blocks/ui';
import { Modal } from './Modal';
import { TabSwitch } from './TabSwitch';
import { Field } from './Field';

type Tab = 'signIn' | 'createAccount' | 'resetPassword';
type PendingConfirm = { kind: 'signUp'; username: string } | { kind: 'resetPassword'; username: string } | null;

export function AuthModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('signIn');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm>(null);

  useEffect(() => {
    if (open) return;
    setTab('signIn');
    setUsername('');
    setPassword('');
    setEmail('');
    setCode('');
    setNewPassword('');
    setError(null);
    setPendingConfirm(null);
  }, [open]);

  const switchTab = (next: Tab) => {
    setTab(next);
    setError(null);
    setPendingConfirm(null);
  };

  const finishSignedIn = (user: unknown) => {
    broadcastAuthChange((user as { userId: string; username: string } | null) ?? null);
    onClose();
  };

  const handleSignIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const state = await authApi.setAuthState({ action: 'signIn', username, password });
      if (state.state === 'signedIn') finishSignedIn(state.user);
      else setError(state.error ?? 'Sign in failed');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAccount = async () => {
    setBusy(true);
    setError(null);
    try {
      const state = await authApi.setAuthState({ action: 'signUp', username, password, email });
      if (state.state === 'confirmingSignUp') setPendingConfirm({ kind: 'signUp', username });
      else if (state.state === 'signedIn') finishSignedIn(state.user);
      else setError(state.error ?? 'Could not create account');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create account');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSignUp = async () => {
    if (!pendingConfirm) return;
    setBusy(true);
    setError(null);
    try {
      const state = await authApi.setAuthState({ action: 'confirmSignUp', username: pendingConfirm.username, code });
      if (state.state === 'signedIn') {
        finishSignedIn(state.user);
      } else if (state.state === 'confirmingSignUp') {
        // COMPLETE_AUTO_SIGN_IN follow-up offered after a fresh confirmation.
        const auto = await authApi.setAuthState({ action: 'autoSignIn', username: pendingConfirm.username });
        if (auto.state === 'signedIn') finishSignedIn(auto.user);
        else setError('Account confirmed — please sign in.');
      } else {
        setError(state.error ?? 'Invalid code');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid code');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    setBusy(true);
    setError(null);
    try {
      await authApi.setAuthState({ action: 'resetPassword', username });
      setPendingConfirm({ kind: 'resetPassword', username });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send reset link');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReset = async () => {
    if (!pendingConfirm) return;
    setBusy(true);
    setError(null);
    try {
      const state = await authApi.setAuthState({
        action: 'confirmResetPassword',
        username: pendingConfirm.username,
        code,
        newPassword,
      });
      if (state.state === 'signedOut') {
        setPendingConfirm(null);
        setTab('signIn');
        setPassword('');
        setCode('');
        setNewPassword('');
        setError(null);
      } else {
        setError(state.error ?? 'Could not reset password');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reset password');
    } finally {
      setBusy(false);
    }
  };

  const screen: 'signIn' | 'createAccount' | 'resetPassword' | 'confirmSignUp' | 'confirmReset' =
    pendingConfirm?.kind === 'signUp' ? 'confirmSignUp' : pendingConfirm?.kind === 'resetPassword' ? 'confirmReset' : tab;

  return (
    <Modal open={open} onClose={onClose} labelledBy="auth-modal-title">
      <button type="button" className="modal-close" aria-label="Close" onClick={onClose}>
        ×
      </button>
      <div className="auth-modal-brand">
        <span className="brand-dot" />
        <span id="auth-modal-title">MCP Registry</span>
      </div>

      {(screen === 'signIn' || screen === 'createAccount' || screen === 'resetPassword') && (
        <TabSwitch
          tabs={[
            { id: 'signIn', label: 'Sign in' },
            { id: 'createAccount', label: 'Create account' },
            { id: 'resetPassword', label: 'Reset password' },
          ]}
          active={tab}
          onChange={switchTab}
        />
      )}
      {(screen === 'confirmSignUp' || screen === 'confirmReset') && (
        <button
          type="button"
          className="text-button auth-modal-back"
          onClick={() => {
            setPendingConfirm(null);
            setError(null);
          }}
        >
          ‹ Back
        </button>
      )}

      {error && <p className="auth-modal-error">{error}</p>}

      {screen === 'signIn' && (
        <form
          className="auth-modal-form"
          onSubmit={(e) => {
            e.preventDefault();
            handleSignIn();
          }}
        >
          <Field label="Username" value={username} onChange={setUsername} placeholder="demo-owner" />
          <Field label="Password" type="password" value={password} onChange={setPassword} />
          <button type="submit" className="btn-primary" disabled={busy}>
            Sign in
          </button>
        </form>
      )}

      {screen === 'createAccount' && (
        <form
          className="auth-modal-form"
          onSubmit={(e) => {
            e.preventDefault();
            handleCreateAccount();
          }}
        >
          <Field label="Username" value={username} onChange={setUsername} />
          <Field label="Password" type="password" value={password} onChange={setPassword} />
          <Field label="Email" type="email" value={email} onChange={setEmail} />
          <button type="submit" className="btn-primary" disabled={busy}>
            Create account
          </button>
        </form>
      )}

      {screen === 'resetPassword' && (
        <form
          className="auth-modal-form"
          onSubmit={(e) => {
            e.preventDefault();
            handleResetPassword();
          }}
        >
          <Field label="Username" value={username} onChange={setUsername} />
          <button type="submit" className="btn-primary" disabled={busy}>
            Send reset link
          </button>
        </form>
      )}

      {screen === 'confirmSignUp' && (
        <form
          className="auth-modal-form"
          onSubmit={(e) => {
            e.preventDefault();
            handleConfirmSignUp();
          }}
        >
          <p className="auth-modal-note">Check your email for the confirmation code.</p>
          <Field label="Verification code" value={code} onChange={setCode} />
          <button type="submit" className="btn-primary" disabled={busy}>
            Confirm account
          </button>
        </form>
      )}

      {screen === 'confirmReset' && (
        <form
          className="auth-modal-form"
          onSubmit={(e) => {
            e.preventDefault();
            handleConfirmReset();
          }}
        >
          <p className="auth-modal-note">Check your email for the reset code.</p>
          <Field label="Reset code" value={code} onChange={setCode} />
          <Field label="New password" type="password" value={newPassword} onChange={setNewPassword} />
          <button type="submit" className="btn-primary" disabled={busy}>
            Set new password
          </button>
        </form>
      )}
    </Modal>
  );
}
