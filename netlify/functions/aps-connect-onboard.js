// aps-connect-onboard.js
// Creates (or resumes) a Stripe Connect Express account for a location and returns an onboarding URL.
// POST { locationId }   (Authorization: Bearer <owner access token>)

const Stripe = require("stripe");
const { sb, getUser, staffRole, json, toInt } = require("../_shared/sb");

exports.handler = async function (event) {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const user = await getUser(event);
  if (!user) return json(401, { error: "Please sign in again." });

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Invalid JSON" }); }
  const locationId = toInt(body.locationId);
  if (!locationId) return json(400, { error: "locationId required" });

  try {
    const role = await staffRole(user.id, locationId);
    if (role !== "owner" && role !== "admin") return json(403, { error: "Only owners can connect payments." });

    const loc = (await sb(`aps_locations?id=eq.${locationId}&select=id,name,code,stripe_account_id`))[0];
    if (!loc) return json(404, { error: "Location not found" });

    const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
    let accountId = loc.stripe_account_id;
    if (!accountId) {
      const account = await stripe.accounts.create({
        type: "express",
        country: "US",
        email: user.email || undefined,
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        business_profile: { name: loc.name, product_description: "Athletic performance training and evaluation" },
        metadata: { locationId: String(loc.id), locationCode: loc.code }
      });
      accountId = account.id;
      await sb(`aps_locations?id=eq.${loc.id}`, { method: "PATCH", body: JSON.stringify({ stripe_account_id: accountId, stripe_onboarded: false }) });
    }

    const appUrl = (event.headers && (event.headers.origin || event.headers.Origin)) || "https://aps-crm.netlify.app";
    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: `${appUrl}/?location=${loc.code}&stripe=refresh`,
      return_url: `${appUrl}/?location=${loc.code}&stripe=connected`,
      type: "account_onboarding"
    });
    return json(200, { url: link.url, accountId });
  } catch (err) {
    console.error("Stripe onboard error:", err.message);
    return json(500, { error: "Could not start Stripe onboarding." });
  }
};
