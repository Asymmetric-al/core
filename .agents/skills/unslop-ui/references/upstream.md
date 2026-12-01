---
source_name: felipebasurto/unslop-ui (unslop-ui)
source_url: https://github.com/felipebasurto/unslop-ui
source_type: github
upstream_path: skills/unslop-ui/SKILL.md
reviewed_commit: 78cf65d311da128c7f0a9ea25f62731056834251
reviewed_commit_date: 2026-11-25
skills_lock_hash: 85d4ffc98bd4b088a387d7fd6d8178fc674aff74db6cd9bea13e0a7187931d59
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: unslop-ui

Reviewed source: https://github.com/felipebasurto/unslop-ui/tree/78cf65d311da128c7f0a9ea25f62731056834251/skills/unslop-ui

- **Repository:** https://github.com/felipebasurto/unslop-ui
- **Upstream path:** `skills/unslop-ui/SKILL.md`
- **Reviewed commit:** `78cf65d311da128c7f0a9ea25f62731056834251` (2026-11-25)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `ee0800c063ca6c7ee4a60f08b05715a3f6560bebbdfe271b6574b134cb41a1fa`).
- **Raw upstream `SKILL.md` SHA-256:** `65718e0202be0247c2b145cd8954de0174a4b594f15f49f2af629214584dae51`
- **Lock entry:** `skills-lock.json` → `unslop-ui` (`computedHash`: `85d4ffc98bd4b088a387d7fd6d8178fc674aff74db6cd9bea13e0a7187931d59`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
