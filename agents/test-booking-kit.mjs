#!/usr/bin/env node
/**
 * The booking pages on the service kit, through the real server against a fake NOAN on
 * localhost: open with the privacy link under the form, closed with the contact line when
 * switched off, not ready or given a Config with no spec, a guest's cancel still going through
 * while closed, a short grace only when asked, and, without BOOKING_KIT_ENFORCE, a closed kit
 * that only logs. Also the schedule and Booking Types read by block id.
 *
 * Run:  node agents/test-booking-kit.mjs
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

let pass = 0, fail = 0;
const ok = (n, c, d = "") => { if (c) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FAIL ${n}${d ? ` - ${d}` : ""}`); } };
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const blueprint = read("../blueprints/meetings.json");
const { guides } = read("../subtype-guides/write-guides.json");

const spec = { ...blueprint.spec, name: "Kettlewell Meetings", owner: "priya@kettlewell.example", handoff: { fallback: "priya@kettlewell.example", routing: {} } };
const configOf = (s) => `# Kettlewell Meetings Agent Config\n\n## Spec\n\n\`\`\`json\n${JSON.stringify(s, null, 2)}\n\`\`\`\n`;
const required = [...spec.needs.filter((n) => n.level === "required").map((n) => n.subtype), "Process/hand-off-rules", "Agent/disclosure"];
const CONTACT = "To reach a person, email bookings@kettlewell.example.";
const PRIVACY_URL = "https://kettlewell.example/privacy";
const contentOf = (sub) => sub === "Organization/contact-and-hours" ? "Website [https://kettlewell.example/](https://kettlewell.example/)\n\nBookings: [bookings@kettlewell.example](mailto:bookings@kettlewell.example), weekdays 9 to 5.\n\nThe clinic is open on Saturdays too."
  : sub === "Policy/privacy" ? `${guides[sub].examples.good}\n\nThe full policy: ${PRIVACY_URL}.` : guides[sub].examples.good;

let enabled = true, down = false;
const facts = [
  { id: "f-config", blockId: "b-config", content: configOf(spec) },
  ...required.map((sub, i) => ({ id: `f-${i}`, blockId: `b-${i}`, content: contentOf(sub), subtype: sub, subtypeFrom: "pinned", approvedAt: "2026-11-01T00:00:00Z" })),
];
const reads = [];
const page = (items) => ({ items, meta: { totalItems: items.length, hasNext: false } });
const noan = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const reply = (code, out) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(out ?? {})); };
  const p = url.pathname.replace(/^\/v1/, "");
  if (down) return reply(503, { code: "Unavailable" });
  if (p === "/me") return reply(200, { identity: { id: "id-booking", role: "bot", name: "Kettlewell Meetings", isEnabled: enabled } });
  if (p === "/agents/id-booking/needs") {
    const unmet = required.filter((s) => !facts.some((f) => f.subtype === s)).map((subtype) => ({ subtype, level: "required", state: "missing", gate: "block", blocks: [] }));
    return reply(200, { needs: { blocked: unmet.length > 0, unmet } });
  }
  if (p === "/facts") {
    const block = url.searchParams.get("block_id");
    if (block) reads.push(block);
    return reply(200, page(block ? facts.filter((f) => f.blockId === block) : facts));
  }
  if (p === "/stacks" || p === "/tags" || p === "/members") return reply(200, page([]));
  reply(404, { code: "NotFound" });
});
await new Promise((r) => noan.listen(0, "127.0.0.1", r));
Object.assign(process.env, { NODE_ENV: "test", NOAN_API_URL: `http://127.0.0.1:${noan.address().port}`, NOAN_AGENT_API_KEY: "booking-key" });

const { createBookingCore } = await import("../booking/core.mjs");
const { createBookingServer, createFactConfig } = await import("../booking/server.mjs");
const { createFakeCalendar } = await import("../booking/fake-calendar.mjs");
const { createMemoryStore } = await import("../booking/store-memory.mjs");
const { createBookingKit } = await import("../booking/service.mjs");
const { parseScheduleFact } = await import("./slots.mjs");
const { parseBookingTypes } = await import("./booking-types.mjs");
const { DEFAULT_TRIGGER_TAGS } = await import("./trigger-tags.mjs");
const { FACT: SCHEDULE_FACT } = await import("./seed-scheduling.mjs");
const { FACT: TYPES_FACT } = await import("./seed-booking.mjs");

const fixed = { avail: parseScheduleFact(SCHEDULE_FACT), types: parseBookingTypes(TYPES_FACT, { triggerTags: DEFAULT_TRIGGER_TAGS }).types };
const T = fixed.types[0];
const PAGE = `/${T.handle}/${T.slug}`;
const now = () => new Date("2026-09-14T08:00:00Z");
const core = createBookingCore({ store: createMemoryStore({ now }), calendar: createFakeCalendar(), crm: { apply: async () => ({}) }, config: async () => fixed, now, publicUrl: "https://meet.test", log: () => {} });

let clock = Date.parse("2026-12-16T12:00:00Z");
const logs = [];
const kitEnv = (more = {}) => ({ ...process.env, BOOKING_CONFIG_BLOCK_ID: "b-config", BOOKING_KIT_ENFORCE: "1", ...more });
const makeKit = (more = {}) => createBookingKit({ env: kitEnv(more), now: () => clock, log: (m) => logs.push(m), everyMs: 3_600_000 });

async function serve(kit) {
  const server = createBookingServer({ core, kit, env: { BOOKING_ENABLED: "1", BOOKING_PUBLIC_URL: "https://meet.test", NOAN_AGENT_API_KEY: "booking-key" } });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, body) => {
    const r = await fetch(base + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  return { server, call };
}
const answers = Object.fromEntries(T.questions.map((q, i) => [i, q.required ? "Kettlewell" : ""]));
let slotN = 0;
const slots = (await core.month(T.handle, T.slug, "2026-09")).slots;
const book = (call) => call("/api/book", { handle: T.handle, slug: T.slug, startISO: slots[slotN++ * 4].startISO, name: "Guest", email: `guest${slotN}@example.com`, answers });
const bootOf = (html) => JSON.parse(html.match(/<script type="application\/json" id="boot">([\s\S]*?)<\/script>/)[1]);

try {
  // Off: no block id, nothing changes.
  const off = createBookingKit({ env: { ...process.env, BOOKING_CONFIG_BLOCK_ID: "" } });
  ok("with no Config block id the kit is off", !off.on && off.describe().includes("off"));

  // The agent's key, even when the process already has another.
  process.env.NOAN_API_KEY = "stray-key";
  makeKit();
  ok("the kit reads NOAN with the agent's key, not a stray NOAN_API_KEY", process.env.NOAN_API_KEY === "booking-key");

  // Never open since start: the paused page falls back to BOOKING_CONTACT_EMAIL.
  enabled = false;
  const cold = makeKit({ BOOKING_CONTACT_EMAIL: "help@kettlewell.example" });
  await cold.start();
  ok("closed before it was ever open, the contact line is BOOKING_CONTACT_EMAIL", cold.contactLine() === "To reach a person, email help@kettlewell.example.", cold.contactLine());
  const bare = makeKit();
  await bare.start();
  ok("with neither, there is no contact line", bare.contactLine() === null);
  enabled = true;

  // Enforcing and open.
  const kit = makeKit();
  let s = await kit.start();
  ok("ready opens it with no Playbook and no disclosure line", s.open && s.playbook === null && s.disclosure === null, s.reason);
  const { server, call } = await serve(kit);
  let r = await call(PAGE);
  ok("open: the booking page carries the privacy link from the privacy fact", r.status === 200 && bootOf(r.data).type.privacyUrl === PRIVACY_URL);
  r = await book(call);
  ok("open: a booking goes through", r.status === 201, JSON.stringify(r.data));
  const token = r.data.manageUrl.split("/manage/")[1];
  const manage = `${PAGE}/manage/${token}`;

  // Switched off: no new bookings or moves, the contact line shown, cancel still works.
  enabled = false;
  s = await kit.refresh();
  ok("switched off closes it", !s.open && s.reason === "switched off in NOAN");
  r = await call(PAGE);
  ok("closed: the booking page says booking is paused, with the contact line", r.status === 503 && r.data.includes("Booking is paused") && r.data.includes(CONTACT) && !r.data.includes("Saturdays"));
  r = await book(call);
  ok("closed: a booking is refused with the contact line", r.status === 503 && r.data.message === `Booking is paused right now. ${CONTACT}`);
  r = await call("/api/manage/reschedule", { token, startISO: slots[40].startISO });
  ok("closed: a move is refused", r.status === 503);
  r = await call(manage);
  ok("closed: the guest's manage page still opens", r.status === 200);
  r = await call("/api/manage/cancel", { token, reason: "Can't make it" });
  ok("closed: the guest can still cancel", r.status === 200, JSON.stringify(r.data));
  enabled = true;

  // A Config with no spec, and a required fact gone.
  facts[0].content = "# Kettlewell Meetings Agent Config\n\nNo spec here.";
  s = await kit.refresh();
  ok("a Config with no spec closes it", !s.open && s.reason.startsWith("the Config's spec can't be read"), s.reason);
  facts[0].content = configOf(spec);
  const privacy = facts.find((f) => f.subtype === "Policy/privacy");
  facts.splice(facts.indexOf(privacy), 1);
  s = await kit.refresh();
  ok("a required fact out of reach closes it", !s.open && s.reason.includes("Policy/privacy is missing"), s.reason);
  facts.push(privacy);
  s = await kit.refresh();
  ok("it reopens once the fact is back", s.open, s.reason);
  server.close();

  // Grace: only when asked.
  down = true;
  s = await kit.refresh();
  ok("with no grace, NOAN unreadable closes it at once", !s.open && s.reason.startsWith("NOAN can't be read"));
  down = false;
  const ours = makeKit({ BOOKING_KIT_GRACE_SEC: "120" });
  await ours.start();
  down = true; clock += 60_000;
  s = await ours.refresh();
  ok("with a two-minute grace, an outage a minute in keeps it open", s.open);
  clock += 120_000;
  s = await ours.refresh();
  ok("past the grace, the outage closes it", !s.open);
  down = false;

  // Logging only: a closed kit logs and the booking still goes through.
  const shadow = makeKit({ BOOKING_KIT_ENFORCE: "" });
  facts.splice(facts.indexOf(privacy), 1);
  await shadow.start();
  const quiet = await serve(shadow);
  logs.length = 0;
  r = await book(quiet.call);
  ok("logging only: a closed kit still books", r.status === 201, JSON.stringify(r.data));
  ok("logging only: it logs why it would refuse, once", logs.length === 1 && logs[0].includes("logging only") && logs[0].includes("Policy/privacy"), logs.join(" | "));
  r = await quiet.call(PAGE);
  ok("logging only: no privacy link is added", r.status === 200 && !bootOf(r.data).type.privacyUrl);
  quiet.server.close();
  facts.push(privacy);

  // The schedule and Booking Types by block id.
  facts.push({ id: "f-sched", blockId: "b-sched", content: SCHEDULE_FACT }, { id: "f-types", blockId: "b-types", content: TYPES_FACT });
  const { noanGet } = await import("./noan.mjs");
  reads.length = 0;
  const config = createFactConfig({ noanGet, parseScheduleFact, parseBookingTypes, triggerTags: DEFAULT_TRIGGER_TAGS, allowedHosts: new Set(fixed.types.map((t) => t.host)),
    env: { SCHEDULE_BLOCK_ID: "b-sched", BOOKING_TYPES_BLOCK_ID: "b-types" }, log: () => {} });
  const cfg = await config();
  ok("the schedule and Booking Types are read by block id", reads.includes("b-sched") && reads.includes("b-types") && cfg.types.length === fixed.types.length);
} catch (err) {
  fail++;
  console.error(err);
} finally {
  noan.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
