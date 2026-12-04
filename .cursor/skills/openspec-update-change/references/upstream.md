---
source_name: Fission-AI/OpenSpec (openspec-update-change)
source_url: https://github.com/Fission-AI/OpenSpec/tree/1cd87c4e811dbfe6f3bd380fe111aafa2fee017e/skills/openspec-update-change
source_type: github
upstream_path: skills/openspec-update-change/
skills_lock_hash: c4baf989eb8cd839dd0c5b63930b8109c068d7837b90b88fd222c8ff110bf50b
last_reviewed: 2026-12-03
---

# Upstream: openspec-update-change

Canonical copy in this repo: `docs/ai/skills/openspec-update-change/` (mirrored to `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` via `bun run skills:sync`).

- **Repository:** https://github.com/Fission-AI/OpenSpec
- **Ref:** `@fission-ai/openspec@2.3.0`
- **Commit reviewed:** `1cd87c4e811dbfe6f3bd380fe111aafa2fee017e`
- **Upstream path:** `skills/openspec-update-change/`
- **Lock skillPath:** `skills/openspec-update-change/SKILL.md`
- **Computed hash:** `c4baf989eb8cd839dd0c5b63930b8109c068d7837b90b88fd222c8ff110bf50b`

## Refresh from upstream

1. Run `node scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec`.
2. The script clones `https://github.com/Fission-AI/OpenSpec.git` at `@fission-ai/openspec@2.3.0`, verifies the upstream skill directory exists, copies the full skill directory into `docs/ai/skills/openspec-update-change/`, and updates this metadata.
3. Run `bun run skills:sync` and `bun run skills:verify` to refresh runtime mirrors.

## Notes for maintainers

- Do not copy secrets, tokens, or environment-specific identifiers into skill content.
- Preserve repo-local notes in this `references/` directory when refreshing.
