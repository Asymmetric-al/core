# ADR-0238: An AI assistant has no lane of its own; it acts on the token and tenant of the person it serves

**Status:** Accepted on 2026-11-17 by the owner's instruction to implement the
CRM, CMS and database plan ([AL-2688](https://github.com/Asymmetric-al/core/issues/2688)); **amended 2026-11-30** by [ADR-0240](./0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md) to adopt **risk-tiered autonomy by default (configurable per tenant and per agent token)** and first-class Remote MCP Server / `asym` CLI agent access while preserving the zero-separate-privileged-lane and human-owner-ceiling invariants; **amended 2026-12-25** ([AL-2898](https://github.com/Asymmetric-al/core/issues/2898)): an agent outside the app proves itself with a credential of its own, so "the token" in the title speaks of the assistant inside the app.

This records target intent. It does not say that anything is built; see the
[implementation record](../audits/core-crm-cms-database-implementation-record.md).

## Context

The accepted platform intent bounds an AI assistant by the authority of the user
who initiates it (`platform-boundaries`, "AI Assistant Authority Is Bounded By
The Initiating User"; `platform-product-intent`). The assistant runtime is
disabled by default today, and it has service-key call sites and SQL functions
that read `profiles.tenant_id`, which this plan removes.

## Decision

1. **No separate privileged assistant lane.** An in-app AI assistant or external
   agent (connected via Core's Remote MCP Server or `asym` CLI per `ADR-0240`)
   reads and acts strictly within the live authority ceiling of the human
   principal it serves (`Phase 12 EffectiveAccess` ∩ agent token scope ∩ active
   tenant/Legal Entity/assignment), through the same policies and the same
   canonical domain commands as that person. An external agent proves whom it
   serves with a stored credential of its own instead of that person's token, and
   its entries make the same checks as those policies and commands (amended
   2026-12-25, [ADR-0224](0224-caller-token-server-lanes-and-sql-commands.md),
   Amendments).
2. **Risk-tiered autonomy & dual attribution (`ADR-0240`, amended 2026-11-30).**
   Rather than holding every write unconditionally, Core applies risk-tiered
   autonomy by default (configurable per tenant and per agent token): Tier 1
   reads/search/drafts execute immediately; Tier 2 routine low-risk mutations
   execute directly within granted scope with `--dry-run`, idempotency keys, and
   audit; Tier 3 high-risk/irreversible actions stage for human-in-the-loop
   confirmation or MCP Elicitation by default and may only execute autonomously
   when explicitly enabled by tenant and agent-token policy (with dollar caps,
   rate limits, expiry, and instant kill-switch revocation, never weakening
   permanent safety floors). Every agent-initiated effect records both
   `acted_by_agent` / token identity and the delegating `human_owner` in the
   audit trail.
3. **The assistant's platform gates move to the operator list** (ADR-0228); its
   service-key call sites and `profiles.tenant_id` readers are classified and
   moved in WP4b.

## Consequences

- The database enforces tenant, Legal Entity, and role-scoped command
  authority; risk-tier HITL gating, per-token caps, and MCP/CLI step-up
  authorization are enforced at the server command and MCP gateway boundary
  (`ADR-0227`, `ADR-0240`).
- The first CRM/CMS database release builds this non-privileged authority lane
  and removes service-key bypasses; full Remote MCP Server, `asym` CLI, and
  configurable autonomy ship on top of the shared command registry starting in
  Phase 31 (`ADR-0240`).

## Source

- [Plan, section 5.3](../audits/core-crm-cms-database-target-architecture.md#53-what-enforces-the-boundary-by-caller)
  and [section 5.4](../audits/core-crm-cms-database-target-architecture.md#54-policies-and-commands)
  ("AI assistance has no lane of its own"), principle PR14 in
  [section 2](../audits/core-crm-cms-database-target-architecture.md#2-product-and-architectural-principles)
- Work package WP4b
- Related: [ADR-0224](0224-caller-token-server-lanes-and-sql-commands.md),
  [ADR-0228](0228-platform-operators-and-support-grants.md),
  [ADR-0240](0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)
