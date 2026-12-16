// Whether an org's facts are enough to run a blueprint's agent. readiness() does no
// I/O: the caller passes the vocabulary (subtype-guides/subtypes.json), the guides
// (subtype-guides/write-guides.json) and the facts it read.

import { readFileSync } from "node:fs";
import { countItems } from "../subtype-guides/fact-items.mjs";

export const AUDIENCE_NEEDS = JSON.parse(readFileSync(new URL("./spec/rules.json", import.meta.url), "utf8")).required_by_audience;

const COUNTED_LABELS = new Set(["pinned", "override", "agent"]);
const EXPIRY = /^(?:Valid until|Review by|Ongoing, review by) (\d{4}-\d{2}-\d{2})\.?$/m;

// facts: [{ id, subtype, label: "pinned" | "override" | "agent" | "classifier",
//   approved, stack, content, mixed? }]
// key: { stacks: [...] }, the stacks an agent's key selects. Omit it to skip the
// unreadable check.
export function readiness(blueprint, facts, { vocabulary, guides, trusted = [], key = null, today }) {
  if (!today) throw new Error("readiness needs today (YYYY-MM-DD)");
  const subtypes = Object.fromEntries(vocabulary.subtypes.map((s) => [s.key, s]));
  const audience = blueprint.spec.profile.audience;
  const added = AUDIENCE_NEEDS[audience] || [];

  const listed = blueprint.spec.needs.map((n) => ({ ...n, level: added.includes(n.subtype) ? "required" : n.level }));
  const needs = [
    ...listed,
    ...added.filter((s) => !listed.some((n) => n.subtype === s)).map((subtype) => ({ subtype, level: "required" })),
  ];

  const results = needs.map((need) => {
    const sub = subtypes[need.subtype];
    if (!sub) throw new Error(`${blueprint.key}: ${need.subtype} is not in the vocabulary`);
    const floors = parseFloor(sub.filled).map((f) => ({ ...f, ...raise(f, need.filled) }));
    const item = guides[need.subtype]?.item;
    if (floors.some((f) => f.min_items) && !item) throw new Error(`${need.subtype}: its floor counts items but its guide has no item`);

    const counted = facts.filter((f) =>
      f.subtype === need.subtype &&
      f.approved === true &&
      (COUNTED_LABELS.has(f.label) || (f.label === "classifier" && trusted.includes(need.subtype))) &&
      !(sub.expires && expired(f.content, today)));
    const clean = counted.filter((f) => !f.mixed);
    const readable = key ? clean.filter((f) => key.stacks.includes(f.stack)) : clean;
    const measure = (fs) => ({
      items: item ? fs.reduce((n, f) => n + countItems(item, f.content), 0) : 0,
      chars: fs.reduce((n, f) => n + f.content.trim().length, 0),
    });
    const meets = (m) => floors.some((f) => (f.min_items || 0) <= m.items && (f.min_chars || 0) <= m.chars);

    const state =
      meets(measure(readable)) ? "filled"
      : meets(measure(clean)) ? "unreadable"
      : clean.length ? "thin"
      : counted.length ? "mixed"
      : "missing";
    const fromAudience = added.includes(need.subtype);
    return {
      subtype: need.subtype,
      level: need.level,
      from_audience: fromAudience,
      state,
      gate: gate(state, need.level, fromAudience, audience),
      facts: clean.map((f) => f.id),
      ...measure(clean),
    };
  });

  const stacks = [...new Set(facts
    .filter((f) => results.some((r) => r.facts.includes(f.id)))
    .map((f) => f.stack))].sort();
  return { ready: results.every((r) => r.gate !== "block"), needs: results, stacks };
}

function gate(state, level, fromAudience, audience) {
  if (state === "filled") return "pass";
  if (level !== "required") return "shown";
  if (state === "thin") return fromAudience ? "block" : "warn";
  if (state === "mixed") return audience === "internal" ? "warn" : "block";
  return "block";
}

// The vocabulary writes floors as prose. "1 way to reach a person" and "1 link" count
// items, and "or" means either one is enough.
export function parseFloor(text) {
  return text.split(" or ").map((part) => {
    const m = part.trim().match(/^(\d+) (items?|chars|links?|ways? to reach a person)$/);
    if (!m) throw new Error(`can't read the floor "${text}"`);
    return m[2] === "chars" ? { min_chars: +m[1] } : { min_items: +m[1] };
  });
}

function raise(floor, by = {}) {
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, Math.max(v, floor[k] || 0)]));
}

function expired(content, today) {
  const until = content.match(EXPIRY);
  return !until || until[1] < today;
}
