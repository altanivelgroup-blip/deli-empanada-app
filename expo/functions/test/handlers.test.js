'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { SECRETS, setup, fakeReq, fakeRes, cardOrder } = require('./helpers');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const REF = 'DE1765330000000123456';
const signRequest = (overrides = {}) => ({ orderId: 'o1', reference: REF, amountInCents: 1500000, currency: 'COP', ...overrides });

// ---------- createWompiSignature ----------

test('sign: valid order returns signature over the server-computed amount', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() } });
  const res = fakeRes();
  await handlers.createWompiSignature(fakeReq(signRequest()), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    reference: REF,
    amountInCents: 1500000,
    currency: 'COP',
    signature: sha(`${REF}1500000COP${SECRETS.WOMPI_INTEGRITY_SECRET}`),
  });
  assert.equal(db.docs.get('o1').signedAt, 'SERVER_TIME');
  assert.ok(!JSON.stringify(res.body).includes(SECRETS.WOMPI_INTEGRITY_SECRET), 'secret never returned');
});

test('sign: rejects lower amount in request', async () => {
  const { handlers } = setup({ orders: { o1: cardOrder() } });
  const res = fakeRes();
  await handlers.createWompiSignature(fakeReq(signRequest({ amountInCents: 100 })), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'amount_mismatch');
});

test('sign: rejects order whose stored amount does not match catalog prices', async () => {
  const order = cardOrder({ items: [{ id: 'emp-4', quantity: 2, price: 1 }], amountInCents: 1500000 });
  const { handlers } = setup({ orders: { o1: order } });
  const res = fakeRes();
  await handlers.createWompiSignature(fakeReq(signRequest()), res);
  assert.equal(res.body.error, 'amount_mismatch');
});

test('sign: rejects wrong currency, reference, payment method, status and missing order', async () => {
  const cases = [
    [{}, signRequest({ currency: 'USD' }), 400, 'currency_mismatch'],
    [{}, signRequest({ reference: 'DE999999999' }), 400, 'reference_mismatch'],
    [{ paymentMethod: 'efectivo' }, signRequest(), 400, 'invalid_payment_method'],
    [{ status: 'paid' }, signRequest(), 409, 'order_not_payable'],
    [{ transactionId: 'T-1' }, signRequest(), 409, 'order_not_payable'],
    [{}, signRequest({ orderId: 'missing' }), 404, 'order_not_found'],
    [{}, signRequest({ orderId: '../x' }), 400, 'invalid_order_id'],
  ];
  for (const [orderOverrides, body, status, code] of cases) {
    const { handlers } = setup({ orders: { o1: cardOrder(orderOverrides) } });
    const res = fakeRes();
    await handlers.createWompiSignature(fakeReq(body), res);
    assert.equal(res.statusCode, status, code);
    assert.equal(res.body.error, code);
  }
});

test('sign: fails closed without the integrity secret', async () => {
  const { handlers } = setup({ orders: { o1: cardOrder() }, secrets: {} });
  const res = fakeRes();
  await handlers.createWompiSignature(fakeReq(signRequest()), res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error, 'server_misconfigured');
});

test('sign: answers CORS preflight and refuses GET', async () => {
  const { handlers } = setup();
  const pre = fakeRes();
  await handlers.createWompiSignature(fakeReq(null, { method: 'OPTIONS' }), pre);
  assert.equal(pre.statusCode, 204);
  const get = fakeRes();
  await handlers.createWompiSignature(fakeReq(null, { method: 'GET' }), get);
  assert.equal(get.statusCode, 405);
});

// ---------- confirmWompiPayment ----------

const tx = (overrides = {}) => ({ id: '1234-1765330000-11111', reference: REF, amount_in_cents: 1500000, currency: 'COP', status: 'APPROVED', ...overrides });

test('confirm: approved transaction marks the order paid', async () => {
  const t = tx();
  const { handlers, db } = setup({ orders: { o1: cardOrder() }, transactions: { [t.id]: t } });
  const res = fakeRes();
  await handlers.confirmWompiPayment(fakeReq({ orderId: 'o1', transactionId: t.id }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { transactionStatus: 'APPROVED', orderStatus: 'paid' });
  const saved = db.docs.get('o1');
  assert.equal(saved.status, 'paid');
  assert.equal(saved.transactionId, t.id);
  assert.equal(saved.paymentStatus, 'APPROVED');
});

test('confirm: pending and declined map to pending_payment and payment_failed', async () => {
  for (const [status, expected] of [['PENDING', 'pending_payment'], ['DECLINED', 'payment_failed'], ['VOIDED', 'payment_failed'], ['ERROR', 'payment_failed']]) {
    const t = tx({ status });
    const { handlers, db } = setup({ orders: { o1: cardOrder() }, transactions: { [t.id]: t } });
    const res = fakeRes();
    await handlers.confirmWompiPayment(fakeReq({ orderId: 'o1', transactionId: t.id }), res);
    assert.equal(res.body.transactionStatus, status);
    assert.equal(db.docs.get('o1').status, expected);
  }
});

test('confirm: a transaction for another order or amount never marks the order paid', async () => {
  for (const [override, code] of [[{ reference: 'DE-OTHER-ORDER' }, 'transaction_reference_mismatch'], [{ amount_in_cents: 100 }, 'transaction_amount_mismatch'], [{ currency: 'USD' }, 'transaction_amount_mismatch']]) {
    const t = tx(override);
    const { handlers, db } = setup({ orders: { o1: cardOrder() }, transactions: { [t.id]: t } });
    const res = fakeRes();
    await handlers.confirmWompiPayment(fakeReq({ orderId: 'o1', transactionId: t.id }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, code);
    assert.equal(db.docs.get('o1').status, 'pending_payment');
  }
});

test('confirm: unknown transaction id is a 404 and leaves the order alone', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() } });
  const res = fakeRes();
  await handlers.confirmWompiPayment(fakeReq({ orderId: 'o1', transactionId: 'fake-tx-000' }), res);
  assert.equal(res.statusCode, 404);
  assert.equal(db.docs.get('o1').status, 'pending_payment');
});

