---
source_name: wshobson/agents (screen-reader-testing)
source_url: https://github.com/wshobson/agents
source_type: github
upstream_path: plugins/accessibility-compliance/skills/screen-reader-testing/SKILL.md
reviewed_commit: c96b5f6552dba32e4492307493ee613581430715
reviewed_commit_date: 2026-11-24
skills_lock_hash: 18aa9444cb8d92c07ec687ef89569ea8810b6d0a3fb8ba0a6a7f23a97ec7f6f1
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: screen-reader-testing

Reviewed source: https://github.com/wshobson/agents/tree/c96b5f6552dba32e4492307493ee613581430715/plugins/accessibility-compliance/skills/screen-reader-testing

- **Repository:** https://github.com/wshobson/agents
- **Upstream path:** `plugins/accessibility-compliance/skills/screen-reader-testing/SKILL.md`
- **Reviewed commit:** `c96b5f6552dba32e4492307493ee613581430715` (2026-11-24)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `f89abb55d9f073f38f1703e4518f0613c788c6174be7f13b8dfe48a1c076c746`).
- **Raw upstream `SKILL.md` SHA-256:** `d7a4190a8869fcd60e38e1dc0d92d62573d025e46afb3a03eba140e841d7185d`
- **Lock entry:** `skills-lock.json` → `screen-reader-testing` (`computedHash`: `18aa9444cb8d92c07ec687ef89569ea8810b6d0a3fb8ba0a6a7f23a97ec7f6f1`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
