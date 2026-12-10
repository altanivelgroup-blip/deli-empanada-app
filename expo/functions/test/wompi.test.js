'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const {
  integritySignature,
  priceOrderInCents,
  verifyEventChecksum,
  orderStatusFor,
  PaymentError,
} = require('../lib/wompi');
const { cardOrder } = require('./helpers');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

test('integrity signature follows Wompi docs: reference + cents + currency + secret', () => {
  // Example values from Wompi's "Firma de integridad" documentation.
  const signature = integritySignature(
    { reference: 'sk8-438k4-xmxm392-sn2m', amountInCents: 2490000, currency: 'COP' },
    'prod_integrity_Z5mMke9x0k8gpErbDqwrJXMqsI6SFli6',
  );
  assert.equal(signature, sha('sk8-438k4-xmxm392-sn2m2490000COPprod_integrity_Z5mMke9x0k8gpErbDqwrJXMqsI6SFli6'));
  assert.match(signature, /^[0-9a-f]{64}$/);
});

test('integrity signature includes expiration time when given', () => {
  const sig = integritySignature(
    { reference: 'R1', amountInCents: 100, currency: 'COP', expirationTime: '2026-12-31T00:00:00.000Z' },
    's',
  );
  assert.equal(sig, sha('R1100COP2026-12-31T00:00:00.000Zs'));
});

test('integrity signature refuses to sign without a secret', () => {
  assert.throws(() => integritySignature({ reference: 'R', amountInCents: 1, currency: 'COP' }, ''), PaymentError);
});

test('pricing uses server catalog and adds the 6,000 COP delivery fee', () => {
  assert.equal(priceOrderInCents(cardOrder()), 1500000);
  assert.equal(priceOrderInCents(cardOrder({ deliveryType: 'pickup' })), 900000);
});

test('pricing ignores client-sent prices', () => {
  const tampered = cardOrder({ items: [{ id: 'emp-4', quantity: 1, price: 1 }] });
  assert.equal(priceOrderInCents(tampered), (5800 + 6000) * 100);
});

test('pricing rejects unknown items, bad quantities and bad delivery types', () => {
  assert.throws(() => priceOrderInCents(cardOrder({ items: [{ id: 'nope', quantity: 1 }] })), { code: 'unknown_item' });
  assert.throws(() => priceOrderInCents(cardOrder({ items: [{ id: 'emp-1', quantity: 0 }] })), { code: 'invalid_quantity' });
  assert.throws(() => priceOrderInCents(cardOrder({ items: [{ id: 'emp-1', quantity: 1.5 }] })), { code: 'invalid_quantity' });
  assert.throws(() => priceOrderInCents(cardOrder({ items: [] })), { code: 'invalid_items' });
  assert.throws(() => priceOrderInCents(cardOrder({ deliveryType: 'drone' })), { code: 'invalid_delivery_type' });
});

test('transaction status maps to order status', () => {
  assert.equal(orderStatusFor('APPROVED'), 'paid');
  assert.equal(orderStatusFor('PENDING'), 'pending_payment');
  assert.equal(orderStatusFor('DECLINED'), 'payment_failed');
  assert.equal(orderStatusFor('VOIDED'), 'payment_failed');
  assert.equal(orderStatusFor('ERROR'), 'payment_failed');
  assert.throws(() => orderStatusFor('WEIRD'), { code: 'unknown_transaction_status' });
});

function signedEvent(secret, data, overrides = {}) {
  const properties = ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'];
  const timestamp = 1765330000;
  const t = data.transaction;
  const checksum = sha(`${t.id}${t.status}${t.amount_in_cents}${timestamp}${secret}`);
  return { event: 'transaction.updated', data, timestamp, signature: { properties, checksum }, ...overrides };
}

test('event checksum: valid per Wompi docs (signature.properties + timestamp + secret)', () => {
  const event = signedEvent('ev_secret', { transaction: { id: 'T1', status: 'APPROVED', amount_in_cents: 1500000 } });
  assert.equal(verifyEventChecksum(event, 'ev_secret'), true);
});

test('event checksum: rejects wrong secret, tampered data and missing signature', () => {
  const data = { transaction: { id: 'T1', status: 'APPROVED', amount_in_cents: 1500000 } };
  assert.equal(verifyEventChecksum(signedEvent('other', data), 'ev_secret'), false);
  const tampered = signedEvent('ev_secret', data);
  tampered.data.transaction.amount_in_cents = 100;
  assert.equal(verifyEventChecksum(tampered, 'ev_secret'), false);
  assert.equal(verifyEventChecksum({ event: 'transaction.updated', data, timestamp: 1 }, 'ev_secret'), false);
});

test('event checksum: accepts the X-Event-Checksum header when the body has none', () => {
  const event = signedEvent('ev_secret', { transaction: { id: 'T1', status: 'APPROVED', amount_in_cents: 5 } });
  const header = event.signature.checksum;
  delete event.signature.checksum;
  assert.equal(verifyEventChecksum(event, 'ev_secret', header.toUpperCase()), true);
});

module.exports = { signedEvent };
