// aps-get-programs.js
// Returns location info and available programs
// GET ?location=MISHAWAKA

const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_SERVICE_KEY;
const SB_HEADERS = {
  "apikey": SB_KEY,
  "Authorization": "Bearer " + SB_KEY,
  "Content-Type": "application/json"
};

exports.handler = async function(event) {
  const code = (event.queryStringParameters?.location || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!code) return { statusCode: 400, body: "location required" };

  try {
    const locRes = await fetch(`${SB_URL}/rest/v1/aps_locations?code=eq.${code}&select=id,name,code,stripe_onboarded`, { headers: SB_HEADERS });
    const locations = await locRes.json();
    const location = locations[0];
    if (!location) return { statusCode: 404, body: "Location not found" };

    // Only this location's programs
    const prodRes = await fetch(`${SB_URL}/rest/v1/aps_products?location_id=eq.${location.id}&select=id,name,description,price_cents,billing_interval&order=price_cents.asc`, { headers: SB_HEADERS });
    const products = await prodRes.json();

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ location, products })
    };
  } catch (err) {
    return { statusCode: 500, body: err.message };
  }
};
