// APS automation engine. Each recipe finds who needs something, "claims" them once in
// aps_automation_runs (so nothing is ever sent twice), then sends a message and/or creates a task.
const { sb } = require("./sb");
const { deliver, loadContacts, emailReady, sendEmailRaw, APP_URL } = require("./messaging");

const RECIPES = {
  lead_welcome: {
    label: "New lead welcome", order: 1,
    desc: "When a new lead comes in: send a welcome with their booking link, and add a “Call new lead” task.",
    channel: "email", task: "Call new lead",
    subject: "Thanks for reaching out to {{location_name}}!",
    body: "Hi {{first_name}},\n\nThanks for your interest in {{location_name}}! You can grab a free first session for {{athlete_name}} here:\n{{booking_link}}\n\nJust reply if you have any questions.\n\n— {{location_name}}"
  },
  class_reminder: {
    label: "Class reminder", order: 2,
    desc: "The afternoon before each booked session, remind the parent of the day and time.",
    channel: "sms", task: null,
    subject: "Reminder: {{class_title}} tomorrow",
    body: "Reminder: {{athlete_name}} has {{class_title}} tomorrow at {{class_time}}. Need to change it? {{booking_link}}"
  },
  no_show: {
    label: "Missed session", order: 3,
    desc: "When a coach marks a no-show, send a friendly “we missed you” with the booking link.",
    channel: "sms", task: null,
    subject: "We missed you at {{location_name}}",
    body: "We missed {{athlete_name}} at {{class_title}}! Want to grab another spot? {{booking_link}}"
  },
  trial_followup: {
    label: "Trial follow-up", order: 4, delay_days: 7,
    desc: "When someone has been in Trial for the set number of days: message them and add a task to offer a membership.",
    channel: "email", task: "Trial ending — offer membership",
    subject: "How was {{athlete_name}}'s trial?",
    body: "Hi {{first_name}},\n\nHope {{athlete_name}} enjoyed the trial at {{location_name}}! Ready to keep the momentum going? Reply to this email and we'll get a membership set up.\n\n— {{location_name}}"
  },
  stale_lead: {
    label: "Lead going cold", order: 5, delay_days: 5,
    desc: "When a lead has had no activity for the set number of days: add a follow-up task (and optionally a check-in message).",
    channel: "none", task: "Follow up — lead going cold",
    subject: "Still interested, {{first_name}}?",
    body: "Hi {{first_name}}, just checking in from {{location_name}} — still interested in a free session for {{athlete_name}}? {{booking_link}}"
  },
  failed_payment: {
    label: "Failed payment", order: 6,
    desc: "When a membership payment fails: ask the parent to update their card, and add a task.",
    channel: "email", task: "Payment failed — get updated card",
    subject: "Quick billing issue at {{location_name}}",
    body: "Hi {{first_name}},\n\nYour latest payment for {{location_name}} didn't go through. Reply here and we'll help you update your card so {{athlete_name}} doesn't miss training.\n\n— {{location_name}}"
  },
  daily_digest: {
    label: "Daily staff digest", order: 7,
    desc: "Every morning at 7: email owners and coaches the new leads, tasks due, and today's classes.",
    channel: "email", task: null, staffOnly: true
  }
};

