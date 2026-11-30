---
source_name: uxpilot-ai/frontend-design-skill (ui-design)
source_url: https://github.com/uxpilot-ai/frontend-design-skill
source_type: github
upstream_path: skills/ui-design/SKILL.md
reviewed_commit: bb66c42c14385784d196b8b5c833946f082957f0
reviewed_commit_date: 2026-11-25
skills_lock_hash: 57aa63ec536ab95e6f7ed7786c65d738a5d931f718cb7183466503e4688a0bfb
license: Apache-2.0
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: ui-design

Reviewed source: https://github.com/uxpilot-ai/frontend-design-skill/tree/bb66c42c14385784d196b8b5c833946f082957f0/skills/ui-design

- **Repository:** https://github.com/uxpilot-ai/frontend-design-skill
- **Upstream path:** `skills/ui-design/SKILL.md`
- **Reviewed commit:** `bb66c42c14385784d196b8b5c833946f082957f0` (2026-11-25)
- **License:** Apache-2.0; preserved at `LICENSE.txt` (sha256: `a7d00bfd54525bc694b6e32f64c7ebcf5e6b7ae3657be5cc12767bce74654a47`).
- **Raw upstream `SKILL.md` SHA-256:** `13357b06dc79eec9d2114cdcc77daaf3a397421608885fcfe7a23bfe0e64837f`
- **Lock entry:** `skills-lock.json` → `ui-design` (`computedHash`: `57aa63ec536ab95e6f7ed7786c65d738a5d931f718cb7183466503e4688a0bfb`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
