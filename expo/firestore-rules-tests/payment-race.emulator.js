'use strict';

// Runs confirmWompiPayment and wompiWebhook against real Firestore transactions in the emulator:
// a late or concurrent PENDING update must never overwrite a paid order.
//
//   firebase emulators:exec --only firestore --project demo-deli-empanada \
//     "node --test firestore-rules-tests/payment-race.emulator.js"
//
// Needs firebase-admin installed (test-only). FIRESTORE_EMULATOR_HOST is set by emulators:exec.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const admin = require('firebase-admin');
const { createHandlers } = require('../functions/lib/handlers');

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'run this under the Firestore emulator');

const EVENTS_SECRET = 'test_events_FAKE_SECRET_FOR_TESTS';
const TX_ID = '1234-1765330000-11111';
const REFERENCE = 'DE1765330000000123456';

admin.initializeApp({ projectId: 'demo-deli-empanada' });
const db = admin.firestore();

const tx = (status) => ({ id: TX_ID, reference: REFERENCE, amount_in_cents: 1500000, currency: 'COP', status });

function handlersFor(wompiStatus) {
  return createHandlers({
    db,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: tx(wompiStatus) }) }),
    getSecret: (name) => (name === 'WOMPI_EVENTS_SECRET' ? EVENTS_SECRET : 'unused'),
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    apiBase: 'https://sandbox.wompi.co/v1',
    log: { warn() {}, error() {}, log() {} },
  });
}

function res() {
  const r = { statusCode: 200 };
  r.set = () => r;
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  return r;
}

function webhookReq(transaction) {
  const timestamp = 1765330000;
  const properties = ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'];
  const checksum = crypto
    .createHash('sha256')
    .update(`${transaction.id}${transaction.status}${transaction.amount_in_cents}${timestamp}${EVENTS_SECRET}`)
    .digest('hex');
  return {
    method: 'POST',
    body: { event: 'transaction.updated', data: { transaction }, timestamp, signature: { properties, checksum } },
    get: () => undefined,
  };
}

const confirmReq = (orderId) => ({ method: 'POST', body: { orderId, transactionId: TX_ID }, get: () => undefined });

async function seedOrder(id) {
  await db.collection('pedidos').doc(id).set({
    userId: 'guest',
    customerName: 'Cliente Prueba',
    deliveryType: 'delivery',
    branch: 'viejo',
    items: [
      { id: 'emp-1', name: 'Empanada', quantity: 2, price: 2500 },
      { id: 'beb-3', name: 'Bebida', quantity: 1, price: 4000 },
    ],
    totalAmount: 15000,
    paymentMethod: 'tarjeta',
    status: 'pending_payment',
    paymentStatus: 'CHECKOUT_STARTED',
    reference: REFERENCE,
    amountInCents: 1500000,
    currency: 'COP',
  });
}

async function clear() {
  const all = await db.collection('pedidos').get();
  await Promise.all(all.docs.map((d) => d.ref.delete()));
}

test.after(async () => {
  await admin.app().delete();
});

test('emulator: APPROVED webhook, then delayed PENDING webhook and PENDING confirm: order stays paid', async () => {
  await clear();
  await seedOrder('o1');
  await handlersFor('APPROVED').wompiWebhook(webhookReq(tx('APPROVED')), res());
  assert.equal((await db.collection('pedidos').doc('o1').get()).data().status, 'paid');

  const late = res();
  await handlersFor('PENDING').wompiWebhook(webhookReq(tx('PENDING')), late);
  assert.equal(late.body.orderStatus, 'paid');

  const confirm = res();
  await handlersFor('PENDING').confirmWompiPayment(confirmReq('o1'), confirm);
  assert.equal(confirm.statusCode, 200);
  assert.equal(confirm.body.orderStatus, 'paid');

  const saved = (await db.collection('pedidos').doc('o1').get()).data();
  assert.equal(saved.status, 'paid');
  assert.equal(saved.paymentStatus, 'APPROVED');
  assert.equal(saved.transactionId, TX_ID);
});

test('emulator: concurrent PENDING and APPROVED updates from both endpoints always end paid', async () => {
  for (let round = 0; round < 5; round += 1) {
    await clear();
    await seedOrder('o2');
    const pending = handlersFor('PENDING');
    const approved = handlersFor('APPROVED');
    const calls = [];
    for (let i = 0; i < 6; i += 1) {
      calls.push(pending.wompiWebhook(webhookReq(tx('PENDING')), res()));
      calls.push(pending.confirmWompiPayment(confirmReq('o2'), res()));
    }
    calls.splice(round + 2, 0, approved.wompiWebhook(webhookReq(tx('APPROVED')), res()));
    calls.splice(round * 2 + 3, 0, approved.confirmWompiPayment(confirmReq('o2'), res()));
    await Promise.all(calls);
    // PENDING calls that finish after APPROVED must not undo it.
    await pending.wompiWebhook(webhookReq(tx('PENDING')), res());
    const saved = (await db.collection('pedidos').doc('o2').get()).data();
    assert.equal(saved.status, 'paid', `round ${round}`);
    assert.equal(saved.paymentStatus, 'APPROVED', `round ${round}`);
  }
});
