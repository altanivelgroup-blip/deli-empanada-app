'use strict';

// No-charge smoke test: signs a sample order through the real handler code and writes two
// Wompi checkout URLs (valid signature, forged signature) to the file given as argv[2].
// Opening a checkout URL creates no transaction. Never prints the secret.
//   WOMPI_INTEGRITY_SECRET=... WOMPI_PUBLIC_KEY=... node scripts/checkout-url-smoke.js out.json

const fs = require('fs');
const { createHandlers } = require('../lib/handlers');

async function main() {
  const out = process.argv[2];
  const secret = process.env.WOMPI_INTEGRITY_SECRET;
  const publicKey = process.env.WOMPI_PUBLIC_KEY;
  const redirectUrl = process.env.WOMPI_REDIRECT_URL || 'https://deliempanada.com/confirmation';
  if (!out || !secret || !publicKey) throw new Error('usage: WOMPI_INTEGRITY_SECRET, WOMPI_PUBLIC_KEY, output path');

  const reference = `DESMOKE${Date.now()}`;
  const order = {
    paymentMethod: 'tarjeta',
    status: 'pending_payment',
    deliveryType: 'delivery',
    items: [{ id: 'emp-1', quantity: 2 }, { id: 'beb-3', quantity: 1 }],
    reference,
    amountInCents: 1500000,
    currency: 'COP',
  };
  const db = {
    collection: () => ({
      doc: () => ({ get: async () => ({ exists: true, data: () => order }), update: async () => {} }),
    }),
  };
  const { createWompiSignature } = createHandlers({
    db,
    fetchImpl: fetch,
    getSecret: () => secret,
    serverTimestamp: () => null,
    apiBase: 'https://production.wompi.co/v1',
    log: { warn() {}, error() {} },
  });

  let result;
  const res = {
    set() { return res; },
    status(code) { res.code = code; return res; },
    json(body) { result = body; return res; },
  };
  await createWompiSignature(
    { method: 'POST', body: { orderId: 'smoke', reference, amountInCents: 1500000, currency: 'COP' } },
    res,
  );
  if (res.code !== 200) throw new Error(`signing failed: ${JSON.stringify(result)}`);

  const url = (signature) =>
    'https://checkout.wompi.co/p/?' +
    [
      `public-key=${encodeURIComponent(publicKey)}`,
      `amount-in-cents=${result.amountInCents}`,
      `currency=${result.currency}`,
      `reference=${encodeURIComponent(reference)}`,
      `redirect-url=${encodeURIComponent(redirectUrl)}`,
      `signature:integrity=${signature}`,
    ].join('&');

  fs.writeFileSync(out, JSON.stringify({ reference, valid: url(result.signature), forged: url('0'.repeat(64)) }));
  console.log(`signed ${reference} for ${result.amountInCents} ${result.currency}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
