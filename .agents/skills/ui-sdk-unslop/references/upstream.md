---
source_name: vercel-labs/ui (ui-sdk-unslop)
source_url: https://github.com/vercel-labs/ui
source_type: github
upstream_path: .agents/skills/ui-sdk-unslop/SKILL.md
reviewed_commit: 9e68edf3d89722224cb721e284423fa553fec470
reviewed_commit_date: 2026-11-30
upstream_skill_md_sha256: cd9fb241823512ce5855df78569587df261fe30e7089a59e1d8092ade0af2a0f
upstream_license_sha256: 85dc930b9f77edd477ceddd7658dd3a4bb4411186718d19e137a7a5724ee7007
skills_lock_hash: ad996fe5bfbe928e2305cc7fd5bb901509a2ff1ae33dd68f7549261576897f6a
license: Apache-2.0
last_reviewed: 2026-12-01
status: reviewed
ownership: canonical
---

# Upstream: ui-sdk-unslop

Reviewed source: https://github.com/vercel-labs/ui/tree/9e68edf3d89722224cb721e284423fa553fec470/.agents/skills/ui-sdk-unslop

- **Repository:** https://github.com/vercel-labs/ui
- **Upstream path:** `.agents/skills/ui-sdk-unslop/SKILL.md`
- **Reviewed commit:** `9e68edf3d89722224cb721e284423fa553fec470` (2026-11-30)
- **License:** Apache-2.0; preserved at `LICENSE` (sha256: `85dc930b9f77edd477ceddd7658dd3a4bb4411186718d19e137a7a5724ee7007`).
- **Raw upstream `SKILL.md` SHA-256:** `cd9fb241823512ce5855df78569587df261fe30e7089a59e1d8092ade0af2a0f`
- **Lock entry:** `skills-lock.json` → `ui-sdk-unslop` (`computedHash`: `ad996fe5bfbe928e2305cc7fd5bb901509a2ff1ae33dd68f7549261576897f6a`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
