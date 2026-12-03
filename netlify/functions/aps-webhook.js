// aps-webhook.js
// Older webhook address. It used to create a second athlete record on every
// checkout; it now runs exactly the same code as aps-stripe-webhook.js, so it
// doesn't matter which of the two URLs is registered in Stripe.
module.exports = require("./aps-stripe-webhook");
