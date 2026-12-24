---
source_name: macintog/skills (chart-integrity)
source_url: https://github.com/macintog/skills
source_type: github
upstream_path: skills/chart-integrity/SKILL.md
reviewed_commit: 70303b27587a1ab33de45e270b34fbb12e5096aa
reviewed_commit_date: 2026-11-09
upstream_skill_md_sha256: 46692101e869276916cfeeaee4f8f305253cb5ea26a4562dbd0c87637d3232ec
upstream_license_sha256: 40ed983682990c3764939ac6b0245a09fe3ae5e9cff2cf9176552440bd98c211
skills_lock_hash: 87433e9c02762b139b7b2e2382f00ca06f9105696604ef66c7dd96c2264e8a44
license: MIT (Copyright (c) 2026 codex-spine contributors); preserved byte-exact as `LICENSE`
ownership: canonical
last_reviewed: 2026-12-24
---

# Upstream: chart-integrity

Canonical copy in this repo: `docs/ai/skills/chart-integrity/`. `bun run skills:sync`
publishes it to `.agents/skills/`, `.claude/skills/` and `.cursor/skills/`. Do
not edit those mirrors by hand.

- **Upstream path:** `skills/chart-integrity/SKILL.md`, the only file in the
  upstream skill directory. It has no scripts or dependencies.
- **Reviewed commit:** `70303b27587a1ab33de45e270b34fbb12e5096aa`, the remote
  `HEAD` when the skill was imported on 2026-12-24.
- **License:** MIT, from the repository-root `LICENSE`. Upstream's
  `THIRD_PARTY_NOTICES.md` calls this skill repo-owned synthesis that
  reproduces no protected material.
- **Lock entry:** `computedHash` was written by `skills@1.5.7`.

Only `chart-integrity` was imported from the pack.

## Core adaptations

The upstream text is unchanged. The marked Core overlay at the end of
`SKILL.md` assigns ownership between this skill and Core's chart, UI and
accessibility guidance, and adds data rules.

## Refresh workflow

1. Review `skills/chart-integrity/`, `LICENSE` and `THIRD_PARTY_NOTICES.md` at a
   pinned commit, cloned with `core.autocrlf=false`.
2. In an isolated scratch directory, run
   `npx --yes skills@1.5.7 add <reviewed-macintog-checkout> --skill chart-integrity --agent codex --copy -y`.
   Stage `macintog/skills` the same way for the GitHub-form lock entry, and
   confirm the remote `HEAD` equals the reviewed commit. On Windows, set
   `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.autocrlf GIT_CONFIG_VALUE_0=false`
   for this command; otherwise the CLI hashes CRLF bytes.
3. Replace the text above the overlay, keep the overlay, and re-copy `LICENSE`.
4. Update the metadata above, `skills-lock.json` and the source-audit record.
5. Run `bun run skills:sync`,
   `node scripts/update-skill-audit-hashes.mjs --skill chart-integrity`,
   `bun run skills:verify` and `bunx vitest run tests/unit/docs`.

This skill is **not** updated by `bun run skills:refresh-upstream`.
