---
source_name: cathrynlavery/diagram-design (diagram-design)
source_url: https://github.com/cathrynlavery/diagram-design
source_type: github
upstream_path: skills/diagram-design/SKILL.md
reviewed_commit: 795eec47fd376e5dda0b9e056a49520060cd2f13
reviewed_commit_date: 2026-11-26
skills_lock_hash: e5cc84e069dec306d80c4dcd15343573a33b72997e9877c98eb93ac516ed3051
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: diagram-design

Reviewed source: https://github.com/cathrynlavery/diagram-design/tree/795eec47fd376e5dda0b9e056a49520060cd2f13/skills/diagram-design

- **Repository:** https://github.com/cathrynlavery/diagram-design
- **Upstream path:** `skills/diagram-design/SKILL.md`
- **Reviewed commit:** `795eec47fd376e5dda0b9e056a49520060cd2f13` (2026-11-26)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `bb7e12e91fecef43024111123ff784cec6c485585561d8b552557c0173b3ed29`).
- **Raw upstream `SKILL.md` SHA-256:** `1a197a0adf91872df000de734166fcfaefe31ae428811a970ea363efa99f4600`
- **Lock entry:** `skills-lock.json` → `diagram-design` (`computedHash`: `e5cc84e069dec306d80c4dcd15343573a33b72997e9877c98eb93ac516ed3051`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
