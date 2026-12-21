---
source_name: aj-geddes/useful-ai-prompts (idempotency-handling)
source_url: https://github.com/aj-geddes/useful-ai-prompts
source_type: github
upstream_path: skills/idempotency-handling/SKILL.md
skills_lock_hash: 5ed3ee0194ee5236582ac95c5686f59d5cee07428663adf3066e4f7164b11c54
last_reviewed: 2026-09-16
---

# Upstream: idempotency-handling

Core maintains this skill in `docs/ai/skills/idempotency-handling/`. The sync command copies it to `.agents/skills/`, `.claude/skills/` and `.cursor/skills/`.

- **Repository:** https://github.com/aj-geddes/useful-ai-prompts
- **Upstream path:** `skills/idempotency-handling/SKILL.md`

## Refresh from ecosystem

1. From an isolated scratch directory, run the `idempotency-handling` command in `docs/ai/rules/agent-skill-routing.md` against a reviewed upstream checkout.
2. Copy reviewed changes from the staged skill into `docs/ai/skills/idempotency-handling/`. Preserve this file and the **This repository** section in `SKILL.md`. Exclude `scripts/validate-api.sh`, which reports success even for a missing file.
3. If the CLI installed the stub in this repository, remove `.agents/skills/idempotency-handling/scripts/validate-api.sh` before syncing. Sync propagates extra files from the installed skill to both other clients.
4. From the repository root, run `bun run skills:sync`, then `node scripts/update-skill-audit-hashes.mjs --skill idempotency-handling` and `bun run skills:verify`.

This skill is **not** updated by `bun run skills:refresh-upstream` today.
