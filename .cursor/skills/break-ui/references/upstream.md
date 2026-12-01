---
source_name: emilkowalski/skills (break-ui)
source_url: https://github.com/emilkowalski/skills
source_type: github
upstream_path: skills/break-ui/SKILL.md
reviewed_commit: cdc447ac47ade70daa931b5134a56f9ba0b26e95
reviewed_commit_date: 2026-11-29
skills_lock_hash: ab458c0ede6bf4bec5335b8c609cde26206597748db3bfb8c86d99d43837d89a
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: canonical
---

# Upstream: break-ui

Reviewed source: https://github.com/emilkowalski/skills/tree/cdc447ac47ade70daa931b5134a56f9ba0b26e95/skills/break-ui

- **Repository:** https://github.com/emilkowalski/skills
- **Upstream path:** `skills/break-ui/SKILL.md`
- **Reviewed commit:** `cdc447ac47ade70daa931b5134a56f9ba0b26e95` (2026-11-29)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `4ff5bdb7887ec1435c9cab0e8d1a7caee704d894d65c2a008ccc68b1cc2f260b`).
- **Raw upstream `SKILL.md` SHA-256:** `fb126d176f3b6bf7dfe71f2ae6620ab3dd81e6282c672a1801720055addfce18`
- **Lock entry:** `skills-lock.json` → `break-ui` (`computedHash`: `ab458c0ede6bf4bec5335b8c609cde26206597748db3bfb8c86d99d43837d89a`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).
- Replaced upstream `## Initial Response` stall with Core's direct-continuation wording.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
