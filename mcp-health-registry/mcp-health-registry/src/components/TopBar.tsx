import { TabSwitch } from './TabSwitch';

export type OwnerTab = 'servers' | 'triage';

export function TopBar({
  username,
  isOwner,
  activeTab,
  onTabChange,
  onSignInClick,
  onSignOut,
  onBrandClick,
  triageEnabled,
}: {
  username: string | null;
  isOwner: boolean;
  activeTab: OwnerTab;
  onTabChange: (tab: OwnerTab) => void;
  onSignInClick: () => void;
  onSignOut: () => void;
  onBrandClick: () => void;
  triageEnabled: boolean;
}) {
  return (
    <header className="top-bar">
      <div className="top-bar-inner">
        <button type="button" className="top-bar-brand" onClick={onBrandClick}>
          <span className="brand-dot" />
          <span className="brand-name">MCP Registry</span>
        </button>

        {isOwner ? (
          <TabSwitch
            tabs={[
              { id: 'servers', label: 'My Servers' },
              {
                id: 'triage',
                label: 'Triage',
                disabled: !triageEnabled,
                title: triageEnabled ? undefined : 'Register a server to unlock triage',
              },
            ]}
            active={activeTab}
            onChange={onTabChange}
          />
        ) : (
          <span />
        )}

        <div className="top-bar-actions">
          {username ? (
            <>
              <span className="top-bar-username mono">{username}</span>
              <button type="button" className="text-button" onClick={onSignOut}>
                Sign out
              </button>
            </>
          ) : (
            <button type="button" className="text-button" onClick={onSignInClick}>
              Sign in
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
