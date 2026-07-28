# Seeding the agent identity (workshop setup, not app code)

There is no public endpoint that adds a user to the `agent` group — that's
intentional; a self-service role-assignment API would let any signed-up user
grant themselves agent access. Group membership has to come from somewhere
outside the app's own API surface, so this repo uses a one-off local script
instead.

`scripts/seed-agent.ts`:

1. Builds the same `Scope('help-desk')` + `AuthCognito(scope, 'auth', ...)`
   construct as `aws-blocks/index.ts` uses. That construct resolves to the
   same `fullId` (`help-desk-auth`), so it reads and writes the exact same
   local mock state file the dev server uses:
   `.bb-data/help-desk-auth/state.json`.
2. Signs up and confirms two demo users through the normal `signUp` /
   `confirmSignUp` API — the same path any real user goes through. A
   mock-only `codeDelivery` hook captures the confirmation code in-process
   instead of sending an email.
3. Edits `state.json` directly to add `helpdesk` to the `agent` group array.
   This step is the only part that isn't "just calling the public API" —
   because there's deliberately no API that could do it.

Run once (safe to re-run — it detects existing users/group membership and
skips):

```
npx tsx scripts/seed-agent.ts
```

Demo identities created (sign in with either the username or the email
alias):

| Username   | Email                  | Password    | Group    |
|------------|-------------------------|-------------|----------|
| `customer` | `customer@demo.local`  | `Demo1234!` | none     |
| `helpdesk` | `helpdesk@demo.local`  | `Demo1234!` | `agent`  |

**Restart the dev server after running this script**, or run this script
before starting `npm run dev`. The dev server loads `state.json` into memory
once at boot and never re-reads it from disk — it doesn't watch the file — so
group edits made by this script while the server is already running won't be
visible to it (signing in again still won't show the `agent` group) until the
server restarts and reloads state from disk.
