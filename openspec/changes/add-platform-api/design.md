# Design: Platform API, Webhooks And Connector Framework

## Context

Phase 31 provides the single governed integration, assistant, AI-connection, webhook, and connector foundation for Asymmetric.al. The canonical specification is [Phase 31 — Platform API, Webhooks & Connector Framework](../../../docs/prds/sitestacker-parity/phase-31-platform-api.md) (12 parts and 4 annexes, published as [AL-4227](https://github.com/Asymmetric-al/core/issues/4227)), carrying out founder decisions D1–D24 (29–30 December 2026) and the two confirmed testing places (31 December 2026). Story-to-ticket ownership and cross-ticket join points live in [`story-ownership-and-joins.md`](../../../docs/prds/sitestacker-parity/phase-31-platform-api/story-ownership-and-joins.md).

Baseline reality (`develop` at `5005aa3876dc7882b69d86a3e0c1294f82aa28f8`): nothing in Phase 31 is live. Merged infrastructure provides agent service-account tables, consent/token exchange commands, administrator-only `/settings/agents` pages, OAuth routes on Asym's host, rate-limit counters (`60/min`, `2` concurrent per agent, `5` concurrent per tenant), and a three-entry accounting command registry—all fenced behind `AGENT_CONNECTIONS_ENABLED=false`. Existing code restricts agent ownership to administrators, lacks the D3 approval record, lacks the D1 monthly giving calculation/page, lacks the `#2123` shared credential store, lacks the `"Keep out of AI"` mark, and lacks public API/webhook delivery.

## Goals

- Enforce one non-bypassable command, permission, privacy, and audit boundary across screens, Remote MCP, in-app AI, automations, `asym`, and (post-D7) REST APIs and webhooks.
- Deliver practical early value in safe increments: monthly giving page → staff AI assistants (Claude & ChatGPT Business) and ministry AI chat → one new draft web page → team-scoped giver look-ups/lists and Gemini → connection register and newsletter bridge → automation supplies → `asym` → D7-gated ministry programs.
- Make every connection's real state honest (`connected`, `accepted`, `delivered`, `synchronized`, `completed`, and `unknown` kept distinct), make stopping easier and faster than starting, and guarantee everything works without AI.
- Keep zero secrets in browsers, logs, job payloads, or error messages, and preserve strict Tenant and Legal Entity isolation on every path.

## Non-Goals

The proposal's non-goals govern: no arbitrary scripts/SQL/HTTP nodes, no pasted workflow secrets, no Payload API keys/MCP plugin, no general GraphQL API, no app marketplace, no Git connection (ADR-0243), no Twenty CRM restoration, no server-side proxying of consumer AI subscriptions, and no building of ministry-brought program endpoints before D7's observed ministry job.

## Decisions

### 1. One typed command and projection registry in code

- **Deciding principle and outcome:** Security, single ownership, and zero surface drift (CS4, CS5; `platform-boundaries` — each fact has one owner).
- **Choice:** Extend `packages/api/src/command-registry/` as the sole typed registry for every read and write callable by pages, MCP, REST, `asym`, in-app AI, and automations. Each entry carries stable name, version, plain title/description, read/write mode, exact capability, JSON Schema 2020-12 input/output schemas, risk tier (`reads and drafts`, `everyday`, `serious`, `people only`), idempotency/undo metadata, side effects, rate/page limits, owning domain, explicit allowlisted output projection, and five independent boolean eligibility flags (outside AI app, Asym's own AI, AI-company egress, automation step, ministry program) that default to `false` and fail compilation if omitted.
- **Alternative rejected:** Separate tool registries for MCP, Workflow Studio, and REST, or auto-exposing database/Payload models. Rejected because parallel registries drift on permissions, privacy, and field redaction.
- **Evidence that would change this decision:** None for single-registry governance; module organization inside `packages/api/src/command-registry/` remains a builder implementation choice as entry count grows.

### 2. Verified active home domain for doors; Asym host for sign-in and consent

- **Deciding principle and outcome:** Anti-phishing and strict tenant isolation (D4, CS1, CS2, ADR-0240, item 61 of `#2877`).
- **Choice:** Serve `/api/mcp`, `/api/v1`, and `/.well-known/oauth-protected-resource` exclusively on the organization's verified active home domain, with no Core-domain fallback for organizations without one. Serve OAuth 2.1 + PKCE (`S256` only), RFC 8414 metadata, consent, and token exchange strictly on Asym's own Mission Control host, issuing audience-bound (`RFC 8707`) opaque tokens stored as digests. Programs identify themselves via checked published client metadata documents (CIMD) or admin-created IDs; RFC 7591 dynamic client registration is not built unless ratified (`#4324`).
- **Alternative rejected:** Core-hosted fallback URLs for orgs without custom domains, or tenant-hosted sign-in pages. Rejected because Core fallback URLs mix tenant audiences/cookies and tenant-hosted login exposes passwords on customer domains.
- **Evidence that would change this decision:** An explicit founder ruling reversing D4 if verified-domain onboarding proves a hard blocker for pilot ministries.

### 3. In-Asym confirmation enforced by app and database; first write is one new draft page

- **Deciding principle and outcome:** Non-delegable human consent and resistance to prompt injection (D5, D6, CS6, CS12, CS17).
- **Choice:** Prepared changes that require confirmation are stored as waiting requests in Asym; assistants hold only a prepare command, never an execute command. Approval counts only in the Asym app where the acting person works (Mission Control for staff, Donor Portal for givers, Missionary Workspace for missionaries), verified by both application and database constraints; MCP elicitation may clarify parameters only. The first permitted write is saving one new plain-text draft of an ordinary web page via Web Studio (Phase 23) with idempotency keys, link/contact-detail refusal, a five-draft cap per person, and human-only publication.
- **Alternative rejected:** Approving mutations through chat/MCP elicitation, email, or SMS, or allowing assistants to edit/publish existing pages. Rejected because outside channels cannot safely prove user intent against prompt injection or account takeover.
- **Evidence that would change this decision:** None for in-Asym confirmation; subsequent write actions after new draft pages require individual founder approval and tests (`#4266`, `#4324`).

### 4. Monthly giving page built early under Phase 33's first approved definition

- **Deciding principle and outcome:** Real user utility without AI, and one financial truth across Finance, Reports, assistants, and chat (D1, D2, CS9, CS15).
- **Choice:** Phase 33 defines its first standard report—two finished calendar months compared by fund and currency, using the gift date fixed by the books in the Legal Entity's time zone, money received after refunds, and fund amounts excluding giver-covered fees—and Phase 31 builds this one page early. One shared database calculation feeds the page, its non-AI plain summary, outside AI apps, and the staff chat, applying board-label allowlisting, silent exclusion of protected workers/unreviewed safety levels and small groups (`< 5` givers, `>= 50%` single-giver share, `< 5` missionaries on the optional combined support line), and `"Total of the funds shown"` only.
- **Alternative rejected:** Waiting for full Report Studio (Phase 33), letting assistants query raw donations, or showing a grand total of all giving. Rejected because grand totals leak hidden funds by subtraction and raw queries diverge from Finance.
- **Evidence that would change this decision:** Measured finance-worker trials showing whether staff connect assistants or prefer pasting, and founder confirmation of small-group thresholds/rounding before real figures open (`#4240`).

### 5. One shared AI gateway, ministry-owned AI accounts, and explicit reading ceilings

- **Deciding principle and outcome:** Tenant control, privacy defense-in-depth, and deterministic-first operations (D8–D13, D20–D23, CS9, CS11, CS15–CS17).
- **Choice:** All in-Asym AI invocations route through one server gateway (`packages/api`) requiring a named purpose, registry entry, payer, monthly budget/limit, approved provider/route, and passing evaluation. Daily AI runs on the ministry's connected AI account (OpenRouter connect button and Vercel key first; Claude connect button only after provider terms and founder approval). Staff chat begins on the monthly giving page with deterministic figure injection and zero persisted chat text. Outside-AI giving visibility uses subtract-only ceilings (`Nothing`, `Totals`, `One giver`, `Lists`) beside Phase 12's additive rights. Phase 31 builds the `"Keep out of AI"` mark under Phase 10 rules; health-bearing notes and applications stay closed until legal and provider route clearance passes (`#4297`).
- **Alternative rejected:** Per-feature AI SDK calls, Core-paid daily AI, or storing chat transcripts by default. Rejected due to fragmented privacy enforcement, uncontrolled platform cost, and unnecessary sensitive data retention.
- **Evidence that would change this decision:** Staff trials comparing plain summary, quick buttons, and chat before opening chat (`#4286`), and legal/provider clearances for note/application routes.

### 6. Build vs. adopt: reuse Core foundations, one credential store, Inngest delivery, D7 gate

- **Deciding principle and outcome:** Avoid maintaining three unrelated infrastructure products while keeping tenant data under Asym custody and five-year maintainability (D7, D18, D24; Build decisions 4, 34, 40–45).
- **Choice:**
  - **Asym-issued credentials:** Extend Core's merged OAuth 2.1 / digest-stored token implementation (never outsource Asym's own auth authority).
  - **Third-party credentials:** Reuse the single write-only encrypted credential store built first by `#2123`, using envelope encryption bound to `(tenant, company, account, permission, purpose, revision)` with key-rotation overlap and immediate revocation—retiring ad hoc secret storage patterns for all new connectors.
  - **Webhook delivery and durable jobs:** Use Core's existing Inngest + dispatch-ledger durable job infrastructure with identifier-only payloads, Standard Webhooks signing (HMAC-SHA256 over `id.timestamp.rawBody`), and bounded retries (`default`). External delivery/auth vendors (e.g., Svix, Nango) require explicit founder approval because they hold ministry data.
  - **D7 gate:** Specify `/api/v1`, outbound ministry webhooks, org API credentials, and personal keys now, but defer building them until a real ministry names an observed job. Asym-run links and connections (MCP, ministry AI, newsletter bridge, calendars/mail, Missionary Support Feed) proceed on their own order.
- **Alternative rejected:** Adopting Svix or Nango upfront, or building full public REST + webhooks before observing a real ministry job. Rejected due to data-residency/vendor-lock-in risk and speculative engineering before real demand.
- **Evidence that would change this decision:** Sustained delivery volume/operational burden justifying a founder-approved external webhook broker, or a real ministry job opening Step 9 (or the 1 July 2027 founder check-in).

### 7. Unified outside-record link carrier across Phases 4, 9, 30, and 31

- **Deciding principle and outcome:** Single source of identity truth and zero competing link stores (ADR-0001, Phase 30 D9, Build decision 36, Annex B T39/K23).
- **Choice:** Standardize one five-part source namespace `(tenant_id, environment, source_system, installation_or_account_id, mode [live|test])` plus `(record_family, external_id, binding_role)` on the generalized `public.crm_record_links` carrier (under Phase 4/9 schema ownership, direct staff writes already revoked), written solely through one server-side, typed, audited, append-only owner command (`recordExternalRecordLink`, behind Phase 30's `bindingCommand.record` port). Financial processor/accounting IDs stay with their financial owners; Missionary Support Feed substitute IDs stay subscription-scoped inside Phase 31; WP13's `private.import_bindings` is reconciled or migrated behind the single lookup before live writes open.
- **Alternative rejected:** Letting Phase 30 and Phase 31 each create separate external-ID tables or writing directly to legacy Twenty columns. Rejected because split stores create duplicate people across imports and connectors.
- **Evidence that would change this decision:** Confirmed by the founder on 2026-12-31 (`#4230` / PR `#4328`); exact physical column naming remains owned by the Phase 4/9 generalization migration.

## Affected Surfaces, Packages, Routes And Stores

- **`apps/admin`:** `/settings/agents` integrated into **Integrations & Agent Access**; **AI features** settings page; monthly giving report and setup in Reports; Needs attention entries for drafts, waiting changes, lists, mailings, and broken connections; `"Get help"` and help-request queue; staff chat panel. Thin route handlers only.
- **`apps/donor`:** Home-domain doors `/api/mcp`, `/api/v1/*`, `/.well-known/oauth-protected-resource`, `llms.txt`, and `SKILL.md` (with `api`, `mcp`, and `.well-known` path segments reserved against CMS pages); donor-portal three-state email preference display (coordinated with Phase 32).
- **`packages/api`:** Extended command/projection registry (`src/command-registry`), agent approvals/connections/audit (`src/agents`, `src/oauth`), monthly giving query, shared AI gateway, connection register & health monitor, outbound SSRF-safe HTTP client, inbound webhook receiver, Standard Webhooks dispatcher, Missionary Support Feed compositor, help-request service, and retention cleanup jobs.
- **`packages/auth`:** New fine-grained capabilities (monthly giving read, AI connection/limits/chat/notes/keep-out-of-AI, assistant approval—never one `"manage AI"` key), subtract-only outside-AI ceiling evaluation beside Phase 12's additive rights, and home-domain door allowlisting without leaking session cookies.
- **`packages/database`:** Migrations for Phase 31 records listed in the Phase 1 ownership matrix (all carrying `tenant_id`, `environment`, composite same-tenant FKs, `FORCE RLS`, command-only access, and explicit retention/deletion order), plus route-backed query hooks.
- **`packages/ui`:** Accessible `base-maia` Base UI components meeting WCAG 2.2 AA, keyboard-only operation, screen-reader announcements, and 320 CSS px layout.
- **`asym` CLI:** Standalone non-interactive CLI package consuming the same command registry and OAuth endpoints.
- **Providers & infrastructure:** Inngest (identifier-only jobs, shared clock), Postgres 17 / Supabase, OpenRouter / Vercel AI Gateway / Anthropic (ministry-owned AI accounts), newsletter provider (Constant Contact or first ministry's provider after signed agreement), Google/Microsoft (`#2123`–`#2125`), and external health/help endpoint available while Asym is down.

## Testing Seams And Verification Strategy

Two confirmed testing places (31 December 2026), with no new test runner:

1. **At Asym's doors (primary):** Real HTTP route handlers and real local Postgres 17 with every migration, real database roles, and two synthetic ministries, with third-party providers stubbed only at the network edge (slow, duplicate, 429, malformed, timeout). Covers `asym`, clock-driven jobs, and all 23 required proofs in [`phase-31-platform-api.md`](../../../docs/prds/sitestacker-parity/phase-31-platform-api.md#testing-decisions).
2. **On the pages (browser):** Playwright in Mission Control covering ask → approve → connect → allow → stop → repair → history across mouse, keyboard-only, and 320 CSS px with axe accessibility checks.
3. **AI and real-world trials before opening:** Deterministic AI evaluation sets per model/language (monthly chat, `#687` security cases with two real apps, prompt injection, help triage), real-app trials (Claude, ChatGPT Business, Gemini, OpenAPI/Standard Webhooks clients), and human usability trials with synthetic data just before opening each step.

## Migration, Compatibility And Rollback

- **Additive schema discipline:** Every database migration is expand-only, reversible in pre-use verification, and updates `docs/security/field-policies/manifest.json` and `docs/security/service-role-client-allowlist.json` whenever columns or service-role modules change.
- **Compatibility:** API date versioning (`YYYY-MM-DD`, default pinned per ministry/key, per-request header override, isolated downgrade transforms that never alter permissions or meaning) activates when D7 opens Step 9.
- **Rollback:** Global `AGENT_CONNECTIONS_ENABLED` and per-ministry per-part switches halt any surface immediately without schema rollback or data loss. Revoked connections remain recorded in the external revocation journal so backup restores never revive ended access.
