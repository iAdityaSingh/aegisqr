'use strict';
// Online payment helpers (Razorpay Payment Links). Pure functions so they can be unit-tested without a network.
// Flow, like quick-commerce apps: guest taps "Pay online" -> we create a payment link for the exact amount
// stored in OUR database -> guest is redirected to the hosted page, which opens their UPI app -> Razorpay calls
// our signed webhook (workflow 3) -> the order is marked paid -> the tracker page shows "Paid".

function buildPaymentLinkRequest({ keyId, keySecret, orderId, ticket, amountPaise, callbackUrl, upiOnly, nowSec }) {
  if (!keyId || !keySecret) throw new Error('Razorpay keys missing');
  if (!Number.isInteger(amountPaise) || amountPaise < 100) throw new Error('bad amount'); // Razorpay minimum is Rs 1
  const now = nowSec === undefined ? Math.floor(Date.now() / 1000) : nowSec;
  const body = {
    amount: amountPaise,
    currency: 'INR',
    accept_partial: false,
    reference_id: orderId,                       // comes back in the webhook: this is how the order is found
    description: 'Order #' + ticket,
    expire_by: now + 30 * 60,                    // link valid for 30 minutes
    reminder_enable: false,
    callback_url: callbackUrl,
    callback_method: 'get',
  };
  if (upiOnly) body.upi_link = true;             // UPI-only link (needs to be enabled on the Razorpay account)
  return {
    url: 'https://api.razorpay.com/v1/payment_links',
    options: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64'),
      },
      body: JSON.stringify(body),
    },
  };
}

// Only ever redirect a guest to a payment page on a known payment domain (no open redirects).
function safePaymentUrl(u) {
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:') return null;
    const h = x.hostname.toLowerCase();
    if (h === 'rzp.io' || h.endsWith('.rzp.io') || h === 'razorpay.com' || h.endsWith('.razorpay.com')) return x.toString();
  } catch (e) { /* fall through */ }
  return null;
}
module.exports = { buildPaymentLinkRequest, safePaymentUrl };
