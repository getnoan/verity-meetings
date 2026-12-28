/**
 * Contact facts: the current value of one detail about a contact, with its history.
 * Every read and write of the /contact-facts routes goes through here.
 */
import { addContactMemo, companyName, fetchContactMemos, noanGet, noanPost } from "./noan.mjs";

export const PARTNER_PIPELINE = "NOAN Partner Program";
export const GRANT_PIPELINE = "NOAN for Startups grant";
export const SALES_EMAIL = "Sales outreach email";
export const COURSE_EMAIL = "Email course";
export const NEWSLETTER = "Newsletter";

// The contact subtypes in subtype-guides/subtypes.json.
// `scopes` lists the values a subtype accepts. An empty list means no agent writes it yet.
export const CONTACT_SUBTYPES = {
  "Person/channels": { scope: null, expires: true, purpose: "information" },
  "Person/identity": { scope: null, expires: true, purpose: "information" },
  "Person/roles": { scope: "employer", expires: true, purpose: "information" },
  "Person/situation": { scope: "change", expires: true, purpose: "information", endLabel: "Valid until" },
  "Person/relationship": { scope: null, expires: false, purpose: "information" },
  "Process/stage": { scope: "pipeline", expires: false, purpose: "information", scopes: [PARTNER_PIPELINE, GRANT_PIPELINE] },
  "Policy/consent": { scope: "permission", expires: false, purpose: "information", scopes: [SALES_EMAIL, COURSE_EMAIL, NEWSLETTER] },
  "Strategy/assessment": { scope: "motion", expires: true, purpose: "instruction", scopes: [PARTNER_PIPELINE, GRANT_PIPELINE] },
};

const ASSESSMENT = "Strategy/assessment";
// The forms the write guides use, "Review by 2027-06-01." and, for a situation,
// "Valid until 2027-06-01.", read with or without a colon.
const REVIEW_LINE = /^(?:Review by|Valid until):? (\d{4}-\d{2}-\d{2})\.?$/im;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const route = (contactId) => `/contacts/${encodeURIComponent(contactId)}/contact-facts`;

async function list(contactId, subtype) {
  const query = subtype ? `?subtype=${encodeURIComponent(subtype)}` : "";
  const res = await noanGet(`${route(contactId)}${query}`);
  return Array.isArray(res?.contactFacts) ? res.contactFacts : [];
}

function checkWrite({ subtype, scope, body, memo, sourceMemoIds, reviewBy }) {
  const rules = CONTACT_SUBTYPES[subtype];
  if (!rules) throw new Error(`contact fact: unknown subtype ${subtype}`);
  if (!String(body ?? "").trim()) throw new Error(`contact fact: ${subtype} needs a body`);
  if (rules.scope && !scope) throw new Error(`contact fact: ${subtype} is one per ${rules.scope}, so it needs a scope`);
  if (!rules.scope && scope) throw new Error(`contact fact: ${subtype} takes no scope`);
  if (rules.scopes && !rules.scopes.includes(scope)) {
    throw new Error(`contact fact: "${scope}" is not a ${subtype} scope. Add it to CONTACT_SUBTYPES first`);
  }
  if (rules.expires && !DATE.test(reviewBy ?? "")) throw new Error(`contact fact: ${subtype} expires, so it needs reviewBy as YYYY-MM-DD`);
  if (!rules.expires && reviewBy) throw new Error(`contact fact: ${subtype} does not expire, so it takes no reviewBy`);
  if (REVIEW_LINE.test(body)) throw new Error("contact fact: pass the review date as reviewBy, not in the body");
  if (!!memo === !!sourceMemoIds?.length) throw new Error("contact fact: give either memo (written first) or sourceMemoIds, not both or neither");
}

/**
 * Sets a contact fact's current value. The source memo (a string, or { content, title }) is
 * written first and cited, so the version gets its as-of date. Nothing is written when the
 * input is wrong.
 * An expiring subtype carries its review date on the body's last line.
 */
