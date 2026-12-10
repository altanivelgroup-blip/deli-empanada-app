'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const catalog = require('../catalog.json');

const APP_ROOT = path.resolve(__dirname, '..', '..');

test('server catalog matches the app menu prices (no drift)', () => {
  const menu = fs.readFileSync(path.join(APP_ROOT, 'data', 'menu.ts'), 'utf8');
  const appPrices = {};
  const pattern = /id:\s*'([^']+)'[\s\S]*?price:\s*(\d+)/g;
  let match;
  while ((match = pattern.exec(menu))) appPrices[match[1]] = Number(match[2]);
  assert.deepEqual(appPrices, catalog.items);
});

test('server delivery fee matches the checkout screen', () => {
  const checkout = fs.readFileSync(path.join(APP_ROOT, 'app', 'checkout.tsx'), 'utf8');
  assert.match(checkout, new RegExp(`deliveryType === 'delivery' \\? ${catalog.deliveryFee} : 0`));
});

function clientFiles(dir) {
  // functions/ and firestore-rules-tests/ are server-side code and emulator tests, never bundled into the app.
  const skip = new Set(['node_modules', 'functions', 'firestore-rules-tests', '.expo', 'dist', 'assets']);
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (skip.has(entry.name) || entry.name.startsWith('.')) return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return clientFiles(full);
    return /\.(tsx?|jsx?)$/.test(entry.name) ? [full] : [];
  });
}

test('no Wompi secret is referenced by app code', () => {
  const offenders = clientFiles(APP_ROOT).filter((file) =>
    /WOMPI_(INTEGRITY|EVENTS|PRIVATE)|prv_(prod|test)_|(prod|test)_(integrity|events)_[A-Za-z0-9]{8,}/.test(fs.readFileSync(file, 'utf8')),
  );
  assert.deepEqual(offenders.map((f) => path.relative(APP_ROOT, f)), []);
});

test('.env.example declares no Wompi secret as a public variable', () => {
  const example = fs.readFileSync(path.join(APP_ROOT, '.env.example'), 'utf8');
  assert.doesNotMatch(example, /^EXPO_PUBLIC_WOMPI_(INTEGRITY|EVENTS|PRIVATE)/m);
});
