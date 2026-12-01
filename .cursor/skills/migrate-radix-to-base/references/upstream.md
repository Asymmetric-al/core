---
source_name: shadcn-ui/ui (migrate-radix-to-base)
source_url: https://github.com/shadcn-ui/ui
source_type: github
upstream_path: skills/migrate-radix-to-base/SKILL.md
reviewed_commit: c1ead5c92572ce6e95dc7bb3221feaf2b3aa59a7
reviewed_commit_date: 2026-11-30
skills_lock_hash: f07414f6cc50ee9c7fd800e5749a026323e6028be8613089ba228a98351f1b86
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: migrate-radix-to-base

Reviewed source: https://github.com/shadcn-ui/ui/tree/c1ead5c92572ce6e95dc7bb3221feaf2b3aa59a7/skills/migrate-radix-to-base

- **Repository:** https://github.com/shadcn-ui/ui
- **Upstream path:** `skills/migrate-radix-to-base/SKILL.md`
- **Reviewed commit:** `c1ead5c92572ce6e95dc7bb3221feaf2b3aa59a7` (2026-11-30)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `1564074e13439397221ffd522e2e504d56561994a23d371aa5e3ad43e4f5423f`).
- **Raw upstream `SKILL.md` SHA-256:** `64c879f6f1eab0decc306ca52ad32d41327c05c4d2fb7e708335e956c61dadf8`
- **Lock entry:** `skills-lock.json` → `migrate-radix-to-base` (`computedHash`: `f07414f6cc50ee9c7fd800e5749a026323e6028be8613089ba228a98351f1b86`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
