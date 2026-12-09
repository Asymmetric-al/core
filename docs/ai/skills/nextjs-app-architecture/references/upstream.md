---
source_name: aurorascharff/nextjs-app-architecture-skill (nextjs-app-architecture)
source_url: https://github.com/aurorascharff/nextjs-app-architecture-skill
source_type: github
upstream_path: SKILL.md
reviewed_commit: 84842f3c66da70462f36753603db86a347dfb83c
skills_lock_hash: 0e13161f7f5b43d6dcd3d0f991f2d854abe01779d97fe7b53dfd5b4cca07354b
license: MIT
last_reviewed: 2026-10-22
---

# Upstream: nextjs-app-architecture

Canonical copy in this repo: `docs/ai/skills/nextjs-app-architecture/` (mirrored to `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` via `bun run skills:sync`).

- **Repository:** https://github.com/aurorascharff/nextjs-app-architecture-skill
- **Upstream path:** `SKILL.md` plus `references/{cache-components,components,example,feature-folders,instant-navigation,pages-suspense,queries-actions,single-page-applications,testing,ux-patterns}.md`
- **License:** MIT; copyright Aurora Scharff (see the ecosystem `LICENSE` copied by the Skills CLI)
- **Install via Skills CLI:** `npx --yes skills@1.5.7` with the reviewed local checkout below

The skill packages next-beats-style RSC composition for Next.js 16 App Router: synchronous pages, feature-owned async server components, colocated skeletons, and Cache Components practice. Inside Core it stays subordinate to installed Next.js docs, `docs/ai/rules/frontend.md`, and the data-access boundary.

## Refresh from ecosystem

1. Select the exact reviewed upstream commit. The current raw upstream pin is
   `84842f3c66da70462f36753603db86a347dfb83c`; advancing it requires reviewing the
   new tree and its diff, not following a mutable branch or dist-tag. Prepare an
   isolated checkout and install outside Core before copying any canonical file:

   ```bash
   set -eu
   refresh_dir=$(mktemp -d)
   reviewed_commit=84842f3c66da70462f36753603db86a347dfb83c
   git clone --no-checkout https://github.com/aurorascharff/nextjs-app-architecture-skill "$refresh_dir/source"
   git -C "$refresh_dir/source" checkout --detach "$reviewed_commit"
   test "$(git -C "$refresh_dir/source" rev-parse HEAD)" = "$reviewed_commit"
   mkdir "$refresh_dir/install"
   (cd "$refresh_dir/install" && npx --yes skills@1.5.7 add "$refresh_dir/source" --skill nextjs-app-architecture --agent codex --copy -y)
   ```

2. Compare the installed `SKILL.md` and `references/*` with that verified Git
   tree and review all additions/deletions before copying into
   `docs/ai/skills/nextjs-app-architecture/`. Preserve this provenance file.
   Reconcile upstream-deleted reference files explicitly; copying only existing
   files would retain stale recipes. Stop on an unexpected tree or hash mismatch.
3. Preserve/reapply the **This repository** and **Core remaps** sections and
   every in-place `CORE: skip file creation` annotation. Retain published API
   examples, real client transports, client-only browser hooks, API-owned tags,
   installed-doc references, pending-attribute wiring, canonical optimistic-state
   commits, variable-height boundary grouping, metadata/cache qualifications,
   and corrected portal snapshot guidance. These are Core adaptations, not
   upstream changes. Review the complete local adaptation diff before syncing.
4. Keep `.claude/skills/nextjs-app-architecture/` as a required generated runtime
   mirror, alongside `.agents/skills/` and `.cursor/skills/`; never delete it as
   an allegedly unused install. Run `bun run skills:sync` only after canonical
   reconciliation, then `bun run skills:verify` and the architecture reference,
   boundary, and routing tests. Do not hand-edit any generated mirror.
5. If the reviewed source actually changed, update `reviewed_commit` and the raw
   upstream `computedHash` from the pinned install's `skills-lock.json` together.
   Preserve the GitHub source identity rather than committing the scratch local
   path; raw provenance must never be recomputed from Core-adapted content. A
   restore of the existing pin keeps both current hashes unchanged. Retain the
   raw tree, hash, reviewed diff, and validation as refresh evidence.

This skill is **not** updated by `bun run skills:refresh-upstream` today.

## Reviewed refresh 2026-10-22

Updated to the complete upstream skill tree at `84842f3c66da70462f36753603db86a347dfb83c` (raw SKILL.md SHA-256 `0e13161f7f5b43d6dcd3d0f991f2d854abe01779d97fe7b53dfd5b4cca07354b`). Added instant-navigation and testing references. A three-way reconciliation retained every Core API ownership remap, installed-doc qualification, authenticated transport example, pending-attribute wiring, canonical optimistic result commit, metadata/cache qualification and portal snapshot correction. New canary-oriented guidance remains subordinate to installed docs and the existing Core frontend and test contracts. Imported scripts, hooks and tests were not executed.

Every newly introduced preview documentation link was reconciled to an existing installed `next@16.4.2` document; no preview doc replaces version-matched local framework evidence.

## Core correction 2026-11-17

Upstream at the reviewed pin still prints `unstable_prefetch()` and `unstable_navigation()`. Next.js 16.4.0 replaced them with `prefetch()` and `navigation()` from `next/cache`, and the installed `next@16.4.5` exports only the new names. Core's copy uses the installed names in `SKILL.md`, `references/instant-navigation.md` and `references/testing.md`. Core's copy also states what those installed documents say about scope: the gates act during runtime rendering, a static prerender still includes the gated content, and neither function affects an initial load. These are Core adaptations to keep on the next refresh unless upstream has made the same changes.

## Core correction 2026-12-09

WP4b PR 1 (`#3128`, `AL-2677`) moved `getDashboardStats` in `@asym/api/reads/dashboard-stats` off the service key and `"use cache"` onto the caller's scoped session client (`getDashboardStats(client, tenantId)`). Core's examples in `references/components.md` and `references/queries-actions.md` reflect the two-argument caller-session signature using `requestScopeOf(auth)` from `@asym/auth/context` and `createClient(scope)` from `@asym/database/supabase/server`. Keep this Core adaptation on future refreshes.
