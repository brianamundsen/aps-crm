// aps-automations-admin.js — the Automations screen.
// GET  ?locationId=  → { recipes: [...defaults + saved settings], email, sms }
// POST { locationId, action:"save", key, enabled, channel, delay_days, subject, body, create_task }
// POST { locationId, action:"run" }   → run this location's automations now (ignores the hourly wait)
const { sb, getUser, staffRole, json, toInt } = require("../_shared/sb");
const { RECIPES, runLocation, configFor } = require("../_shared/automations");
const { emailReady, smsReady } = require("../_shared/messaging");

exports.handler = async (event) => {
  const user = await getUser(event);
  if (!user) return json(401, { error: "Please sign in again." });
  try {
    if (event.httpMethod === "GET") {
      const locationId = toInt((event.queryStringParameters || {}).locationId);
      if (!locationId || !(await staffRole(user.id, locationId))) return json(403, { error: "Not allowed." });
      const cfg = await configFor(locationId);
      const recipes = Object.entries(RECIPES).sort((a, b) => a[1].order - b[1].order).map(([key, d]) => ({
        key, label: d.label, desc: d.desc, staffOnly: !!d.staffOnly, hasDelay: d.delay_days != null, hasTaskDefault: !!d.task,
        defaultSubject: d.subject || "", defaultBody: d.body || "", ...cfg[key], create_task: cfg[key].task != null
      }));
      return json(200, { recipes, email: emailReady(), sms: smsReady() });
    }
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
    const b = JSON.parse(event.body || "{}");
    const locationId = toInt(b.locationId);
    const role = locationId ? await staffRole(user.id, locationId) : null;
    if (role !== "owner" && role !== "admin") return json(403, { error: "Only owners can change automations." });

    if (b.action === "save") {
      if (!RECIPES[b.key]) return json(400, { error: "Unknown automation" });
      const def = RECIPES[b.key];
      const row = {
        location_id: locationId, key: b.key, enabled: !!b.enabled,
        channel: def.staffOnly ? "email" : (["email", "sms", "both", "none"].includes(b.channel) ? b.channel : def.channel),
        delay_days: def.delay_days != null ? Math.max(1, Math.min(60, toInt(b.delay_days) || def.delay_days)) : null,
        subject: String(b.subject || "").slice(0, 200) || null,
        body: String(b.body || "").slice(0, 5000) || null,
        create_task: b.create_task !== false, updated_at: new Date().toISOString()
      };
      await sb("aps_automations?on_conflict=location_id,key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify(row) });
      return json(200, { ok: true });
    }
    if (b.action === "run") {
      const loc = (await sb(`aps_locations?id=eq.${locationId}&select=id,name,code,timezone`))[0];
      const stats = await runLocation(loc, { ignoreQuietHours: true });
      return json(200, stats);
    }
    return json(400, { error: "Unknown action" });
  } catch (err) {
    console.error("aps-automations-admin error:", err.message);
    return json(500, { error: "Something went wrong." });
  }
};
