'use strict';

const { createHandlers } = require('../lib/handlers');

const SECRETS = {
  WOMPI_INTEGRITY_SECRET: 'test_integrity_FAKE_SECRET_FOR_TESTS',
  WOMPI_EVENTS_SECRET: 'test_events_FAKE_SECRET_FOR_TESTS',
};

/**
 * Minimal in-memory stand-in for the Firestore calls the handlers make.
 * runTransaction behaves like Firestore's optimistic transactions: reads record
 * each document's version, and the commit retries the whole function when a
 * document it read was written by someone else in the meantime.
 * hooks.afterTransactionRead(id, attempt) can pause a transaction between its
 * read and its commit, to force a race in tests.
 */
function fakeDb(initial = {}) {
  const docs = new Map(Object.entries(initial).map(([id, data]) => [id, { ...data }]));
  const versions = new Map([...docs.keys()].map((id) => [id, 0]));
  const hooks = { afterTransactionRead: null };
  const stats = { transactions: 0, attempts: 0, conflicts: 0, directUpdates: 0 };

  function write(id, patch) {
    if (!docs.has(id)) throw new Error('missing doc');
    docs.set(id, { ...docs.get(id), ...patch });
    versions.set(id, (versions.get(id) || 0) + 1);
  }

  const snapshotOf = (id) => ({ id, exists: docs.has(id), data: () => ({ ...docs.get(id) }) });

  const docRef = (id) => ({
    id,
    async get() {
      return snapshotOf(id);
    },
    async update(patch) {
      stats.directUpdates += 1;
      write(id, patch);
    },
  });

  async function runTransaction(fn) {
    stats.transactions += 1;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      stats.attempts += 1;
      const readVersions = new Map();
      const writes = [];
      const tx = {
        async get(ref) {
          readVersions.set(ref.id, versions.get(ref.id));
          const snapshot = snapshotOf(ref.id);
          if (hooks.afterTransactionRead) await hooks.afterTransactionRead(ref.id, attempt);
          return snapshot;
        },
        update(ref, patch) {
          writes.push([ref.id, patch]);
          return tx;
        },
      };
      const result = await fn(tx);
      const conflict = [...readVersions].some(([id, version]) => versions.get(id) !== version);
      if (conflict) {
        stats.conflicts += 1;
        continue;
      }
      for (const [id, patch] of writes) write(id, patch);
      return result;
    }
    throw new Error('transaction aborted after too many conflicts');
  }

  return {
    docs,
    hooks,
    stats,
    runTransaction,
    collection(name) {
      if (name !== 'pedidos') throw new Error(`unexpected collection ${name}`);
      return {
        doc: docRef,
        where(field, op, value) {
          return {
            limit(n) {
              return {
                async get() {
                  const matches = [...docs.entries()]
                    .filter(([, data]) => data[field] === value)
                    .slice(0, n)
                    .map(([id, data]) => ({ id, ref: docRef(id), data: () => ({ ...data }) }));
                  return { empty: matches.length === 0, size: matches.length, docs: matches };
                },
              };
            },
          };
        },
      };
    },
  };
}

function fakeFetch(transactions) {
  const calls = [];
  async function fetchImpl(url) {
    calls.push(url);
    const id = decodeURIComponent(url.split('/transactions/')[1]);
    const transaction = transactions[id];
    if (!transaction) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ data: transaction }) };
  }
  fetchImpl.calls = calls;
  return fetchImpl;
}

function fakeRes() {
  const res = { statusCode: 200, body: undefined, headers: {} };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  res.send = (body) => { res.body = body; return res; };
  return res;
}

function fakeReq(body, { method = 'POST', headers = {} } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, body, get: (name) => lower[name.toLowerCase()] };
}

function setup({ orders = {}, transactions = {}, secrets = SECRETS } = {}) {
  const db = fakeDb(orders);
  const fetchImpl = fakeFetch(transactions);
  const silent = { warn() {}, error() {}, log() {} };
  const handlers = createHandlers({
    db,
    fetchImpl,
    getSecret: (name) => secrets[name],
    serverTimestamp: () => 'SERVER_TIME',
    apiBase: 'https://sandbox.wompi.co/v1',
    log: silent,
  });
  return { db, fetchImpl, handlers };
}

/** A card order as the app writes it: 2 x emp-1 + 1 x beb-3, delivery. 2*2500 + 4000 + 6000 = 15000 COP. */
function cardOrder(overrides = {}) {
  return {
    userId: 'guest',
    customerName: 'Cliente Prueba',
    deliveryType: 'delivery',
    items: [
      { id: 'emp-1', name: 'Empanada', quantity: 2, price: 2500 },
      { id: 'beb-3', name: 'Bebida', quantity: 1, price: 4000 },
    ],
    totalAmount: 15000,
    paymentMethod: 'tarjeta',
    status: 'pending_payment',
    reference: 'DE1765330000000123456',
    amountInCents: 1500000,
    currency: 'COP',
    ...overrides,
  };
}

module.exports = { SECRETS, setup, fakeReq, fakeRes, cardOrder };