export async function recordContactFact(contactId, { subtype, scope, body, memo, sourceMemoIds, reviewBy }) {
  checkWrite({ subtype, scope, body, memo, sourceMemoIds, reviewBy });
  let ids = sourceMemoIds;
  if (memo) {
    const { content, title } = typeof memo === "string" ? { content: memo } : memo;
    const written = await addContactMemo(contactId, content, title);
    const id = written?.memos?.[0]?.id;
    if (!id) throw new Error(`contact fact: the memo for ${subtype} was written but came back without an id, so the fact was not set`);
    ids = [id];
  }
  const res = await noanPost(route(contactId), {
    subtype,
    body: reviewBy ? `${body.trimEnd()}\n${CONTACT_SUBTYPES[subtype].endLabel || "Review by"} ${reviewBy}.` : body,
    ...(scope ? { scope } : {}),
    sourceMemoIds: ids,
  });
  return res?.contactFact || res;
}

/**
 * A contact's current contact facts, of one subtype or all of them. Never returns
 * Strategy/assessment: that is our judgment of the person, so only allowed agents read it,
 * through readContactAssessments.
 */
export async function readContactFacts(contactId, { subtype } = {}) {
  if (subtype === ASSESSMENT) throw new Error("contact fact: read Strategy/assessment with readContactAssessments");
  if (subtype && !CONTACT_SUBTYPES[subtype]) throw new Error(`contact fact: unknown subtype ${subtype}`);
  const facts = await list(contactId, subtype);
  return facts.filter((fact) => fact.subtype !== ASSESSMENT);
}

/** A contact's Strategy/assessment facts. Acted on, never said to the person. */
export async function readContactAssessments(contactId) {
  return list(contactId, ASSESSMENT);
}

