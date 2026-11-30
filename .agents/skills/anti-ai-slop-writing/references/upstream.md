---
source_name: jalaalrd/anti-ai-slop-writing (anti-ai-slop-writing)
source_url: https://github.com/jalaalrd/anti-ai-slop-writing
source_type: github
upstream_path: skills/anti-ai-slop-writing/SKILL.md
reviewed_commit: 63255f9bbb75a265dc5786a04535cd033f487756
reviewed_commit_date: 2026-04-18
skills_lock_hash: 9ce473319d8de19a601254f5408e1885fd1f04997df490c2671754a233a48a20
license: not established in Core's review
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: anti-ai-slop-writing

Reviewed source: https://github.com/jalaalrd/anti-ai-slop-writing/tree/63255f9bbb75a265dc5786a04535cd033f487756/skills/anti-ai-slop-writing

- **Repository:** https://github.com/jalaalrd/anti-ai-slop-writing
- **Upstream path:** `skills/anti-ai-slop-writing/SKILL.md`
- **Reviewed commit:** `63255f9bbb75a265dc5786a04535cd033f487756` (2026-04-18)
- **License:** not established in Core's review; no upstream license file ships with this skill.
- **Raw upstream `SKILL.md` SHA-256:** `90d1ad351c51a033a079708a6ef2cfaea104c35806dd0dbfb46abe5836735211`
- **Lock entry:** `skills-lock.json` → `anti-ai-slop-writing` (`computedHash`: `9ce473319d8de19a601254f5408e1885fd1f04997df490c2671754a233a48a20`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
