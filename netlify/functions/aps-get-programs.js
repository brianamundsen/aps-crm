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
    const locRes = await fetch(`${SB_URL}/rest/v1/aps_locations?code=eq.${code}&select=id,name,code,stripe_onboarded,brand_name,brand_logo,brand_color`, { headers: SB_HEADERS });
    if (!locRes.ok) {
      // 401/403 here almost always means SUPABASE_SERVICE_KEY in Netlify is not the service_role key
      console.error("aps-get-programs: location lookup failed", locRes.status, await locRes.text());
      return { statusCode: 500, body: "Server is not configured correctly (database key)." };
    }
    const locations = await locRes.json();
    const location = locations[0];
    if (!location) return { statusCode: 404, body: "Location not found" };

    // only this facility's programs
    const prodRes = await fetch(`${SB_URL}/rest/v1/aps_products?location_id=eq.${location.id}&select=id,name,description,price_cents,billing_interval&order=price_cents.asc`, { headers: SB_HEADERS });
    const products = prodRes.ok ? await prodRes.json() : [];

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ location, products })
    };
  } catch (err) {
    return { statusCode: 500, body: err.message };
  }
};
