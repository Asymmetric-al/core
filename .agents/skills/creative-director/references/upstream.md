---
source_name: smixs/creative-director-skill (creative-director)
source_url: https://github.com/smixs/creative-director-skill
source_type: github
upstream_path: SKILL.md
reviewed_commit: ac06eb255371da35d1db0a146dbfcca8c8857543
reviewed_commit_date: 2026-08-08
skills_lock_hash: 14acf7ee4c44313a1b6e6fbc05cd24ba3f9a96b0de9f7a50ad41dacbf1e7287e
license: CC-BY-4.0
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: creative-director

Reviewed source: https://github.com/smixs/creative-director-skill/tree/ac06eb255371da35d1db0a146dbfcca8c8857543

- **Repository:** https://github.com/smixs/creative-director-skill
- **Upstream path:** `SKILL.md`
- **Reviewed commit:** `ac06eb255371da35d1db0a146dbfcca8c8857543` (2026-08-08)
- **License:** CC-BY-4.0; preserved at `references/LICENSE.md` (sha256: `9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411`).
- **Raw upstream `SKILL.md` SHA-256:** `9c312234bf6ad35c61860a63f08724736ba66a7f96b653a1ac5210ae672eeac6`
- **Lock entry:** `skills-lock.json` → `creative-director` (`computedHash`: `14acf7ee4c44313a1b6e6fbc05cd24ba3f9a96b0de9f7a50ad41dacbf1e7287e`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
