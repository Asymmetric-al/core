---
source_name: addyosmani/agent-skills (accessibility-engineering)
source_url: https://github.com/addyosmani/agent-skills
source_type: github
upstream_path: skills/accessibility-engineering/SKILL.md
reviewed_commit: e997ac5b9a74eab332d5e9793bb38a38c8cfdd74
reviewed_commit_date: 2026-11-24
skills_lock_hash: 6c9e5775e397995710f95131eda622d2ba79f7939cea10421aa0bd06c41b6a47
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: accessibility-engineering

Reviewed source: https://github.com/addyosmani/agent-skills/tree/e997ac5b9a74eab332d5e9793bb38a38c8cfdd74/skills/accessibility-engineering

- **Repository:** https://github.com/addyosmani/agent-skills
- **Upstream path:** `skills/accessibility-engineering/SKILL.md`
- **Reviewed commit:** `e997ac5b9a74eab332d5e9793bb38a38c8cfdd74` (2026-11-24)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `6f202f8bd568cd730dbb2b0d1f8e243bc74c2fa1f64dbce9b2c7ea08bd5c9fd7`).
- **Raw upstream `SKILL.md` SHA-256:** `75890ff5b6ec110606d023905a2905294b5fd87de60ae7b5f675099ee24dcebe`
- **Lock entry:** `skills-lock.json` → `accessibility-engineering` (`computedHash`: `6c9e5775e397995710f95131eda622d2ba79f7939cea10421aa0bd06c41b6a47`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
