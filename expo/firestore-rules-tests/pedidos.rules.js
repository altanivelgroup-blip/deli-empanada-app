'use strict';

// Firestore security rules tests for firestore.rules, run against the Firestore emulator.
//
//   firebase emulators:exec --only firestore --project demo-deli-empanada \
//     "node --test firestore-rules-tests/pedidos.rules.js"
//
// Needs @firebase/rules-unit-testing and firebase installed (they are test-only and not app dependencies).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require('@firebase/rules-unit-testing');
// Load firebase from next to rules-unit-testing, not from the app's own node_modules,
// so both use one copy of the Firestore SDK.
const testLibDir = path.dirname(require.resolve('@firebase/rules-unit-testing'));
const fromTestLib = (name) => require(require.resolve(name, { paths: [testLibDir] }));
const firebaseCompat = fromTestLib('firebase/compat/app');
const firebase = firebaseCompat.default || firebaseCompat;
fromTestLib('firebase/compat/firestore');

// rules-unit-testing hands out compat Firestore instances; these adapters keep the
// tests reading like the app's modular calls (addDoc, updateDoc, where, orderBy...).
const { serverTimestamp } = firebase.firestore.FieldValue;
const { Timestamp } = firebase.firestore;
const collection = (db, name) => db.collection(name);
const doc = (db, name, id) => db.collection(name).doc(id);
const where = (field, op, value) => (q) => q.where(field, op, value);
const orderBy = (field, dir) => (q) => q.orderBy(field, dir);
const query = (ref, ...constraints) => constraints.reduce((q, c) => c(q), ref);
const getDoc = (ref) => ref.get();
const getDocs = (q) => q.get();
const setDoc = (ref, data) => ref.set(data);
const addDoc = (ref, data) => ref.add(data);
const updateDoc = (ref, data) => ref.update(data);
const deleteDoc = (ref) => ref.delete();

const PROJECT_ID = 'demo-deli-empanada';
const MANAGER = { staff: true, role: 'manager' };
const KITCHEN_VIEJO = { staff: true, role: 'kitchen', branch: 'viejo' };
const KITCHEN_NUEVO = { staff: true, role: 'kitchen', branch: 'nuevo' };

let env;

// Exactly what app/checkout.tsx writes.
function orderBase(overrides = {}) {
  return {
    userId: 'guest',
    customerName: 'Cliente Prueba',
    contact: '3001234567',
    address: 'Calle 1 # 2-3',
    deliveryType: 'delivery',
    branch: 'viejo',
    notes: '',
    items: [{ id: 'emp-1', name: 'Empanada', quantity: 2, price: 2500 }],
    totalAmount: 11000,
    createdAt: serverTimestamp(),
    ...overrides,
  };
}

const cashOrder = (overrides = {}) => orderBase({ paymentMethod: 'efectivo', status: 'pending', ...overrides });

const cardOrder = (overrides = {}) =>
  orderBase({
    paymentMethod: 'tarjeta',
    status: 'pending_payment',
    paymentStatus: 'CHECKOUT_STARTED',
    reference: 'DE1765330000000123456',
    amountInCents: 1100000,
    currency: 'COP',
    ...overrides,
  });

const guestDb = () => env.unauthenticatedContext().firestore();
const userDb = (uid, claims) => env.authenticatedContext(uid, claims).firestore();

async function seed(id, data) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'pedidos', id), { createdAt: Timestamp.now(), ...data });
  });
}

async function readAsAdmin(id) {
  let data;
  await env.withSecurityRulesDisabled(async (ctx) => {
    data = (await getDoc(doc(ctx.firestore(), 'pedidos', id))).data();
  });
  return data;
}

test.before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8') },
  });
});

test.after(async () => {
  if (env) await env.cleanup();
});

test.beforeEach(async () => {
  await env.clearFirestore();
  const viejoPaid = cardOrder({ status: 'paid', paymentStatus: 'APPROVED', transactionId: 'tx-1', branch: 'viejo' });
  const nuevoCash = cashOrder({ branch: 'nuevo' });
  await seed('viejo-paid', viejoPaid);
  await seed('nuevo-cash', nuevoCash);
  await seed('alice-card', cardOrder({ userId: 'alice' }));
  await seed('bob-card', cardOrder({ userId: 'bob' }));
});

// ---------- guest checkout ----------

test('guest can place a cash order', async () => {
  await assertSucceeds(addDoc(collection(guestDb(), 'pedidos'), cashOrder()));
});

test('guest can place a card order waiting for payment', async () => {
  await assertSucceeds(addDoc(collection(guestDb(), 'pedidos'), cardOrder()));
});

