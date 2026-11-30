---
source_name: GoogleChrome/modern-web-guidance (modern-web-guidance)
source_url: https://github.com/GoogleChrome/modern-web-guidance
source_type: github
upstream_path: skills/modern-web-guidance/SKILL.md
reviewed_commit: 9eb7c2884b645e85d6da1731fcaa96f5146f01a6
reviewed_commit_date: 2026-11-30
skills_lock_hash: ef232fe57a79d4319fee5c19e8b16d938a58e26f3cb998419c38d74638cde352
license: Apache-2.0
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: modern-web-guidance

Reviewed source: https://github.com/GoogleChrome/modern-web-guidance/tree/9eb7c2884b645e85d6da1731fcaa96f5146f01a6/skills/modern-web-guidance

- **Repository:** https://github.com/GoogleChrome/modern-web-guidance
- **Upstream path:** `skills/modern-web-guidance/SKILL.md`
- **Reviewed commit:** `9eb7c2884b645e85d6da1731fcaa96f5146f01a6` (2026-11-30)
- **License:** Apache-2.0; preserved at `references/LICENSE.md` (sha256: `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`).
- **Raw upstream `SKILL.md` SHA-256:** `5c22f24b1d786f49f335606f7fcaa8dbb1fad73b15cc8f919e050601709ad1f9`
- **Lock entry:** `skills-lock.json` → `modern-web-guidance` (`computedHash`: `ef232fe57a79d4319fee5c19e8b16d938a58e26f3cb998419c38d74638cde352`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Softened upstream `MANDATORY: Execute FIRST` trigger wording so Core `AGENTS.md` and `packages/ui/AGENTS.md` stay authoritative, and pointed agents at the locally vendored `guides/` directory first.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
