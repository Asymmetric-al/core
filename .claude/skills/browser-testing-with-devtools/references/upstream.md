---
source_name: addyosmani/agent-skills (browser-testing-with-devtools)
source_url: https://github.com/addyosmani/agent-skills
source_type: github
upstream_path: skills/browser-testing-with-devtools/SKILL.md
reviewed_commit: e997ac5b9a74eab332d5e9793bb38a38c8cfdd74
reviewed_commit_date: 2026-11-24
skills_lock_hash: 4d2eceecc4549d78faa293a28c6a662d0c060dffbfa1b8805ee7572fffea1d9a
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: browser-testing-with-devtools

Reviewed source: https://github.com/addyosmani/agent-skills/tree/e997ac5b9a74eab332d5e9793bb38a38c8cfdd74/skills/browser-testing-with-devtools

- **Repository:** https://github.com/addyosmani/agent-skills
- **Upstream path:** `skills/browser-testing-with-devtools/SKILL.md`
- **Reviewed commit:** `e997ac5b9a74eab332d5e9793bb38a38c8cfdd74` (2026-11-24)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `6f202f8bd568cd730dbb2b0d1f8e243bc74c2fa1f64dbce9b2c7ea08bd5c9fd7`).
- **Raw upstream `SKILL.md` SHA-256:** `e28dd45416e6df93f0db6fffeb3aa2477a0e48a22f8e05fd5bb1892484115bb6`
- **Lock entry:** `skills-lock.json` → `browser-testing-with-devtools` (`computedHash`: `4d2eceecc4549d78faa293a28c6a662d0c060dffbfa1b8805ee7572fffea1d9a`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
