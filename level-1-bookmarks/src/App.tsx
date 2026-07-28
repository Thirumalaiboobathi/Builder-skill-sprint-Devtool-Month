import { useEffect, useRef, useState } from 'react';
import { authApi } from 'aws-blocks';
import { AccountMenuBar, onAuthChange } from '@aws-blocks/blocks/ui';
import { BookmarksApp } from './BookmarksApp';

type User = { username: string; userId: string };

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (menuRef.current && !menuRef.current.hasChildNodes()) {
      menuRef.current.appendChild(AccountMenuBar(authApi));
    }
  }, []);

  // React to auth state changes (sign in / sign out / other tabs). Setting
  // `user` to null on sign-out unmounts <BookmarksApp>, which discards all
  // of its bookmark state — nothing protected lingers after sign-out.
  useEffect(() => {
    return onAuthChange(authApi, (u) => setUser(u));
  }, []);

  return (
    <div>
      <div ref={menuRef} />
      <h1>Personal Bookmark Manager</h1>
      {!user && <p>Sign in to manage your private bookmarks.</p>}
      {user && <BookmarksApp />}
    </div>
  );
}
