---
source_name: resend/resend-skills
source_url: https://github.com/resend/resend-skills
source_type: github
upstream_path: skills/agent-email-inbox/SKILL.md
reviewed_commit: 7135798c12daeed1ac05b0f3be6377188b2f24bd
skills_lock_hash: 4e2d8cfafdeacd8a7e4f27f0f1fbf676f3a73f63e688ed366bf7d7e068571680
license: MIT
last_reviewed: 2026-12-01
ownership: ecosystem
---

# Upstream: agent-email-inbox

Reviewed source: https://github.com/resend/resend-skills/tree/7135798c12daeed1ac05b0f3be6377188b2f24bd/skills/agent-email-inbox
Raw upstream `SKILL.md` SHA-256: `8c24d49bec3ac23c3b51ec900a29fa5aeadb04b9b77009b09c2a9da29d26302b`. License notices are preserved in `UPSTREAM-LICENSE`.

Outcome: updated from the complete installed upstream subtree. Reviewed obsolete upstream companions are removed. Core adaptations: a marked Core overlay (AL-2715) points at Core's inbound email path, `packages/email` and `packages/eve-runtime/AGENTS.md`.

## Refresh

1. Use an isolated temporary checkout at a reviewed immutable source commit. Verify its resolved commit and complete file inventory before import. Install only this skill if a Skills CLI copy is needed; pass `--agent codex --copy` for a project-local scratch install. Do not use global defaults or add unrelated pack members.
2. Compare the complete source tree and all support files. Preserve marked Core overlays, exact package ownership, installed-version compatibility, and documented in-place corrections. Record raw upstream hashes separately from adapted bytes.
3. Replace the installed source directory transactionally, removing reviewed stale upstream files while retaining local provenance and legitimate Core assets. Update its lock metadata in the same transaction. Never run imported lifecycle hooks, launchers, scripts or tests as a refresh side effect.
4. Run `bun run skills:sync`, then non-mutating `bun run skills:verify`; review canonical or ecosystem sources and generated mirrors together.

The AL-2715 Core adaptation is restored by `scripts/lib/ecosystem-skill-adapters.mjs` from `scripts/refresh-overlays/ecosystem-core-overlays.json` during `bun run skills:sync`. Review it with upstream drift; it does not advance provenance.

This skill remains ecosystem-owned under `.agents/skills`. Repository authority, secrets policy and installed package evidence outrank generic source recipes.
