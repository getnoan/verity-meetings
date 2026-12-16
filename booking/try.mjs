#!/usr/bin/env node
/**
 * Book, move and cancel one meeting through the real booking server, from the terminal: no
 * browser, no calendar account, no NOAN writes.
 *
 *   node booking/try.mjs [handle/slug]
 *
 * It runs on the seed facts, a memory store and a fake calendar. With BOOKING_CONFIG_BLOCK_ID
 * and the agent's NOAN key set, the service kit reads NOAN for real first, so a closed kit shows
 * here as it would on the pages: with BOOKING_KIT_ENFORCE=1, the booking is refused and the
 * cancel still goes through.
 */

import { createBookingCore } from "./core.mjs";
import { createBookingServer } from "./server.mjs";
import { createFakeCalendar } from "./fake-calendar.mjs";
import { createMemoryStore } from "./store-memory.mjs";
import { createBookingKit } from "./service.mjs";
import { parseScheduleFact } from "../agents/slots.mjs";
import { parseBookingTypes } from "../agents/booking-types.mjs";
import { DEFAULT_TRIGGER_TAGS } from "../agents/trigger-tags.mjs";
import { FACT as SCHEDULE_FACT } from "../agents/seed-scheduling.mjs";
import { FACT as TYPES_FACT } from "../agents/seed-booking.mjs";

const fixed = { avail: parseScheduleFact(SCHEDULE_FACT), types: parseBookingTypes(TYPES_FACT, { triggerTags: DEFAULT_TRIGGER_TAGS }).types };
const [handle, slug] = (process.argv[2] || `${fixed.types[0].handle}/${fixed.types[0].slug}`).split("/");
const store = createMemoryStore();
const core = createBookingCore({
  store, calendar: createFakeCalendar(), crm: { apply: async () => ({}) },
  config: async () => fixed, publicUrl: "http://localhost", log: () => {},
});

const kit = createBookingKit({ env: process.env, log: (m) => console.error(m) });
console.error(kit.describe());
if (kit.on) {
  const s = await kit.refresh();
  console.error(s.open ? "service kit: open" : `service kit: closed (${s.reason})`);
}
const server = createBookingServer({ core, env: { ...process.env, BOOKING_ENABLED: "1", BOOKING_PUBLIC_URL: "http://localhost" }, kit });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (path, body) => {
  const res = await fetch(base + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const step = (label, r) => { console.log(`${label}: ${r.status}${r.data.message ? ` ${r.data.message}` : ""}`); return r.status < 300; };

let code = 0;
try {
  const type = await core.type(handle, slug);
  const month = new Date().toISOString().slice(0, 7);
  const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
  let r = await call(`/api/month?handle=${handle}&slug=${slug}&month=${month}`);
  if (r.status === 200 && r.data.slots.length < 2) r = await call(`/api/month?handle=${handle}&slug=${slug}&month=${next}`);
  if (!step(`open times for ${type.name}`, r)) throw new Error("no times");
  const [first, second] = r.data.slots;
  console.log(`  ${r.data.slots.length} open, first ${first.startISO}`);
  const answers = Object.fromEntries(type.questions.map((q, i) => [i, q.required ? "Trying the booking pages" : ""]));
  r = await call("/api/book", { handle, slug, startISO: first.startISO, name: "Test Guest", email: "guest@example.com", answers });
  if (!step("book", r)) throw new Error("not booked");
  const token = r.data.manageUrl.split("/manage/")[1];
  console.log(`  booked ${r.data.startISO}`);
  r = await call("/api/manage/reschedule", { token, startISO: second.startISO });
  if (step("move", r)) console.log(`  moved to ${r.data.startISO}`);
  r = await call("/api/manage/cancel", { token, reason: "Just trying it" });
  step("cancel", r);
} catch (err) {
  if (err.message !== "no times" && err.message !== "not booked") console.error(err);
  code = 1;
} finally {
  kit.stop();
  server.close();
}
process.exit(code);
