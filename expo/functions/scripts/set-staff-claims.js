#!/usr/bin/env node
/*
 * Owner-only setup: gives the staff accounts the Firebase Auth custom claims that
 * firestore.rules and the staff login (providers/AdminProvider.tsx) require.
 *
 *   { staff: true, role: 'manager' | 'kitchen', branch?: 'viejo' | 'nuevo' }
 *
 * Run it from this folder with Admin credentials for the production project, e.g.
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json \
 *     node scripts/set-staff-claims.js --project <firebase-project-id>
 *
 * Options:
 *   --project <id>   Firebase project id (otherwise taken from the credentials).
 *   --create         Create any missing account. A random password is generated and
 *                    a password reset link is printed so the person sets their own.
 *   --dry-run        Show what would change without writing anything.
 *
 * Staff must sign out and in again (or wait up to an hour) before new claims apply.
 * The kitchen emails must stay employee1@ (viejo) and employee2@ (nuevo): the orders
 * screen derives the branch from them.
 */
'use strict';

const crypto = require('node:crypto');
const admin = require('firebase-admin');

const STAFF = [
  { email: 'maria@deliempanada.com', name: 'María', claims: { staff: true, role: 'manager' } },
  {
    email: 'employee1@deliempanada.com',
    name: 'Cocina Deli Viejo',
    claims: { staff: true, role: 'kitchen', branch: 'viejo' },
  },
  {
    email: 'employee2@deliempanada.com',
    name: 'Cocina Deli Nuevo',
    claims: { staff: true, role: 'kitchen', branch: 'nuevo' },
  },
];

function parseArgs(argv) {
  const args = { create: false, dryRun: false, project: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--create') args.create = true;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--project') args.project = argv[(i += 1)];
    else throw new Error(`Unknown option: ${arg}`);
  }
  return args;
}

async function ensureUser(auth, person, { create, dryRun }) {
  try {
    return await auth.getUserByEmail(person.email);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    if (!create) {
      console.warn(`- ${person.email}: no account (rerun with --create to make it)`);
      return null;
    }
    if (dryRun) {
      console.log(`- ${person.email}: would create the account`);
      return null;
    }
    const user = await auth.createUser({
      email: person.email,
      displayName: person.name,
      password: crypto.randomBytes(24).toString('base64url'),
      emailVerified: false,
    });
    const link = await auth.generatePasswordResetLink(person.email);
    console.log(`- ${person.email}: created. Send this password setup link to the person:\n  ${link}`);
    return user;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  admin.initializeApp(args.project ? { projectId: args.project } : undefined);
  const auth = admin.auth();

  for (const person of STAFF) {
    const user = await ensureUser(auth, person, args);
    if (!user) continue;
    const merged = { ...(user.customClaims || {}), ...person.claims };
    if (!person.claims.branch) delete merged.branch;
    if (args.dryRun) {
      console.log(`- ${person.email}: would set ${JSON.stringify(merged)}`);
      continue;
    }
    await auth.setCustomUserClaims(user.uid, merged);
    console.log(`- ${person.email}: claims set to ${JSON.stringify(merged)}`);
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
