'use strict';

// Regression tests: a late PENDING update must never overwrite a paid order,
// whichever of confirmWompiPayment and wompiWebhook writes first.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { SECRETS, setup, fakeReq, fakeRes, cardOrder } = require('./helpers');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const TX_ID = '1234-1765330000-11111';
const tx = (status, overrides = {}) => ({
  id: TX_ID,
  reference: 'DE1765330000000123456',
  amount_in_cents: 1500000,
  currency: 'COP',
  status,
  ...overrides,
});

function webhookEvent(transaction) {
  const timestamp = 1765330000;
  const properties = ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'];
  const checksum = sha(`${transaction.id}${transaction.status}${transaction.amount_in_cents}${timestamp}${SECRETS.WOMPI_EVENTS_SECRET}`);
  return { event: 'transaction.updated', data: { transaction }, environment: 'test', timestamp, signature: { properties, checksum } };
}

async function webhook(handlers, transaction) {
  const res = fakeRes();
  await handlers.wompiWebhook(fakeReq(webhookEvent(transaction)), res);
  return res;
}

async function confirm(handlers, transactionId = TX_ID) {
  const res = fakeRes();
  await handlers.confirmWompiPayment(fakeReq({ orderId: 'o1', transactionId }), res);
  return res;
}

/** Pauses the first transaction that reads the order until release() is called. */
function pauseFirstRead(db) {
  let entered;
  const enteredPromise = new Promise((resolve) => { entered = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  db.hooks.afterTransactionRead = async () => {
    calls += 1;
    if (calls === 1) {
      entered();
      await gate;
    }
  };
  return { entered: enteredPromise, release };
}

test('race: delayed PENDING webhook after APPROVED webhook leaves the order paid', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() } });
  await webhook(handlers, tx('APPROVED'));
  const late = await webhook(handlers, tx('PENDING'));
  assert.equal(late.statusCode, 200);
  assert.equal(late.body.orderStatus, 'paid');
  assert.equal(db.docs.get('o1').status, 'paid');
  assert.equal(db.docs.get('o1').paymentStatus, 'APPROVED');
});

test('race: delayed PENDING webhook after APPROVED confirm leaves the order paid', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() }, transactions: { [TX_ID]: tx('APPROVED') } });
  assert.equal((await confirm(handlers)).body.orderStatus, 'paid');
  await webhook(handlers, tx('PENDING'));
  assert.equal(db.docs.get('o1').status, 'paid');
  assert.equal(db.docs.get('o1').paymentStatus, 'APPROVED');
});

test('race: a confirm that still sees PENDING at Wompi does not undo a paid webhook', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() }, transactions: { [TX_ID]: tx('PENDING') } });
  await webhook(handlers, tx('APPROVED'));
  const res = await confirm(handlers);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.orderStatus, 'paid');
  assert.equal(db.docs.get('o1').status, 'paid');
});

test('race: PENDING webhook that read the order before APPROVED confirm committed retries and keeps paid', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() }, transactions: { [TX_ID]: tx('APPROVED') } });
  const pause = pauseFirstRead(db);

  // The PENDING webhook reads the order while it is still pending_payment, then stalls.
  const lateWebhook = webhook(handlers, tx('PENDING'));
  await pause.entered;

  // Meanwhile the customer's confirm marks it paid.
  const confirmed = await confirm(handlers);
  assert.equal(confirmed.body.orderStatus, 'paid');
  assert.equal(db.docs.get('o1').status, 'paid');

  // The stalled webhook resumes: its commit conflicts, it re-reads, sees paid, writes nothing.
  pause.release();
  const res = await lateWebhook;
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.orderStatus, 'paid');
  assert.equal(db.docs.get('o1').status, 'paid');
  assert.equal(db.docs.get('o1').paymentStatus, 'APPROVED');
  assert.ok(db.stats.conflicts >= 1, 'the stalled transaction must have been retried');
});

test('race: APPROVED webhook stalled behind a PENDING confirm still ends paid', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() }, transactions: { [TX_ID]: tx('PENDING') } });
  const pause = pauseFirstRead(db);
  const approvedWebhook = webhook(handlers, tx('APPROVED'));
  await pause.entered;
  await confirm(handlers);
  assert.equal(db.docs.get('o1').status, 'pending_payment');
  pause.release();
  await approvedWebhook;
  assert.equal(db.docs.get('o1').status, 'paid');
});

test('race: a stale PENDING for the same transaction does not replace a final DECLINED', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() } });
  await webhook(handlers, tx('DECLINED'));
  assert.equal(db.docs.get('o1').status, 'payment_failed');
  await webhook(handlers, tx('PENDING'));
  assert.equal(db.docs.get('o1').status, 'payment_failed');
  assert.equal(db.docs.get('o1').paymentStatus, 'DECLINED');
});

test('race: both payment endpoints write only through the shared transaction', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() }, transactions: { [TX_ID]: tx('APPROVED') } });
  await confirm(handlers);
  await webhook(handlers, tx('PENDING'));
  await webhook(handlers, tx('APPROVED', { amount_in_cents: 100 }));
  assert.equal(db.stats.transactions, 3);
  assert.equal(db.stats.directUpdates, 0);
  assert.equal(db.docs.get('o1').status, 'paid');
});

test('control: the old read-then-write pattern loses this race (proves the test can fail)', async () => {
  const { db } = setup({ orders: { o1: cardOrder() } });
  const ref = db.collection('pedidos').doc('o1');
  // Old handler shape: read, decide, then write outside any transaction.
  const staleRead = (await ref.get()).data();
  await ref.update({ status: 'paid', paymentStatus: 'APPROVED' });
  if (staleRead.status !== 'paid') {
    await ref.update({ status: 'pending_payment', paymentStatus: 'PENDING' });
  }
  assert.equal(db.docs.get('o1').status, 'pending_payment');
});
