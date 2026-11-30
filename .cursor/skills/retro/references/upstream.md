---
source_name: mattpocock/skills (retro)
source_url: https://github.com/mattpocock/skills
source_type: github
upstream_path: skills/engineering/retro/SKILL.md
reviewed_commit: adadb05629fd2a12717e1db6b4aa698116b6c3c9
reviewed_commit_date: 2026-11-30
skills_lock_hash: e13af4f6dfecd777815adde57811398dc59d0118692a70d996968b59e3d13db8
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: canonical
---

# Upstream: retro

Reviewed source: https://github.com/mattpocock/skills/tree/adadb05629fd2a12717e1db6b4aa698116b6c3c9/skills/engineering/retro

- **Repository:** https://github.com/mattpocock/skills
- **Upstream path:** `skills/engineering/retro/SKILL.md`
- **Reviewed commit:** `adadb05629fd2a12717e1db6b4aa698116b6c3c9` (2026-11-30)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `0e7ac423bf2c6e223b7c5b156f8cf72da49d748e56a1641402c31f22ad07dbb5`).
- **Raw upstream `SKILL.md` SHA-256:** `33fbc28568e3146f20fd908b12998bc0ab30aa4f4c87288199a40793efa94696`
- **Lock entry:** `skills-lock.json` → `retro` (`computedHash`: `e13af4f6dfecd777815adde57811398dc59d0118692a70d996968b59e3d13db8`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).
- Mapped upstream `writing-for-agents` reference to Core's kept `writing-great-skills` snapshot.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
