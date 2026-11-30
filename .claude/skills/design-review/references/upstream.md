---
source_name: garrytan/gstack (design-review)
source_url: https://github.com/garrytan/gstack
source_type: github
upstream_path: design-review/SKILL.md
reviewed_commit: dac70abdc0e1a7d0881642478c8e361d0f6a2fca
reviewed_commit_date: 2026-11-30
skills_lock_hash: c4dcb099aa71128a3c3c1997a9bbbbc6b2995e53ab607d2a1968855066afe220
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: design-review

Reviewed source: https://github.com/garrytan/gstack/tree/dac70abdc0e1a7d0881642478c8e361d0f6a2fca/design-review

- **Repository:** https://github.com/garrytan/gstack
- **Upstream path:** `design-review/SKILL.md`
- **Reviewed commit:** `dac70abdc0e1a7d0881642478c8e361d0f6a2fca` (2026-11-30)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `e56fbb5b3d95756f3fa1cfefa24732ec79f18ece1ad08a4e79e00df57e8b198c`).
- **Raw upstream `SKILL.md` SHA-256:** `9f2018c9ac8562f849cab33818d2f7c6705a7653060f7d25da4ee956fde3bf54`
- **Lock entry:** `skills-lock.json` → `design-review` (`computedHash`: `c4dcb099aa71128a3c3c1997a9bbbbc6b2995e53ab607d2a1968855066afe220`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).
- Stripped upstream load-time shell execution (`gstack-skill-load`) and disallowed `~/.claude/skills/gstack/bin/*`, binary downloads, and telemetry.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
