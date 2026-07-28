import { useEffect, useState } from 'react';
import { api, authApi } from 'aws-blocks';
import { onAuthChange, broadcastAuthChange } from '@aws-blocks/blocks/ui';
import { TopBar, type OwnerTab } from './components/TopBar';
import { PageShell } from './components/PageShell';
import { AuthModal } from './components/AuthModal';
import { StatusBoard } from './components/StatusBoard';
import { OwnerServersPage } from './components/OwnerServersPage';
import { TriagePage } from './components/TriagePage';
import { useMyServers } from './hooks/useMyServers';

type WhoAmI = { userId: string; username: string; groups: string[] };
type User = { username: string; userId: string };

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [me, setMe] = useState<WhoAmI | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [ownerTab, setOwnerTab] = useState<OwnerTab>('servers');
  const [view, setView] = useState<'board' | 'dashboard'>('board');

  useEffect(() => {
    return onAuthChange(authApi, (u) => setUser(u));
  }, []);

  useEffect(() => {
    if (user) {
      api.whoAmI().then(setMe);
    } else {
      setMe(null);
      setView('board');
    }
  }, [user]);

  const isOwner = me?.groups.includes('owner') ?? false;
  const { servers: myServers, loaded: myServersLoaded, reload: reloadMyServers } = useMyServers();
  const triageEnabled = myServersLoaded && myServers.length > 0;

  // Land on the dashboard the moment sign-in resolves to an owner, and
  // re-fetch their servers — the initial useMyServers() fetch ran before
  // auth resolved (it's queried unconditionally at mount for the triage
  // gate) and would otherwise leave an owner with pre-existing servers
  // stuck on stale/empty data.
  useEffect(() => {
    if (isOwner) {
      setView('dashboard');
      reloadMyServers();
    }
  }, [isOwner, reloadMyServers]);

  // If triage becomes locked (last server deleted) while it's the active tab,
  // fall back to My Servers rather than stranding the user on a locked tab.
  useEffect(() => {
    if (myServersLoaded && !triageEnabled && ownerTab === 'triage') setOwnerTab('servers');
  }, [myServersLoaded, triageEnabled, ownerTab]);

  const handleSignOut = async () => {
    await authApi.setAuthState({ action: 'signOut' });
    broadcastAuthChange(null);
  };

  const handleTabChange = (tab: OwnerTab) => {
    setOwnerTab(tab);
    setView('dashboard');
  };

  return (
    <>
      <TopBar
        username={user?.username ?? null}
        isOwner={isOwner}
        activeTab={ownerTab}
        onTabChange={handleTabChange}
        onSignInClick={() => setAuthModalOpen(true)}
        onSignOut={handleSignOut}
        onBrandClick={() => setView('board')}
        triageEnabled={triageEnabled}
      />
      <PageShell>
        {isOwner && view === 'dashboard' ? (
          ownerTab === 'servers' ? (
            <OwnerServersPage onServersChanged={reloadMyServers} servers={myServers} />
          ) : triageEnabled ? (
            <TriagePage />
          ) : (
            <div className="empty-state">
              <p className="empty-state-title">Triage is available to server owners</p>
              <p className="empty-state-subtitle">Register a server to unlock.</p>
            </div>
          )
        ) : (
          <StatusBoard />
        )}
      </PageShell>
      <AuthModal open={authModalOpen} onClose={() => setAuthModalOpen(false)} />
    </>
  );
}
