---
source_url: https://github.com/wshobson/agents
source_type: github
upstream_path: plugins/cicd-automation/skills/deployment-pipeline-design
reviewed_commit: c96b5f6552dba32e4492307493ee613581430715
skills_lock_hash: 4b7898c826fc2247380b00a8c893c1af73ee465eb03afc7a84c9498577b34183
license: MIT
last_reviewed: 2026-12-01
status: reviewed
ownership: ecosystem
---

# Upstream source

This complete skill tree is vendored from [wshobson/agents](https://github.com/wshobson/agents/tree/c96b5f6552dba32e4492307493ee613581430715/plugins/cicd-automation/skills/deployment-pipeline-design) at the immutable reviewed commit above. The installed Core slug is `deployment-pipeline-design`; the license notice is retained at `references/LICENSE.md`. Core changes are adaptations, not upstream changes.

## Core adaptations

- Added marked Core applicability, ecosystem ownership, and non-executing maintenance overlay.
- Corrected the upstream advanced-strategies link relative to its moved details reference.

## Imported file inventory

- `SKILL.md`
- `references/advanced-strategies.md`
- `references/details.md`
- `references/LICENSE.md`

## Refresh workflow

1. Review the exact upstream commit, complete tree, license, and diff. Do not advance a mutable branch implicitly or execute imported scripts, tests, installers, or lifecycle hooks as part of refresh.
2. Stage the whole reviewed source directory outside the live skill directory, retaining the license notice and this provenance. Preserve the marked Core overlay and every adaptation listed above; the maintenance audit retains raw and adapted file hashes.
3. Reconcile additions and deletions against the previous owned inventory before atomic publication to `.agents/skills/deployment-pipeline-design`. Preserve user-owned extras explicitly rather than deleting them by inference.
4. Update the raw upstream `SKILL.md` hash and reviewed commit together; do not hash the adapted skill as if it were raw source.
5. The reviewed Core adapter is restored by `scripts/lib/ecosystem-skill-adapters.mjs` from the committed `ecosystem-core-guidance.json` and `ecosystem-core-overlays.json` configs under `scripts/refresh-overlays`. Review/update those transforms with upstream drift; they do not advance provenance automatically.
6. Run `bun run skills:sync` and non-mutating `bun run skills:verify`, then the focused metadata, reference, compatibility, and mirror tests. Bundled executables remain inert unless a separate authorized task needs them.
