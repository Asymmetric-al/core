---
source_name: Fission-AI/OpenSpec (openspec-sync-specs)
source_url: https://github.com/Fission-AI/OpenSpec/tree/1cd87c4e811dbfe6f3bd380fe111aafa2fee017e/skills/openspec-sync-specs
source_type: github
upstream_path: skills/openspec-sync-specs/
skills_lock_hash: 2d35e2a3c190d3defd3eaa7a7524525cefde117b3f714fa83545358c08d8771b
last_reviewed: 2026-12-03
---

# Upstream: openspec-sync-specs

Canonical copy in this repo: `docs/ai/skills/openspec-sync-specs/` (mirrored to `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` via `bun run skills:sync`).

- **Repository:** https://github.com/Fission-AI/OpenSpec
- **Ref:** `@fission-ai/openspec@2.3.0`
- **Commit reviewed:** `1cd87c4e811dbfe6f3bd380fe111aafa2fee017e`
- **Upstream path:** `skills/openspec-sync-specs/`
- **Lock skillPath:** `skills/openspec-sync-specs/SKILL.md`
- **Computed hash:** `2d35e2a3c190d3defd3eaa7a7524525cefde117b3f714fa83545358c08d8771b`

## Refresh from upstream

1. Run `node scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec`.
2. The script clones `https://github.com/Fission-AI/OpenSpec.git` at `@fission-ai/openspec@2.3.0`, verifies the upstream skill directory exists, copies the full skill directory into `docs/ai/skills/openspec-sync-specs/`, and updates this metadata.
3. Run `bun run skills:sync` and `bun run skills:verify` to refresh runtime mirrors.

## Notes for maintainers

- Do not copy secrets, tokens, or environment-specific identifiers into skill content.
- Preserve repo-local notes in this `references/` directory when refreshing.
