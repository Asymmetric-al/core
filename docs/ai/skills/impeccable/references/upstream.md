---
source_name: pbakaus/impeccable
source_url: https://github.com/pbakaus/impeccable
source_type: github
upstream_path: .agents/skills/impeccable/SKILL.md
reviewed_commit: d2467a4db581015a38ace64c73ed188ce4e1fd00
skills_lock_hash: 903ebc632bb33cc27010f1f678c9b90bb1fb3555e3e006b6417c1fe820975815
license: Apache-2.0
last_reviewed: 2026-12-24
---

# Upstream: impeccable

Reviewed source: https://github.com/pbakaus/impeccable/tree/d2467a4db581015a38ace64c73ed188ce4e1fd00/.agents/skills/impeccable
Raw upstream `SKILL.md` SHA-256: `903ebc632bb33cc27010f1f678c9b90bb1fb3555e3e006b6417c1fe820975815`. License notices are preserved in `UPSTREAM-LICENSE`, `UPSTREAM-NOTICE.md`.

Outcome: updated from the complete installed upstream subtree. Reviewed obsolete upstream companions are removed. Core adaptations: one marked overlay in `SKILL.md` that sets the design-system boundary, replaces PRODUCT.md and DESIGN.md with Core's own sources, limits engine commands, and explains how to use Worlds in Core.

Version: skill 4.13.20 (tag `skill-v4.13.20`) with engine 0.1.55.

## Refresh

1. Use an isolated temporary checkout at a reviewed immutable source commit. Verify its resolved commit and complete file inventory before import. Install only this skill if a Skills CLI copy is needed; pass `--agent codex --copy` for a project-local scratch install. Do not use global defaults or add unrelated pack members.
2. Compare the complete source tree and all support files. Preserve marked Core overlays, exact package ownership, installed-version compatibility, and documented in-place corrections. Record raw upstream hashes separately from adapted bytes.
3. Replace the installed source directory transactionally, removing reviewed stale upstream files while retaining local provenance and legitimate Core assets. Update its lock metadata in the same transaction. Never run imported lifecycle hooks, launchers, scripts or tests as a refresh side effect.
4. Run `bun run skills:sync`, then non-mutating `bun run skills:verify`; review canonical or ecosystem sources and generated mirrors together.

This skill remains canonical-owned under `docs/ai/skills`. Repository authority, secrets policy and installed package evidence outrank generic source recipes.

All companion scripts, agents, native and degraded references, binary/data assets and notices are preserved as source. They are never invoked as part of a refresh. After the 2026-12-24 import, the pinned engine was run separately with an isolated cache to check `context`, `concept-seed` and `world`.