// One address per line under "## Addresses", as the write guide puts it: "- Billing: <address>".
const ADDRESS_LINE = /^\s*(?:[-*]\s*)?([a-z][a-z ]*?)\s*:\s*<?([^\s<>()"',;]+@[^\s<>()"',;]+\.[a-z]{2,})>?/i;

/** The addresses of one kind ("billing", "login") in a contact's Person/channels facts. */
export function channelAddresses(facts, kind) {
  return (facts || [])
    .filter((fact) => fact?.subtype === "Person/channels")
    .flatMap((fact) => String(fact.current?.body ?? "").split("\n"))
    .map((line) => line.match(ADDRESS_LINE))
    .filter((match) => match && match[1].toLowerCase() === kind)
    .map((match) => match[2]);
}

/** A Process/stage body in the write guide's form. Dates are YYYY-MM-DD. */
export function stageBody({ name, pipeline, lead, stage, since, owner, asOf }) {
  for (const [k, v] of Object.entries({ name, pipeline, lead, stage, owner })) {
    if (!String(v ?? "").trim()) throw new Error(`contact fact: a Process/stage body needs ${k}`);
  }
  if (!DATE.test(since ?? "") || !DATE.test(asOf ?? "")) throw new Error("contact fact: a Process/stage body needs since and asOf as YYYY-MM-DD");
  const end = (t) => String(t).trim().replace(/\.?$/, ".");
  return `# ${String(name).trim()} stage in ${pipeline}\n\n${end(lead)}\n\n## Stage\n${pipeline}: ${String(stage).trim()} on ${since}.\n\n## Owner\n${end(owner)}\n\nAs of ${asOf}.`;
}

/** Records where a contact is in one pipeline, citing the memo written with it. */
export async function recordStage(contactId, { pipeline, memo, today = new Date().toISOString().slice(0, 10), ...parts }) {
  const body = stageBody({ pipeline, since: today, asOf: today, ...parts });
  return recordContactFact(contactId, { subtype: "Process/stage", scope: pipeline, body, memo });
}

const PROFILE_SUBTYPES = ["Person/identity", "Person/roles"];
const INTERNAL_SUBTYPES = ["Person/situation", "Person/relationship"];
const PROFILE_DROP = /^(#\s|As of \d{4}-\d{2}-\d{2}\.?$|Review by:? \d{4}-\d{2}-\d{2}\.?$)/i;
const DATED_DROP = /^#\s/;
const LABEL = {
  "Person/identity": () => "Identity",
  "Person/roles": (f) => `Role at ${f.scope}`,
  "Person/situation": (f) => `Situation: ${f.scope}`,
  "Person/relationship": () => "How they came to us",
};

/**
 * Who a contact is and what they do at work, from their Person/identity and Person/roles
 * facts, as prompt context. With `internal`, also what is changing for them (Person/situation,
 * dates kept) and how they came to us (Person/relationship): for briefs read by our own team,
 * never for text the contact receives. A fact past its review date is left out. Null when there
 * is none.
 */
export function profileContext(facts, now = new Date(), { internal = false } = {}) {
  const wanted = internal ? [...PROFILE_SUBTYPES, ...INTERNAL_SUBTYPES] : PROFILE_SUBTYPES;
  const current = (facts || []).filter((f) => wanted.includes(f?.subtype) && !isStale(f, now))
    .sort((a, b) => wanted.indexOf(a.subtype) - wanted.indexOf(b.subtype));
  if (!current.length) return null;
  const parts = current.map((f) => {
    const drop = INTERNAL_SUBTYPES.includes(f.subtype) ? DATED_DROP : PROFILE_DROP;
    const lines = String(f.current?.body ?? "").split("\n").filter((l) => !drop.test(l.trim()));
    return `${LABEL[f.subtype](f)}:\n${lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}`;
  });
  return `On record about this person (contact facts, current):\n\n${parts.join("\n\n")}`;
}

/**
 * fetchContactMemos with the contact's identity and roles facts ahead of the memos. Same
 * arguments plus `internal` (see profileContext), and the same fail-soft contract: a failed
 * facts read leaves just the memos.
 */
export async function fetchContactContext(contactId, { internal = false, ...opts } = {}) {
  const [facts, memos] = await Promise.all([
    readContactFacts(contactId).catch(() => []),
    fetchContactMemos(contactId, opts),
  ]);
  const profile = profileContext(facts, new Date(), { internal });
  if (!profile) return memos;
  return memos ? `${profile}\n\n${memos}` : profile;
}

const ASSESSMENT_REVIEW_DAYS = 180;
const EMAIL = /[^\s<>()"',;]+@[^\s<>()"',;]+\.[a-z]{2,}/gi;
const FIT = {
  approve: "Fits the criteria",
  invite: "Fits the criteria",
  decline: "Does not fit the criteria",
  more_info: "Not decided: answers are missing",
};

/**
 * A Strategy/assessment body from a screen's decision, in the write guide's form. Email
 * addresses are left out: NOAN refuses a body that repeats the contact's own.
 */
export function screenAssessmentBody({ name, motion, lead, decision, criteria, confidence, summary, judgedBy, asOf }) {
  const fit = FIT[decision?.outcome];
  if (!fit) throw new Error(`contact fact: no assessment for a ${decision?.outcome} outcome`);
  for (const [k, v] of Object.entries({ name, motion, lead, judgedBy })) {
    if (!String(v ?? "").trim()) throw new Error(`contact fact: a Strategy/assessment body needs ${k}`);
  }
  if (!DATE.test(asOf ?? "")) throw new Error("contact fact: a Strategy/assessment body needs asOf as YYYY-MM-DD");
  const end = (t) => String(t).trim().replace(/\.?$/, ".");
  const open = (criteria || []).filter((c) => c?.result && c.result !== "pass")
    .map((c) => `- ${c.label}: ${c.result}. ${String(c.detail || "").trim()}`.trim().slice(0, 240));
  const head = `# ${String(name).trim()} assessment for ${motion}\n\n${end(lead)}\n\n## Judgment\n${fit}, ${confidence || "low"} confidence.`;
  const tail = `\n\n## Judged by\n${String(judgedBy).trim()}, on ${asOf}.\n\nAs of ${asOf}.`;
  const room = 1400 - head.length - tail.length;
  let middle = summary ? ` ${String(summary).trim()}` : "";
  for (const line of open) {
    if (middle.length + line.length + 1 > room) break;
    middle += `\n${line}`;
  }
  return `${head}${middle.slice(0, Math.max(room, 0))}${tail}`.replace(EMAIL, "(address withheld)");
}

/** The review date of an assessment made on asOf. */
export function assessmentReviewBy(asOf) {
  const d = new Date(`${asOf}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ASSESSMENT_REVIEW_DAYS);
  return d.toISOString().slice(0, 10);
}

/**
 * Records a screen's judgment of a contact against one motion. The memo it cites says only
 * that the screen happened: memos reach customer-facing agents, and the judgment must not.
 */
export async function recordScreenAssessment(contactId, { motion, memo, today = new Date().toISOString().slice(0, 10), ...parts }) {
  const body = screenAssessmentBody({ motion, asOf: today, ...parts });
  return recordContactFact(contactId, { subtype: ASSESSMENT, scope: motion, body, memo, reviewBy: assessmentReviewBy(today) });
}

/** A Policy/consent body in the write guide's form. Dates are YYYY-MM-DD. */
export function consentBody({ name, permission, lead, allows, since, basis, asOf }) {
  for (const [k, v] of Object.entries({ name, permission, lead, basis })) {
    if (!String(v ?? "").trim()) throw new Error(`contact fact: a Policy/consent body needs ${k}`);
  }
  if (typeof allows !== "boolean") throw new Error("contact fact: a Policy/consent body needs allows as true or false");
  if (!DATE.test(since ?? "") || !DATE.test(asOf ?? "")) throw new Error("contact fact: a Policy/consent body needs since and asOf as YYYY-MM-DD");
  const end = (t) => String(t).trim().replace(/\.?$/, ".");
  return `# ${String(name).trim()} consent for ${permission}\n\n${end(lead)}\n\n## Permission\n${permission}: ${allows ? "allowed" : "refused"} from ${since}.\n\n## Basis\n${end(basis)}\n\nAs of ${asOf}.`;
}

const REFUSED_WORD = /\b(?:refus\w*|withdr[ae]wn?|withdraws?|declin\w*|revoked|opted out|unsubscrib\w*|no)\b/i;
const ALLOWED_WORD = /\b(?:allow\w*|agree\w*|granted|given|opted in|yes)\b/i;

/**
 * What a Policy/consent fact says: "refused", "allowed" or "unclear". Reads the first line under
 * "## Permission" (the whole body when there is no such heading), after its colon, and goes by
 * whichever word comes first, so "allowed until withdrawn" reads as allowed.
 */
export function consentStatus(fact) {
  const body = String(fact?.current?.body ?? "");
  const section = body.split(/^##\s*Permission\s*$/im)[1] ?? body;
  const line = section.split("\n").map((l) => l.trim()).find((l) => l && !/^#/.test(l)) || "";
  const said = line.includes(":") ? line.slice(line.indexOf(":") + 1) : line;
  const refused = said.search(REFUSED_WORD), allowed = said.search(ALLOWED_WORD);
  if (refused < 0 && allowed < 0) return "unclear";
  if (allowed < 0) return "refused";
  if (refused < 0) return "allowed";
  return refused < allowed ? "refused" : "allowed";
}

/**
 * The permissions a contact does not allow, lowercased: every Policy/consent fact that reads as
 * refused, or that cannot be read either way, since a send that guesses is worse than one held.
 * Throws when the facts cannot be read, so each sender holds the send and retries.
 */
export async function refusedPermissions(contactId) {
  const facts = await readContactFacts(contactId, { subtype: "Policy/consent" });
  return new Set(facts.filter((f) => f.scope && consentStatus(f) !== "allowed").map((f) => String(f.scope).trim().toLowerCase()));
}

/** True when the set from refusedPermissions holds this permission. */
export const refuses = (refused, permission) => Boolean(refused?.has(String(permission).trim().toLowerCase()));

/** Records what a contact allows or refuses for one permission, citing the memo written with it. */
export async function recordConsent(contactId, { permission, memo, today = new Date().toISOString().slice(0, 10), ...parts }) {
  const body = consentBody({ permission, since: today, asOf: today, ...parts });
  return recordContactFact(contactId, { subtype: "Policy/consent", scope: permission, body, memo });
}

/** The kinds of source the relationship guide names, in the form its Source line takes. */
export const ARRIVAL_KINDS = ["Campaign", "Form", "Event", "Introducer", "Inbound", "Existing network"];

/** A Person/relationship body in the write guide's form. Dates are YYYY-MM-DD. */
export function relationshipBody({ name, lead, kind, which, history, asOf }) {
  for (const [k, v] of Object.entries({ name, lead, which })) {
    if (!String(v ?? "").trim()) throw new Error(`contact fact: a Person/relationship body needs ${k}`);
  }
  if (!ARRIVAL_KINDS.includes(kind)) throw new Error(`contact fact: a Person/relationship source kind is one of ${ARRIVAL_KINDS.join(", ")}`);
  if (!DATE.test(asOf ?? "")) throw new Error("contact fact: a Person/relationship body needs asOf as YYYY-MM-DD");
  const end = (t) => String(t).trim().replace(/\.?$/, ".");
  const past = String(history ?? "").trim() ? `\n\n## History\n${end(history)}` : "";
  return `# ${String(name).trim()} relationship\n\n${end(lead)}\n\n## Source\n${kind}: ${end(which)}${past}\n\nAs of ${asOf}.`;
}

/**
 * Records how a contact first came to the company, for a contact the caller has just created and
 * so saw arrive. Pass the memo to write with it, or the ids of one already written. A
 * relationship already on the contact is kept. Returns the fact, or null when one was there.
 */
export async function recordArrival(contactId, { memo, sourceMemoIds, today = new Date().toISOString().slice(0, 10), ...parts }) {
  const body = relationshipBody({ asOf: today, ...parts });
  if ((await readContactFacts(contactId, { subtype: "Person/relationship" })).length) return null;
  return recordContactFact(contactId, { subtype: "Person/relationship", body, memo, sourceMemoIds });
}

/**
 * recordArrival for a contact a public form just created, with a memo saying so. Never
 * throws: the visitor is waiting on the form, and a missing fact costs less than a failed one.
 */
export async function recordFormArrival(contactId, { name, form, by, today = new Date().toISOString().slice(0, 10), log = console.error }) {
  // A visitor typed the name, and the fact and memo are read later as markdown: one line, no headings.
  const who = String(name || "").replace(/#/g, "").replace(/\s+/g, " ").trim();
  try {
    if (!contactId || !who) return null;
    return await recordArrival(contactId, {
      name: who, kind: "Form", which: form, today,
      lead: `${who} is a lead who first reached ${await companyName()} through ${form}`,
      history: `On ${today} ${who} filled in ${form}`,
      memo: { title: "How they arrived", content: `[${by}] Contact created when ${who} filled in ${form} on ${today}.` },
    });
  } catch (e) {
    log(`relationship fact for ${contactId} failed: ${e.message}`);
    return null;
  }
}

/** The id of the memo a POST /contacts/{id}/memos wrote, or null. */
export const writtenMemoId = (written) => written?.memos?.[0]?.id || null;

const BULLET = /^\s*[-*]\s*([^:\n]+?)\s*:\s*(.+?)\s*$/;
const END_LINE = /^(?:As of|Review by|Valid until):? \d{4}-\d{2}-\d{2}\.?$/i;

/** The "- Label: detail" lines under a heading of a fact body, in order. */
export function bulletsUnder(body, heading) {
  const lines = String(body ?? "").split("\n");
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (start < 0) return [];
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line.trim()) || END_LINE.test(line.trim())) break;
    const m = line.match(BULLET);
    if (m) out.push({ label: m[1].trim(), detail: m[2].trim() });
  }
  return out;
}

/** The lead sentence of a fact body: the first paragraph after its h1. */
export function leadOf(body) {
  const paras = String(body ?? "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const i = paras.findIndex((p) => /^#\s/.test(p));
  const lead = paras[i + 1];
  return lead && !/^#/.test(lead) && !END_LINE.test(lead) ? lead : null;
}

/**
 * Merges new "Label: detail" lines into the current ones: a new label is added, a label
 * already there takes the new detail, and every other line is kept.
 */
export function mergeBullets(current, added) {
  const out = current.map((b) => ({ ...b }));
  for (const b of added) {
    const at = out.findIndex((x) => x.label.toLowerCase() === b.label.toLowerCase());
    if (at >= 0) out[at] = { label: out[at].label, detail: b.detail };
    else out.push({ ...b });
  }
  return out;
}

/** A bulleted contact-fact body: h1, lead, one heading of "- Label: detail" lines, as-of. */
export function bulletBody({ h1, lead, heading, bullets, asOf }) {
  if (!bullets?.length) throw new Error(`contact fact: ${h1} has no ${heading} lines`);
  if (!DATE.test(asOf ?? "")) throw new Error("contact fact: a body needs asOf as YYYY-MM-DD");
  const end = (t) => String(t).trim().replace(/\.?$/, ".");
  const lines = bullets.map((b) => `- ${b.label}: ${String(b.detail).trim().replace(/\.$/, "")}`);
  return `# ${h1}\n\n${end(lead)}\n\n## ${heading}\n${lines.join("\n")}\n\nAs of ${asOf}.`;
}

/** A Person/situation body: h1, lead, the change with its date, as-of. */
export function situationBody({ name, title, lead, change, asOf }) {
  for (const [k, v] of Object.entries({ name, title, lead, change })) {
    if (!String(v ?? "").trim()) throw new Error(`contact fact: a Person/situation body needs ${k}`);
  }
  if (!DATE.test(asOf ?? "")) throw new Error("contact fact: a Person/situation body needs asOf as YYYY-MM-DD");
  const end = (t) => String(t).trim().replace(/\.?$/, ".");
  return `# ${String(name).trim()} ${String(title).trim()}\n\n${end(lead)}\n\n## Change\n${end(change)}\n\nAs of ${asOf}.`;
}

export const IDENTITY_REVIEW_DAYS = 365;
export const TIME_ZONE = "Time zone";
const ZONE_NAME = /^[A-Z][A-Za-z_]+(?:\/[A-Z][A-Za-z0-9_+-]+){1,2}$/;

/** True for an IANA zone name like Europe/Lisbon that the runtime knows. */
export function isTimeZone(tz) {
  if (!ZONE_NAME.test(String(tz ?? ""))) return false;
  try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); return true; } catch { return false; }
}

/** The Person/identity write that merges "Label: detail" lines into the current one, or null when nothing changes. */
export function identityWrite(name, facts, details, today, company) {
  if (!details?.length) return null;
  const prior = facts.find((f) => f.subtype === "Person/identity");
  const current = bulletsUnder(prior?.current?.body, "Details");
  const bullets = mergeBullets(current, details);
  if (JSON.stringify(current) === JSON.stringify(bullets)) return null;
  return {
    subtype: "Person/identity", reviewBy: addDays(today, IDENTITY_REVIEW_DAYS),
    body: bulletBody({ h1: `${name} identity`, lead: leadOf(prior?.current?.body) || `${name} is a ${company} contact`, heading: "Details", bullets, asOf: today }),
  };
}

const squash = (t) => String(t ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Records the time zone a person stated in a message: a memo quoting their words, then their
 * Person/identity fact citing it. Only when the quote is in the message and the zone is real.
 * Returns the zone, or null when nothing was written.
 */
export async function recordStatedTimeZone(contact, { zone, quote, message, source, today = new Date().toISOString().slice(0, 10), read = readContactFacts, record = recordContactFact }) {
  const name = String(contact?.name || "").trim();
  const q = squash(quote);
  if (!name || !contact?.id || !isTimeZone(zone) || q.length < 12 || !squash(message).includes(q)) return null;
  const write = identityWrite(name, await read(contact.id), [{ label: TIME_ZONE, detail: zone }], today, await companyName());
  if (!write) return null;
  const words = String(quote).replace(/\s+/g, " ").trim().slice(0, 200);
  await record(contact.id, { ...write, memo: `${source} on ${today}: ${name} wrote "${words}". Time zone: ${zone}.` });
  return zone;
}

/** YYYY-MM-DD plus a number of days. */
export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Past its review date, or an expiring fact with no readable review date. */
export function isStale(fact, now = new Date()) {
  if (!CONTACT_SUBTYPES[fact?.subtype]?.expires) return false;
  const reviewBy = String(fact?.current?.body ?? "").match(REVIEW_LINE)?.[1];
  return !reviewBy || reviewBy < now.toISOString().slice(0, 10);
}
