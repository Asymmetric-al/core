---
name: research
description: Investigate technical or domain questions against high-trust primary sources using Core's local-first evidence hierarchy and optional Exa/Nia tools. Use when a task needs verified upstream docs, release behavior, corroboration, nonprofit/ministry domain research, or delegated reading legwork.
---

<!-- CORE-OVERLAY-START -->

## This repository (Asymmetric-al/core)

These Core instructions take precedence over the generic upstream guidance below. Reconcile this overlay before running `bun run skills:sync` after an upstream refresh.

### Triggers

- External technical research (upstream bugs, release differences, migration behavior, vendor APIs, security advisories, authorized upgrades).
- Nonprofit, missions sending-organization, accounting, compliance, or interoperability domain research needed to inform a Core decision.
- Delegating multi-source primary reading so the main context stays clean.
- Do **not** invoke for routine local code questions already settled by repository files, OpenSpec, or installed docs.

### Workflow

1. **Pin Core reality first:** identify the exact uncertainty, read relevant `openspec/specs/**` and ADRs, and check the installed version in the nearest `package.json` / `bun.lock` (plus the authorized target version for upgrades). Fresh web results never prove current branch state.
2. **Choose the strongest primary source (not a rigid waterfall):**
   - Local Core truth -> repo reads, `rg`, `git`, `openspec`, or repo-scoped Nia (`docs/ai/nia.md`).
   - Installed framework/library truth -> installed Next.js docs (`apps/<app>/node_modules/next/dist/docs/` — root `node_modules/next/dist/docs/` may not be visible under Bun — or `.next-docs/`), `node_modules/@tanstack/*/skills` + `docs/guides/development/tanstack-integration.md` + `tanstack` CLI, `@ui-sdk/react/docs/llms.txt`, `next-devtools` / `shadcn` / `reui` MCP, or Context7/Nia where pinned. When using Nia (`docs/ai/nia.md`), follow its repo-scoped preamble, run a scoped follow-up pass back inside `Asymmetric-al/core` after external lookup, and state the fallback explicitly if Nia is unavailable.
   - External discovery, freshness-sensitive facts, corroboration, JS/PDF URL extraction, or domain research -> Exa MCP (`docs/ai/exa.md`) when available, or native web/official raw `.md` fetch.
3. **Right-size delegation:** spin up a fresh background agent or subagent for multi-source reading; handle quick 1–2 lookup factual checks directly without subagent overhead.
4. **Apply Exa guardrails when using Exa (`docs/ai/exa.md`):** pass both `query` and `objective` on `web_search_exa`; always pass `enableHighlights: true` (or explicit `textMaxCharacters` + small `numResults`) on `web_search_advanced_exa` and leave `highlightsMaxCharacters` unset under dynamic highlights; distinguish publication date (`startPublishedDate`) from crawl freshness (`maxAgeHours`) and remember positive `maxAgeHours` can still fall back to a cached copy if live fetch fails; pass an explicit `maxCharacters` (e.g., `10000`–`20000`) on `web_fetch_exa` (default 3,000 truncates long specs) and remember `web_fetch_exa` has no `maxAgeHours`; inspect `notices` (e.g., `RESTRICTIONS_RELAXED`).
5. **Audit applicability before applying:** check for version/context mismatch, truncated caveats or exceptions, source disagreement, unreleased PR/canary claims vs shipped guarantees, and conflicts with Core OpenSpec/invariants. External findings inform Core decisions — they are never accepted Core requirements on their own. Stop searching once primary evidence resolves the decision.
6. **Structure findings for independent scrutiny and reuse:** separate **Question & version scope**, **Source facts** (primary URL, version, published/retrieved date), **Core applicability & conflicts**, **Remaining uncertainty**, and **Local verification needed**. Never treat an external explanation as proof that a change works in Core.
7. **Match Core note storage:** save temporary task research to gitignored `docs/ai/working-set.local.md` (or return it in the reply/handoff) rather than creating unrequested tracked Markdown files; commit a file only when the user asked for a durable report, ADR, or spec artifact.
8. **Degrade honestly:** if Exa or another provider is unavailable or returns `401`/`402`/`429`, fall back to other primary sources and state explicitly what could not be established.

### Checklist

- [ ] Installed version (and authorized target version, if upgrading) verified from Core manifests first
- [ ] Strongest primary source used without unnecessary multi-provider duplication
- [ ] Freshness (`maxAgeHours`) distinguished from publication date, and truncated excerpts checked for caveats
- [ ] Source facts separated from Core interpretation, conflicts, and remaining uncertainty
- [ ] Findings connected to concrete local Core verification
- [ ] Notes saved ephemerally (`docs/ai/working-set.local.md` or reply/handoff) unless a tracked artifact was requested

<!-- CORE-OVERLAY-END -->

Spin up a **background agent** to do the research, so you keep working while it reads. Start it with a fresh context window.

Its job:

1. Investigate the question against **primary sources** (official docs, source code, specs, first-party APIs), not a secondary write-up of them. Follow every claim back to the source that owns it.
2. Write the findings to a single Markdown file, citing each claim's source.
3. Save it where the repo already keeps such notes; match the existing convention, and if there is none, put it somewhere sensible and say where.
