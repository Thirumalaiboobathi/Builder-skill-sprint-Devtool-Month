/**
 * Workshop-only local identity seeding. NOT app code — see seed-owner.md.
 *
 * Constructs the same Scope('mcp-health') + AuthCognito('auth', ...) as
 * aws-blocks/index.ts, so it resolves to the same fullId and reads/writes
 * the same .bb-data/mcp-health-auth/state.json the dev server uses.
 *
 * Run with: npx tsx scripts/seed-owner.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Scope, AuthCognito, AuthCognitoErrors } from '@aws-blocks/blocks';
import { isBlocksError } from '@aws-blocks/core';

const USERNAME = 'demo-owner';
const EMAIL = 'demo-owner@demo.local';
const PASSWORD = 'Demo1234!';

const scope = new Scope('mcp-health');

let lastCode = '';
const auth = new AuthCognito(scope, 'auth', {
  passwordPolicy: { minLength: 8 },
  groups: ['owner'] as const,
  selfSignUp: true,
  // Mock-only: captures the confirmation code instead of sending email.
  codeDelivery: async (_username: string, code: string) => {
    lastCode = code;
  },
});

async function ensureUser(): Promise<void> {
  try {
    await auth.signUp(USERNAME, PASSWORD, { attributes: { email: EMAIL } });
  } catch (e) {
    if (isBlocksError(e, AuthCognitoErrors.UserAlreadyExists)) {
      console.log(`  ${USERNAME} already exists — skipping sign-up`);
      return;
    }
    throw e;
  }
  await auth.confirmSignUp(USERNAME, lastCode);
  console.log(`  ${USERNAME} created and confirmed`);
}

function addToOwnerGroup(): void {
  const stateFile = join(process.cwd(), '.bb-data', auth.fullId, 'state.json');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  state.groups.owner ??= [];
  if (state.groups.owner.includes(USERNAME)) {
    console.log(`  ${USERNAME} already in 'owner' group`);
    return;
  }
  state.groups.owner.push(USERNAME);
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
  console.log(`  ${USERNAME} added to 'owner' group`);
}

async function main() {
  console.log('Seeding workshop identity...');
  await ensureUser();
  addToOwnerGroup();

  console.log('\nDone. Sign in with (username or email both work):');
  console.log(`  ${USERNAME} / ${EMAIL} / ${PASSWORD}  (owner)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
