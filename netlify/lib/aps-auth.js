// Shared checks for APS server functions: who is calling, and what is their
// role at a facility. Uses the service key, so callers must be verified here.
const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_SERVICE_KEY;
const SB_HEADERS = { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json" };

function json(statusCode, obj) {
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) };
}

// Returns { id, email } for the signed-in caller, or null.
async function getCaller(event) {
  const h = event.headers || {};
  const auth = h.authorization || h.Authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return null;
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_KEY, Authorization: "Bearer " + token } });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.id ? { id: u.id, email: u.email } : null;
}

// "admin" | "owner" | "coach" | null
async function roleAt(userId, locationId) {
  const q = `aps_staff?user_id=eq.${encodeURIComponent(userId)}&select=role,location_id`;
  const r = await fetch(`${SB_URL}/rest/v1/${q}`, { headers: SB_HEADERS });
  if (!r.ok) return null;
  const rows = await r.json();
  if (rows.some(x => x.role === "admin")) return "admin";
  const hit = rows.find(x => String(x.location_id) === String(locationId));
  return hit ? hit.role : null;
}

module.exports = { SB_URL, SB_KEY, SB_HEADERS, json, getCaller, roleAt };
