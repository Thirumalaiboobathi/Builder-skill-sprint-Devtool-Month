# Personal Bookmark Manager

Level 1 track for the AWS UG Madurai — DevTool Month sprint
(June 2026). Private per-user bookmark manager built on
[`@aws-blocks/blocks`](https://www.npmjs.com/package/@aws-blocks/blocks).

## Demo

Walkthrough video is in the shared submissions folder:

**https://drive.google.com/drive/folders/1NGSGSowGD2VaY-U_5YbiDrSdT8UazAAX?usp=sharing**

## What it does

A signed-in user can create, list, and delete bookmarks. Every
bookmark record is scoped to its owner: user A can never see or
delete user B's records, enforced server-side (not by hiding UI).

## Blocks used

| Block | Why |
| ----------------- | ----------------------------------------------------------- |
| AuthBasic | Username/password signup, signin, sessions |
| DistributedTable | Bookmark records, keyed on `(userId, bookmarkId)` |
| Scope | Application boundary |
| ApiNamespace | Typed methods imported directly by the frontend |

## Ownership guarantees

- Every protected API method starts with `auth.requireAuth(context)`
- `userId` is derived from the authenticated session, never trusted
  from the browser
- `deleteBookmark(bookmarkId)` composes the delete key as
  `{ userId, bookmarkId }` server-side — so knowing another user's
  bookmark ID does not let you delete it

## Run locally

```powershell
cd level-1-bookmarks
npm install
npm run dev
```

Open http://localhost:3000. Sign up two separate users in a normal
window and an incognito window to confirm the ownership boundary.

Test suite:

```powershell
npm run typecheck
npm run test:e2e
```

## Data reset

Local mock state persists at `.bb-data/` between restarts. Delete
that folder to reset users and bookmarks.