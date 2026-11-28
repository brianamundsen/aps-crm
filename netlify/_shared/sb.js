// Shared helpers for APS Netlify functions (server-side only — uses the service key).
const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_SERVICE_KEY;

const HEADERS = {
  apikey: SB_KEY,
  Authorization: "Bearer " + SB_KEY,
  "Content-Type": "application/json",
  Prefer: "return=representation"
};

const enc = encodeURIComponent;

async function sb(path, opts = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { ...opts, headers: { ...HEADERS, ...(opts.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${t}`);
  return t ? JSON.parse(t) : null;
}

async function rpc(fn, args) {
  return sb(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args || {}) });
}

// Verifies the caller's Supabase access token and returns the user, or null.
async function getUser(event) {
  const h = event.headers || {};
  const tok = (h.authorization || h.Authorization || "").replace(/^Bearer\s+/i, "");
  if (!tok) return null;
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_KEY, Authorization: "Bearer " + tok } });
  if (!r.ok) return null;
  return r.json();
}

// Returns "admin" | "owner" | "coach" | null for this user at this location.
async function staffRole(userId, locationId) {
  const rows = await sb(`aps_staff?user_id=eq.${enc(userId)}&select=role,location_id`);
  if (rows.some((r) => r.role === "admin")) return "admin";
  const m = rows.find((r) => Number(r.location_id) === Number(locationId));
  return m ? m.role : null;
}

function json(statusCode, body) {
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (s) => typeof s === "string" && UUID_RE.test(s);
const toInt = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };

module.exports = { SB_URL, SB_KEY, sb, rpc, getUser, staffRole, json, enc, isUuid, toInt };
