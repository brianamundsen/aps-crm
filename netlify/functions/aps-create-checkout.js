// aps-create-checkout.js
// Creates a Stripe Checkout Session for one of a facility's programs (aps_products).
//
// Two callers:
//  1. Staff, from a Pipeline contact:   POST { productId, contactId }
//  2. A parent, from the public signup page (signup.html):
//     POST { locationCode, programId, leadId?, athleteData: { name, dob, gender, parentName, email, phone } }
//     The parent (aps_contacts) and athlete (aps_athletes) are saved before
//     payment, so a coach can follow up even if the parent never pays.
//
// Payment goes to the facility's connected Stripe account once it's onboarded,
// otherwise to the platform's own account (test setups).

const Stripe = require("stripe");

const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_SERVICE_KEY;
const SB_HEADERS = { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", Prefer: "return=representation" };
const json = (statusCode, obj) => ({ statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });

async function sb(path, opts = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: SB_HEADERS, ...opts });
  const t = await r.text();
  if (!r.ok) throw new Error(`Database error (${r.status}): ${t}`);
  return t ? JSON.parse(t) : null;
}
const enc = encodeURIComponent;

function splitName(full) {
  const parts = String(full || "").trim().split(/\s+/).filter(Boolean);
  return { first: parts.shift() || "", last: parts.join(" ") };
}
function ageFromDob(dob) {
  const d = new Date(dob); if (isNaN(d)) return "";
  const t = new Date(); let a = t.getFullYear() - d.getFullYear();
  const m = t.getMonth() - d.getMonth(); if (m < 0 || (m === 0 && t.getDate() < d.getDate())) a--;
  return a > 0 && a < 100 ? String(a) : "";
}
function blankResults() {
  return { "10 yd split": "", "20 yd split": "", "40 yd dash": "", "Vertical Jump": "", "Broad Jump": "", "5-10-5 Agility": "", "Chin up Hold": "" };
}

// Find or create the parent contact, then the athlete, for a public signup.
async function saveFamily(location, body) {
  const a = body.athleteData || {};
  const athleteName = String(a.name || "").trim().slice(0, 80);
  const dob = /^\d{4}-\d{2}-\d{2}$/.test(a.dob || "") ? a.dob : "";
  if (!athleteName || !dob) throw Object.assign(new Error("Athlete name and date of birth are required."), { status: 400 });
  const email = String(a.email || "").trim().slice(0, 120);
  const phone = String(a.phone || "").trim().slice(0, 30);
  const parent = splitName(String(a.parentName || "").trim().slice(0, 80) || athleteName);

  // 1. the lead the page already captured, if it's really at this facility
  let contact = null;
  const leadId = parseInt(body.leadId, 10);
  if (leadId) {
    const rows = await sb(`aps_contacts?id=eq.${leadId}&location_id=eq.${location.id}&select=*`);
    contact = rows[0] || null;
  }
  // 2. an existing family with the same email or phone
  if (!contact && (email || phone)) {
    const ors = [];
    if (email) ors.push(`email.eq.${enc(email)}`);
    if (phone) ors.push(`phone.eq.${enc(phone)}`);
    const rows = await sb(`aps_contacts?location_id=eq.${location.id}&or=(${ors.join(",")})&select=*&order=id.asc`);
    contact = rows[0] || null;
  }
  // 3. a new family
  if (!contact) {
    const rows = await sb("aps_contacts", { method: "POST", body: JSON.stringify({
      location_id: location.id, first_name: parent.first, last_name: parent.last, email: email || null, phone: phone || null,
      relationship: "Parent", stage: "lead", source: "Web signup" }) });
    contact = rows[0];
  } else {
    // fill in anything the early lead capture didn't have yet
    const patch = {};
    if (email && !contact.email) patch.email = email;
    if (phone && !contact.phone) patch.phone = phone;
    if (a.parentName && contact.source && /web/i.test(contact.source)) { patch.first_name = parent.first; patch.last_name = parent.last; }
    if (Object.keys(patch).length) contact = (await sb(`aps_contacts?id=eq.${contact.id}`, { method: "PATCH", body: JSON.stringify(patch) }))[0];
  }

  // Athlete: reuse the one already linked if it's the same child, otherwise add one.
  let athlete = null;
  if (contact.athlete_id) {
    const rows = await sb(`aps_athletes?id=eq.${contact.athlete_id}&select=id,info`);
    if (rows[0]) { try { if (String(JSON.parse(rows[0].info).name || "").trim().toLowerCase() === athleteName.toLowerCase()) athlete = rows[0]; } catch (e) {} }
  }
  if (!athlete) {
    const today = new Date().toISOString().slice(0, 10);
    const info = { name: athleteName, dob, age: ageFromDob(dob), gender: /^(f|girl)/i.test(a.gender || "") ? "Girls" : "Boys",
      height: "", weight: "", date: "", program: "", notes: "", goals: "", results: blankResults(), evaluations: [],
      status: "Lead", status_history: [{ status: "Lead", date: today }], source: "Web signup",
      parentName: [parent.first, parent.last].filter(Boolean).join(" "), parentEmail: email, parentPhone: phone };
    athlete = (await sb("aps_athletes", { method: "POST", body: JSON.stringify({ location_id: location.id, info: JSON.stringify(info) }) }))[0];
    if (!contact.athlete_id) contact = (await sb(`aps_contacts?id=eq.${contact.id}`, { method: "PATCH", body: JSON.stringify({ athlete_id: athlete.id }) }))[0];
    await sb("aps_activities", { method: "POST", body: JSON.stringify({ location_id: location.id, contact_id: contact.id, type: "note",
      body: `Signed up online: ${athleteName}`, created_by: "Web signup" }) }).catch(() => {});
  }
  return { contact, athlete };
}

