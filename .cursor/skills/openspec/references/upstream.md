---
source_name: Fission-AI/OpenSpec (openspec)
source_url: https://github.com/Fission-AI/OpenSpec/tree/1cd87c4e811dbfe6f3bd380fe111aafa2fee017e/skills/openspec
source_type: github
upstream_path: skills/openspec/
skills_lock_hash: 0a425b2aad68e5403c77680092d581489ed15ef92a7395e58977b20ba5d42177
last_reviewed: 2026-12-03
---

# Upstream: openspec

Canonical copy in this repo: `docs/ai/skills/openspec/` (mirrored to `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` via `bun run skills:sync`).

- **Repository:** https://github.com/Fission-AI/OpenSpec
- **Ref:** `@fission-ai/openspec@2.3.0`
- **Commit reviewed:** `1cd87c4e811dbfe6f3bd380fe111aafa2fee017e`
- **Upstream path:** `skills/openspec/`
- **Lock skillPath:** `skills/openspec/SKILL.md`
- **Computed hash:** `0a425b2aad68e5403c77680092d581489ed15ef92a7395e58977b20ba5d42177`

## Refresh from upstream

1. Run `node scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec`.
2. The script clones `https://github.com/Fission-AI/OpenSpec.git` at `@fission-ai/openspec@2.3.0`, verifies the upstream skill directory exists, copies the full skill directory into `docs/ai/skills/openspec/`, and updates this metadata.
3. Run `bun run skills:sync` and `bun run skills:verify` to refresh runtime mirrors.

## Notes for maintainers

- Do not copy secrets, tokens, or environment-specific identifiers into skill content.
- Preserve repo-local notes in this `references/` directory when refreshing.
