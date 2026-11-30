---
source_name: anthropics/skills (canvas-design)
source_url: https://github.com/anthropics/skills
source_type: github
upstream_path: skills/canvas-design/SKILL.md
reviewed_commit: e4bb5d960d87126ff3b3a8af1a104b7db67560ba
reviewed_commit_date: 2026-11-16
skills_lock_hash: 1f0341e58d0b1cfcd6b1bb86219ed6702027e6356aec952e6240b7bc85a1fe73
license: not established in Core's review
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: canvas-design

Reviewed source: https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/canvas-design

- **Repository:** https://github.com/anthropics/skills
- **Upstream path:** `skills/canvas-design/SKILL.md`
- **Reviewed commit:** `e4bb5d960d87126ff3b3a8af1a104b7db67560ba` (2026-11-16)
- **License:** not established in Core's review; preserved at `LICENSE.txt` (sha256: `bc6b3af2f331cbc7fb0da1344efb2cbe5877a31498b4d70dbc7000f3405a1362`).
- **Raw upstream `SKILL.md` SHA-256:** `a1f288079624402f30682753c1d43920b6664785698d21d3e7aa197450a6448b`
- **Lock entry:** `skills-lock.json` → `canvas-design` (`computedHash`: `1f0341e58d0b1cfcd6b1bb86219ed6702027e6356aec952e6240b7bc85a1fe73`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
