---
source_name: millionco/react-doctor (improve-react)
source_url: https://github.com/millionco/react-doctor
source_type: github
upstream_path: skills/improve-react/SKILL.md
reviewed_commit: b6ba66ef427bf81995555e380eeba679f8b5d305
reviewed_commit_date: 2026-11-17
skills_lock_hash: ee6095448a511e2507528caae7ba91c5dc462464b603196c5b1931d4924a371a
license: Modified MIT (Million Software, Inc.)
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: improve-react

Reviewed source: https://github.com/millionco/react-doctor/tree/b6ba66ef427bf81995555e380eeba679f8b5d305/skills/improve-react

- **Repository:** https://github.com/millionco/react-doctor
- **Upstream path:** `skills/improve-react/SKILL.md`
- **Reviewed commit:** `b6ba66ef427bf81995555e380eeba679f8b5d305` (2026-11-17)
- **License:** Modified MIT (Million Software, Inc.); preserved at `references/LICENSE.md` (sha256: `aa9b278de35d20d320e40789db8b3e242096ed4a89c5aaf8fbe23a5e55c08ff1`).
- **Raw upstream `SKILL.md` SHA-256:** `c50776c79e15f53dd7769b4a4d33c3d9f1723d7f23064201e37086d15910d9ac`
- **Lock entry:** `skills-lock.json` → `improve-react` (`computedHash`: `ee6095448a511e2507528caae7ba91c5dc462464b603196c5b1931d4924a371a`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