function localParts(tz) {
  const now = new Date();
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const hour = parseInt(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hour12: false }).format(now), 10) % 24;
  return { date, hour };
}
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysAgoIso = (n) => new Date(Date.now() - n * 86400000).toISOString();
const fmtTime = (t) => { if (!t) return ""; const [h, m] = t.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`; };

async function claim(locationId, key, ref) {
  const rows = await sb("aps_automation_runs?on_conflict=location_id,automation_key,ref", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify({ location_id: locationId, automation_key: key, ref })
  });
  return Array.isArray(rows) && rows.length > 0;
}

async function addTask(locationId, contactId, title, dueDate) {
  await sb("aps_tasks", { method: "POST", body: JSON.stringify({ location_id: locationId, contact_id: contactId, title, due_date: dueDate, done: false, assigned_to: null }) });
}

// Merge saved settings over defaults
async function configFor(locationId) {
  const rows = await sb(`aps_automations?location_id=eq.${locationId}&select=*`);
  const out = {};
  for (const [key, def] of Object.entries(RECIPES)) {
    const r = rows.find((x) => x.key === key) || {};
    out[key] = {
      key, enabled: !!r.enabled,
      channel: r.channel || def.channel,
      delay_days: r.delay_days != null ? r.delay_days : def.delay_days,
      subject: r.subject || def.subject, body: r.body || def.body,
      task: r.create_task === false ? null : def.task
    };
  }
  return out;
}

// Runs one action (messages + task) for a contact after the claim succeeded
async function act({ cfg, location, contact, local, extra, stats }) {
  const channels = cfg.channel === "both" ? ["email", "sms"] : cfg.channel === "none" ? [] : [cfg.channel];
  for (const ch of channels) {
    const body = extra ? cfg.body.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (extra[k] != null ? extra[k] : m)) : cfg.body;
    const subject = extra && cfg.subject ? cfg.subject.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (extra[k] != null ? extra[k] : m)) : cfg.subject;
    const r = await deliver({ contact, location, channel: ch, subject, body, automation: cfg.key, createdBy: "APS Automation" });
    stats[r.status] = (stats[r.status] || 0) + 1;
  }
  if (cfg.task) { await addTask(location.id, contact.id, cfg.task, local.date); stats.tasks = (stats.tasks || 0) + 1; }
}

const QUIET_START = 8, QUIET_END = 20; // texts/emails only go out 8am–8pm local
const inQuietHours = (h) => h < QUIET_START || h >= QUIET_END;

async function runLocation(location, opts = {}) {
  const cfgs = await configFor(location.id);
  const local = localParts(location.timezone || "America/New_York");
  const quiet = inQuietHours(local.hour) && !opts.ignoreQuietHours;
  const stats = { location: location.name };
  const only = opts.only ? new Set([opts.only]) : null;
  const on = (k) => cfgs[k].enabled && (!only || only.has(k));
  // A recipe that only creates tasks can run at night; anything that messages waits for daytime.
  const canRun = (k) => on(k) && (!quiet || cfgs[k].channel === "none");

  if (canRun("lead_welcome")) {
    const f = opts.contactId ? `id=eq.${opts.contactId}&location_id=eq.${location.id}&stage=eq.lead` : `location_id=eq.${location.id}&stage=eq.lead&created_at=gte.${daysAgoIso(2)}`;
    for (const c of await loadContacts(f)) if (await claim(location.id, "lead_welcome", `c:${c.id}`)) await act({ cfg: cfgs.lead_welcome, location, contact: c, local, stats });
  }

  if (canRun("class_reminder") && (local.hour >= 15 || opts.ignoreQuietHours)) {
    const tomorrow = addDays(local.date, 1);
    const sus = await sb(`aps_signups?location_id=eq.${location.id}&session_date=eq.${tomorrow}&status=eq.booked&select=id,contact_id,class_id,aps_classes(title,start_time)`);
    if (sus.length) {
      const cs = await loadContacts(`id=in.(${[...new Set(sus.map((s) => s.contact_id))].join(",")})`);
      for (const s of sus) {
        const c = cs.find((x) => x.id === s.contact_id);
        if (c && await claim(location.id, "class_reminder", `s:${s.id}`)) {
          await act({ cfg: cfgs.class_reminder, location, contact: c, local, stats, extra: { class_title: s.aps_classes ? s.aps_classes.title : "class", class_time: fmtTime(s.aps_classes && s.aps_classes.start_time) } });
        }
      }
    }
  }

  if (canRun("no_show")) {
    const sus = await sb(`aps_signups?location_id=eq.${location.id}&status=eq.no_show&session_date=gte.${addDays(local.date, -2)}&select=id,contact_id,aps_classes(title)`);
    if (sus.length) {
      const cs = await loadContacts(`id=in.(${[...new Set(sus.map((s) => s.contact_id))].join(",")})`);
      for (const s of sus) {
        const c = cs.find((x) => x.id === s.contact_id);
        if (c && await claim(location.id, "no_show", `s:${s.id}`)) await act({ cfg: cfgs.no_show, location, contact: c, local, stats, extra: { class_title: s.aps_classes ? s.aps_classes.title : "class" } });
      }
    }
  }

  if (canRun("trial_followup")) {
    const days = Math.max(1, cfgs.trial_followup.delay_days || 7);
    const trials = await loadContacts(`location_id=eq.${location.id}&stage=eq.trial`);
    if (trials.length) {
      const acts = await sb(`aps_activities?location_id=eq.${location.id}&type=eq.stage_change&body=like.*${encodeURIComponent("→ trial")}&contact_id=in.(${trials.map((c) => c.id).join(",")})&select=id,contact_id,created_at&order=created_at.desc`);
      for (const c of trials) {
        const a = acts.find((x) => x.contact_id === c.id);
        const since = a ? a.created_at : null;
        if (since && since < daysAgoIso(days) && await claim(location.id, "trial_followup", `c:${c.id}:${a.id}`)) await act({ cfg: cfgs.trial_followup, location, contact: c, local, stats });
      }
    }
  }

  if (canRun("stale_lead")) {
    const days = Math.max(1, cfgs.stale_lead.delay_days || 5);
    const cutoff = daysAgoIso(days);
    const leads = await loadContacts(`location_id=eq.${location.id}&stage=eq.lead&updated_at=lt.${cutoff}`);
    if (leads.length) {
      const recent = await sb(`aps_activities?contact_id=in.(${leads.map((c) => c.id).join(",")})&created_at=gte.${cutoff}&select=contact_id`);
      const active = new Set(recent.map((r) => r.contact_id));
      for (const c of leads) {
        if (active.has(c.id)) continue;
        // One nudge per quiet stretch: re-arms after any new activity
        const lastRef = (await sb(`aps_activities?contact_id=eq.${c.id}&select=created_at&order=created_at.desc&limit=1`))[0];
        const anchor = lastRef ? String(lastRef.created_at).slice(0, 10) : "none";
        if (await claim(location.id, "stale_lead", `c:${c.id}:${anchor}`)) await act({ cfg: cfgs.stale_lead, location, contact: c, local, stats });
      }
    }
  }

  if (canRun("failed_payment")) {
    const ms = await sb(`aps_memberships?location_id=eq.${location.id}&status=eq.past_due&select=id,contact_id,renews_at`);
    if (ms.length) {
      const cs = await loadContacts(`id=in.(${[...new Set(ms.map((m) => m.contact_id))].join(",")})`);
      for (const m of ms) {
        const c = cs.find((x) => x.id === m.contact_id);
        if (c && await claim(location.id, "failed_payment", `m:${m.id}:${m.renews_at || ""}`)) await act({ cfg: cfgs.failed_payment, location, contact: c, local, stats });
      }
    }
  }

  if (on("daily_digest") && (local.hour >= 7 || opts.ignoreQuietHours) && emailReady()) {
    if (opts.forceDigest || await claim(location.id, "daily_digest", `d:${local.date}`)) {
      stats.digest = await sendDigest(location, local);
    }
  }
  return stats;
}

async function sendDigest(location, local) {
  const [staff, leads, overdue, today, classes, signups] = await Promise.all([
    sb(`aps_staff?location_id=eq.${location.id}&select=email`),
    sb(`aps_contacts?location_id=eq.${location.id}&created_at=gte.${daysAgoIso(1)}&select=first_name,last_name,source`),
    sb(`aps_tasks?location_id=eq.${location.id}&done=eq.false&due_date=lt.${local.date}&select=title`),
    sb(`aps_tasks?location_id=eq.${location.id}&done=eq.false&due_date=eq.${local.date}&select=title`),
    sb(`aps_classes?location_id=eq.${location.id}&active=eq.true&day_of_week=eq.${new Date(local.date + "T12:00:00Z").getUTCDay()}&select=id,title,start_time,capacity&order=start_time.asc`),
    sb(`aps_signups?location_id=eq.${location.id}&session_date=eq.${local.date}&status=neq.cancelled&select=class_id`)
  ]);
  const to = [...new Set(staff.map((s) => s.email).filter(Boolean))];
  if (!to.length) return 0;
  const L = [];
  L.push(`Good morning! Here's ${location.name} for ${local.date}.`, "");
  L.push(`NEW LEADS (last 24h): ${leads.length}`);
  leads.slice(0, 15).forEach((l) => L.push(`  • ${[l.first_name, l.last_name].filter(Boolean).join(" ")}${l.source ? " — " + l.source : ""}`));
  L.push("", `TASKS: ${overdue.length} overdue, ${today.length} due today`);
  overdue.concat(today).slice(0, 15).forEach((t) => L.push(`  • ${t.title}`));
  L.push("", `TODAY'S CLASSES: ${classes.length || "none"}`);
  classes.forEach((k) => L.push(`  • ${fmtTime(k.start_time)} ${k.title} — ${signups.filter((s) => s.class_id === k.id).length}/${k.capacity} booked`));
  L.push("", `Open APS: ${APP_URL}/?location=${location.code}`);
  let n = 0;
  for (const email of to) {
    try { await sendEmailRaw({ to: email, subject: `${location.name} — today's rundown`, text: L.join("\n"), fromName: "APS" }); n++; }
    catch (e) { console.error("digest failed:", email, e.message); }
  }
  return n;
}

async function runAll() {
  const enabled = await sb(`aps_automations?enabled=eq.true&select=location_id`);
  const ids = [...new Set(enabled.map((r) => r.location_id))];
  const results = [];
  for (const id of ids) {
    const loc = (await sb(`aps_locations?id=eq.${id}&select=id,name,code,timezone`))[0];
    if (!loc) continue;
    try { results.push(await runLocation(loc)); } catch (e) { results.push({ location: loc.name, error: e.message }); console.error("automation error", loc.name, e.message); }
  }
  return results;
}

module.exports = { RECIPES, runAll, runLocation, configFor };
