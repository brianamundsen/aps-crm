// aps-send-message.js — staff send email/text to one contact or a group.
// GET                → { email: bool, sms: bool }  which channels are set up
// POST { locationId, channel: "email"|"sms", subject, body, contactIds?: [..], stage?: "lead"|"trial"|... }
//   (Authorization: Bearer <staff access token>)

const { getUser, staffRole, json, toInt } = require("../_shared/sb");
const { emailReady, smsReady, deliver, getLocation, loadContacts } = require("../_shared/messaging");

const STAGES = ["lead", "trial", "active", "inactive", "lost"];
const MAX_RECIPIENTS = 500;

exports.handler = async (event) => {
  if (event.httpMethod === "GET") return json(200, { email: emailReady(), sms: smsReady() });
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

  const user = await getUser(event);
  if (!user) return json(401, { error: "Please sign in again." });
  let b;
  try { b = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Invalid JSON" }); }

  const locationId = toInt(b.locationId);
  const channel = b.channel === "sms" ? "sms" : "email";
  const body = String(b.body || "").trim();
  if (!locationId || !body) return json(400, { error: "Write a message first." });
  if (body.length > (channel === "sms" ? 1200 : 20000)) return json(400, { error: "Message is too long." });

  try {
    const role = await staffRole(user.id, locationId);
    if (!role) return json(403, { error: "You're not on staff at this location." });
    if (channel === "email" && !emailReady()) return json(503, { error: "Email sending isn't set up yet.", notConfigured: true });
    if (channel === "sms" && !smsReady()) return json(503, { error: "Text sending isn't set up yet.", notConfigured: true });

    let filter = `location_id=eq.${locationId}`;
    if (Array.isArray(b.contactIds) && b.contactIds.length) {
      const ids = b.contactIds.map(toInt).filter(Boolean).slice(0, MAX_RECIPIENTS);
      if (!ids.length) return json(400, { error: "No recipients." });
      filter += `&id=in.(${ids.join(",")})`;
    } else if (STAGES.includes(b.stage)) {
      filter += `&stage=eq.${b.stage}`;
    } else {
      return json(400, { error: "Pick who to send to." });
    }

    const [location, contacts] = await Promise.all([getLocation(locationId), loadContacts(filter + `&limit=${MAX_RECIPIENTS}`)]);
    if (!contacts.length) return json(400, { error: "No one in that group." });

    const out = { sent: 0, skipped: 0, failed: 0, reasons: {} };
    for (const c of contacts) {
      const r = await deliver({ contact: c, location, channel, subject: b.subject, body, createdBy: user.email });
      out[r.status]++;
      if (r.error) out.reasons[r.error] = (out.reasons[r.error] || 0) + 1;
    }
    return json(200, out);
  } catch (err) {
    console.error("aps-send-message error:", err.message);
    return json(500, { error: "Couldn't send. Please try again." });
  }
};
