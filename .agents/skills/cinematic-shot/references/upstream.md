---
source_name: 1weiho/cinematic-shot (cinematic-shot)
source_url: https://github.com/1weiho/cinematic-shot
source_type: github
upstream_path: skills/cinematic-shot/SKILL.md
reviewed_commit: 32d5067331dbbf43787406ac9b796388e1c78f71
reviewed_commit_date: 2026-10-29
skills_lock_hash: 3b73b6c53dccc3e0d1f4d7fd916bf09c7fa1f53d5d2943fc0797f8ced167eea8
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: cinematic-shot

Reviewed source: https://github.com/1weiho/cinematic-shot/tree/32d5067331dbbf43787406ac9b796388e1c78f71/skills/cinematic-shot

- **Repository:** https://github.com/1weiho/cinematic-shot
- **Upstream path:** `skills/cinematic-shot/SKILL.md`
- **Reviewed commit:** `32d5067331dbbf43787406ac9b796388e1c78f71` (2026-10-29)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `c9d162644eab18fee59327c901e0b94dcc34f5bdc68c513b92c6d938aa96052f`).
- **Raw upstream `SKILL.md` SHA-256:** `061794211a56b5e50e7abc1a55a21f26a99eb10ed32e3aa55e06e92829deecf2`
- **Lock entry:** `skills-lock.json` → `cinematic-shot` (`computedHash`: `3b73b6c53dccc3e0d1f4d7fd916bf09c7fa1f53d5d2943fc0797f8ced167eea8`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
