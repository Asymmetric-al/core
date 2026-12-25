# ADR-0240: Agents as First-Class Users — Remote MCP Server, Agent-Native CLI, Dual AI Provisioning, and Risk-Tiered Configurable Autonomy

**Status:** Accepted (2026-11-30 founder ruling). Records target product and architectural intent across `platform-product-intent`, `platform-boundaries`, `platform-surfaces`, Phase 31 (`platform-api`), and Phase 40 (`data-stewardship-ai`); does not claim runtime implementation. Tracking issue: [AL-2898](https://github.com/Asymmetric-al/core/issues/2898).

## Context

Core was initially designed around AI as an occasional in-app helper (Phase 21 D10 receipt extraction, Phase 22 D16 public-page drafting, and a late Phase 40 AI Operator Workbench) where every AI-prepared mutation stopped unconditionally behind a human approval gate (`ADR-0238`, earlier `platform-product-intent` / `platform-boundaries` text).

Modern missions operations and frontier AI agent ecosystems have shifted decisively:

1. **Agents are becoming first-class users alongside staff, missionaries, and donors.** Very capable external agents (Claude Code / Claude Desktop, ChatGPT / Codex, T3 Code, Cursor, Gemini CLI, and future autonomous multi-step agents) increasingly perform complex research, reconciliation, drafting, donor stewardship, and operational coordination on behalf of authorized people.
2. **Subscription vs. BYOK reality in hosted multi-tenant SaaS.** Local desktop harnesses (such as T3 Code) can leverage a user's personal AI subscription because they execute official first-party local clients on the user's own machine. In contrast, major frontier providers (including Anthropic and OpenAI) prohibit third-party hosted cloud SaaS servers from proxying or scraping consumer subscription OAuth logins (Claude Pro/Max, ChatGPT Plus/Pro), enforce bans against misrepresented clients, and apply different consumer data-retention/training policies than commercial API or enterprise agreements.
3. **Bolt-on AI fails smart agents.** If AI access is bolted on late in Phase 40 as a separate privileged lane or over bloated human-only web routes, agents hit fragile screens, interactive prompts, unbounded payloads that exhaust context windows, non-idempotent retries that double-post money or email, and confused-deputy prompt-injection vulnerabilities.

Core must therefore treat **AI agents as first-class users at the platform's foundation** — cleanly supporting both **bring-your-own-subscription external agents** and **tenant BYOK in-app AI**, built over one non-bypassable domain command and projection spine with modern protocol, CLI, security, and configurable autonomy standards.

## Decision

### 1. Dual AI Provisioning (100% Provider-ToS-Compliant, Zero Platform Inference Tax)

Core supports two clean, complementary ways for an organization and its people to bring their own AI:

1. **Outside-in ("Bring your own subscription / bring your own agent" via Core Remote MCP Server & CLI):**
   - Staff, missionaries, and donors run their own subscription-backed or local/enterprise agent (Claude Desktop, Claude Code, ChatGPT/Codex, T3 Code, Cursor, Gemini CLI, or future autonomous agents) and connect it directly to Core through Core's **Remote Multi-Tenant MCP Server** or **Agent-Native CLI (`asym`)**.
   - Core never proxies, stores, or spoofs consumer AI subscription logins on Asym cloud servers. Users keep their own AI subscription; Asym carries zero third-party inference cost and zero provider-ToS risk.
2. **Inside-out ("In-app Core AI features"):**
   - Built-in web features (Phase 21 D10 expense receipt extraction, Phase 22 D16 public-page writing and English translation help, Phase 40 AI Operator Workbench) continue to use **Tenant BYOK API keys** through `ADR-0099`'s purpose-routed `AI Provider Connection` / `Credential Revision` / `Capability Binding Version` foundation (OpenAI, Anthropic, Google Gemini, Amazon Bedrock, Google Vertex AI, OpenRouter, or compatible commercial endpoints).
   - Where a frontier provider officially sanctions third-party SaaS OAuth or enterprise-linked credit connections under commercial data-handling terms, Core MAY adopt that official provider connection path without weakening Phase 10 privacy or egress ceilings; Core MUST NOT spoof or proxy consumer subscription OAuth tokens.

### 2. One Canonical Typed Command & Projection Spine

Web UIs (Mission Control, Donor Portal, Missionary Workspace, Public Sites), the **Remote Multi-Tenant MCP Server**, the **Agent-Native CLI (`asym`)**, and the **Platform REST/GraphQL API** (`Phase 31`) MUST all execute through the **same canonical server-side domain commands and role-scoped projections**:

- Every domain phase registers its typed read projections and mutating commands once into the shared command registry with JSON Schema (`2020-12`) input and output schemas.
- Agents NEVER receive raw database access, raw Payload CMS admin access, service-role bypasses, or a separate privileged execution lane (`ADR-0238` core invariant preserved).
- This foundation ships with **Phase 31 (`platform-api`)** rather than waiting until Phase 40, and every new capability automatically becomes MCP- and CLI-accessible upon domain qualification (what qualifies: see Amendments, 2026-12-25).

### 3. Remote Multi-Tenant MCP Server (2026 MCP Specification Standards)

Core provides a governed, stateless **Remote Multi-Tenant MCP Server**:

- **Transport & Routing:** Uses the **MCP Streamable HTTP** transport (not legacy HTTP+SSE) hosted **100% on each organization's own home domain** (`https://<tenant-home-domain>/api/mcp` alongside `https://<tenant-home-domain>/api/v1`, with RFC 9728 discovery at `https://<tenant-home-domain>/.well-known/oauth-protected-resource`) — zero `asymmetric.al` or `asymmetrical.org` tenant hostnames, fully aligned with `adopt-tenant-owned-domains`, and zero in-memory cross-request tenant state.
- **Authorization (OAuth 2.1 Resource Server — Lean Modern Baseline):**
  - Enforces **OAuth 2.1 + PKCE**, **RFC 9728 (Protected Resource Metadata)**, **RFC 8414 / OIDC Discovery**, **RFC 8707 (Resource Indicators)** audience binding locked to the tenant home endpoint so tokens cannot replay across hosts, **short-lived access tokens (15–60 min) with rotating refresh tokens**, standard **`act` claim attribution** (`sub` = delegating human owner, `act` = agent/token ID), **Client ID Metadata Documents (CIMD)** for verifiable client host identity, and rate-limited **RFC 7591 (Dynamic Client Registration)** with tenant admin controls over allowed clients and **Enterprise-Managed Authorization (EMA)** readiness for SSO tenants.
  - Supports **incremental step-up authorization (RFC 9470 / MCP `insufficient_scope` `403` + `WWW-Authenticate` scope challenges)** so agent tokens begin least-privilege instead of requesting broad upfront `admin:*` grants, plus **instant cascading revocation** whenever the delegating human's role narrows or a kill switch fires.
  - **Intentional anti-overengineering boundary:** Core enforces dollar caps, rate limits, and live human ceilings server-side in Postgres (`Phase 12 PDP` + `tenant_guard` NHI execution) and stages approvals via Mission Control + MCP Elicitation (for donors and missionaries see Amendments, 2026-12-25) — intentionally omitting SPIFFE/mTLS workload PKI, OpenID CIBA backchannel push infrastructure, and experimental IETF draft `RAR`/`DAAP` token extensions. _(Optional DPoP / RFC 9449 sender-constraining may layer onto the same token endpoint once major MCP clients adopt it.)_
- **Agent-Legible Tool Contracts:**
  - Every tool declares standard **`ToolAnnotations`** (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), JSON Schema **`outputSchema`**, and machine-readable **`structuredContent`**.
  - Supports **progressive tool discovery** (searchable capability catalog rather than dumping hundreds of schemas into context upfront), **field masks**, and **clamped keyset pagination** (e.g., bounded page sizes with opaque `next_cursor`) to preserve context-window efficiency.
  - Supports **MCP Elicitation (`input_required`)** for interactive parameter clarification or human-in-the-loop confirmation.
  - Supports **MCP Tasks (`io.modelcontextprotocol/tasks`)** for long-running asynchronous operations (reconciliations, batch validations, imports, document runs) using high-entropy, tenant- and principal-bound durable task handles (`working`, `input_required`, `completed`, `failed`, `cancelled`) re-authorized on every poll/cancel request.
- **Confused-Deputy & Prompt-Injection Defenses:**
  - `tenant_id`, `legal_entity_id`, acting principal, and `EffectiveAccess` are derived strictly from the validated OAuth token and Phase 12 PDP on every JSON-RPC call — never from model-supplied arguments.
  - Untrusted external text (inbound email, Support Hub threads, donor notes, public form submissions, uploaded receipts/files, imported rows) is structurally demarcated as untrusted data and can never confer authority or bypass policy gates.

### 4. Agent-Native CLI (`asym`) & Official Agent Discovery Pack (`SKILL.md` / `llms.txt`)

Core ships an official **`asym` CLI** engineered specifically for autonomous agent loops as well as human operators and scripts:

- **Non-interactive by default:** Never blocks on stdin prompts, interactive confirmation traps, or surprise browser popups during non-interactive execution; fails fast with structured JSON on `stderr` including an actionable `suggestion` field.
- **Deterministic structured output & exit codes:** Universal `--json` / NDJSON output, `--fields` projection masks, clamped keyset pagination, and reserved exit codes (`0` success, `2` invalid arguments/validation, `10` authentication required, `12` permission/scope denied, `15` approval required / HITL staged, `20` resource not found, `30` conflict / stale revision, `40` rate-limited / transient retryable).
- **Safe execution primitives:** Mandatory **`--dry-run`** on every mutating command returning an exact structured before→after diff/impact preview, and mandatory **idempotency keys** (`--idempotency-key` / two-phase reservation ledger) on every mutating CLI command and MCP tool so agent retries never double-post gifts, double-refund, or duplicate outbound messages.
- **Progressive self-discovery:** `asym schema <command>` introspection, `asym tools search <query> --json`, published `llms.txt`, and an official Core **`SKILL.md` agent onboarding pack** teaching Claude Code, Codex, T3 Code, Cursor, and future agents Core's exact workflows, guardrails, and domain vocabulary.
- **Auth:** `asym auth login` (OAuth 2.1 PKCE / device flow) issuing short-lived, refreshable, immediately revocable scoped agent tokens — never long-lived ambient super-admin keys.
- **Async & Event Primitives for Future Autonomous Agents:** Signed, typed Phase 31 webhooks and resumable async job handles allow future always-on agents to subscribe to authorized domain events, wait safely on long-running work, and reconcile state deterministically.

### 5. First-Class Agent Identity & Live Safety Ceilings

Every external or in-app agent acts as a **first-class attributed principal** built directly on Phase 12 Non-Human Identity (NHI):

- Every audit event records both the **agent/token identity** (`acted_by_agent` / `token_id`) and the **delegating human owner** (`human_owner_id`) — distinct from direct human clicks and never masquerading silently as a raw human action.
- Effective authority on every request is the **live intersection** of:
  1. The agent token's granted scopes and autonomy policy,
  2. The delegating human's live permissions (`Phase 12 EffectiveAccess` — revoking or narrowing the human's role immediately revokes or narrows their agents),
  3. **Phase 3 role-scoped field projections** (a missionary's agent sees only that missionary's permitted micro-CRM scope, never sibling split lines or other missionaries' supporters), and
  4. **Phase 10 restricted-worker & member-care safety firewall** (restricted/high-risk/member-care content is stripped or blocked server-side before leaving to remote models or external agents unless explicitly cleared under an eligible zero-retention policy).

### 6. Risk-Tiered Autonomy by Default — Configurable per Tenant and per Agent Token

Rather than locking Core forever to draft-only AI or exposing unguarded autonomous execution, Core adopts **risk-tiered autonomy by default**, configurable at both the **organization (tenant)** level and the **individual agent token** level:

| Risk Tier                                     | Scope of Operations                                                                                                                                                                                                                        | Default Posture                                                                                                                                                                                                                                                    | Tenant / Agent-Token Configurability                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Tier 1 — Read & Draft**                     | Scoped reads, search, reporting, reconciliation checks, `--dry-run` previews, and creating drafts (draft emails, draft Ministry Updates, draft expense claims, draft offline gift batches, draft workflows, suggested duplicate merges)    | **Immediate execution** within granted scopes                                                                                                                                                                                                                      | Tenant or token may narrow to read-only or specific domains                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Tier 2 — Routine Low-Risk Mutations**       | Scoped everyday operational updates (creating/updating tasks, logging touchpoints, tagging/categorizing, updating permitted direct-supporter contact details within Phase 3 / `REQ28-R08` scope, updating non-restricted editorial drafts) | **Direct execution** when the agent token holds the scope, with `--dry-run` support, mandatory idempotency key, and `acted_by_agent` audit                                                                                                                         | Tenant may tighten any Tier 2 action to require HITL approval per org or per token                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Tier 3 — High-Risk & Irreversible Actions** | Issuing Stripe refunds, posting financial corrections or offline gift batches, approving expense disbursements/payroll exports, sending external donor emails or bulk campaigns, publishing restricted content                             | **Staged for HITL confirmation / MCP Elicitation** by default (`exit 15` / `approval_required` handle with exact before→after diff and 1-click approval in Mission Control or interactive MCP elicitation; for donors and missionaries see Amendments, 2026-12-25) | Granting, widening, or manually re-issuing/rotating any Tier 3 autonomous agent grant or credential in Mission Control **requires fresh human proof (`adopt-tenant-owned-domains` Ruling 9)**; automatic OAuth 2.1 access-token and refresh-token rotation within an already-active, unrevoked, non-expired grant's bounded TTL is explicitly excluded so unattended Tier 3 agents remain operable until expiry or revocation. Once granted, the OAuth 2.1 token (not a browser cookie) may execute only its explicitly granted operational Tier 3 actions within bounded scopes, per-action and daily dollar caps, rate limits, expiry, and an instant kill switch — still subject to org financial approval policies (`one_approver` / `separation_of_duties` / dollar thresholds) |

**Permanent Non-Negotiable Safety Floors (never toggleable by tenant or agent token):**

- Tenant and immutable Legal Entity isolation;
- Live human-owner capability ceiling (an agent can never exceed its delegating human's live permissions);
- **Permanently human-fresh-proof-only security control plane (never delegable to unattended Tier 3 autonomy):** payment-account changes, domain changes, role/permission/agent-autonomy policy changes, and bulk PII exports (`adopt-tenant-owned-domains` Ruling 9);
- Phase 3 permanent non-toggleable field-projection floors (payment credentials, Stripe/processor IDs, raw bank decline codes, anonymous donor identities, cross-missionary/sibling split lines, indirect church-remittance member contacts, staff/member-care notes on missionary scope);
- Phase 10 restricted-worker and member-care egress firewall;
- Platform-wide baseline policy widening (`ADR-0211` distinct-human approval; `ADR-0228` platform-operator boundary);
- Append-only financial ledger immutability and complete `acted_by_agent` (`act` claim) + `human_owner` (`sub` claim) audit logging.

## Consequences

- **Future-proof for frontier autonomous agents:** Very smart future agents can discover Core via `SKILL.md` / `llms.txt` / MCP `tools/search`, authenticate safely via OAuth 2.1 + PKCE, simulate mutations with `--dry-run`, execute idempotently, handle long-running async work via MCP Tasks and signed webhooks, and earn broader scoped autonomy over time under tenant-controlled budgets, caps, and kill switches.
- **No provider-ToS trap or inference tax:** Ministries can use their existing Claude/ChatGPT/Codex/Gemini/T3 Code subscriptions immediately via Core's Remote MCP Server and `asym` CLI while using Tenant BYOK API keys (or officially sanctioned enterprise OAuth) for in-app AI features.
- **Replaces blanket "every AI mutation must wait for approval":** Amends `ADR-0238`, `platform-product-intent`, `platform-boundaries`, and `Phase 40` from rigid draft-only AI to risk-tiered, tenant- and token-configurable autonomy while keeping the zero-separate-privileged-lane and human-owner-ceiling invariants intact.
- **Incremental delivery starting in Phase 31:** Every new domain capability registers typed, dry-runnable, idempotent commands once into Core's shared command registry so Web UI, REST/GraphQL, Remote MCP Server, and `asym` CLI stay permanently congruent without building four parallel APIs.

## Amendments

### 2026-12-25: three points that the first slices need (AL-2898)

- **An agent works with a stored credential of its own,** also while its owner is
  not signed in. It is the short-lived access token of section 3, and the
  database checks it on every request
  ([ADR-0224](./0224-caller-token-server-lanes-and-sql-commands.md), amendment of
  the same day). Decided by the owner on 25 December 2026.
- **What "domain qualification" means in section 2.** A capability qualifies for
  agents when its entry in the command registry opens it to them. Every entry
  must say whether agents may use it, and an entry without that decision does not
  compile. The registry works this way since pull request
  [#3841](https://github.com/Asymmetric-al/core/pull/3841). "Every qualified
  domain command" in the platform-surfaces contract means the same.
- **Donors and missionaries confirm where they work.** Sections 3 and 6 name
  Mission Control, which they don't use, as the place to confirm what an agent
  prepared. For that confirmation the donor portal and the missionary workspace
  take its place, and staff cannot confirm for them. MCP elicitation stays as
  those sections have it. Where their agents get a Tier 3 grant is not decided
  here. Source: the
  [plan for the agent-native foundation, section 4.3](../plans/agent-native-nonprofit-foundation/implementation-plan.md).

## Related Decisions

- [ADR-0099 — Claim-level expense truth and purpose-routed tenant AI](./0099-claim-level-expense-truth-and-purpose-routed-tenant-ai.md)
- [ADR-0133 — Source-bounded Public Page writing assistance](./0133-source-bounded-public-page-writing-assistance.md)
- [ADR-0209 — Static field policies and subtract-only projection](./0209-static-field-policies-and-subtract-only-projection.md)
- [ADR-0211 — Distinct human approval for projection widening](./0211-distinct-human-approval-for-projection-widening.md)
- [ADR-0224 — Human server work runs on the caller's token](./0224-caller-token-server-lanes-and-sql-commands.md)
- [ADR-0238 — An AI assistant has no lane of its own](./0238-ai-assistance-has-no-lane-of-its-own.md)
- Canonical OpenSpec: `openspec/specs/platform-product-intent/spec.md`, `openspec/specs/platform-boundaries/spec.md`, `openspec/specs/platform-surfaces/spec.md`
