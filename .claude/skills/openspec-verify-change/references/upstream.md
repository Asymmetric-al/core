---
source_name: Fission-AI/OpenSpec (openspec-verify-change)
source_url: https://github.com/Fission-AI/OpenSpec/tree/1cd87c4e811dbfe6f3bd380fe111aafa2fee017e/skills/openspec-verify-change
source_type: github
upstream_path: skills/openspec-verify-change/
skills_lock_hash: 6c94761a2e7dd0a7676b9af53866028fe48de55102e9ed73acf94eb06f82923c
last_reviewed: 2026-12-03
---

# Upstream: openspec-verify-change

Canonical copy in this repo: `docs/ai/skills/openspec-verify-change/` (mirrored to `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` via `bun run skills:sync`).

- **Repository:** https://github.com/Fission-AI/OpenSpec
- **Ref:** `@fission-ai/openspec@2.3.0`
- **Commit reviewed:** `1cd87c4e811dbfe6f3bd380fe111aafa2fee017e`
- **Upstream path:** `skills/openspec-verify-change/`
- **Lock skillPath:** `skills/openspec-verify-change/SKILL.md`
- **Computed hash:** `6c94761a2e7dd0a7676b9af53866028fe48de55102e9ed73acf94eb06f82923c`

## Refresh from upstream

1. Run `node scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec`.
2. The script clones `https://github.com/Fission-AI/OpenSpec.git` at `@fission-ai/openspec@2.3.0`, verifies the upstream skill directory exists, copies the full skill directory into `docs/ai/skills/openspec-verify-change/`, and updates this metadata.
3. Run `bun run skills:sync` and `bun run skills:verify` to refresh runtime mirrors.

## Notes for maintainers

- Do not copy secrets, tokens, or environment-specific identifiers into skill content.
- Preserve repo-local notes in this `references/` directory when refreshing.
