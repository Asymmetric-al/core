---
source_name: zeke/swiss-design-skill (swiss-design)
source_url: https://github.com/zeke/swiss-design-skill
source_type: github
upstream_path: SKILL.md
reviewed_commit: 285009f3dc4ba311f59bb757973274de2c9446c3
reviewed_commit_date: 2026-09-24
skills_lock_hash: 03ea8eef8fe9174eb8f093fd421569518f7ef3a399c5661eb08be93f7d54d98e
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: swiss-design

Reviewed source: https://github.com/zeke/swiss-design-skill/tree/285009f3dc4ba311f59bb757973274de2c9446c3

- **Repository:** https://github.com/zeke/swiss-design-skill
- **Upstream path:** `SKILL.md`
- **Reviewed commit:** `285009f3dc4ba311f59bb757973274de2c9446c3` (2026-09-24)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `edeb16e7ab15c9ef740bd80355d8d414c59a17306ac333b8448bf67e8ed69e9f`).
- **Raw upstream `SKILL.md` SHA-256:** `7b7b471950e66d68491c8320e1acaa781e6cefb32a3fe04dcefc650ed8ac4eb8`
- **Lock entry:** `skills-lock.json` → `swiss-design` (`computedHash`: `03ea8eef8fe9174eb8f093fd421569518f7ef3a399c5661eb08be93f7d54d98e`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
