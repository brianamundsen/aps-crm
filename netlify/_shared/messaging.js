// Shared messaging: renders templates, sends email (Resend) / SMS (Twilio), logs everything.
// Providers are optional — without keys, sends are logged as "skipped" with a clear reason.
const { sb, enc } = require("./sb");

const APP_URL = process.env.APS_APP_URL || "https://aps-crm.netlify.app";
const EMAIL_FROM = process.env.APS_EMAIL_FROM || "APS <notifications@athleteperformancescore.com>";

function emailReady() { return !!process.env.RESEND_API_KEY; }
function smsReady() { return !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM); }

function normPhone(p) {
  const d = String(p || "").replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d[0] === "1") return "+" + d;
  return d.length > 6 ? "+" + d : null;
}

// {{first_name}} {{last_name}} {{athlete_name}} {{location_name}} {{booking_link}} {{signup_link}} plus any extra vars
function render(text, contact, location, extra) {
  const vars = Object.assign({
    first_name: (contact && contact.first_name) || "there",
    last_name: (contact && contact.last_name) || "",
    athlete_name: (contact && contact._athlete_name) || "your athlete",
    location_name: (location && location.name) || "our facility",
    booking_link: contact && contact.share_token ? `${APP_URL}/?book=${contact.share_token}` : APP_URL,
    signup_link: location ? `${APP_URL}/signup.html?location=${location.code}` : APP_URL
  }, extra || {});
  return String(text || "").replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : ""));
}

function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

async function sendEmailRaw({ to, subject, text, replyTo, fromName, unsubscribeUrl }) {
  const from = fromName ? `${fromName.replace(/[<>"]/g, "")} <${EMAIL_FROM.replace(/^.*<|>.*$/g, "")}>` : EMAIL_FROM;
  const html = `<div style="font-family:-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.55;color:#0f172a">${escapeHtml(text).replace(/\n/g, "<br>")}</div>` +
    (unsubscribeUrl ? `<p style="font-size:11px;color:#94a3b8;margin-top:28px">Don't want these emails? <a href="${unsubscribeUrl}" style="color:#94a3b8">Unsubscribe</a></p>` : "");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      from, to: [to], subject, html, text: text + (unsubscribeUrl ? `\n\nUnsubscribe: ${unsubscribeUrl}` : ""),
      reply_to: replyTo || undefined,
      headers: unsubscribeUrl ? { "List-Unsubscribe": `<${unsubscribeUrl}>` } : undefined
    })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.message || d.error || `Email provider error ${r.status}`);
  return d.id;
}

async function sendSmsRaw({ to, body }) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
  const form = new URLSearchParams({ To: to, From: process.env.TWILIO_FROM, Body: body });
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST", headers: { Authorization: "Basic " + auth, "Content-Type": "application/x-www-form-urlencoded" }, body: form
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.message || `SMS provider error ${r.status}`);
  return d.sid;
}

async function getLocation(id) {
  return (await sb(`aps_locations?id=eq.${id}&select=id,name,code,timezone`))[0] || null;
}
async function ownerEmail(locationId) {
  const rows = await sb(`aps_staff?location_id=eq.${locationId}&role=eq.owner&select=email&order=created_at.asc&limit=1`);
  return rows[0] ? rows[0].email : null;
}

// Sends one message to one contact on one channel and logs it. Never throws — returns {status, error}.
async function deliver({ contact, location, channel, subject, body, createdBy, automation, replyTo }) {
  const text = render(body, contact, location);
  const subj = render(subject || `A message from ${location.name}`, contact, location);
  let status = "sent", error = null, providerId = null, to = null;
  try {
    if (channel === "email") {
      to = contact.email;
      if (!to) throw Object.assign(new Error("No email on file"), { skip: true });
      if (contact.email_opt_out) throw Object.assign(new Error("Unsubscribed from email"), { skip: true });
      if (!emailReady()) throw Object.assign(new Error("Email sending isn't set up yet"), { skip: true });
      const unsub = contact.share_token ? `${APP_URL}/.netlify/functions/aps-public?action=unsubscribe&token=${contact.share_token}` : null;
      providerId = await sendEmailRaw({ to, subject: subj, text, replyTo: replyTo || (await ownerEmail(location.id)), fromName: location.name, unsubscribeUrl: unsub });
    } else {
      to = normPhone(contact.phone);
      if (!to) throw Object.assign(new Error("No mobile number on file"), { skip: true });
      if (contact.sms_opt_out) throw Object.assign(new Error("Opted out of texts"), { skip: true });
      if (!smsReady()) throw Object.assign(new Error("Text sending isn't set up yet"), { skip: true });
      const smsBody = automation ? `${location.name}: ${text}\nReply STOP to opt out` : text;
      providerId = await sendSmsRaw({ to, body: smsBody });
    }
  } catch (e) {
    status = e.skip ? "skipped" : "failed";
    error = e.message;
  }
  try {
    await sb("aps_messages", { method: "POST", body: JSON.stringify({
      location_id: location.id, contact_id: contact.id, channel, direction: "out", to_addr: to,
      subject: channel === "email" ? subj : null, body: text, status, provider_id: providerId, error, automation: automation || null, created_by: createdBy || null
    }) });
    if (status === "sent") {
      await sb("aps_activities", { method: "POST", body: JSON.stringify({
        location_id: location.id, contact_id: contact.id, type: channel === "email" ? "email" : "text",
        body: (automation ? "⚡ " : "") + (channel === "email" ? `Emailed: ${subj}` : `Texted: ${text.slice(0, 120)}`), created_by: createdBy || "APS"
      }) });
    }
  } catch (e) { console.error("message log failed:", e.message); }
  return { status, error };
}

// Load contacts with athlete names so templates can use {{athlete_name}}
async function loadContacts(filter) {
  const rows = await sb(`aps_contacts?${filter}&select=id,location_id,first_name,last_name,email,phone,stage,share_token,email_opt_out,sms_opt_out,athlete_id`);
  const ids = [...new Set(rows.map((r) => r.athlete_id).filter(Boolean))];
  if (ids.length) {
    const aths = await sb(`aps_athletes?id=in.(${ids.join(",")})&select=id,info`);
    const names = {};
    aths.forEach((a) => { try { names[a.id] = JSON.parse(a.info).name; } catch (e) {} });
    rows.forEach((r) => { if (r.athlete_id && names[r.athlete_id]) r._athlete_name = names[r.athlete_id]; });
  }
  return rows;
}

module.exports = { APP_URL, emailReady, smsReady, normPhone, render, deliver, getLocation, loadContacts, sendEmailRaw, ownerEmail, enc };
