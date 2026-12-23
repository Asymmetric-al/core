# Eve operator notifications

Issue #436 adds durable platform-owner email and urgent Discord delivery. The
feature is intentionally inert after deployment: email and Discord are both
disabled and paused, and Eve's global release switch remains authoritative.

## Configuration

1. Apply the Supabase migrations and verify the `notification_record`
   retention category, service-only RLS, and the guarded notification
   commands (`20261218020150`).
2. Email is closed for now. Core has no mail sender of its own, and an
   organization's Resend connection is never used for Eve, so every email
   notice that comes due ends as a terminal failure with the reason
   `platform_sender_unavailable`, before the policy is asked, so it uses none of
   the hourly limit below. The platform's sender arrives with task 2.1a of the
   change `add-eve-email-discord-notifications`.
3. Add `EVE_DISCORD_WEBHOOK_URL` only to the Eve runtime environment. Use an
   `https://discord.com/api/webhooks/...` URL; it is never persisted.
4. In Mission Control, enable the recipients who should be told, then enable
   and resume only the intended channel.
5. Keep the global release switch off until the #437 launch checklist passes.

## Safety and operations

- Only a platform operator can be a recipient, and only while they hold a live administrator row in the organization, have a current sign-in address, and have notices enabled without opting out (`20270312004000`, an interim rule until task 2.1b moves recipients out of the organization's settings). The settings screen lists nobody else, and neither the command nor a direct write stores anyone else. The delivery worker asks again when it takes up a notice: one whose recipient no longer qualifies ends `cancelled` with the class `recipient_ineligible`, and the audit event `notification.delivery_suppressed` gives that reason.
- Discord receives high/critical events by default, with rich details off.
- Pause or disable a channel before rotating provider credentials.
- Inspect delivery state and #419 audit events in Mission Control. The delivery
  list shows whether a notice failed; the audit history gives the reason. Stored
  provider outcomes are classifications only; no response body is retained.
- Retryable failures use exponential backoff and stop after three attempts or
  envelope expiry. A one-minute static Eve schedule lists the due records of
  every organization and claims each one once, through the record itself.
- `EVE_GITHUB_TENANT_ID` decides two things: it turns the sweep on, and it
  names the one organization whose Discord records the webhook serves (below).
  Any spelling of the id turns both on alike; case and surrounding spaces do
  not matter. Each record is served under its own organization: that
  organization's channel settings, session, policy consult and audit
  identity. An organization gets a delivery only from a record of its own,
  with its own channel enabled and not paused.
- `EVE_DISCORD_WEBHOOK_URL` is the Discord channel of the organization that
  `EVE_GITHUB_TENANT_ID` names, and of no other. Another organization's
  Discord record is never posted: it ends as a terminal failure with the
  reason `discord_channel_of_another_organization`, which names no content,
  is audited in that organization, and is not listed again.
- Organizations take turns. The due list takes every organization's most
  severe due record first (the oldest among equals), then each one's second,
  and so on; the expired list takes each one's oldest first. One
  organization's backlog cannot hold up another's records.
- The hourly limit of 120 deliveries (`operator-notifications`) is kept per
  organization, not once for the platform: each organization's deliveries
  are counted in its own hourly window, through the policy consult made under
  that organization. When one organization has used its hour, its next
  records wait for the next window (`20261223040000`): the consult answers
  the seconds left in the window on the database's clock, and each record is
  deferred by that many seconds, unsent, not suppressed and with no attempt
  counted. When the window opens, that organization's more severe records go
  first. A record whose delivery time ends before then is not sent. Every
  other organization's records are still sent.
- The monitor's enqueue writes through two guarded commands anchored on the
  finding it stored (`20261223020000`): the organization is the finding's,
  never an argument. They write the organization's two channel settings
  where they are missing (disabled and paused, with the finding's policy
  version; turning a channel on in Mission Control writes the current
  version) and one record per destination, due at once, its delivery deadline
  and retention set on the database's clock. The service key can only read
  records.
- Listing, claiming, the delivery deadline and the timing of a retry or a
  deferral are decided on the database's clock. A claim answers the seconds
  left to the record's delivery deadline; the worker measures the rest on its
  own monotonic clock from the moment it asked, and does not send a record
  whose time is used up. A retry or a deferral is a delay of whole seconds,
  from one second to one day, that the database adds to its own clock; a
  retry is never due before the database's clock has passed. A worker whose
  wall clock is wrong lists, claims, sends and retries the same records at
  the same times.
- The retention run (`20261223010000`) serves replay artifacts, audit events,
  run summaries and notification records one per call, each under its own
  organization, and records of no organization in one step of their own; one
  step's failure never stops the others, and the run's result names each step
  that failed and, within a step, each record or artifact that failed, by its
  id, with the cause and nothing of its content. Audit events and run
  summaries take turns within the record step's time budget. A run summary
  carries its initiator's organization, kept when the initiator's login is
  deleted, and a hold on it is set through that organization.
- The notification step removes expired records one per call within a time
  budget, reports how many it listed and expired and whether any remain
  (`remaining` is yes or no, not a count), and writes one `records.expired`
  lifecycle row per record in the record's organization.
  An expiry takes the lock a category hold takes, waiting at most two
  seconds, so a hold and an expiry cannot cross. It never waits on a record
  another transaction holds: that record is answered busy, left as it was,
  and listed again by the next run.

## Before the release

The release turns the sweep from one organization to all of them. Before it,
check which organizations already have a channel enabled and not paused
(`eve_notification_channel_configs` with `enabled` true and `paused` false).
Each of them starts to receive deliveries from its own due records, and only
the organization that `EVE_GITHUB_TENANT_ID` names can use Discord. Pause any
channel that should stay quiet until its organization is ready.

## Rollback

Pause and disable both channels first, then remove the Discord environment
secret. Existing records remain under #424 retention/hold policy and cannot
trigger delivery while the channel or global governance gate is closed.