exports.handler = async function (event) {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Invalid JSON" }); }

  const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
  const appUrl = (event.headers && (event.headers.origin || event.headers.Origin)) || "https://aps-crm.netlify.app";
  const isPublic = !!body.locationCode;

  try {
    let product, contact, athlete = null, location;
    if (isPublic) {
      const code = String(body.locationCode).toUpperCase().replace(/[^A-Z0-9]/g, "");
      location = (await sb(`aps_locations?code=eq.${code}&select=id,code,name,stripe_account_id,stripe_onboarded`))[0];
      if (!location) return json(404, { error: "Facility not found" });
      const pid = parseInt(body.programId, 10);
      product = (await sb(`aps_products?id=eq.${pid}&location_id=eq.${location.id}&select=*`))[0];
      if (!product) return json(404, { error: "That program isn't available." });
      ({ contact, athlete } = await saveFamily(location, body));
    } else {
      const productId = parseInt(body.productId, 10), contactId = parseInt(body.contactId, 10);
      if (!productId || !contactId) return json(400, { error: "productId and contactId required" });
      product = (await sb(`aps_products?id=eq.${productId}&select=*`))[0];
      if (!product) return json(404, { error: "Product not found" });
      contact = (await sb(`aps_contacts?id=eq.${contactId}&select=*`))[0];
      if (!contact) return json(404, { error: "Contact not found" });
      if (String(contact.location_id) !== String(product.location_id)) return json(400, { error: "Contact and product are at different facilities" });
      location = (await sb(`aps_locations?id=eq.${product.location_id}&select=id,code,name,stripe_account_id,stripe_onboarded`))[0] || {};
    }

    const isRecurring = !!product.billing_interval && product.billing_interval !== "once";
    const contactName = [contact.first_name, contact.last_name].filter(Boolean).join(" ") || "Contact";
    const priceData = { currency: "usd", unit_amount: product.price_cents, product_data: { name: product.name, description: product.description || undefined } };
    if (isRecurring) priceData.recurring = { interval: product.billing_interval };

    const kind = isRecurring ? "membership" : "evaluation";
    const successUrl = isPublic
      ? `${appUrl}/signup-success.html?b=${contact.share_token}&kind=${kind}&program=${enc(product.name)}&location=${location.code}`
      : `${appUrl}/?location=${location.code || ""}&stripe=success`;
    const cancelUrl = isPublic
      ? `${appUrl}/signup.html?location=${location.code}&program=${product.id}&cancelled=1`
      : `${appUrl}/?location=${location.code || ""}&stripe=cancel`;

    const metadata = {
      contactId: String(contact.id), productId: String(product.id), locationId: String(product.location_id),
      athleteId: athlete ? String(athlete.id) : (contact.athlete_id ? String(contact.athlete_id) : ""),
      productName: product.name, priceCents: String(product.price_cents), billingInterval: isRecurring ? product.billing_interval : "",
      contactName, source: isPublic ? "web-signup" : "staff"
    };
    const sessionParams = {
      mode: isRecurring ? "subscription" : "payment",
      line_items: [{ price_data: priceData, quantity: 1 }],
      customer_email: contact.email || undefined,
      client_reference_id: String(contact.id),
      success_url: successUrl, cancel_url: cancelUrl, metadata
    };
    if (isRecurring) sessionParams.subscription_data = { metadata };
    else sessionParams.payment_intent_data = { metadata };

    const useConnected = location.stripe_onboarded && location.stripe_account_id;
    const session = useConnected
      ? await stripe.checkout.sessions.create(sessionParams, { stripeAccount: location.stripe_account_id })
      : await stripe.checkout.sessions.create(sessionParams);
    return json(200, { url: session.url, routedToConnectedAccount: !!useConnected });
  } catch (err) {
    console.error("Checkout create error:", err);
    return json(err.status || 500, { error: err.status ? err.message : "Couldn't start checkout. Please try again." });
  }
};
