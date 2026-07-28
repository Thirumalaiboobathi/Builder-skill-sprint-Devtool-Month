# Level 1 Notes - Personal Bookmark Manager

## Status: Implemented

- Private per-user CRUD for bookmarks
- Fields: userId, bookmarkId, url, title, tag, createdAt
- Auth: `AuthBasic` (username/password, JWT session cookie)
- Persistence: `DistributedTable` (`personal-bookmark-manager-bookmarks`), partition key `userId`, sort key `bookmarkId`
- Frontend: React — `AccountMenuBar`/`Authenticator` for sign up/in/out, `BookmarksApp` (form + list) for CRUD

## Blocks used

- AuthBasic
- DistributedTable
- ApiNamespace
- Scope

(`Realtime` from the scaffold template was removed — not in the mandated block list for this level.)

## Where things live

- `aws-blocks/index.ts` — auth, Zod schema, table, API (`createBookmark`, `listBookmarks`, `deleteBookmark`)
- `src/App.tsx` — auth-aware shell (hides bookmark UI + drops state on sign-out)
- `src/BookmarksApp.tsx` — load/create/delete orchestration, loading/error states
- `src/components/BookmarkForm.tsx`, `src/components/BookmarkList.tsx` — reusable UI
- `test/e2e.test.ts` — signup/signin, CRUD, and two-user isolation proof

## Verified

- `npm run typecheck` and `npm run build` pass
- `npm run test:e2e` — 8/8 passing, including a second user (Bob) who cannot see or delete the first user's (Alice's) bookmarks
- Data persists in `.bb-data/` across a full dev-server restart (manually verified)
