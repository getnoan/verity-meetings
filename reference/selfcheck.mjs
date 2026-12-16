// The self-check every agent runs before it works: readiness() over the facts its key can read.

import { readFileSync } from "node:fs";
import { readiness } from "../blueprints/readiness.mjs";
import { getAll } from "./noan.mjs";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const VOCABULARY = read("../subtype-guides/subtypes.json");
const { guides: GUIDES } = read("../subtype-guides/write-guides.json");

// A classifier label counts because NOAN only returns one for a trusted subtype.
export async function selfCheck({ spec, tag, today = new Date().toISOString().slice(0, 10) }) {
  const allFacts = await getAll("/facts");
  const facts = allFacts.filter((f) => f.subtype);
  const trusted = [...new Set(facts.filter((f) => f.subtypeFrom === "classifier").map((f) => f.subtype))];
  const ready = readiness({ key: tag, spec }, facts.map((f) => ({
    id: f.id, subtype: f.subtype, label: f.subtypeFrom, approved: Boolean(f.approvedAt), stack: null, content: f.content,
  })), { vocabulary: VOCABULARY, guides: GUIDES, trusted, today });
  return { ready, allFacts, blocking: ready.needs.filter((n) => n.gate === "block") };
}
