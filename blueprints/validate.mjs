// Checks an agent spec against spec/schema.json and spec/rules.json. validate() does no
// I/O: the caller passes the vocabulary and, to check hand-off routing, the org's targets.

import { readFileSync } from "node:fs";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
export const SCHEMA = read("./spec/schema.json");
export const RULES = read("./spec/rules.json");

const LEVELS = ["ask-each-time", "review-first", "within-rules"];
const DELIVERY_NEEDS = { webhook: "webhooks", stream: "long-lived-connections" };

// Without targets, routing comes back in `unchecked`, never as passed.
export function validate(spec, { vocabulary, blueprint = null, targets = null, partial = false }) {
  const refuse = [];
  const flag = [];
  const unchecked = [];
  const ruleMessage = (list, id) => RULES[list].find((r) => r.id === id).message;
  const no = (id, detail) => refuse.push({ id, message: ruleMessage("refuse", id), detail });
  const note = (id, detail) => flag.push({ id, message: ruleMessage("flag", id), detail });

  const shape = schemaErrors(SCHEMA, spec, "spec", { partial });
  if (shape.length) {
    refuse.push({ id: "schema", message: "The spec doesn't match spec/schema.json. Fix each field named.", detail: shape });
    return { ok: false, refuse, flag, unchecked, required: [] };
  }

  const profile = spec.profile ?? {};
  const runtime = profile.runtime ?? [];
  const triggers = profile.triggers ?? [];
  const adapters = spec.adapters ?? [];
  const operations = adapters.flatMap((a) => (a.operations ?? []).map((o) => ({ ...o, adapter: a.id })));

  if (runtime.length && triggers.some((t) => t.kind === "conversation") && !runtime.some((r) => r === "service" || r === "platform")) {
    no("conversation-runtime", `runtime is ${runtime.join(", ")}`);
  }

  const needs = new Set(["secrets"]);
  if (runtime.includes("worker") || triggers.some((t) => t.kind === "schedule")) needs.add("schedule");
  if (runtime.includes("service")) needs.add("always-on");
  if (triggers.some((t) => t.surface === "voice-widget")) needs.add("long-lived-connections");
  const fromDelivery = new Set(adapters.map((a) => DELIVERY_NEEDS[a.delivery]).filter(Boolean));
  for (const n of fromDelivery) needs.add(n);
  const host = spec.host?.name && RULES.hosts[spec.host.name];
  if (spec.host?.name && !host) note("untested-host", spec.host.name);
  if (host) {
    const missing = [...needs].filter((n) => !host.meets.includes(n));
    const byDelivery = missing.filter((n) => fromDelivery.has(n));
    const other = missing.filter((n) => !fromDelivery.has(n));
    if (byDelivery.length) no("delivery-host", `${spec.host.name} doesn't meet ${byDelivery.join(", ")}`);
    if (other.length) no("host-needs", `${spec.host.name} doesn't meet ${other.join(", ")}`);
  }

  const routing = Object.entries(spec.handoff?.routing ?? {});
  if (routing.length && !targets) unchecked.push("routing-target");
  if (routing.length && targets) {
    const known = new Set([...(targets.members ?? []), ...(targets.tags ?? []), ...(targets.channels ?? [])]);
    for (const [name, to] of routing) if (!known.has(to)) no("routing-target", `${name} -> ${to}`);
  }

  const assignable = new Set(vocabulary.subtypes.filter((s) => s.status === "vocabulary").map((s) => s.key));
  for (const n of spec.needs ?? []) if (!assignable.has(n.subtype)) no("need-vocabulary", n.subtype);

  const ids = new Set(adapters.map((a) => a.id));
  for (const link of spec.network?.identity_links ?? []) if (!ids.has(link.adapter)) no("identity-link-adapter", link.adapter);

  if (runtime.includes("platform") && !spec.handoff?.in_platform) no("platform-handoff", "handoff.in_platform is empty");

  for (const o of operations) {
    const cls = RULES.classes[o.class];
    const start = o.class === "message" && o.initiates ? cls.starts_at_when_initiates : cls.starts_at;
    if (o.autonomy && LEVELS.includes(start) && LEVELS.indexOf(o.autonomy) > LEVELS.indexOf(start)) {
      note("past-starting-autonomy", `${o.adapter}: ${o.op} at ${o.autonomy}, starts at ${start}`);
    }
    if (cls.suggest_cap && !o.cap) note("money-without-cap", `${o.adapter}: ${o.op}`);
  }

  for (const [k, v] of Object.entries(blueprint?.spec?.limits ?? {})) {
    const now = spec.limits?.[k];
    if (now === undefined || (typeof v === "number" && now > v)) note("limit-removed", now === undefined ? `${k} removed` : `${k} ${v} -> ${now}`);
  }

  const required = [...new Set([
    ...(spec.needs ?? []).filter((n) => n.level === "required").map((n) => n.subtype),
    ...(RULES.required_by_audience[profile.audience] ?? []),
  ])];
  return { ok: refuse.length === 0, refuse, flag, unchecked, required };
}

// Only the keywords spec/schema.json uses.
const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
function schemaErrors(s, v, path, { partial = false } = {}) {
  if (s.$ref) s = s.$ref.split("/").slice(1).reduce((o, k) => o[k], SCHEMA);
  if (s.enum) return s.enum.includes(v) ? [] : [`${path}: ${JSON.stringify(v)} is not one of ${s.enum.join(", ")}`];
  const types = [].concat(s.type ?? []);
  if (types.length && !types.some((t) => t === typeOf(v) || (t === "number" && typeof v === "number"))) return [`${path}: want ${types.join(" or ")}`];
  const errs = [];
  if (typeof v === "number" && s.minimum !== undefined && v < s.minimum) errs.push(`${path}: below ${s.minimum}`);
  if (typeof v === "string" && s.minLength && v.length < s.minLength) errs.push(`${path}: empty`);
  if (Array.isArray(v) && s.items) v.forEach((x, i) => errs.push(...schemaErrors(s.items, x, `${path}[${i}]`)));
  if (typeOf(v) === "object") {
    if (!partial) for (const k of s.required ?? []) if (!(k in v)) errs.push(`${path}: missing ${k}`);
    for (const [k, x] of Object.entries(v)) {
      const sub = s.properties?.[k] ?? s.additionalProperties;
      if (sub === false) errs.push(`${path}: unknown key ${k}`);
      else if (sub && sub !== true) errs.push(...schemaErrors(sub, x, `${path}.${k}`));
    }
  }
  return errs;
}
