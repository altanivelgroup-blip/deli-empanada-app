'use strict';

const { PaymentError, checkTransactionMatchesOrder, orderStatusFor } = require('./wompi');

const FINAL_TRANSACTION_STATUSES = new Set(['APPROVED', 'DECLINED', 'VOIDED', 'ERROR']);

/**
 * The single place that writes a Wompi transaction result onto an order.
 * Both confirmWompiPayment and wompiWebhook call it, and it runs inside one
 * Firestore transaction: the order is re-read there, so an update that arrives
 * late (a delayed PENDING webhook, a slow confirm) is decided against the order
 * as it is at commit time, never against a copy read earlier.
 *
 * Rules, checked on that fresh read:
 * - The transaction must belong to this order (reference, amount, currency).
 * - A `paid` order never changes status again.
 * - A PENDING result never replaces a final result already saved for the same transaction.
 *
 * options.onMismatch: 'throw' (confirm: answer the caller with the error) or
 *   'flag' (webhook: mark paymentStatus MISMATCH on an unpaid order and stop).
 * options.requireSameTransaction: refuse an order already tied to another transaction id.
 *
 * Returns { outcome: 'applied' | 'already_paid' | 'stale' | 'mismatch', orderStatus, code? }.
 */
async function applyWompiTransaction(db, orderRef, transaction, options) {
  const { serverTimestamp, onMismatch = 'throw', requireSameTransaction = false } = options;

  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(orderRef);
    if (!snapshot.exists) throw new PaymentError('order_not_found', 404);
    const order = snapshot.data();

    if (order.paymentMethod !== 'tarjeta') throw new PaymentError('invalid_payment_method', 400);
    if (requireSameTransaction && order.transactionId && order.transactionId !== transaction.id) {
      throw new PaymentError('transaction_mismatch', 409);
    }

    try {
      checkTransactionMatchesOrder(transaction, order);
    } catch (error) {
      if (onMismatch !== 'flag' || !(error instanceof PaymentError)) throw error;
      if (order.status !== 'paid') {
        tx.update(orderRef, { paymentStatus: 'MISMATCH', updatedAt: serverTimestamp() });
      }
      return { outcome: 'mismatch', orderStatus: order.status, code: error.code };
    }

    if (order.status === 'paid') {
      return { outcome: 'already_paid', orderStatus: 'paid' };
    }

    const sameTransaction = order.transactionId === transaction.id;
    if (sameTransaction && transaction.status === 'PENDING' && FINAL_TRANSACTION_STATUSES.has(order.paymentStatus)) {
      return { outcome: 'stale', orderStatus: order.status };
    }

    const status = orderStatusFor(transaction.status);
    tx.update(orderRef, {
      transactionId: transaction.id,
      paymentStatus: transaction.status,
      status,
      updatedAt: serverTimestamp(),
    });
    return { outcome: 'applied', orderStatus: status };
  });
}

module.exports = { applyWompiTransaction };
