// aps-public.js — the only way unauthenticated visitors read or write data.
// Every request is keyed by an unguessable share token (uuid), never a sequential id.
//
// GET  ?action=share&token=ATHLETE_TOKEN   → one athlete report + location name
// GET  ?action=book&token=CONTACT_TOKEN    → contact first name, classes, availability, own bookings
// POST { action:"book",   token, classId, date }
// POST { action:"cancel", token, signupId }

const { sb, json, enc, isUuid, toInt } = require("../_shared/sb");

const DAY = 24 * 60 * 60 * 1000;
const dstr = (d) => d.toISOString().slice(0, 10);

async function contactByToken(token) {
  const rows = await sb(`aps_contacts?share_token=eq.${enc(token)}&select=id,location_id,first_name,last_name`);
  return rows[0] || null;
}

async function locationName(id) {
  const rows = await sb(`aps_locations?id=eq.${id}&select=name`);
  return (rows[0] && rows[0].name) || "";
}

async function bookingData(contact) {
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const end = new Date(today.getTime() + 13 * DAY);
  const [classes, signups] = await Promise.all([
    sb(`aps_classes?location_id=eq.${contact.location_id}&active=eq.true&select=id,title,day_of_week,start_time,duration_minutes,capacity,coach`),
    sb(`aps_signups?location_id=eq.${contact.location_id}&session_date=gte.${dstr(today)}&session_date=lte.${dstr(end)}&status=neq.cancelled&select=id,class_id,contact_id,session_date,status`)
  ]);
  // Other families' bookings are reduced to counts — no ids, no contact info.
  return {
    contact: { first_name: contact.first_name, last_name: contact.last_name },
    locationName: await locationName(contact.location_id),
    classes,
    signups: signups.map((s) => s.contact_id === contact.id
      ? { id: s.id, class_id: s.class_id, session_date: s.session_date, status: s.status, mine: true }
      : { class_id: s.class_id, session_date: s.session_date, status: s.status, mine: false })
  };
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod === "GET") {
      const q = event.queryStringParameters || {};
      if (!isUuid(q.token)) return json(404, { error: "Link not valid" });

      if (q.action === "share") {
        const rows = await sb(`aps_athletes?share_token=eq.${enc(q.token)}&select=info,location_id`);
        if (!rows.length) return json(404, { error: "Report not found" });
        return json(200, { info: rows[0].info, locationName: await locationName(rows[0].location_id) });
      }
      if (q.action === "unsubscribe") {
        const c = await contactByToken(q.token);
        if (c) {
          await sb(`aps_contacts?id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ email_opt_out: true }) });
          await sb("aps_activities", { method: "POST", body: JSON.stringify({ location_id: c.location_id, contact_id: c.id, type: "note", body: "🚫 Unsubscribed from emails", created_by: "Parent" }) });
        }
        return { statusCode: 200, headers: { "Content-Type": "text/html" },
          body: '<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:sans-serif;background:#060c18;color:#e2e8f0;text-align:center;padding:60px 20px"><h2>You\'re unsubscribed</h2><p style="color:#94a3b8">You won\'t get any more emails from us. You can still reply to the gym directly anytime.</p></body>' };
      }
      if (q.action === "book") {
        const c = await contactByToken(q.token);
        if (!c) return json(404, { error: "This booking link isn't valid." });
        return json(200, await bookingData(c));
      }
      return json(400, { error: "Unknown action" });
    }

    if (event.httpMethod === "POST") {
      let body;
      try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Invalid JSON" }); }
      if (!isUuid(body.token)) return json(404, { error: "Link not valid" });
      const c = await contactByToken(body.token);
      if (!c) return json(404, { error: "This booking link isn't valid." });

      if (body.action === "book") {
        const classId = toInt(body.classId);
        const date = String(body.date || "");
        if (!classId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(400, { error: "Pick a session" });
        const cls = (await sb(`aps_classes?id=eq.${classId}&location_id=eq.${c.location_id}&active=eq.true&select=id,day_of_week,capacity`))[0];
        if (!cls) return json(404, { error: "That session isn't available." });
        const d = new Date(date + "T00:00:00Z");
        const today = new Date(); today.setUTCHours(0, 0, 0, 0);
        if (d.getUTCDay() !== cls.day_of_week || d < today || d.getTime() > today.getTime() + 13 * DAY) {
          return json(400, { error: "That date isn't on the schedule." });
        }
        const existing = await sb(`aps_signups?class_id=eq.${classId}&session_date=eq.${date}&status=neq.cancelled&select=contact_id`);
        if (existing.some((s) => s.contact_id === c.id)) return json(409, { error: "You're already booked for that session." });
        if (existing.length >= cls.capacity) return json(409, { error: "That session just filled up — pick another." });
        await sb("aps_signups", { method: "POST", body: JSON.stringify({ location_id: c.location_id, class_id: classId, contact_id: c.id, session_date: date, status: "booked" }) });
        return json(200, await bookingData(c));
      }

      if (body.action === "cancel") {
        const sid = toInt(body.signupId);
        if (!sid) return json(400, { error: "Missing booking" });
        const upd = await sb(`aps_signups?id=eq.${sid}&contact_id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ status: "cancelled" }) });
        if (!upd || !upd.length) return json(404, { error: "Booking not found" });
        return json(200, await bookingData(c));
      }
      return json(400, { error: "Unknown action" });
    }

    return json(405, { error: "Method not allowed" });
  } catch (err) {
    console.error("aps-public error:", err.message);
    return json(500, { error: "Something went wrong. Please try again." });
  }
};
