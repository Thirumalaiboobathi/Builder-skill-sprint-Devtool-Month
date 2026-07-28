# Seeding the owner identity (workshop setup, not app code)

There is no public endpoint that adds a user to the `owner` group —
that's intentional; a self-service role-assignment API would let any
signed-up user grant themselves registration rights. Group membership
has to come from somewhere outside the app's own API surface, so this
repo uses a one-off local script instead.

`scripts/seed-owner.ts`:

1. Builds the same `Scope('mcp-health')` + `AuthCognito(scope, 'auth', ...)`
   construct as `aws-blocks/index.ts` uses. That construct resolves to
   the same `fullId` (`mcp-health-auth`), so it reads and writes the
   exact same local mock state file the dev server uses:
   `.bb-data/mcp-health-auth/state.json`.
2. Signs up and confirms one demo user through the normal `signUp` /
   `confirmSignUp` API — the same path any real user goes through. A
   mock-only `codeDelivery` hook captures the confirmation code
   in-process instead of sending an email.
3. Edits `state.json` directly to add the user to the `owner` group
   array. This step is the only part that isn't "just calling the
   public API" — because there's deliberately no API that could do it.

Run once (safe to re-run — it detects an existing user/group
membership and skips):

```
npx tsx scripts/seed-owner.ts
```

**Restart the dev server after running this script**, or run this
script before starting `npm run dev`. The dev server loads
`state.json` into memory once at boot and never re-reads it from
disk — it doesn't watch the file — so a group edit made by this
script while the server is already running won't be visible to it
(signing in again still won't show the `owner` group) until the
server restarts and reloads state from disk.

Demo identity created (sign in with either the username or the email
alias):

| Username     | Email                    | Password    | Group   |
|--------------|--------------------------|-------------|---------|
| `demo-owner` | `demo-owner@demo.local`  | `Demo1234!` | `owner` |
