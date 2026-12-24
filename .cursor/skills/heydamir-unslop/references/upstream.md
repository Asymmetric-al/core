---
source_name: heydamir/unslop (unslop)
source_url: https://github.com/heydamir/unslop
source_type: github
upstream_path: skills/unslop/SKILL.md
reviewed_commit: 7b01aa91a3f0074dadc00d6d4b3d098ab12dcbfd
reviewed_commit_date: 2026-12-18
skills_lock_hash: a049f4f167ff2d8108ce50c4cb067b002855755ef0f3e2c76ae5424c0bd0b317
license: CC-BY-4.0
last_reviewed: 2026-12-24
status: reviewed
ownership: ecosystem
---

# Upstream: heydamir-unslop

Reviewed source: https://github.com/heydamir/unslop/tree/7b01aa91a3f0074dadc00d6d4b3d098ab12dcbfd/skills/unslop

- **Repository:** https://github.com/heydamir/unslop
- **Upstream path:** `skills/unslop/SKILL.md`
- **Reviewed commit:** `7b01aa91a3f0074dadc00d6d4b3d098ab12dcbfd` (2026-12-18)
- **License:** CC-BY-4.0; preserved at `references/LICENSE.md` (sha256: `9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411`).
- **Raw upstream `SKILL.md` SHA-256:** `fba6d17aefcc4035d883821f02766e01063b46d40ac7e5a492c1d5e97c4e3daf`
- **Lock entry:** `skills-lock.json` → `heydamir-unslop` (`computedHash`: `a049f4f167ff2d8108ce50c4cb067b002855755ef0f3e2c76ae5424c0bd0b317`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).
- Renamed installed Core slug from upstream `unslop` to `heydamir-unslop` to avoid colliding with an existing Core skill.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
