const functions = require('firebase-functions');
const admin = require('firebase-admin');
const crypto = require('crypto');

admin.initializeApp();
const db = admin.firestore();

exports.wompiWebhook = functions.https.onRequest(async (req, res) => {
  console.log('[Wompi Webhook] Received request');
  console.log('[Wompi Webhook] Method:', req.method);
  console.log('[Wompi Webhook] Headers:', JSON.stringify(req.headers, null, 2));
  console.log('[Wompi Webhook] Body:', JSON.stringify(req.body, null, 2));

  if (req.method !== 'POST') {
    console.log('[Wompi Webhook] Invalid method:', req.method);
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const event = req.body;
    const signature = req.headers['x-event-signature'] || req.headers['x-signature'];
    const timestamp = req.headers['x-event-timestamp'] || req.headers['timestamp'];

    console.log('[Wompi Webhook] Event type:', event.event);
    console.log('[Wompi Webhook] Signature:', signature);
    console.log('[Wompi Webhook] Timestamp:', timestamp);

    const eventsSecret = functions.config().wompi?.events_secret || process.env.WOMPI_EVENTS_SECRET;
    
    if (!eventsSecret) {
      console.error('[Wompi Webhook] Missing WOMPI_EVENTS_SECRET');
      return res.status(500).json({ error: 'Server configuration error' });
    }

    if (signature && timestamp) {
      const properties = event.data;
      const concatenatedString = Object.keys(properties)
        .sort()
        .map(key => `${properties[key]}`)
        .join('');
      
      const unverifiedSignature = `${concatenatedString}${timestamp}${eventsSecret}`;
      const expectedSignature = crypto
        .createHash('sha256')
        .update(unverifiedSignature)
        .digest('hex');

      console.log('[Wompi Webhook] Expected signature:', expectedSignature);
      console.log('[Wompi Webhook] Received signature:', signature);

      if (signature !== expectedSignature) {
        console.error('[Wompi Webhook] Invalid signature!');
        return res.status(401).json({ error: 'Invalid signature' });
      }

      console.log('[Wompi Webhook] ✅ Signature verified');
    }

    if (event.event === 'transaction.updated') {
      const transaction = event.data;
      const transactionId = transaction.id;
      const status = transaction.status;
      const reference = transaction.reference;

      console.log('[Wompi Webhook] Transaction update:');
      console.log('[Wompi Webhook]   - ID:', transactionId);
      console.log('[Wompi Webhook]   - Status:', status);
      console.log('[Wompi Webhook]   - Reference:', reference);

      const ordersRef = db.collection('pedidos');
      const ordersSnapshot = await ordersRef
        .where('transactionId', '==', transactionId)
        .get();

      if (ordersSnapshot.empty) {
        console.log('[Wompi Webhook] No order found for transaction:', transactionId);
        return res.status(200).json({ 
          message: 'No order found for transaction',
          transactionId 
        });
      }

      const batch = db.batch();
      
      ordersSnapshot.forEach((doc) => {
        const updateData = {
          paymentStatus: status,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };

        if (status === 'APPROVED') {
          updateData.status = 'paid';
        } else if (status === 'DECLINED' || status === 'VOIDED' || status === 'ERROR') {
          updateData.status = 'payment_failed';
        }

        console.log('[Wompi Webhook] Updating order:', doc.id, 'with data:', updateData);
        batch.update(doc.ref, updateData);
      });

      await batch.commit();
      console.log('[Wompi Webhook] ✅ Orders updated successfully');

      return res.status(200).json({ 
        message: 'Webhook processed successfully',
        transactionId,
        status,
        ordersUpdated: ordersSnapshot.size
      });
    }

    console.log('[Wompi Webhook] Unhandled event type:', event.event);
    return res.status(200).json({ message: 'Event received but not processed' });

  } catch (error) {
    console.error('[Wompi Webhook] Error:', error);
    return res.status(500).json({ 
      error: 'Internal server error',
      message: error.message 
    });
  }
});

exports.helloWorld = functions.https.onRequest((request, response) => {
  response.send("Hello from Firebase!");
});
