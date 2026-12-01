---
source_name: wshobson/agents (wcag-audit-patterns)
source_url: https://github.com/wshobson/agents
source_type: github
upstream_path: plugins/accessibility-compliance/skills/wcag-audit-patterns/SKILL.md
reviewed_commit: c96b5f6552dba32e4492307493ee613581430715
reviewed_commit_date: 2026-11-24
skills_lock_hash: ecc7cdd80c5c982405328c2eee6c3c720a0d50c02f45361f6b7ad14c1dd5df32
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: wcag-audit-patterns

Reviewed source: https://github.com/wshobson/agents/tree/c96b5f6552dba32e4492307493ee613581430715/plugins/accessibility-compliance/skills/wcag-audit-patterns

- **Repository:** https://github.com/wshobson/agents
- **Upstream path:** `plugins/accessibility-compliance/skills/wcag-audit-patterns/SKILL.md`
- **Reviewed commit:** `c96b5f6552dba32e4492307493ee613581430715` (2026-11-24)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `f89abb55d9f073f38f1703e4518f0613c788c6174be7f13b8dfe48a1c076c746`).
- **Raw upstream `SKILL.md` SHA-256:** `db263a3405deb95a63175f33da4a9d82d8595599fbee4a81979059b35a7cec40`
- **Lock entry:** `skills-lock.json` → `wcag-audit-patterns` (`computedHash`: `ecc7cdd80c5c982405328c2eee6c3c720a0d50c02f45361f6b7ad14c1dd5df32`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
