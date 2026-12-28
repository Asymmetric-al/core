# ADR-0037: Deliver Eve operator notifications from durable safe envelopes

- Status: Accepted
- Date: 2026-07-18
- Issue: #436

## Context

Engineering findings need durable platform-owner email and urgent Discord
awareness without allowing source content to choose recipients or leak raw
evidence. Delivery can fail or be retried, so a direct send from a monitor is
not sufficient.

## Decision

Normalize each finding into a strict, redacted envelope before channel
rendering. Supabase owns channel and recipient configuration, stable dedupe,
idempotency identity, delivery lifecycle, bounded attempts, expiry, and atomic
leases. Email recipients resolve only from current platform operators with an
enabled app-owned preference (ADR-0228, ADR-0241; amended 2026-12-22, see
Amendments). Email uses `@asym/email`; Discord uses a
server-only `EVE_DISCORD_WEBHOOK_URL` that is never stored.

Every enqueue and attempt rechecks current release, emergency, active-run,
channel, severity, policy-version, recipient, and budget state. Discord is
minimal by default and disables mentions. Only deterministic allowlisted fields
can appear in rich mode. Audit stores destination classes and safe provider
response classes, never secrets or raw provider payloads.

## Consequences

- Both channels ship disabled and paused, with no credential committed.
- A database trigger prevents non-platform-owner email configuration.
- Duplicate events converge on one durable record per destination and window.
- Crashed deliveries are reclaimed after a lease expires; retries are bounded.
- Mission Control exposes real safe state and platform-owner pause controls.

## Amendments

### 2026-12-22: Recipients are platform operators (ADR-0228, ADR-0241)

[ADR-0228](./0228-platform-operators-and-support-grants.md) replaced the `super_admin` role with an operator list, and [ADR-0241](./0241-eve-is-strictly-internal-platform-operator-engineering-bot.md)
makes Eve internal to Asym's platform operators. Since
[#3604](https://github.com/Asymmetric-al/core/pull/3604), Core checks the
operator list when accepting recipients and again before delivery. For now a
recipient must also administer the organization that holds the preference.
Eve email remains off until Core has its own verified sender
([task 2.1a](../../openspec/changes/add-eve-email-discord-notifications/tasks.md#2-destinations-and-rendering)).
_(Dated history:
the Decision originally said "current `super_admin` profiles".)_
