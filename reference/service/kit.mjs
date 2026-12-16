// What every always-on service built from a blueprint shares: the On switch and the agent's
// Config, Playbook and self-check, re-read on a timer; the disclosure line; the hand-off; and
// a budget lock that refuses when spend can't be read.

import { readFileSync } from "node:fs";
import { AUDIENCE_NEEDS } from "../../blueprints/readiness.mjs";
import { validate } from "../../blueprints/validate.mjs";
import { blockFact, createTask, memberId, noan, tagId } from "../noan.mjs";
import { selfCheck } from "../selfcheck.mjs";
import { kebab, parseSpec } from "../spec.mjs";

const VOCABULARY = JSON.parse(readFileSync(new URL("../../subtype-guides/subtypes.json", import.meta.url), "utf8"));

export const REFRESH_MS = 60_000;

// The state a service checks before each session. `open` is false until the first reading,
// and whenever the agent is switched off, can't read its switch or Config, or isn't ready.
// graceMs keeps the last good reading through a NOAN outage that short; 0 for a customer's copy.
// speaks: false is for a service that writes no words of its own and holds no conversation,
// such as booking pages: it has no Playbook and no disclosure line.
export function createService({ env = process.env, surface, speaks = true, graceMs = 0, everyMs = REFRESH_MS, now = Date.now, today = () => new Date(now()).toISOString().slice(0, 10), log = console.log } = {}) {
  let state = { open: false, reason: "not read yet" };
  let lastGood = null;
  let timer = null;

  async function read() {
    const me = await noan("GET", "/me");
    if (!me?.identity) throw new Error("GET /me returned no identity");
    if (me.identity.isEnabled === false) return { open: false, reason: "switched off in NOAN" };
    const configFact = await blockFact(env.CONFIG_BLOCK_ID);
    if (!configFact) return { open: false, reason: "the Config block has no fact" };
    let spec;
    try { spec = parseSpec(configFact.content); } catch (err) { return { open: false, reason: `the Config's spec can't be read: ${err.message}` }; }
    const verdict = validate(spec, { vocabulary: VOCABULARY });
    if (!verdict.ok) return { open: false, reason: `the spec is refused: ${verdict.refuse.map((r) => r.id).join(", ")}` };
    const playbook = speaks ? await blockFact(env.PLAYBOOK_BLOCK_ID) : null;
    if (speaks && !playbook) return { open: false, reason: "the Playbook block has no fact" };
    const tag = env.AGENT_TAG || kebab(spec.name);
    const { blocking, allFacts } = await selfCheck({ spec, tag, today: today() });
    if (blocking.length) return { open: false, reason: `not ready: ${blocking.map((n) => `${n.subtype} is ${n.state}`).join(", ")}` };
    const line = speaks ? disclosure(spec, surface) : null;
    if (speaks && spec.profile?.audience !== "internal" && !line) return { open: false, reason: `no disclosure line for ${surface} in the spec` };
    return {
      open: true, reason: null, identity: me.identity, spec, tag, disclosure: line,
      config: configFact.content, playbook: playbook?.content ?? null, fallbackEmail: spec.handoff?.fallback || spec.owner,
      grounding: grounding(spec, allFacts),
    };
  }

  async function refresh() {
    try {
      state = { ...(await read()), at: now() };
      if (state.open) lastGood = state;
    } catch (err) {
      const kept = lastGood && now() - lastGood.at < graceMs;
      state = kept ? lastGood : { open: false, reason: `NOAN can't be read (${err.message})`, at: now() };
      log(kept ? `NOAN can't be read, so the last reading stands: ${err.message}` : `Closed: NOAN can't be read: ${err.message}`);
    }
    return state;
  }

  return {
    refresh,
    state: () => state,
    start() {
      if (!timer) timer = setInterval(() => { refresh(); }, everyMs);
      timer.unref?.();
      return refresh();
    },
    stop() { clearInterval(timer); timer = null; },
  };
}

// The text of each fact the spec needs, its audience's included, by subtype, newest first when there are several. What
// a service shows from its facts, such as a contact line, comes from here.
export function grounding(spec, facts) {
  const wanted = new Set([...(spec.needs || []).map((n) => n.subtype), ...(AUDIENCE_NEEDS[spec.profile?.audience] || [])]);
  const out = {};
  for (const f of [...facts].sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))) {
    if (wanted.has(f.subtype) && f.content) (out[f.subtype] ||= []).push(f.content);
  }
  return out;
}

// The line that says this is an AI, as the business wrote it for this surface. Code delivers it.
export function disclosure(spec, surface) {
  return spec.disclosure?.render?.[surface]?.trim() || null;
}

// A hand-off from a live session: a task for the routed person, waiting on them, with what
// happened, what the visitor was told and when to respond by.
export async function handoff({ spec, tag, fallbackEmail, to, title, happened, told, respondBy, externalId }) {
  const target = (to && spec.handoff?.routing?.[to]) || fallbackEmail;
  const person = target?.includes("@") ? target : fallbackEmail;
  const details = [happened, told ? `The visitor was told: ${told}` : "", respondBy ? `Respond by: ${respondBy}` : ""].filter(Boolean).join("\n\n");
  return createTask({ title, details, assignee: await memberId(person), tagIds: [await tagId(tag)], externalId, forPerson: true });
}

// Refuses (returns true) when today's spend has reached the budget, when no meter is set up,
// unless the operator accepts that by name, and while spend can't be read.
export function createBudgetLock({ budgetUsd, spentToday = null, allowUnmetered = false, okMs = 5 * 60_000, failMs = 60_000, now = Date.now, log = console.error }) {
  let cache = { at: 0, ttl: 0, locked: false };
  return async function locked() {
    if (!budgetUsd) return false;
    if (!spentToday) return !allowUnmetered;
    if (now() - cache.at < cache.ttl) return cache.locked;
    try {
      const since = new Date(now());
      since.setUTCHours(0, 0, 0, 0);
      const spent = Number(await spentToday({ since: since.toISOString() }));
      if (!Number.isFinite(spent)) throw new Error("spend isn't a number");
      cache = { at: now(), ttl: okMs, locked: spent >= budgetUsd };
    } catch (err) {
      log(`Budget unreadable, so sessions are refused until it reads: ${err.message}`);
      cache = { at: now(), ttl: failMs, locked: true };
    }
    return cache.locked;
  };
}
