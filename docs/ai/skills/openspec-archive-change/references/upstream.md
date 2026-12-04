---
source_name: Fission-AI/OpenSpec (openspec-archive-change)
source_url: https://github.com/Fission-AI/OpenSpec/tree/1cd87c4e811dbfe6f3bd380fe111aafa2fee017e/skills/openspec-archive-change
source_type: github
upstream_path: skills/openspec-archive-change/
skills_lock_hash: 14dd1798e81a0c31becb192cca6d775688ab2dfefb0eafcd6b1cf3f79b98fef0
last_reviewed: 2026-12-03
---

# Upstream: openspec-archive-change

Canonical copy in this repo: `docs/ai/skills/openspec-archive-change/` (mirrored to `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` via `bun run skills:sync`).

- **Repository:** https://github.com/Fission-AI/OpenSpec
- **Ref:** `@fission-ai/openspec@2.3.0`
- **Commit reviewed:** `1cd87c4e811dbfe6f3bd380fe111aafa2fee017e`
- **Upstream path:** `skills/openspec-archive-change/`
- **Lock skillPath:** `skills/openspec-archive-change/SKILL.md`
- **Computed hash:** `14dd1798e81a0c31becb192cca6d775688ab2dfefb0eafcd6b1cf3f79b98fef0`

## Refresh from upstream

1. Run `node scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec`.
2. The script clones `https://github.com/Fission-AI/OpenSpec.git` at `@fission-ai/openspec@2.3.0`, verifies the upstream skill directory exists, copies the full skill directory into `docs/ai/skills/openspec-archive-change/`, and updates this metadata.
3. Run `bun run skills:sync` and `bun run skills:verify` to refresh runtime mirrors.

## Notes for maintainers

- Do not copy secrets, tokens, or environment-specific identifiers into skill content.
- Preserve repo-local notes in this `references/` directory when refreshing.
