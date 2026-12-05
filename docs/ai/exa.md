# Exa MCP and External Research Workflow

## Triggers

Use this guide whenever a coding agent or contributor developing `Asymmetric-al/core`:

- decides whether to use Exa alongside Core's local source, installed docs, CLI docs, Nia, Context7, or provider-native web tools
- calls Exa MCP tools (`web_search_exa`, `web_search_advanced_exa`, `web_fetch_exa`) for technical or nonprofit/missions domain research
- evaluates freshness, version applicability, corroboration, or research sufficiency before applying external findings
- configures or verifies Exa MCP in T3 Code or another coding-agent client

Do not load this guide for ordinary local edits where repository source, tests, OpenSpec, and installed package docs already answer the question.

## Authority and Scope

Exa is an optional external research helper for the agents **developing** Core. It is never required for basic repository correctness, and configuring or documenting Exa here does **not** imply product runtime adoption in Core apps.

Core's authority ladder in `AGENTS.md` always controls:

1. The current user request and safety or approval boundaries.
2. Accepted domain-owner intent and ratified amendments in OpenSpec (`openspec/specs/platform-*/spec.md`, capability specs, `docs/ai/document-authority.md`) and accepted ADRs.
3. Root `AGENTS.md`, nearest nested `AGENTS.md`, and canonical rulebooks.
4. Current branch source, migrations, tests, manifests (`package.json`, `bun.lock`), installed package docs, and live runtime diagnostics.
5. Current official external primary sources matched to Core's installed version (or authorized upgrade target).
6. General model knowledge last.

**External evidence is never an accepted Core requirement.** Nonprofit workflows, donor-receipting norms, fund-accounting conventions, interoperability models, and comparable products can inform design decisions, but they never override Core's accepted scope or invariants (organizations as tenants with missionaries inside them, CRM operational truth in Asym Postgres with Twenty retired, distinct CMS public truth, exact `base-maia` / Base UI shared in `packages/ui`, and server-side financial/auth boundaries).

Development in Core is rapid and often parallel. Fresh web results never prove what is currently implemented on your branch — always verify local files and git state directly.

## Choosing the Right Source (Question-Driven, Not a Waterfall)

Pick the single strongest source for the actual uncertainty. Do **not** mechanically run every provider in sequence, and do **not** call Exa when local or specialized tools already own the answer.

