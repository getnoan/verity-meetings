# Install — written for your coding agent

Hand this file to Claude Code (or any coding agent) in a clone of this repo and say
"install this for me". Steps marked **HUMAN** need the person; everything else the
agent runs and verifies itself. Do the steps in order — step 0 needs no accounts at all.

## 0. Prove it locally (no keys, ~1 minute)

```bash
BOOKING_ENABLED=1 BOOKING_STORE=memory BOOKING_DRY_RUN=1 \
BOOKING_HOSTS=founder@example.com,teammate@example.com \
BOOKING_PUBLIC_URL=http://127.0.0.1:8671 PORT=8671 node booking/server.mjs
```

VERIFY: `curl -s http://127.0.0.1:8671/healthz` prints `ok`, and http://127.0.0.1:8671/alex
shows the booking pages with three sample meeting types. Bookings are in-memory and the
calendar is fake — this is the whole flow with zero accounts. Everything after this step
is just swapping the fakes for real services.

## 1. HUMAN — a NOAN workspace and key

The service's brain is two facts in your NOAN workspace (https://app.getnoan.com):
your availability (Scheduling Config) and your meeting types (Booking Types). Create a
workspace if you don't have one, then give the service a key of its own: create the agent
under Settings → Team, then its key under Settings → API → Agent API Keys. Give the key to
your agent as `NOAN_AGENT_API_KEY` in the deploy env — never commit it.

Everything the service writes (contacts, booking tasks) is then the agent's. A person's key
works too, but those writes are attributed to that person. Set `NOAN_EXPECT_BOT=1` and the
service refuses every NOAN call made with any other key.

Then let the agent seed the three facts and capture their block ids:

```bash
NOAN_AGENT_API_KEY=... node agents/seed-scheduling.mjs
NOAN_AGENT_API_KEY=... node agents/seed-booking.mjs
NOAN_AGENT_API_KEY=... node agents/seed-booking-config.mjs
```

VERIFY: they print `SCHEDULE_BLOCK_ID=`, `BOOKING_TYPES_BLOCK_ID=` and `BOOKING_CONFIG_BLOCK_ID=`
lines (and the deprecated `..._BLOCK_SLUG=` ones). Put all of them in the deploy env. They land in a custom "Booking Config" stack (created if you have
none; kept apart from any other agent's instructions, because these pages take public input). Re-running a seed never overwrites an existing fact.

Then edit the Booking Types fact in the NOAN app: the starters use placeholder hosts
(founder@example.com, teammate@example.com). Put your real hosts' emails in, and list the same
addresses in `BOOKING_HOSTS` (comma-separated) — a type whose host is not listed is not served.
The service re-reads them every minute.

**The Config's spec.** Edit the Meetings Agent Config in NOAN: set the spec's `owner` and
`handoff.fallback` to your own email. With `BOOKING_CONFIG_BLOCK_ID` set, the service kit
reads, every minute, the agent's On switch (NOAN's Agents page), the spec and the self-check
over the facts the agent's key can read. It needs three of yours, wherever you keep them:
how someone books (`Process/booking`), how to reach a person (`Organization/contact-and-hours`)
and your privacy policy (`Policy/privacy`), plus hand-off rules and an AI disclosure fact, which
every customer-facing agent needs. Give the key read access to the stacks that hold them.

Closed means the pages say booking is paused, with the first email address in your contact fact;
new bookings and moves stop, and a guest can still cancel. With `BOOKING_KIT_ENFORCE=1` (set in
render.yaml) the kit decides; without it, it only logs what it would refuse. `BOOKING_KIT_GRACE_SEC`
(120 in render.yaml) keeps the last good reading through a NOAN outage that short, so one failed
read does not pause booking. Set `BOOKING_CONTACT_EMAIL` too: the paused page names it when the
kit has not been open since the service started, such as a deploy during an outage. Open, the
booking form links the first https address in your privacy fact.

VERIFY: `node booking/try.mjs` books, moves and cancels a meeting against a fake calendar
with no NOAN writes. With the agent's key and the three block ids in the env, it first prints
`service kit: open`, or `closed (...)` with the reason, such as a fact the key can't read.

## 2. HUMAN — Google calendar credentials (the one genuinely fiddly step)

