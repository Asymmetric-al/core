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

1. Use the `idempotency-handling` command in `docs/ai/rules/agent-skill-routing.md` with a reviewed checkout of the upstream repository.
2. Copy the skill tree into `docs/ai/skills/idempotency-handling/` if the canonical copy needs updating. Omit the upstream `scripts/validate-api.sh` stub. It reports success even when the input file does not exist.
3. Preserve this `references/upstream.md` file and the **This repository** section in `SKILL.md`.
4. Run `bun run skills:sync`, then `node scripts/update-skill-audit-hashes.mjs --skill idempotency-handling` and `bun run skills:verify`.

This skill is **not** updated by `bun run skills:refresh-upstream` today.