test('confirm: paid order is never downgraded; other transaction id is refused', async () => {
  const t = tx({ status: 'DECLINED' });
  const { handlers, db } = setup({ orders: { o1: cardOrder({ status: 'paid', transactionId: t.id }) }, transactions: { [t.id]: t } });
  const res = fakeRes();
  await handlers.confirmWompiPayment(fakeReq({ orderId: 'o1', transactionId: t.id }), res);
  assert.equal(res.body.orderStatus, 'paid');
  assert.equal(db.docs.get('o1').status, 'paid');

  const other = fakeRes();
  await handlers.confirmWompiPayment(fakeReq({ orderId: 'o1', transactionId: 'another-tx-1' }), other);
  assert.equal(other.statusCode, 409);
});

test('confirm: rejects malformed transaction ids before calling Wompi', async () => {
  const { handlers, fetchImpl } = setup({ orders: { o1: cardOrder() } });
  const res = fakeRes();
  await handlers.confirmWompiPayment(fakeReq({ orderId: 'o1', transactionId: '../../x' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(fetchImpl.calls.length, 0);
});

// ---------- wompiWebhook ----------

function webhookEvent(transaction, secret = SECRETS.WOMPI_EVENTS_SECRET) {
  const timestamp = 1765330000;
  const properties = ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'];
  const checksum = sha(`${transaction.id}${transaction.status}${transaction.amount_in_cents}${timestamp}${secret}`);
  return { event: 'transaction.updated', data: { transaction }, environment: 'test', timestamp, signature: { properties, checksum } };
}

test('webhook: valid event finds the order by reference and marks it paid', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() } });
  const res = fakeRes();
  await handlers.wompiWebhook(fakeReq(webhookEvent(tx())), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.docs.get('o1').status, 'paid');
  assert.equal(db.docs.get('o1').transactionId, tx().id);
});

test('webhook: invalid or missing checksum is rejected with 401', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() } });
  const bad = fakeRes();
  await handlers.wompiWebhook(fakeReq(webhookEvent(tx(), 'wrong_secret')), bad);
  assert.equal(bad.statusCode, 401);
  const unsigned = webhookEvent(tx());
  delete unsigned.signature;
  const none = fakeRes();
  await handlers.wompiWebhook(fakeReq(unsigned), none);
  assert.equal(none.statusCode, 401);
  assert.equal(db.docs.get('o1').status, 'pending_payment');
});

test('webhook: amount mismatch is flagged, not paid', async () => {
  const { handlers, db } = setup({ orders: { o1: cardOrder() } });
  const res = fakeRes();
  await handlers.wompiWebhook(fakeReq(webhookEvent(tx({ amount_in_cents: 100 }))), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.docs.get('o1').status, 'pending_payment');
  assert.equal(db.docs.get('o1').paymentStatus, 'MISMATCH');
});

test('webhook: falls back to transactionId lookup and ignores unknown orders', async () => {
  const t = tx();
  const { handlers, db } = setup({ orders: { o1: cardOrder({ reference: 'DE-legacy-0001', transactionId: t.id }) } });
  const res = fakeRes();
  await handlers.wompiWebhook(fakeReq(webhookEvent({ ...t, reference: 'DE-legacy-0001' })), res);
  assert.equal(db.docs.get('o1').status, 'paid');

  const empty = setup();
  const res2 = fakeRes();
  await empty.handlers.wompiWebhook(fakeReq(webhookEvent(tx({ reference: 'DE-nobody-0001' }))), res2);
  assert.equal(res2.statusCode, 200);
  assert.equal(res2.body.message, 'order_not_found');
});

test('webhook: fails closed without the events secret', async () => {
  const { handlers } = setup({ orders: { o1: cardOrder() }, secrets: {} });
  const res = fakeRes();
  await handlers.wompiWebhook(fakeReq(webhookEvent(tx())), res);
  assert.equal(res.statusCode, 500);
});
