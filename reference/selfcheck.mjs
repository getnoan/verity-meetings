// The self-check every agent runs before it works: NOAN checks the Config's spec against the facts the key reads.

import { getAll, noan } from "./noan.mjs";

export async function selfCheck({ agentId }) {
  const [{ needs }, allFacts] = await Promise.all([noan("GET", `/agents/${agentId}/needs`), getAll("/facts")]);
  if (!needs) throw new Error("NOAN reads no spec in this agent's Config, so the self-check can't run");
  return { allFacts, blocking: needs.unmet.filter((n) => n.gate === "block") };
}
