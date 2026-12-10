'use strict';

// 1st-gen API so the existing `wompiWebhook` function keeps its name and URL on redeploy.
const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');
const { createHandlers } = require('./lib/handlers');

admin.initializeApp();

// Secrets live in Google Secret Manager:
//   firebase functions:secrets:set WOMPI_INTEGRITY_SECRET
//   firebase functions:secrets:set WOMPI_EVENTS_SECRET
// They are never sent to the app.
let handlers;
function getHandlers() {
  if (!handlers) {
    handlers = createHandlers({
      db: admin.firestore(),
      fetchImpl: fetch,
      getSecret: (name) => process.env[name],
      serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
      apiBase: process.env.WOMPI_API_BASE || 'https://production.wompi.co/v1',
    });
  }
  return handlers;
}

exports.createWompiSignature = functions
  .runWith({ secrets: ['WOMPI_INTEGRITY_SECRET'] })
  .https.onRequest((req, res) => getHandlers().createWompiSignature(req, res));

exports.confirmWompiPayment = functions.https.onRequest((req, res) =>
  getHandlers().confirmWompiPayment(req, res),
);

exports.wompiWebhook = functions
  .runWith({ secrets: ['WOMPI_EVENTS_SECRET'] })
  .https.onRequest((req, res) => getHandlers().wompiWebhook(req, res));
