---
source_name: nexu-io/openmotion (minimalist-ui)
source_url: https://github.com/nexu-io/openmotion
source_type: github
upstream_path: library/design/skills/minimalist-skill/SKILL.md
reviewed_commit: 895ce6ba53627e11e3ecac4376ac0254051c3b8c
reviewed_commit_date: 2026-11-30
skills_lock_hash: 8a365fff1bd8e54d5283c0dcf4d65e3be6c63e8b8c4596cab9d224f220377e3a
license: Apache-2.0
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: minimalist-ui

Reviewed source: https://github.com/nexu-io/openmotion/tree/895ce6ba53627e11e3ecac4376ac0254051c3b8c/library/design/skills/minimalist-skill

- **Repository:** https://github.com/nexu-io/openmotion
- **Upstream path:** `library/design/skills/minimalist-skill/SKILL.md`
- **Reviewed commit:** `895ce6ba53627e11e3ecac4376ac0254051c3b8c` (2026-11-30)
- **License:** Apache-2.0; preserved at `LICENSE` (sha256: `4575a543ab88dad12ccea7d97e563d0bce5b448b06072e65d3264497dad326df`).
- **Raw upstream `SKILL.md` SHA-256:** `3306126f0f15d8c9813e860d0e11793cc1c46b2e84275b1be95cabcc3e5a524e`
- **Lock entry:** `skills-lock.json` → `minimalist-ui` (`computedHash`: `8a365fff1bd8e54d5283c0dcf4d65e3be6c63e8b8c4596cab9d224f220377e3a`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
