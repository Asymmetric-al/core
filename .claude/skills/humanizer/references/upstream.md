---
source_name: Aboudjem/humanizer-skill (humanizer)
source_url: https://github.com/Aboudjem/humanizer-skill
source_type: github
upstream_path: skills/humanizer/SKILL.md
reviewed_commit: ae6ce56474cd68d1eb130f1a4c9984a7befcafc2
reviewed_commit_date: 2026-11-17
skills_lock_hash: edc9f8d8ca011a7baef2638c88e04c2e7803a596a1e6f4bab771ff211be97b5c
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: humanizer

Reviewed source: https://github.com/Aboudjem/humanizer-skill/tree/ae6ce56474cd68d1eb130f1a4c9984a7befcafc2/skills/humanizer

- **Repository:** https://github.com/Aboudjem/humanizer-skill
- **Upstream path:** `skills/humanizer/SKILL.md`
- **Reviewed commit:** `ae6ce56474cd68d1eb130f1a4c9984a7befcafc2` (2026-11-17)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `192fce177e861e3b0e6888edbd74fcd42b6e05da542d55c62f1cf8070af81528`).
- **Raw upstream `SKILL.md` SHA-256:** `3ef16f1ed803ca8e07ec79aa4bf0344bc1d8eac8446bcd5db0229b716920cc78`
- **Lock entry:** `skills-lock.json` → `humanizer` (`computedHash`: `edc9f8d8ca011a7baef2638c88e04c2e7803a596a1e6f4bab771ff211be97b5c`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
