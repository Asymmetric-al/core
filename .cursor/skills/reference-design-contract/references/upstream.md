---
source_name: nexu-io/openmotion (reference-design-contract)
source_url: https://github.com/nexu-io/openmotion
source_type: github
upstream_path: library/design/skills/reference-design-contract/SKILL.md
reviewed_commit: 895ce6ba53627e11e3ecac4376ac0254051c3b8c
reviewed_commit_date: 2026-11-30
skills_lock_hash: 0c355ca7d6c05a2d17a2f11bdb4837c80b081389edbf535f8ad8968455648bc1
license: Apache-2.0
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: reference-design-contract

Reviewed source: https://github.com/nexu-io/openmotion/tree/895ce6ba53627e11e3ecac4376ac0254051c3b8c/library/design/skills/reference-design-contract

- **Repository:** https://github.com/nexu-io/openmotion
- **Upstream path:** `library/design/skills/reference-design-contract/SKILL.md`
- **Reviewed commit:** `895ce6ba53627e11e3ecac4376ac0254051c3b8c` (2026-11-30)
- **License:** Apache-2.0; preserved at `references/LICENSE.md` (sha256: `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`).
- **Raw upstream `SKILL.md` SHA-256:** `56d5e0c077263cd30f586ffa763fec5caebdee2821fa9653e86c3376b937e222`
- **Lock entry:** `skills-lock.json` → `reference-design-contract` (`computedHash`: `0c355ca7d6c05a2d17a2f11bdb4837c80b081389edbf535f8ad8968455648bc1`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
