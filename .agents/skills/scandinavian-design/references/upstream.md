---
source_name: ericzakariasson/scandinavian-design (scandinavian-design)
source_url: https://github.com/ericzakariasson/scandinavian-design
source_type: github
upstream_path: skills/scandinavian-design/SKILL.md
reviewed_commit: 295742307b97fa0fb848f9be2d6e229ca517c736
reviewed_commit_date: 2026-08-22
skills_lock_hash: 3a2ffd5f18c19a7cb39443f800db71f57af06aa13d0bed80cc64053ded64ec9f
license: not established in Core's review
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: scandinavian-design

Reviewed source: https://github.com/ericzakariasson/scandinavian-design/tree/295742307b97fa0fb848f9be2d6e229ca517c736/skills/scandinavian-design

- **Repository:** https://github.com/ericzakariasson/scandinavian-design
- **Upstream path:** `skills/scandinavian-design/SKILL.md`
- **Reviewed commit:** `295742307b97fa0fb848f9be2d6e229ca517c736` (2026-08-22)
- **License:** not established in Core's review; no upstream license file ships with this skill.
- **Raw upstream `SKILL.md` SHA-256:** `4cba315cf70c3df3e622d4164565d8b0f28041e42fc21ae626688c3d1e73674a`
- **Lock entry:** `skills-lock.json` → `scandinavian-design` (`computedHash`: `3a2ffd5f18c19a7cb39443f800db71f57af06aa13d0bed80cc64053ded64ec9f`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