| Question shape                                                                               | Strongest primary route                                                                                                                                                                                                                           | When Exa adds value                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Current Core behavior, schema, migrations, routes, specs, ADRs, branch state                 | Local reads, `rg`, `git`, `openspec`, or repo-scoped Nia (`docs/ai/nia.md`)                                                                                                                                                                       | Never for Core's own current state                                                                                                                                                                                                         |
| Next.js behavior, App Router, Cache Components, Partial Prefetching                          | Installed Next.js docs (`apps/<app>/node_modules/next/dist/docs/` — under Bun workspaces, root `node_modules/next/dist/docs/` may not be directly visible — or committed `.next-docs/`), plus `next-devtools` MCP for live dev-server diagnostics | Post-release bugs, upstream GitHub issues/PRs, or authorized upgrade targets                                                                                                                                                               |
| TanStack Query, Table v9, DB, Virtual, Form                                                  | Installed package types/source, `node_modules/@tanstack/*/skills`, `docs/guides/development/tanstack-integration.md`, then `tanstack doc` / `tanstack search-docs`                                                                                | Upstream regressions, release changelogs, compatibility caveats (`tanstack` CLI tracks latest, not Core's pin)                                                                                                                             |
| UI components (`shadcn`, Base UI, `@ui-sdk/react`, ReUI)                                     | `packages/ui` source, installed `@ui-sdk/react/docs/llms.txt`, `shadcn` MCP, `reui` MCP (inline APIs and Base UI `.md` docs)                                                                                                                      | W3C/ARIA/CSS specs, upstream Base UI or Tailwind regressions, browser compatibility                                                                                                                                                        |
| Library API docs already pinned/indexed in Context7 or Nia                                   | Context7 or subscribed Nia docs when they match the installed release                                                                                                                                                                             | Missing/stale coverage, release-note verification, or corroboration against primary vendor pages                                                                                                                                           |
| One known official URL (`.md`, `llms.txt`, raw GitHub file, spec)                            | Direct fetch or `web_fetch_exa`                                                                                                                                                                                                                   | JS-rendered pages, PDFs, complex HTML, or batching 2–5 candidate URLs in one call                                                                                                                                                          |
| Unknown primary URL (upstream bugs, migrations, advisories, vendor API changes)              | **Exa (`web_search_exa` / `web_search_advanced_exa`)**                                                                                                                                                                                            | Primary discovery across Stripe, Supabase, Payload v4, Inngest, Resend, Vercel, Bun, Vitest, Playwright                                                                                                                                    |
| Freshness-sensitive external facts (live pricing, deprecations, newly shipped releases)      | **Exa (`web_search_advanced_exa` with `maxAgeHours`)**                                                                                                                                                                                            | Requests live retrieval when cached content exceeds `maxAgeHours` (positive values may still fall back to an older cached copy if live fetch fails; verify retrieved version/date or check the publisher directly for time-critical facts) |
| Corroborating conflicting claims, checking if a fix shipped, reading omitted exceptions      | **Exa (`web_search_advanced_exa` + `web_fetch_exa`)**                                                                                                                                                                                             | Narrowing to official domains/dates and fetching full sections beyond highlights                                                                                                                                                           |
| Nonprofit, missions sending-org, accounting, compliance, or interoperability domain research | **Exa (`web_search_exa` / `web_search_advanced_exa` + `web_fetch_exa`)**                                                                                                                                                                          | High-signal primary sources (regulators, standards, vendor specs) kept strictly distinct from Core specs                                                                                                                                   |

## Curated Exa MCP Endpoint and Tool Surface

Core uses Exa's hosted Streamable HTTP MCP server with an explicitly curated URL:

```text
https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa&dynamicHighlights=true&login
```

Why each parameter is set:

- **`tools=web_search_exa,web_fetch_exa,web_search_advanced_exa`:** Exposes search, advanced filtered/freshness search, and URL fetch while **hard-excluding `agent_run`** and deprecated legacy tools (`get_code_context_exa`, `deep_search_exa`, `crawling_exa`, etc.). Authenticated defaults otherwise expose `agent_run` (separately billed at $0.012–$1.00 fixed effort, or metered up to $5 in `auto` / $20 in `ultra`), which duplicates reasoning our coding agents already perform with full Core context.
- **`dynamicHighlights=true`:** Allocates one shared highlight budget across all results in a search call (more context from strong primary sources, less from redundant pages) at no extra API cost.
- **`login`:** Fail-closed authentication guard. When a valid `x-api-key` (or `Authorization: Bearer`) header is sent, requests authenticate directly with no OAuth prompt. If credentials are ever missing or empty, Exa returns HTTP `401` instead of silently degrading to the IP-rate-limited anonymous tier (2 QPS, 50/day).

### Live Tool Mechanics and Guardrails

Read live tool schemas in your client; the rules below match Exa's hosted MCP behavior verified against `mcp.exa.ai`:

1. **`web_search_exa`** (`$7 / 1k` = `$0.007`/call; `type: "auto"` with dynamic highlights)
   - Use for general primary-source discovery when you do not need hard domain, date, or crawl-freshness constraints.
   - **Required inputs:** pass both `query` (a natural-language description of the ideal page, not a keyword bag) and `objective` (the goal of this search turn, which sources should rank first or be excluded, and the exact facts to pull).
   - **Bound results:** use `numResults: 3`–`5` for focused questions; keep `<= 10` unless broad recall genuinely justifies extra results (`$1 / 1k` above 10).
   - **Primary-source phrasing:** for official, regulatory, or standards questions, start `query` with `Prefer a specific primary or official answer page.` Leave that sentence off specific-page lookups, quick facts, and narrow how-to queries.
   - **Freshness limit:** `web_search_exa` serves cached highlights and has **no** `maxAgeHours`, domain, or publication-date filters. Use `web_search_advanced_exa` when freshness or hard constraints matter.

2. **`web_search_advanced_exa`** (`$7 / 1k` in `auto`; `$4 / 1k` in `lite`)
   - Use when you need hard constraints (`includeDomains`, `excludeDomains` — hostnames, path prefixes, or subdomain wildcards), publication-date bounds (`startPublishedDate`, `endPublishedDate` as `YYYY-MM-DD`), or crawl freshness (`maxAgeHours`).
   - **Context safeguard (critical):** always pass `enableHighlights: true` (or explicit `textMaxCharacters` with small `numResults`). Leaving `enableHighlights`, `enableSummary`, and `textMaxCharacters` all unset returns **full page text for every result** and blows up agent context.
   - **Dynamic highlights rule:** leave `highlightsMaxCharacters` unset — the server rejects per-URL highlight caps when `dynamicHighlights=true` is enabled.
   - **Freshness vs. publication date (do not conflate):**
     - Use `startPublishedDate` / `endPublishedDate` when you want **newer publications** (announcements, release blog posts, advisories).
     - Use `maxAgeHours` when a **page changes in place** (docs, pricing, live changelogs): `0` = live fetch (accepting content fetched within 60 seconds), positive integer (e.g., `24`) = attempt a live fetch if cache is older, omit = cached with fallback. Important: for positive `maxAgeHours`, a failed live fetch can still return an older cached copy — for time-critical pricing, deprecations, or breaking releases, verify the retrieved version/date or check the publisher directly.
   - **`lite` mode constraints:** `type: "lite"` ($0.004/call) is fast and cached-only; it rejects `maxAgeHours` (any value), `enableSummary`, `subpages`, `additionalQueries`, and deprecated text/crawl filters. Use `auto` whenever freshness or those controls are needed.
   - **Avoid unnecessary surcharges and deprecated fields:** skip `enableSummary: true` (adds `$1 / 1k` pages LLM surcharge and latency when highlights suffice); avoid deprecated `startCrawlDate`, `endCrawlDate`, `includeText`, `excludeText`, `highlightsNumSentences`, `highlightsPerUrl`, and legacy `category`.
   - **Check `notices` in the JSON response:** e.g., `RESTRICTIONS_RELAXED` means Exa dropped a `site:` operator or quoted phrase because nothing matched. Never assume relaxed results satisfied your constraint.

3. **`web_fetch_exa`** (`$1 / 1k` pages = `$0.001`/page)
   - Use to read 1–4 known or search-discovered primary URLs cleanly (including JS-rendered pages and PDFs). Batch multiple URLs in one call.
   - **Truncation safeguard (critical):** default `maxCharacters` is **`3000`**, which silently cuts off caveats and exceptions in long docs or changelogs. Pass an explicit larger limit (e.g., `10000`–`20000`) when reading full sections or reference pages.
   - **Freshness limit (critical):** `web_fetch_exa` has **no** `maxAgeHours` parameter (it uses Exa `/contents` cached-with-fallback). When verifying a page edited very recently, corroborate via `web_search_advanced_exa` with `maxAgeHours: 0` + `includeDomains` or direct fetch of the official raw `.md` / API endpoint.

## Research Quality, Applicability, and Verification

Before running external searches, state the concrete uncertainty, Core's installed version from the nearest `package.json` / `bun.lock` (plus the authorized target version for upgrades), and what primary evidence would settle the decision.

Actively check for six failure modes before applying any external finding:

1. **Wrong version or context:** latest/canary docs or an older major version (e.g., TanStack Table v8 vs Core's v9, Payload v3 vs v4, Next.js Pages Router or canary vs Core's pinned App Router release).
2. **Omitted condition or exception:** a short highlight or 3,000-character fetch dropped a prerequisite, edge case, or platform constraint — fetch the full surrounding section before relying on it.
3. **Source disagreement:** when primary docs, issues, and changelogs disagree, trace to the owning spec, release tag, or source code, or report the conflict explicitly instead of smoothing it over.
4. **Unreleased or non-guaranteed claims:** an open PR, issue comment, canary commit, or third-party blog post is not a shipped guarantee in Core's installed release.
5. **Conflict with Core requirements or implementation:** external guidance never overrides Core OpenSpec, ADRs, tenant/permission boundaries, or architectural owners. Surface conflicts explicitly.
6. **Stopping vs. digging deeper:** stop once authoritative evidence answers the decision and local verification can test it; escalate depth only when ambiguity or the cost of being wrong justifies it.

**Connect back to local verification.** A plausible external explanation is never proof that a change works in Core. Confirm against installed types/source, focused Vitest or Playwright tests, typecheck, or live dev-server diagnostics (`next-dev-loop`, `verify:*`).

### Reusable, Auditable Evidence Format

To avoid repeated research across parallel agents, handoffs, and review rounds — without forcing reviewers to trust a summary blindly — capture non-trivial external findings with five explicit parts:

1. **Question & version scope:** what uncertainty was investigated, installed version (and target version if upgrading), and date checked.
2. **Source facts:** primary URL(s), published or retrieved date, release/version described, and the exact verified fact or quote.
3. **Core applicability & conflicts:** how the fact maps to Core files/specs, explicitly separated from raw source facts; note any conflict with Core invariants.
4. **Remaining uncertainty & caveats:** conditions not yet verified, disagreements, truncation limits, or degraded fallbacks used.
5. **Local verification:** exact Core check run or required to prove the behavior locally.

Put temporary task notes in gitignored `docs/ai/working-set.local.md` (see `docs/ai/working-set.example.md`) or thread/handoff summaries. Commit a permanent research note only when the user asks for a durable report, ADR, or spec artifact.

### Degraded or Unavailable Behavior

If Exa is absent in the active client or returns `401` (invalid/revoked key), `402` (credits or per-key budget exhausted), or `429` (rate limit):

- Do not retry endlessly or work around auth checks.
- Fall back cleanly to installed package docs, `tanstack` CLI, Context7/Nia, direct official `.md` / `llms.txt` fetches, or provider-native web search.
- State honestly what fallback was used and which claims remain unverified.

## Cost, Multi-Agent Discipline, and Control Boundaries

Individual Exa search/fetch calls are inexpensive (`$0.004`–`$0.007` search, `$0.001` fetch), so the main cost driver is **multi-agent fan-out, repeated searches across repair loops, and broad re-searches** across parallel sessions. Reuse captured evidence across subagents and handoffs instead of re-searching the same question.

| Control layer                          | What is actually controlled                                                                                                                                                                                                                                                                                        | Status                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| **MCP URL (enforced)**                 | Hard-excludes `agent_run` and legacy tools via `?tools=...`; enables shared highlight budget (`dynamicHighlights=true`); fails closed on missing credentials (`login`)                                                                                                                                             | Enforced at MCP connection boundary                                                 |
| **Repo MCP hygiene & secret handling** | Repo unit tests enforce keeping Exa configs/URLs out of committed `.mcp.json`, `.cursor/mcp.json`, and `.codex/config.toml` and validating documented client snippets (no `?exaApiKey=`); personal clients must store keys in T3 Code's secret store (`valueRedacted: true` in `settings.json`) or a local env var | Repo hygiene enforced by unit tests; personal secret storage is a setup requirement |
| **Agent workflow (guidance)**          | Check local/installed docs first; bound `numResults`; set `enableHighlights: true` on advanced search; skip `enableSummary`; reuse findings across subagents/handoffs                                                                                                                                              | Guidance (not hard-enforced by server)                                              |
| **Exa dashboard (account)**            | Plan tier (Starter $10/mo free vs Developer prepaid), per-API-key monthly spend cap & QPS cap (`dashboard.exa.ai/api-keys`), auto-recharge threshold & monthly cap (`dashboard.exa.ai/billing`)                                                                                                                    | Owner-managed in Exa dashboard                                                      |

Note: Exa's Team Management API (`/credits`, `/api-keys/{id}/usage`) requires a separate support-enabled **Service key**; a standard Exa API key authenticates search/fetch calls only and does not read team credit balances.

## Client Setup (Optional, Personal / T3 Scope)

Core intentionally does **not** commit an `exa` server entry into `.mcp.json`, `.cursor/mcp.json`, or `.codex/config.toml`:

- In T3 Code, storing the key in T3's secret store avoids shell-wide plaintext env vars, and a committed `.mcp.json` / `.codex/config.toml` entry referencing `${EXA_API_KEY}` would collide with T3's managed server or fail expansion when `EXA_API_KEY` is unset.
- Contributors, CI runners, and the factory VM without an Exa key stay free of MCP startup warnings or accidental anonymous fallback.

Never commit an API key, never paste it into chat history, and never pass `?exaApiKey=` in a URL (URLs appear in logs and diagnostics).

### T3 Code (Recommended — Core Project Scope)

Configure `exa` on the **Core** project in **Settings → Tools** (project scope) or via `t3_mcp_server_update` with `request_secret`:

- **URL:** `https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa&dynamicHighlights=true&login`
- **Header:** `x-api-key` marked **Secret** (stored in T3 Code's secret store; never written to `settings.json`).

Verified T3 provider behavior on Core:

- **Claude Code (all configured `CLAUDE_CONFIG_DIR` accounts) and Codex:** inherit the project-scoped `exa` server automatically with all three curated tools and fail-closed `x-api-key` authentication — no per-account duplication needed.
- **Antigravity (ACP):** receives the `exa` server and binds `web_fetch_exa` alongside its native `search_web` tool (its harness omits the overlapping MCP search tools from active declarations).
- **Standalone clients outside T3 Code:** configure personally only if needed, using the same curated URL and your local `EXA_API_KEY` environment variable:

Standalone Claude Code (`~/.claude.json`, user scope):

```json
{
  "mcpServers": {
    "exa": {
      "type": "http",
      "url": "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa&dynamicHighlights=true&login",
      "headers": {
        "x-api-key": "${EXA_API_KEY}"
      }
    }
  }
}
```

Standalone Codex (`~/.codex/config.toml`, user scope — Exa accepts API keys via `Authorization: Bearer`):

```toml
[mcp_servers.exa]
url = "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa&dynamicHighlights=true&login"
bearer_token_env_var = "EXA_API_KEY"
```

Standalone Cursor (`~/.cursor/mcp.json`, user scope):

```json
{
  "mcpServers": {
    "exa": {
      "url": "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa&dynamicHighlights=true&login",
      "headers": {
        "x-api-key": "${env:EXA_API_KEY}"
      }
    }
  }
}
```