The guest's invite is sent by Google, not by this service: each booking creates an event
on the host's calendar with the guest as an attendee, and Google emails them the invite
and the video link. For that the service acts as each host through a Google service
account with **domain-wide delegation**, which needs Google Workspace. A personal Gmail
account cannot do it.

In Google Cloud Console: create a project → enable the Calendar API → create a Service
Account → download its JSON key. Then, as a Workspace admin, grant that service
account's client ID domain-wide delegation with the scopes `calendar.events` and
`calendar.freebusy` (Admin console → Security → API controls → Domain-wide delegation).
Every host in `BOOKING_HOSTS` must be a user on that Workspace domain.

Give the JSON to the deploy env as `GOOGLE_SA_JSON` (the whole file, one env var).

**Without delegation, booking still looks fine and nobody gets an invite.** The guest
sees the confirmation page, but Google refuses the event, so there is nothing on the
host's calendar and no invite in the guest's inbox. The service log shows
`booking <id>: calendar: ...` with Google's error. Set `RESEND_API_KEY` and
`MAIL_FROM` (step 6) so the guest still gets a confirmation with an .ics and the manage
link when this happens.

`node booking/try.mjs` and `BOOKING_DRY_RUN=1` use a fake calendar: they never create
an event or send an invite, by design.

VERIFY (agent): deploy first (step 4), with `BOOKING_DRY_RUN` unset. Book a test slot
with an email address you can read that is NOT the host's. Check that the event is on the
host's calendar with that guest as an attendee, that the invite arrives in the guest's
inbox, and that the log has no `calendar:` line for the booking. Until then you can
deploy in dry-run to check everything else.

## 3. Supabase (the booking store)

**HUMAN:** create a project at https://supabase.com (free tier is fine). Then run
`schema.sql` (in this repo) once — Supabase dashboard → SQL Editor → paste → Run, or
`psql "$DATABASE_URL" -f schema.sql`. It creates the `booking_bookings` table; it is
idempotent, so running it twice is harmless. The service does NOT create it for you.

The agent sets `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (Project Settings → API;
the service_role key, never the anon key) in the deploy env.

VERIFY: on boot the service reads the table once; if it is missing the deploy log says
"the booking store is unreadable — is the booking_bookings table created (schema.sql)?"
and the service exits instead of failing on your first guest.

## 4. Deploy (Render blueprint — the blessed path)

Fork or push this repo to your GitHub, then: Render → New → Blueprint → pick the repo.
Render reads render.yaml; fill the `sync: false` env vars when prompted. Set
`BOOKING_PUBLIC_URL` to the domain you'll use (e.g. https://meeting.yourcompany.com).

VERIFY: `curl -s https://<render-url>/healthz` prints `ok` and the service log says
how many meeting types it loaded.

Any Docker host works instead — the Dockerfile is the escape hatch — but Render is the
path this INSTALL verifies.

## 5. HUMAN — DNS

CNAME `meeting.yourcompany.com` to the Render hostname, add the custom domain in
Render's dashboard.

VERIFY (agent): `curl -s https://meeting.yourcompany.com/healthz` prints `ok`. Open
the page; the meeting types are yours (from the fact, not the samples).

## 6. Optional

- `COMPANY_NAME`: your company, for link previews ("Book a meeting with …").
- `AGENT_NAME`: what your agent signs as (default "Agent").
- `BOOKING_FONT_ORIGIN`: a site whose /assets/fonts/ the pages may borrow; unset, they use
  the system font stack.
- Share cards and icons: put a 1200x630 `default.jpg` in `booking/og/` and
  `favicon-32.png`, `favicon-192.png`, `apple-touch-icon.png` in `booking/icons/`; the
  pages link whichever exist. (Your fork keeps them; they are not part of the export.)
- `RESEND_API_KEY` + `MAIL_FROM`: strongly recommended. When Google fails to create the
  event (step 2), the guest gets our own confirmation with an .ics and the manage link.
  Without them a failed invite reaches nobody, and only the service log says so.
- The service is rate-limited by default (bookings 10/hour/IP, manage 30/hour, reads
  300/10min). Keep it that way; it is public.

## What you got

Calendly on your own domain, with availability and meeting types living in your fact
layer instead of a SaaS dashboard, reschedule/cancel links in every confirmation, and
bookings landing as tasks in your workspace.

Exported from getnoan/agents @ bd1d93c5.
