---
source_name: haydenbleasel/ultracite
source_url: https://github.com/haydenbleasel/ultracite
source_type: github
upstream_path: skills/ultracite/SKILL.md
reviewed_commit: c90eb9794b55e03ed3c37b17748bbf5abb203fdf
package: ultracite@8.3.2
license: MIT
last_reviewed: 2026-12-15
---

# Ultracite skill source

The [official skill](https://github.com/haydenbleasel/ultracite/tree/c90eb9794b55e03ed3c37b17748bbf5abb203fdf/skills/ultracite)
at tag `ultracite@8.3.2` matches `skills/ultracite/` in the
[published package](https://registry.npmjs.org/ultracite/-/ultracite-8.3.2.tgz).
The package integrity matches `bun.lock`. Core's anti-slop patch changes the
plugin only. The [MIT notice](UPSTREAM-LICENSE) comes from the repository's
[license.md](https://github.com/haydenbleasel/ultracite/blob/c90eb9794b55e03ed3c37b17748bbf5abb203fdf/license.md).

## Raw SHA-256 digests

- `SKILL.md` — `0a89fadb555389710ee0a756591b93e9c657f8fa8aa12a6506a13a9e936516f3`
- Six-file skill tree — `81d797c091a0b8b73b8950326fda98fd9b85c9d1d70c623ee43d83d8855fd5bf`
- `license.md` — `1489f7f3f3a315714a5499c0edd932102db31228dfc17eebf4c89a620988a813`

For the tree digest, sort paths relative to `skills/ultracite/` using forward
slashes. Hash each path, NUL, original file bytes and NUL in that order in
one SHA-256 stream.

## Core adaptations

This Core-authored adapter uses the [agent skill](https://www.ultracite.ai/docs/ai/skills)
for configuration discovery, diagnosis and code review. It selects guidance
from `references/code-standards.md` on narrowing, effects and assertions.
It omits the generic CLI setup, alternative backends, bulk suppression and
`references/upgrades/v5.md` through `v8.md`. Core already owns the launcher,
formatter, editor settings and hooks. The existing `lint-and-validate` skill
covers general check selection. This skill handles Core's typed and untyped
runs, bridge diagnostics and fixes.

## Refresh workflow

1. On an approved cohort change, match the release tag to the package's
   `gitHead` and the archive integrity to `bun.lock`. Compare every bundled
   skill file to the pinned repository tree and review the license again.
2. Review the changes against Core's scripts and rulebook. Update this
   canonical adapter, notice and raw digests before running `bun run skills:sync`.
3. Inspect the mirrors. Refresh installed hashes with
   `node scripts/update-skill-audit-hashes.mjs --skill ultracite` after
   updating the source audit record. Run `bun run skills:verify` and
   `bunx vitest run tests/unit/docs`.
