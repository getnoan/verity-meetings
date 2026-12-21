/**
 * The service kit (reference/service/kit.mjs) for the booking pages: the agent's On switch, its
 * Config by block id, the spec and the self-check, re-read every minute. Booking writes no words
 * of its own, so it has no Playbook and no disclosure line.
 *
 * BOOKING_CONFIG_BLOCK_ID turns it on. Until BOOKING_KIT_ENFORCE=1 it only logs what it would
 * refuse. BOOKING_KIT_GRACE_SEC keeps the last good reading through a NOAN outage that short;
 * unset, an unreadable NOAN closes it at once.
 *
 * Closed stops new bookings and reschedules. A guest can still open their manage link and cancel:
 * cancelling only frees the host's time. The paused page names the contact fact's address, or
 * BOOKING_CONTACT_EMAIL when the kit has not been open since the process started.
 */

import { noanKey } from "../agents/noan.mjs";
import { createService } from "../reference/service/kit.mjs";

const OFF = {
  on: false, enforce: false,
  describe: () => "service kit off (BOOKING_CONFIG_BLOCK_ID unset)",
  start: async () => null, stop() {}, state: () => null,
  gate: () => ({ closed: null }), contactLine: () => null, privacyUrl: () => null,
};

// What a guest reads when booking is paused: the first email address in the contact fact, or
// failing that its first https link. A contact fact is written for people, often in markdown,
// so only the address is taken from it.
export function contactFrom(text) {
  const email = String(text || "").match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  if (email) return `To reach a person, email ${email[0]}.`;
  const url = firstHttpsUrl(text);
  return url ? `To reach a person, go to ${url}.` : null;
}

// The first https link in the privacy fact, for the line under the booking form.
export function firstHttpsUrl(text) {
  for (const [m] of String(text || "").matchAll(/https:\/\/[^\s<>"')\]]+/g)) {
    try { const u = new URL(m.replace(/[.,;:]+$/, "")); if (u.protocol === "https:") return u.href; } catch { /* not a URL */ }
  }
  return null;
}

export function createBookingKit({ env = process.env, log = console.log, now = Date.now, everyMs } = {}) {
  const configId = (env.BOOKING_CONFIG_BLOCK_ID || "").trim();
  if (!configId) return OFF;
  const enforce = env.BOOKING_KIT_ENFORCE === "1";
  // The kit's NOAN client reads the process's NOAN_API_KEY; this service's key is the agent's own.
  if (noanKey()) process.env.NOAN_API_KEY = noanKey();
  const graceMs = Math.max(0, parseFloat(env.BOOKING_KIT_GRACE_SEC || "0")) * 1000;
  const service = createService({
    env: { ...env, CONFIG_BLOCK_ID: configId }, speaks: false, graceMs, now, log, ...(everyMs ? { everyMs } : {}),
  });
  let lastLogged = null;
  let known = {};   // the last open reading's facts, so a closed page can still say how to reach a person
  const remember = () => { const s = service.state(); if (s.open) known = s.grounding || {}; return s; };

  return {
    on: true,
    enforce,
    describe: () => `service kit ${enforce ? "enforcing" : "logging only (BOOKING_KIT_ENFORCE unset)"}, grace ${graceMs / 1000}s`,
    start: () => service.start().then((s) => { remember(); return s; }),
    stop: () => service.stop(),
    refresh: () => service.refresh().then((s) => { remember(); return s; }),
    state: () => service.state(),
    // action is "cancel" for a guest reaching or using their cancel, anything else otherwise.
    // closed: why this request is refused, or null.
    gate(action) {
      const s = remember();
      if (s.open) { lastLogged = null; return { closed: null }; }
      if (s.reason !== lastLogged) {
        log(`booking: service kit closed${enforce ? "" : " (logging only, still booking)"}: ${s.reason}`);
        lastLogged = s.reason;
      }
      return { closed: enforce && action !== "cancel" ? s.reason : null };
    },
    contactLine: () => (enforce ? contactFrom(known["Organization/contact-and-hours"]?.[0] || env.BOOKING_CONTACT_EMAIL) : null),
    privacyUrl: () => (enforce ? firstHttpsUrl((known["Policy/privacy"] || []).join("\n")) : null),
  };
}
