---
source_name: heydamir/unslop (unslop)
source_url: https://github.com/heydamir/unslop
source_type: github
upstream_path: skills/unslop/SKILL.md
reviewed_commit: 620163eedb3529d9cd23a3994ed8d287d06f760d
reviewed_commit_date: 2026-11-15
skills_lock_hash: 8bd4303a6318c6fa3955ec30dea317e620cbfe49b52263c9d201be3ae587c386
license: CC-BY-4.0
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: heydamir-unslop

Reviewed source: https://github.com/heydamir/unslop/tree/620163eedb3529d9cd23a3994ed8d287d06f760d/skills/unslop

- **Repository:** https://github.com/heydamir/unslop
- **Upstream path:** `skills/unslop/SKILL.md`
- **Reviewed commit:** `620163eedb3529d9cd23a3994ed8d287d06f760d` (2026-11-15)
- **License:** CC-BY-4.0; preserved at `references/LICENSE.md` (sha256: `9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411`).
- **Raw upstream `SKILL.md` SHA-256:** `54e74d73afedb70dd556495f03a13ab7a5724b948cad20c3c7452684f3cb65e9`
- **Lock entry:** `skills-lock.json` → `heydamir-unslop` (`computedHash`: `8bd4303a6318c6fa3955ec30dea317e620cbfe49b52263c9d201be3ae587c386`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).
- Renamed installed Core slug from upstream `unslop` to `heydamir-unslop` to avoid colliding with an existing Core skill.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
