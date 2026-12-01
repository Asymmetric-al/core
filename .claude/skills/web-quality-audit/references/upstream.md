---
source_name: addyosmani/web-quality-skills (web-quality-audit)
source_url: https://github.com/addyosmani/web-quality-skills
source_type: github
upstream_path: skills/web-quality-audit/SKILL.md
reviewed_commit: afa8da942115f2961fdbfa80807ea0b232ff6c00
reviewed_commit_date: 2026-08-24
skills_lock_hash: 660e02ead2a84a67c83be7ee98ee778f1ebd9fc25e77be812a1179fc10aadaeb
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream: web-quality-audit

Reviewed source: https://github.com/addyosmani/web-quality-skills/tree/afa8da942115f2961fdbfa80807ea0b232ff6c00/skills/web-quality-audit

- **Repository:** https://github.com/addyosmani/web-quality-skills
- **Upstream path:** `skills/web-quality-audit/SKILL.md`
- **Reviewed commit:** `afa8da942115f2961fdbfa80807ea0b232ff6c00` (2026-08-24)
- **License:** MIT; preserved at `references/LICENSE.md` (sha256: `c122223ac43e86421958e18623979942c21b642951e2e3736dcb63eff13587c3`).
- **Raw upstream `SKILL.md` SHA-256:** `1903cfb4dcba987d50dc7a51f6c19ec43830ff924c2c8f78979d8775fbe20f91`
- **Lock entry:** `skills-lock.json` → `web-quality-audit` (`computedHash`: `660e02ead2a84a67c83be7ee98ee778f1ebd9fc25e77be812a1179fc10aadaeb`).

## Core adaptations

- Added marked Core overlay (2026-12-01) scoping this skill under Core's `AGENTS.md`, `packages/ui/AGENTS.md`, and `docs/ai/rules/`.
- Rewrote sibling links to uninstalled upstream skills (`../performance/`, `../core-web-vitals/`, `../accessibility/`, `../seo/`, `../best-practices/`) to pinned GitHub URLs at the reviewed commit.

## Refresh workflow

1. Inspect the exact upstream commit, complete file tree, and license notice in an isolated checkout (`core.autocrlf=false`).
2. Stage only this skill directory outside the live tree without running bundled scripts, installers, or hooks.
3. Reapply Core's marked overlay, explicit-only metadata, and any reviewed guidance replacements, updating `reviewed_commit`, `skills_lock_hash`, and `skills-lock.json` together.
4. Run `bun run skills:sync`, `bun run skills:verify`, and `bunx vitest run tests/unit/docs`.
