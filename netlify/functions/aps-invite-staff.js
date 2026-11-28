// aps-invite-staff.js — an owner adds a coach/owner to their location.
// POST { locationId, email, role }   (Authorization: Bearer <staff access token>)
// New emails get a Supabase invite email to set their password; existing users are just linked.

const { SB_URL, SB_KEY, sb, rpc, getUser, staffRole, json, toInt } = require("../_shared/sb");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const user = await getUser(event);
  if (!user) return json(401, { error: "Please sign in again." });

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Invalid JSON" }); }
  const locationId = toInt(body.locationId);
  const email = String(body.email || "").trim().toLowerCase();
  const role = body.role === "owner" ? "owner" : "coach";
  if (!locationId || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: "Enter a valid email." });

  try {
    const myRole = await staffRole(user.id, locationId);
    if (myRole !== "owner" && myRole !== "admin") return json(403, { error: "Only owners can add staff." });

    let userId = await rpc("aps_user_id_by_email", { p_email: email });
    let invited = false;
    if (!userId) {
      const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || "https://aps-crm.netlify.app";
      const r = await fetch(`${SB_URL}/auth/v1/invite?redirect_to=${encodeURIComponent(origin + "/")}`, {
        method: "POST",
        headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ email })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return json(400, { error: d.msg || d.error_description || "Could not send the invite." });
      userId = d.id;
      invited = true;
    }

    await sb("aps_staff?on_conflict=user_id,location_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify({ user_id: userId, location_id: locationId, role, email })
    });
    return json(200, { ok: true, invited });
  } catch (err) {
    console.error("aps-invite-staff error:", err.message);
    return json(500, { error: "Could not add that staff member." });
  }
};
