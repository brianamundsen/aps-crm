// aps-sms-inbound.js — Twilio "A message comes in" webhook.
// Logs replies on the matching contact, creates a "Reply to text" task, and honors STOP / START.

const crypto = require("crypto");
const { sb } = require("../_shared/sb");
const { normPhone, APP_URL } = require("../_shared/messaging");

const STOP = /^\s*(stop|stopall|unsubscribe|cancel|end|quit)\s*$/i;
const START = /^\s*(start|unstop|yes)\s*$/i;

function validSignature(event, params) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  const sig = (event.headers && (event.headers["x-twilio-signature"] || event.headers["X-Twilio-Signature"])) || "";
  if (!token || !sig) return false;
  const url = `${APP_URL}/.netlify/functions/aps-sms-inbound`;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const expected = crypto.createHmac("sha1", token).update(Buffer.from(data, "utf-8")).digest("base64");
  return expected.length === sig.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}

const twiml = (msg) => ({ statusCode: 200, headers: { "Content-Type": "text/xml" },
  body: `<?xml version="1.0" encoding="UTF-8"?><Response>${msg ? `<Message>${msg}</Message>` : ""}</Response>` });

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "" };
  const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body || "";
  const params = Object.fromEntries(new URLSearchParams(raw));
  if (!validSignature(event, params)) return { statusCode: 403, body: "Invalid signature" };

  const from = normPhone(params.From);
  const text = String(params.Body || "").slice(0, 1600);
  if (!from) return twiml();

  try {
    // Match on the last 10 digits — phones are stored in many formats
    const last10 = from.replace(/\D/g, "").slice(-10);
    const all = await sb(`aps_contacts?phone=not.is.null&select=id,location_id,first_name,last_name,phone`);
    const matches = all.filter((c) => String(c.phone).replace(/\D/g, "").slice(-10) === last10);

    const optOut = STOP.test(text), optIn = START.test(text);
    for (const c of matches) {
      if (optOut || optIn) await sb(`aps_contacts?id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ sms_opt_out: optOut }) });
      await sb("aps_messages", { method: "POST", body: JSON.stringify({
        location_id: c.location_id, contact_id: c.id, channel: "sms", direction: "in", to_addr: from, body: text, status: "received", provider_id: params.MessageSid || null
      }) });
      await sb("aps_activities", { method: "POST", body: JSON.stringify({
        location_id: c.location_id, contact_id: c.id, type: "text",
        body: optOut ? "🚫 Opted out of texts (replied STOP)" : optIn ? "✅ Opted back in to texts" : `📥 Replied: ${text.slice(0, 200)}`, created_by: "Parent"
      }) });
      if (!optOut && !optIn) {
        await sb("aps_tasks", { method: "POST", body: JSON.stringify({
          location_id: c.location_id, contact_id: c.id, title: `Reply to text from ${c.first_name || "contact"}`,
          due_date: new Date().toISOString().slice(0, 10), done: false, assigned_to: null
        }) });
      }
    }
    // Twilio sends its own STOP confirmation; nothing else to say
    return twiml();
  } catch (err) {
    console.error("aps-sms-inbound error:", err.message);
    return twiml();
  }
};
