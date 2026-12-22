---
source_name: aj-geddes/useful-ai-prompts (idempotency-handling)
source_url: https://github.com/aj-geddes/useful-ai-prompts
source_type: github
upstream_path: skills/idempotency-handling/SKILL.md
reviewed_commit: 3f5182cfd739fc113f4af5244a1cf342ad7f7911
upstream_skill_md_sha256: 5ed3ee0194ee5236582ac95c5686f59d5cee07428663adf3066e4f7164b11c54
skills_lock_hash: 282a4585f756e098318a3d778e7480cb61e90617c290b79d2fd206845e7f82b6
last_reviewed: 2026-12-21
---

# Upstream: idempotency-handling

Core maintains this skill in `docs/ai/skills/idempotency-handling/`. The sync command copies it to `.agents/skills/`, `.claude/skills/` and `.cursor/skills/`.

- **Repository:** https://github.com/aj-geddes/useful-ai-prompts
- **Upstream path:** `skills/idempotency-handling/SKILL.md`

## Refresh from ecosystem

1. From an isolated scratch directory, run the `idempotency-handling` command in `docs/ai/rules/agent-skill-routing.md` against a reviewed upstream checkout.
2. Copy reviewed changes from the staged skill into `docs/ai/skills/idempotency-handling/`. Preserve this file and the **This repository** section in `SKILL.md`. Exclude `scripts/validate-api.sh`, which reports success even for a missing file.
3. If the CLI installed the stub in this repository, remove `.agents/skills/idempotency-handling/scripts/validate-api.sh` before syncing. Sync propagates extra files from the installed skill to both other clients.
4. Compare the staged skill with the reviewed checkout byte for byte. Copy only the CLI-generated `computedHash` for `idempotency-handling` from the scratch `skills-lock.json` into Core's matching entry. The scratch entry points to a local directory. Keep Core's GitHub source and skill path.
5. Update this file's review date, commit, SHA-256 of the unmodified upstream `SKILL.md` and CLI lock hash. Record the same commit and hashes as `examinedRef`, `rawSkillHash` and `lockHash` in `docs/ai/skill-source-audit.json`. Refresh the review evidence and license notice for that commit.
6. From the repository root, run `bun run skills:sync`, then `node scripts/update-skill-audit-hashes.mjs --skill idempotency-handling` to record the adapted files. Run `bun run skills:verify` and `bunx vitest run tests/unit/docs`.

This skill is **not** updated by `bun run skills:refresh-upstream` today.
