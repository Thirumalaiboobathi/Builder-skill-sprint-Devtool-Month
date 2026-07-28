/**
 * Workshop-only local identity seeding. NOT app code — see seed-agent.md.
 *
 * Constructs the same Scope('help-desk') + AuthCognito('auth', ...) as
 * aws-blocks/index.ts, so it resolves to the same fullId and reads/writes
 * the same .bb-data/help-desk-auth/state.json the dev server uses.
 *
 * Run with: npx tsx scripts/seed-agent.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Scope, AuthCognito, AuthCognitoErrors } from '@aws-blocks/blocks';
import { isBlocksError } from '@aws-blocks/core';

const PASSWORD = 'Demo1234!';
const DEMO_USERS = [
  { username: 'customer', email: 'customer@demo.local' },
  { username: 'helpdesk', email: 'helpdesk@demo.local' },
] as const;
const AGENT_USERNAME = 'helpdesk';

const scope = new Scope('help-desk');

let lastCode = '';
const auth = new AuthCognito(scope, 'auth', {
  passwordPolicy: { minLength: 8 },
  groups: ['agent'] as const,
  selfSignUp: true,
  // Mock-only: captures the confirmation code instead of sending email.
  codeDelivery: async (_username: string, code: string) => {
    lastCode = code;
  },
});

async function ensureUser(username: string, email: string): Promise<void> {
  try {
    await auth.signUp(username, PASSWORD, { attributes: { email } });
  } catch (e) {
    if (isBlocksError(e, AuthCognitoErrors.UserAlreadyExists)) {
      console.log(`  ${username} already exists — skipping sign-up`);
      return;
    }
    throw e;
  }
  await auth.confirmSignUp(username, lastCode);
  console.log(`  ${username} created and confirmed`);
}

function addToAgentGroup(username: string): void {
  const stateFile = join(process.cwd(), '.bb-data', auth.fullId, 'state.json');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  state.groups.agent ??= [];
  if (state.groups.agent.includes(username)) {
    console.log(`  ${username} already in 'agent' group`);
    return;
  }
  state.groups.agent.push(username);
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
  console.log(`  ${username} added to 'agent' group`);
}

async function main() {
  console.log('Seeding workshop identities...');
  for (const { username, email } of DEMO_USERS) {
    await ensureUser(username, email);
  }
  addToAgentGroup(AGENT_USERNAME);

  console.log('\nDone. Sign in with (username or email both work):');
  for (const { username, email } of DEMO_USERS) {
    const role = username === AGENT_USERNAME ? 'agent' : 'customer';
    console.log(`  ${username} / ${email} / ${PASSWORD}  (${role})`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
