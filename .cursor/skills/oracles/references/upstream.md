---
npm_package: "@tanstack/oracles@0.0.9"
companion_package: "@tanstack/eslint-plugin-oracles"
source_repository: "https://github.com/TanStack/oracles"
source_path: "packages/oracles/skills"
license: "MIT"
reviewed: 2026-12-23
---

# Provenance: the `oracles` router skill

This skill is written by Core. It copies nothing from the upstream package: it
names the skills and documents that ship inside the installed
`@tanstack/oracles` release and tells the agent to read them there.

## What is upstream

- Package: `@tanstack/oracles`, published to npm from
  `https://github.com/TanStack/oracles` (`packages/oracles`), MIT licensed.
  The installed `package.json` states the license; the tarball carries no
  license file, so its text is in the repository.
- The release reviewed is the one named in `npm_package` above. It is the
  exact version pinned in the root `package.json`, and `bun.lock` records the
  integrity of the tarball that was read. The published tarball carries no
  commit identifier, so the release and that integrity are the identity of
  what was reviewed.
- Skills in that release: `oracles-explore`, `oracles-design`,
  `oracles-review`, `oracles-evaluate-review`, `oracles-explain`,
  `oracles-setup`, each a `SKILL.md` under `node_modules/@tanstack/oracles/skills/`, with the
  documents they link to under `node_modules/@tanstack/oracles/docs/`.

## Why a pointer and not a copy

The upstream skills link to the package's `docs/` folder by relative path and
say to read them from the installed package, so that skills and documents
match the installed release. A vendored copy would break those links and
drift from the code. One router keeps the client's skill listing short; the
six upstream names stay discoverable through it.

## Core adaptations

Core's differences from the upstream method are stated once, in
`docs/ai/rules/oracles.md`: accepted authority for every law, the companion
file in place of comments, exact pins in place of `@latest`, Core's three
commands in place of the tool's own, the gap ledger, and review depth.

## Refresh workflow

This skill is **not** updated by `bun run skills:refresh-upstream`. An upgrade
is one change that:

1. moves the exact pins of `@tanstack/oracles` and
   `@tanstack/eslint-plugin-oracles` in the root `package.json` and the
   lockfile, and drops the patch of the old release from
   `tooling/quality/patches/` or renews it for the new one;
2. re-reads the installed skills and documents, and updates the route table
   in `SKILL.md` to the skills the new release ships;
3. updates `npm_package` and `reviewed` above;
4. re-reads `docs/ai/rules/oracles.md` against the new release, in particular
   the table of differences and the gap check's exit behavior, and reads the
   gap check's outcome names and counts against `scripts/oracles/gaps.mjs`;
5. runs `bun run skills:sync`, `bun run skills:verify`,
   `node scripts/update-skill-audit-hashes.mjs --skill oracles`,
   `bunx vitest run tests/unit/docs/oracles-skill.test.ts`, and the three
   oracle commands;
6. compares the gap check's results before and after, one change at a time by
   its `key`, so that no change the gate judged is dropped;
7. makes a law fail on purpose and runs the `Replay:` line it prints from the
   repository root.

`tests/unit/docs/oracles-skill.test.ts` fails while the installed release
differs from the pin, while this file names another release, or while the
route table differs from the skills the release ships.
