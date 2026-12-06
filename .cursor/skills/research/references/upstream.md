---
source_name: mattpocock/skills (research)
source_url: https://github.com/mattpocock/skills
source_type: github
upstream_path: skills/engineering/research/SKILL.md
skills_lock_hash: 34a7c3808288b05ea422affe978ee4d301239817d822f4f50687f1957c17cf9a
last_reviewed: 2026-12-01
---

# Upstream: research

Canonical copy in this repo: `docs/ai/skills/research/` (mirrored to `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` via `bun run skills:sync`).

- **Repository:** https://github.com/mattpocock/skills
- **Upstream path:** `skills/engineering/research/SKILL.md`
- **Targeted staging via Skills CLI (from a reviewed checkout in an isolated directory):** `npx --yes skills@1.5.7 add <reviewed-matt-checkout> --skill research --agent codex --copy -y`

## Core adaptations

- Adds a marked Core overlay (`<!-- CORE-OVERLAY-START -->` ... `<!-- CORE-OVERLAY-END -->`) defining Core's local-first evidence hierarchy, version pinning, conditional Exa (`docs/ai/exa.md`) and Nia (`docs/ai/nia.md`) routing, freshness/applicability checks, auditable evidence separation, ephemeral note storage (`docs/ai/working-set.local.md`), and honest fallback rules.
- Broadens the frontmatter description so agents route both technical and nonprofit/ministry primary-source research here without creating a competing research skill.

## Refresh from ecosystem

1. Stage only `research` from a reviewed immutable checkout of `mattpocock/skills` in an isolated scratch directory using Core's targeted command from `docs/ai/rules/agent-skill-routing.md`:
   `npx --yes skills@1.5.7 add <reviewed-matt-checkout> --skill research --agent codex --copy -y`
   Do **not** run a pack-wide `npx skills add` in the repo root, which can modify unrelated skills and `skills-lock.json` entries.
2. Reconcile the staged upstream copy into canonical `docs/ai/skills/research/`, preserving the marked Core overlay (`<!-- CORE-OVERLAY-START -->` ... `<!-- CORE-OVERLAY-END -->`) and broadened frontmatter description.
3. Update this `references/upstream.md` file and `docs/ai/skill-source-audit.json` (`reviewed`/imported provenance and accepted differences) with the reviewed commit and current lock hash.
4. Run `bun run skills:sync`, `node scripts/update-skill-audit-hashes.mjs --skill research`, and `bun run skills:verify`.

This skill is **not** updated by `bun run skills:refresh-upstream`.
