---
source_name: nolanperk/rad-spacing (rad-spacing)
source_url: https://github.com/nolanperk/rad-spacing
source_type: github
upstream_path: rad-spacing.md
reviewed_commit: 15e911236edca0d6c30d29a24581112ae7635a08
reviewed_commit_date: 2026-03-23
skills_lock_hash: 666f89751d53ada306a6590c62ff01ee4f2bee59b15c9c0df83e2678f372c468
license: not established in Core's review
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: rad-spacing

Reviewed source: https://github.com/nolanperk/rad-spacing/tree/15e911236edca0d6c30d29a24581112ae7635a08

- **Repository:** https://github.com/nolanperk/rad-spacing
- **Upstream path:** `rad-spacing.md`
- **Reviewed commit:** `15e911236edca0d6c30d29a24581112ae7635a08` (2026-03-23)
- **License:** not established in Core's review; no upstream license file ships with this skill.
- **Raw upstream `SKILL.md` SHA-256:** `407a750f23bc654ccdfd59d2d6afa727e995afa3d983488d5147f0f69fcc0dcb`
- **Lock entry:** `skills-lock.json` → `rad-spacing` (`computedHash`: `666f89751d53ada306a6590c62ff01ee4f2bee59b15c9c0df83e2678f372c468`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
