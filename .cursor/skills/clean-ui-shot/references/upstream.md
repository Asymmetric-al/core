---
source_name: 1weiho/cinematic-shot (clean-ui-shot)
source_url: https://github.com/1weiho/cinematic-shot
source_type: github
upstream_path: skills/clean-ui-shot/SKILL.md
reviewed_commit: 32d5067331dbbf43787406ac9b796388e1c78f71
reviewed_commit_date: 2026-10-29
skills_lock_hash: aa0ee0fac8c4ad7b71b316bc07229eda1d3d4b1d48c222420db3f828768fb76d
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: clean-ui-shot

Reviewed source: https://github.com/1weiho/cinematic-shot/tree/32d5067331dbbf43787406ac9b796388e1c78f71/skills/clean-ui-shot

- **Repository:** https://github.com/1weiho/cinematic-shot
- **Upstream path:** `skills/clean-ui-shot/SKILL.md`
- **Reviewed commit:** `32d5067331dbbf43787406ac9b796388e1c78f71` (2026-10-29)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `c9d162644eab18fee59327c901e0b94dcc34f5bdc68c513b92c6d938aa96052f`).
- **Raw upstream `SKILL.md` SHA-256:** `6013a93a583f6a81bab900a85eaaf33930ec5ffdc70622789167072c753e2cc6`
- **Lock entry:** `skills-lock.json` → `clean-ui-shot` (`computedHash`: `aa0ee0fac8c4ad7b71b316bc07229eda1d3d4b1d48c222420db3f828768fb76d`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
