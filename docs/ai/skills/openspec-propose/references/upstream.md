---
source_name: Fission-AI/OpenSpec (openspec-propose)
source_url: https://github.com/Fission-AI/OpenSpec/tree/1cd87c4e811dbfe6f3bd380fe111aafa2fee017e/skills/openspec-propose
source_type: github
upstream_path: skills/openspec-propose/
skills_lock_hash: f393ab60e8b9f7d1395ee56539d231008ea24241ed693cd08ea1ade144cf8b46
last_reviewed: 2026-12-03
---

# Upstream: openspec-propose

Canonical copy in this repo: `docs/ai/skills/openspec-propose/` (mirrored to `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` via `bun run skills:sync`).

- **Repository:** https://github.com/Fission-AI/OpenSpec
- **Ref:** `@fission-ai/openspec@2.3.0`
- **Commit reviewed:** `1cd87c4e811dbfe6f3bd380fe111aafa2fee017e`
- **Upstream path:** `skills/openspec-propose/`
- **Lock skillPath:** `skills/openspec-propose/SKILL.md`
- **Computed hash:** `f393ab60e8b9f7d1395ee56539d231008ea24241ed693cd08ea1ade144cf8b46`

## Refresh from upstream

1. Run `node scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec`.
2. The script clones `https://github.com/Fission-AI/OpenSpec.git` at `@fission-ai/openspec@2.3.0`, verifies the upstream skill directory exists, copies the full skill directory into `docs/ai/skills/openspec-propose/`, and updates this metadata.
3. Run `bun run skills:sync` and `bun run skills:verify` to refresh runtime mirrors.

## Notes for maintainers

- Do not copy secrets, tokens, or environment-specific identifiers into skill content.
- Preserve repo-local notes in this `references/` directory when refreshing.
