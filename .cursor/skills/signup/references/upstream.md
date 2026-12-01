---
source_name: coreyhaines31/marketingskills (signup)
source_url: https://github.com/coreyhaines31/marketingskills
source_type: github
upstream_path: skills/signup/SKILL.md
reviewed_commit: 2bf95edb4ebd37198ab7fd18b99ba95c2145ec64
reviewed_commit_date: 2026-11-26
skills_lock_hash: 08f4ef9615989e3f17d9ab8f88758c2c21d3540c8bdc888ac4f1335cc542cc3e
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: signup

Reviewed source: https://github.com/coreyhaines31/marketingskills/tree/2bf95edb4ebd37198ab7fd18b99ba95c2145ec64/skills/signup

- **Repository:** https://github.com/coreyhaines31/marketingskills
- **Upstream path:** `skills/signup/SKILL.md`
- **Reviewed commit:** `2bf95edb4ebd37198ab7fd18b99ba95c2145ec64` (2026-11-26)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `b70d71e24e40fce5da8f4b6f9cd862096a048e433db7f3c8cac5e348e6d34591`).
- **Raw upstream `SKILL.md` SHA-256:** `5d54fb404a0eeb04043899230ad15a72b327a1075cc2c220838caf0cdf6ec3b7`
- **Lock entry:** `skills-lock.json` → `signup` (`computedHash`: `08f4ef9615989e3f17d9ab8f88758c2c21d3540c8bdc888ac4f1335cc542cc3e`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Configured explicit-only invocation (`disable-model-invocation: true` and `agents/openai.yaml` `policy.allow_implicit_invocation: false`).

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
