// aps-automations.js — scheduled hourly (see netlify.toml). Runs every location's enabled automations.
const { runAll } = require("../_shared/automations");

exports.handler = async () => {
  const results = await runAll();
  console.log("automations:", JSON.stringify(results));
  return { statusCode: 200, body: JSON.stringify({ ok: true }) };
};
