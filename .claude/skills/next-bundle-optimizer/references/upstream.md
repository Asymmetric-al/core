---
source_name: vercel/next.js
source_url: https://github.com/vercel/next.js
source_type: github
upstream_path: skills/next-bundle-optimizer/SKILL.md
release_tag: v16.5.0
reviewed_commit: 62f94d4a9a8fc30e79a6295413cfeba462ab75ac
upstream_tree: d89b65de3d90fbc11b37a200486c084c781228f9
skills_lock_hash: a0cba357640fdba9077e529547a512062db50665e456485bc234bf096589edda
license: MIT
ownership: ecosystem
last_reviewed: 2026-12-03
---

# Upstream: next-bundle-optimizer

Reviewed source: https://github.com/vercel/next.js/tree/62f94d4a9a8fc30e79a6295413cfeba462ab75ac/skills/next-bundle-optimizer
Release tag `v16.5.0` matches the Next.js version installed in every Core app. Git tree `d89b65de3d90fbc11b37a200486c084c781228f9`.
Raw upstream `SKILL.md` SHA-256: `a0cba357640fdba9077e529547a512062db50665e456485bc234bf096589edda`. The repository licence (`license.md` at the same commit) is preserved byte-for-byte in `UPSTREAM-license.md`.

Outcome: imported the full release subtree, including the new client-dependencies reference for tracing server-owned modules that reach the browser bundle.

## Core adaptations

- A marked Core overlay (`<!-- CORE-OVERLAY-START -->` to `<!-- CORE-OVERLAY-END -->`) sits between the frontmatter and the upstream title. It limits the skill to the three Turbopack apps (`next analyze` works only with Turbopack, and `apps/factory-console` builds with webpack), maps the `pnpm` commands to Bun, keeps analyzer output out of the repository, sends sandbox escapes through the client's own permission request, and routes fix-mode dependency and UI changes through Core's skills and rulebooks. The product build wrapper accepts --analyze to generate a report during its application compilation. The donor production capture and unnamed snapshot export were exercised. The separate named-snapshot commands retain their own verification requirements.
- No upstream sentence is edited. The installed `SKILL.md` therefore differs from the raw upstream hash above only by the overlay block. `scripts/lib/ecosystem-skill-adapters.mjs` restores it from `scripts/refresh-overlays/ecosystem-core-overlays.json` at every `bun run skills:sync`, so a raw reinstall is repaired on the next sync (AL-2715).

Next.js 16.4.0 added `next analyze export` and this skill. The installed `next@16.5.0` CLI reports `next analyze` as "Only compatible with Turbopack" and ships `next/analyze/graph-v1.schema.json`.

## Refresh

1. Use an isolated temporary checkout at the `vercel/next.js` release tag that matches the installed `next` version. Verify the tag's commit and the complete file inventory before import. Stage only this skill with `npx --yes skills@1.5.7 add <reviewed-local-checkout> --skill next-bundle-optimizer --agent codex --copy -y` from a scratch directory. Do not use global defaults, `canary`, or other pack members.
2. Compare the complete source tree and all support files. `bun run skills:sync` re-inserts the marked Core overlay after the frontmatter from `scripts/refresh-overlays/ecosystem-core-overlays.json`; re-check each of its facts against the installed Next.js CLI and the repository and update the overlay there. Record raw upstream hashes separately from adapted bytes.
3. Replace the installed source directory transactionally, keeping this provenance and the licence notice. Update its lock entry and source-audit record in the same change. Never run imported scripts or tests as a refresh side effect.
4. Run `bun run skills:sync`, then non-mutating `bun run skills:verify`, then `bunx vitest run tests/unit/docs`.

Refresh all six `vercel/next.js` skills together at a Next.js upgrade, so they keep matching the installed release. This skill remains ecosystem-owned under `.agents/skills`. Repository authority, secrets policy and installed package evidence outrank generic source recipes.
