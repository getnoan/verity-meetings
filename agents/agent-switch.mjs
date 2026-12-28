/**
 * The agent's on/off switch: `identity.isEnabled` on GET /me, the switch on
 * the NOAN Agents page.
 *
 * It is read with the run's own key, so each agent identity turns off only the
 * runs that use its keys. NOAN does not enforce it. A /me that cannot be read
 * stops the run too: an agent that cannot see its switch must not run through
 * it. Writes that get past a run's start are refused in noan.mjs.
 */
import { pathToFileURL } from "node:url";
import { noanKey, readMe, switchedOffReason } from "./noan.mjs";

/** Reason this run must stop, or null to go ahead. Never throws. */
export async function agentOffReason({ key = noanKey(), read = readMe } = {}) {
  if (!key) return null;
  const { me, error } = await read(key);
  if (!me) return `the agent's on/off switch could not be read (${error || "no identity"}), so it is treated as off`;
  return switchedOffReason(me);
}

/** For a process that stays up (a Render service, the voice app) and checks
 *  per request: why this key's agent is switched off, or null. Waits at most
 *  `waitMs` for /me so a slow NOAN never holds a visitor's request; past that,
 *  or when /me cannot be read, it answers with the last reading for this key
 *  (on, before any). Each surface keeps its own policy for an unreadable
 *  switch, and noan.mjs still refuses writes from a switched-off key. */
const lastReading = {};
export async function switchedOffNow({ key = noanKey(), read = readMe, waitMs = 2000 } = {}) {
  if (!key) return null;
  // The read can outlive the request, so a rejection must not reach a process that stays up.
  const reading = Promise.resolve().then(() => read(key))
    .then(({ me }) => { if (me) lastReading[key] = switchedOffReason(me); }, () => {});
  let timer;
  await Promise.race([reading, new Promise(r => { timer = setTimeout(r, waitMs); })]);
  clearTimeout(timer);
  return lastReading[key] ?? null;
}

/** All a voice surface says while its agent is switched off. */
export const SWITCHED_OFF_LINE = "I'm switched off in NOAN. You can switch me back on from the Agents page.";

/** First line of every worker's run: end the run cleanly when the agent is
 *  switched off. Exits 0, so a switched-off schedule is not reported as a
 *  failure; in GitHub Actions the reason shows as a notice on the run. Does
 *  nothing when `entryUrl` (the caller's import.meta.url) is not the script
 *  node was asked to run, so a test that imports main() is never stopped. */
export async function stopIfSwitchedOff(entryUrl, {
  argv1 = process.argv[1], env = process.env, log = console.log, exit = (c) => process.exit(c), reason = agentOffReason,
} = {}) {
  if (!argv1 || entryUrl !== pathToFileURL(argv1).href) return;
  const why = await reason();
  if (!why) return;
  log(env.GITHUB_ACTIONS === "true" ? `::notice title=Agent switched off::${why}. Nothing was done.` : `stopped: ${why}. Nothing was done.`);
  exit(0);
}

/** The env hard stop that needs nothing from NOAN: VERITY_PAUSED=1 stops a run
 *  that its switch let start. */
export function envPaused(env = process.env) {
  return env.VERITY_PAUSED === "1" ? "env VERITY_PAUSED=1" : null;
}
