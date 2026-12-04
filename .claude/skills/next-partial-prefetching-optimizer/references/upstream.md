---
source_name: vercel/next.js
source_url: https://github.com/vercel/next.js
source_type: github
upstream_path: skills/next-partial-prefetching-optimizer/SKILL.md
release_tag: v16.5.0
reviewed_commit: 62f94d4a9a8fc30e79a6295413cfeba462ab75ac
upstream_tree: df35840a7b90f7b2cc3fd8bda0bba0257fded2b8
skills_lock_hash: 173ec2ebaaf7d23d50df7a00de064e7c83dfb5b9c835fd8a6935d713ac2243c8
license: MIT
ownership: ecosystem
last_reviewed: 2026-12-03
---

# Upstream: next-partial-prefetching-optimizer

Reviewed source: https://github.com/vercel/next.js/tree/62f94d4a9a8fc30e79a6295413cfeba462ab75ac/skills/next-partial-prefetching-optimizer
Release tag `v16.5.0` matches the Next.js version installed in every Core app. Git tree `df35840a7b90f7b2cc3fd8bda0bba0257fded2b8`.
Raw upstream `SKILL.md` SHA-256: `173ec2ebaaf7d23d50df7a00de064e7c83dfb5b9c835fd8a6935d713ac2243c8`. The repository licence (`license.md` at the same commit) is preserved byte-for-byte in `UPSTREAM-license.md`.

Outcome: imported the complete upstream subtree (`SKILL.md`, `rig-template.md`, `reference/red-test-robustness.md`). `rig-template.md` and `reference/red-test-robustness.md` are unchanged.

## Core adaptations

- A marked Core overlay (`<!-- CORE-OVERLAY-START -->` to `<!-- CORE-OVERLAY-END -->`) sits between the frontmatter and the upstream title (AL-2715). It sends the agent to the root `instant-nav.rig.md` and its Bun commands instead of the `pnpm` examples in `rig-template.md`, keeps to that rig's local loop instead of the remote push loop, limits the work to the navigations the user named, and keeps commits and pull requests under `docs/ai/rules/general.md`.
- No upstream sentence is edited. The installed `SKILL.md` therefore differs from the raw upstream hash above only by the overlay block. `scripts/lib/ecosystem-skill-adapters.mjs` restores it from `scripts/refresh-overlays/ecosystem-core-overlays.json` at every `bun run skills:sync`, so a raw reinstall is repaired on the next sync (AL-2715).

Imported because the installed `next-cache-components-optimizer` hands off to it, and the Next.js AI-agents guide lists it among the official skills.

## Refresh

1. Use an isolated temporary checkout at the `vercel/next.js` release tag that matches the installed `next` version. Verify the tag's commit and the complete file inventory before import. Stage only this skill with `npx --yes skills@1.5.7 add <reviewed-local-checkout> --skill next-partial-prefetching-optimizer --agent codex --copy -y` from a scratch directory. Do not use global defaults, `canary`, or other pack members.
2. Compare the complete source tree and all support files. `bun run skills:sync` re-inserts the marked Core overlay after the frontmatter from `scripts/refresh-overlays/ecosystem-core-overlays.json`; re-check each of its facts against the repository and update the overlay there. Record raw upstream hashes separately from adapted bytes.
3. Replace the installed source directory transactionally, keeping this provenance and the licence notice. Update its lock entry and source-audit record in the same change. Never run imported scripts or tests as a refresh side effect.
4. Run `bun run skills:sync`, then non-mutating `bun run skills:verify`, then `bunx vitest run tests/unit/docs`.

Refresh all six `vercel/next.js` skills together at a Next.js upgrade, so they keep matching the installed release. This skill remains ecosystem-owned under `.agents/skills`. Repository authority, secrets policy and installed package evidence outrank generic source recipes.