test('guest cannot create an order that is already paid or carries payment results', async () => {
  const pedidos = collection(guestDb(), 'pedidos');
  await assertFails(addDoc(pedidos, cardOrder({ status: 'paid' })));
  await assertFails(addDoc(pedidos, cardOrder({ paymentStatus: 'APPROVED' })));
  await assertFails(addDoc(pedidos, cardOrder({ transactionId: 'tx-forged' })));
  await assertFails(addDoc(pedidos, cashOrder({ status: 'paid' })));
  await assertFails(addDoc(pedidos, cashOrder({ status: 'delivered' })));
  await assertFails(addDoc(pedidos, cardOrder({ currency: 'USD' })));
  await assertFails(addDoc(pedidos, cardOrder({ amountInCents: 11000.5 })));
});

test('guest order must be well formed', async () => {
  const pedidos = collection(guestDb(), 'pedidos');
  await assertFails(addDoc(pedidos, cashOrder({ createdAt: Timestamp.fromDate(new Date('2020-01-01')) })));
  await assertFails(addDoc(pedidos, cashOrder({ userId: 'someone-else' })));
  await assertFails(addDoc(pedidos, cashOrder({ branch: 'otra' })));
  await assertFails(addDoc(pedidos, cashOrder({ items: [] })));
  await assertFails(addDoc(pedidos, cashOrder({ extraField: true })));
  await assertFails(addDoc(pedidos, cardOrder({ reference: 'not-a-reference' })));
});

test('guest cannot read, list, change or delete orders', async () => {
  const db = guestDb();
  await assertFails(getDoc(doc(db, 'pedidos', 'viejo-paid')));
  await assertFails(getDocs(collection(db, 'pedidos')));
  await assertFails(getDocs(query(collection(db, 'pedidos'), where('userId', '==', 'guest'))));
  await assertFails(updateDoc(doc(db, 'pedidos', 'alice-card'), { status: 'paid' }));
  await assertFails(deleteDoc(doc(db, 'pedidos', 'nuevo-cash')));
});

// ---------- signed-in customers ----------

test('customer can read their own order but not another customer\'s', async () => {
  const alice = userDb('alice');
  await assertSucceeds(getDoc(doc(alice, 'pedidos', 'alice-card')));
  await assertSucceeds(getDocs(query(collection(alice, 'pedidos'), where('userId', '==', 'alice'))));
  await assertFails(getDoc(doc(alice, 'pedidos', 'bob-card')));
  await assertFails(getDocs(query(collection(alice, 'pedidos'), where('userId', '==', 'bob'))));
  await assertFails(getDocs(collection(alice, 'pedidos')));
  await assertFails(getDoc(doc(alice, 'pedidos', 'viejo-paid')));
});

test('customer cannot mark their own card order paid or touch payment fields', async () => {
  const alice = userDb('alice');
  const ref = doc(alice, 'pedidos', 'alice-card');
  await assertFails(updateDoc(ref, { status: 'paid' }));
  await assertFails(updateDoc(ref, { status: 'paid', paymentStatus: 'APPROVED', transactionId: 'tx-forged' }));
  await assertFails(updateDoc(ref, { paymentStatus: 'APPROVED' }));
  await assertFails(updateDoc(ref, { amountInCents: 100, totalAmount: 1 }));
  await assertFails(deleteDoc(ref));
  assert.equal((await readAsAdmin('alice-card')).status, 'pending_payment');
});

test('customer can create an order under their own uid but not as paid', async () => {
  const alice = userDb('alice');
  await assertSucceeds(addDoc(collection(alice, 'pedidos'), cardOrder({ userId: 'alice' })));
  await assertFails(addDoc(collection(alice, 'pedidos'), cardOrder({ userId: 'alice', status: 'paid' })));
  await assertFails(addDoc(collection(alice, 'pedidos'), cardOrder({ userId: 'bob' })));
});

test('signed-in account without staff claims gets no staff access', async () => {
  const fake = userDb('mallory', { role: 'manager' });
  await assertFails(getDocs(collection(fake, 'pedidos')));
  const notStaffRole = userDb('driver', { staff: true, role: 'delivery', branch: 'viejo' });
  await assertFails(getDocs(query(collection(notStaffRole, 'pedidos'), where('branch', '==', 'viejo'))));
});

// ---------- staff ----------

test('manager reads every order with the orders screen query', async () => {
  const manager = userDb('maria', MANAGER);
  const snapshot = await assertSucceeds(getDocs(query(collection(manager, 'pedidos'), orderBy('createdAt', 'desc'))));
  assert.equal(snapshot.size, 4);
  await assertSucceeds(getDoc(doc(manager, 'pedidos', 'nuevo-cash')));
});

