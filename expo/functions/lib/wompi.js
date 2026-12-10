'use strict';

const crypto = require('crypto');
const catalog = require('../catalog.json');

const CURRENCY = catalog.currency;
const DELIVERY_FEE = catalog.deliveryFee;
const REFERENCE_PATTERN = /^DE[0-9A-Za-z_-]{6,60}$/;
const MAX_QUANTITY = 100;

class PaymentError extends Error {
  constructor(code, httpStatus, message) {
    super(message || code);
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Wompi integrity signature:
 * SHA-256 of reference + amountInCents + currency + [expirationTime] + integritySecret.
 */
function integritySignature({ reference, amountInCents, currency, expirationTime }, integritySecret) {
  if (!integritySecret) throw new PaymentError('server_misconfigured', 500);
  return sha256Hex(`${reference}${amountInCents}${currency}${expirationTime || ''}${integritySecret}`);
}

/** Recomputes the order total in cents from the server catalog. Client prices are ignored. */
function priceOrderInCents(order) {
  const items = order && order.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new PaymentError('invalid_items', 400, 'Order has no items');
  }
  let subtotal = 0;
  for (const item of items) {
    const unitPrice = catalog.items[item && item.id];
    if (typeof unitPrice !== 'number') {
      throw new PaymentError('unknown_item', 400, `Unknown item ${item && item.id}`);
    }
    const quantity = item.quantity;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      throw new PaymentError('invalid_quantity', 400, `Invalid quantity for ${item.id}`);
    }
    subtotal += unitPrice * quantity;
  }
  let fee;
  if (order.deliveryType === 'delivery') fee = DELIVERY_FEE;
  else if (order.deliveryType === 'pickup') fee = 0;
  else throw new PaymentError('invalid_delivery_type', 400);
  return (subtotal + fee) * 100;
}

/** Checks a stored order against the signing request and returns the amount to sign. */
function checkOrderForSigning(order, request) {
  if (!order) throw new PaymentError('order_not_found', 404);
  if (order.paymentMethod !== 'tarjeta') throw new PaymentError('invalid_payment_method', 400);
  if (order.status !== 'pending_payment' || order.transactionId) {
    throw new PaymentError('order_not_payable', 409);
  }
  if (!REFERENCE_PATTERN.test(String(request.reference || '')) || order.reference !== request.reference) {
    throw new PaymentError('reference_mismatch', 400);
  }
  if (request.currency !== CURRENCY || order.currency !== CURRENCY) {
    throw new PaymentError('currency_mismatch', 400);
  }
  const amountInCents = priceOrderInCents(order);
  if (order.amountInCents !== amountInCents || request.amountInCents !== amountInCents) {
    throw new PaymentError('amount_mismatch', 400);
  }
  return amountInCents;
}

/** Checks that a Wompi transaction belongs to this order and charges the expected amount. */
function checkTransactionMatchesOrder(transaction, order) {
  if (!transaction || transaction.reference !== order.reference) {
    throw new PaymentError('transaction_reference_mismatch', 400);
  }
  if (transaction.currency !== CURRENCY || transaction.amount_in_cents !== order.amountInCents) {
    throw new PaymentError('transaction_amount_mismatch', 400);
  }
}

const KNOWN_STATUSES = ['APPROVED', 'PENDING', 'DECLINED', 'VOIDED', 'ERROR'];

function orderStatusFor(transactionStatus) {
  if (transactionStatus === 'APPROVED') return 'paid';
  if (transactionStatus === 'PENDING') return 'pending_payment';
  if (KNOWN_STATUSES.includes(transactionStatus)) return 'payment_failed';
  throw new PaymentError('unknown_transaction_status', 502);
}

function valueAtPath(object, path) {
  return String(path)
    .split('.')
    .reduce((current, key) => (current == null ? undefined : current[key]), object);
}

function safeEqualHex(a, b) {
  const left = Buffer.from(String(a || '').toLowerCase(), 'utf8');
  const right = Buffer.from(String(b || '').toLowerCase(), 'utf8');
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

/**
 * Wompi event checksum: values of signature.properties (paths inside `data`), in order,
 * then `timestamp`, then the events secret; SHA-256, compared with signature.checksum
 * (or the X-Event-Checksum header).
 */
function verifyEventChecksum(event, eventsSecret, headerChecksum) {
  if (!eventsSecret) throw new PaymentError('server_misconfigured', 500);
  const signature = event && event.signature;
  const properties = signature && signature.properties;
  const received = (signature && signature.checksum) || headerChecksum;
  if (!Array.isArray(properties) || properties.length === 0 || !received || event.timestamp == null) {
    return false;
  }
  const values = properties.map((path) => {
    const value = valueAtPath(event.data, path);
    return value == null ? '' : String(value);
  });
  const expected = sha256Hex(`${values.join('')}${event.timestamp}${eventsSecret}`);
  return safeEqualHex(expected, received);
}

module.exports = {
  CURRENCY,
  DELIVERY_FEE,
  PaymentError,
  sha256Hex,
  integritySignature,
  priceOrderInCents,
  checkOrderForSigning,
  checkTransactionMatchesOrder,
  orderStatusFor,
  verifyEventChecksum,
};
