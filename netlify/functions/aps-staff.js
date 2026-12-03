// aps-staff.js — owners add staff to their facility.
// POST { action:"add", locationId, email, password?, role:"coach"|"owner" }
// Header: Authorization: Bearer <signed-in user's token>
// If the email has no account yet, one is created with the temporary password.
const { SB_URL, SB_HEADERS, json, getCaller, roleAt } = require("../lib/aps-auth");

exports.handler = async function (event) {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Invalid JSON" }); }

  const caller = await getCaller(event);
  if (!caller) return json(401, { error: "Please sign in again." });

  const locationId = parseInt(body.locationId, 10);
  const email = String(body.email || "").trim().toLowerCase();
  const role = body.role === "owner" ? "owner" : "coach";
  if (!locationId || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(400, { error: "A valid email is required." });

  const myRole = await roleAt(caller.id, locationId);
  if (myRole !== "owner" && myRole !== "admin") return json(403, { error: "Only the facility owner can add staff." });
  if (body.action !== "add") return json(400, { error: "Unknown action" });

  try {
    // existing account?
    const look = await fetch(`${SB_URL}/rest/v1/rpc/aps_user_id_by_email`, {
      method: "POST", headers: SB_HEADERS, body: JSON.stringify({ p_email: email })
    });
    let userId = look.ok ? await look.json() : null;
    let created = false;
    if (!userId) {
      const pw = String(body.password || "");
      if (pw.length < 8) return json(400, { error: "That email has no account yet — set a temporary password (8+ characters)." });
      const cr = await fetch(`${SB_URL}/auth/v1/admin/users`, {
        method: "POST", headers: SB_HEADERS, body: JSON.stringify({ email, password: pw, email_confirm: true })
      });
      const cu = await cr.json().catch(() => ({}));
      if (!cr.ok) return json(400, { error: cu.msg || cu.message || cu.error_description || "Could not create the account." });
      userId = cu.id; created = true;
    }
    const up = await fetch(`${SB_URL}/rest/v1/aps_staff?on_conflict=user_id,location_id`, {
      method: "POST",
      headers: { ...SB_HEADERS, Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify({ user_id: userId, location_id: locationId, role, email })
    });
    if (!up.ok) return json(500, { error: "Could not add staff: " + (await up.text()) });
    return json(200, { ok: true, created });
  } catch (err) {
    console.error("aps-staff error", err);
    return json(500, { error: "Something went wrong adding staff." });
  }
};