test('branch staff read only their branch, with the orders screen query', async () => {
  const viejo = userDb('emp1', KITCHEN_VIEJO);
  const own = await assertSucceeds(
    getDocs(query(collection(viejo, 'pedidos'), where('branch', '==', 'viejo'), orderBy('createdAt', 'desc'))),
  );
  assert.ok(own.size >= 1);
  await assertFails(getDocs(query(collection(viejo, 'pedidos'), where('branch', '==', 'nuevo'))));
  await assertFails(getDocs(query(collection(viejo, 'pedidos'), orderBy('createdAt', 'desc'))));
  await assertFails(getDoc(doc(viejo, 'pedidos', 'nuevo-cash')));

  const nuevo = userDb('emp2', KITCHEN_NUEVO);
  await assertSucceeds(getDoc(doc(nuevo, 'pedidos', 'nuevo-cash')));
  await assertFails(getDoc(doc(nuevo, 'pedidos', 'viejo-paid')));
});

test('staff move orders through the kitchen statuses', async () => {
  const viejo = userDb('emp1', KITCHEN_VIEJO);
  const ref = doc(viejo, 'pedidos', 'viejo-paid');
  await assertSucceeds(updateDoc(ref, { status: 'preparing', updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(ref, { status: 'out_for_delivery', updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(ref, { status: 'delivered', completedAt: serverTimestamp(), updatedAt: serverTimestamp() }));

  const manager = userDb('maria', MANAGER);
  await assertSucceeds(updateDoc(doc(manager, 'pedidos', 'nuevo-cash'), { status: 'payment_failed', updatedAt: serverTimestamp() }));
});

test('staff cannot mark orders paid or change payment fields', async () => {
  const viejo = userDb('emp1', KITCHEN_VIEJO);
  await seed('viejo-unpaid', cardOrder({ branch: 'viejo' }));
  const ref = doc(viejo, 'pedidos', 'viejo-unpaid');
  await assertFails(updateDoc(ref, { status: 'paid', updatedAt: serverTimestamp() }));
  // A paid order cannot be pushed back to waiting for payment.
  await assertFails(
    updateDoc(doc(viejo, 'pedidos', 'viejo-paid'), { status: 'pending_payment', updatedAt: serverTimestamp() }),
  );
  await assertFails(updateDoc(ref, { paymentStatus: 'APPROVED', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { transactionId: 'tx-forged', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { amountInCents: 100, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { totalAmount: 1, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { branch: 'nuevo', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { status: 'preparing', updatedAt: Timestamp.fromDate(new Date('2020-01-01')) }));

  const manager = userDb('maria', MANAGER);
  await assertFails(updateDoc(doc(manager, 'pedidos', 'viejo-unpaid'), { status: 'paid', updatedAt: serverTimestamp() }));
  assert.equal((await readAsAdmin('viejo-unpaid')).status, 'pending_payment');
});

test('branch staff cannot update the other branch; only the manager deletes', async () => {
  const viejo = userDb('emp1', KITCHEN_VIEJO);
  await assertFails(updateDoc(doc(viejo, 'pedidos', 'nuevo-cash'), { status: 'preparing', updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(viejo, 'pedidos', 'viejo-paid')));
  await assertSucceeds(deleteDoc(doc(userDb('maria', MANAGER), 'pedidos', 'viejo-paid')));
});

// ---------- other collections the app uses ----------

test('reporting and control collections are staff or manager only', async () => {
  const guest = guestDb();
  const kitchen = userDb('emp1', KITCHEN_VIEJO);
  const manager = userDb('maria', MANAGER);

  await assertFails(getDoc(doc(guest, 'system_control', 'x')));
  await assertFails(setDoc(doc(guest, 'system_control', 'x'), { status: 'completed' }));
  await assertFails(getDocs(collection(guest, 'ventas_historicas')));
  await assertFails(setDoc(doc(guest, 'estadisticas_agregadas', 'x'), { total: 1 }));
  await assertFails(getDocs(collection(guest, 'orders_archive')));
  await assertFails(getDocs(collection(guest, 'orders')));

  await assertSucceeds(setDoc(doc(kitchen, 'ventas_historicas', 'sale-1'), { orderId: 'viejo-paid' }));
  await assertSucceeds(setDoc(doc(kitchen, 'estadisticas_agregadas', 'day-1'), { total: 1 }));
  await assertFails(getDoc(doc(kitchen, 'system_control', 'x')));
  await assertFails(deleteDoc(doc(kitchen, 'ventas_historicas', 'sale-1')));

  await assertSucceeds(setDoc(doc(manager, 'system_control', 'x'), { status: 'completed' }));
  await assertSucceeds(getDocs(collection(manager, 'orders_archive')));
});
