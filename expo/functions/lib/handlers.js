'use strict';

const {
  CURRENCY,
  PaymentError,
  integritySignature,
  checkOrderForSigning,
  checkTransactionMatchesOrder,
  orderStatusFor,
  verifyEventChecksum,
} = require('./wompi');

const ORDERS = 'pedidos';
const TRANSACTION_ID_PATTERN = /^[0-9A-Za-z_-]{3,80}$/;

/**
 * HTTP handlers with their dependencies injected, so they can be tested without Firebase.
 * deps: { db, fetchImpl, getSecret(name), serverTimestamp(), apiBase, log? }
 */
function createHandlers(deps) {
  const { db, fetchImpl, getSecret, serverTimestamp, apiBase } = deps;
  const log = deps.log || console;

  function applyCors(req, res) {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return true;
    }
    return false;
  }

  function sendError(res, error, context) {
    if (error instanceof PaymentError) {
      log.warn(`[${context}] rejected: ${error.code}`);
      return res.status(error.httpStatus).json({ error: error.code });
    }
    log.error(`[${context}] failed:`, error && error.message);
    return res.status(500).json({ error: 'internal_error' });
  }

  async function loadOrder(orderId) {
    if (typeof orderId !== 'string' || !orderId || orderId.length > 128 || orderId.includes('/')) {
      throw new PaymentError('invalid_order_id', 400);
    }
    const ref = db.collection(ORDERS).doc(orderId);
    const snapshot = await ref.get();
    if (!snapshot.exists) throw new PaymentError('order_not_found', 404);
    return { ref, order: snapshot.data() };
  }

  async function fetchTransaction(transactionId) {
    const response = await fetchImpl(`${apiBase}/transactions/${encodeURIComponent(transactionId)}`, {
      headers: { Accept: 'application/json' },
    });
    if (response.status === 404) throw new PaymentError('transaction_not_found', 404);
    if (!response.ok) throw new PaymentError('wompi_unavailable', 502);
    const body = await response.json();
    if (!body || !body.data) throw new PaymentError('wompi_unavailable', 502);
    return body.data;
  }

  async function createWompiSignature(req, res) {
    if (applyCors(req, res)) return;
    if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
    try {
      const body = req.body || {};
      const { ref, order } = await loadOrder(body.orderId);
      const amountInCents = checkOrderForSigning(order, body);
      const signature = integritySignature(
        { reference: order.reference, amountInCents, currency: CURRENCY },
        getSecret('WOMPI_INTEGRITY_SECRET'),
      );
      await ref.update({ signedAt: serverTimestamp() });
      return res.status(200).json({ reference: order.reference, amountInCents, currency: CURRENCY, signature });
    } catch (error) {
      return sendError(res, error, 'createWompiSignature');
    }
  }

  async function confirmWompiPayment(req, res) {
    if (applyCors(req, res)) return;
    if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
    try {
      const body = req.body || {};
      if (!TRANSACTION_ID_PATTERN.test(String(body.transactionId || ''))) {
        throw new PaymentError('invalid_transaction_id', 400);
      }
      const { ref, order } = await loadOrder(body.orderId);
      if (order.paymentMethod !== 'tarjeta') throw new PaymentError('invalid_payment_method', 400);
      if (order.transactionId && order.transactionId !== body.transactionId) {
        throw new PaymentError('transaction_mismatch', 409);
      }

      const transaction = await fetchTransaction(body.transactionId);
      checkTransactionMatchesOrder(transaction, order);
      const status = orderStatusFor(transaction.status);

      // A paid order never goes back to another status.
      if (order.status !== 'paid') {
        await ref.update({
          transactionId: transaction.id,
          paymentStatus: transaction.status,
          status,
          updatedAt: serverTimestamp(),
        });
      }
      return res.status(200).json({
        transactionStatus: transaction.status,
        orderStatus: order.status === 'paid' ? 'paid' : status,
      });
    } catch (error) {
      return sendError(res, error, 'confirmWompiPayment');
    }
  }

  async function wompiWebhook(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
    try {
      const event = req.body || {};
      const valid = verifyEventChecksum(event, getSecret('WOMPI_EVENTS_SECRET'), req.get && req.get('x-event-checksum'));
      if (!valid) {
        log.warn('[wompiWebhook] invalid checksum');
        return res.status(401).json({ error: 'invalid_checksum' });
      }
      if (event.event !== 'transaction.updated') {
        return res.status(200).json({ message: 'ignored' });
      }

      const transaction = event.data && event.data.transaction;
      if (!transaction || !transaction.id) return res.status(200).json({ message: 'no_transaction' });

      let snapshot = await db.collection(ORDERS).where('reference', '==', String(transaction.reference || '')).limit(1).get();
      if (snapshot.empty) {
        snapshot = await db.collection(ORDERS).where('transactionId', '==', transaction.id).limit(1).get();
      }
      if (snapshot.empty) {
        log.warn('[wompiWebhook] no order for reference');
        return res.status(200).json({ message: 'order_not_found' });
      }

      const doc = snapshot.docs[0];
      const order = doc.data();
      try {
        checkTransactionMatchesOrder(transaction, order);
      } catch (error) {
        log.error('[wompiWebhook] transaction does not match order', doc.id, error.code);
        await doc.ref.update({ paymentStatus: 'MISMATCH', updatedAt: serverTimestamp() });
        return res.status(200).json({ message: 'mismatch' });
      }

      const status = orderStatusFor(transaction.status);
      if (order.status !== 'paid') {
        await doc.ref.update({
          transactionId: transaction.id,
          paymentStatus: transaction.status,
          status,
          updatedAt: serverTimestamp(),
        });
      }
      return res.status(200).json({ message: 'processed', orderStatus: order.status === 'paid' ? 'paid' : status });
    } catch (error) {
      return sendError(res, error, 'wompiWebhook');
    }
  }

  return { createWompiSignature, confirmWompiPayment, wompiWebhook };
}

module.exports = { createHandlers };
