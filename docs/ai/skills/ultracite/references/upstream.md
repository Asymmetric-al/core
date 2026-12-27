---
source_name: haydenbleasel/ultracite
source_url: https://github.com/haydenbleasel/ultracite
source_type: github
upstream_path: skills/ultracite/SKILL.md
reviewed_commit: 7e5575349d6c910a630df7cfcf413a049548ae36
package: ultracite@8.4.1
license: MIT
last_reviewed: 2026-12-22
---

# Ultracite skill source

The [official skill](https://github.com/haydenbleasel/ultracite/tree/7e5575349d6c910a630df7cfcf413a049548ae36/skills/ultracite)
at tag `ultracite@8.4.1` matches `skills/ultracite/` in the
[published package](https://registry.npmjs.org/ultracite/-/ultracite-8.4.1.tgz).
The package integrity matches `bun.lock`. Core's anti-slop patch changes the
plugin only. The [MIT notice](UPSTREAM-LICENSE) matches both the bundled
skill's license and the repository's
[license.md](https://github.com/haydenbleasel/ultracite/blob/7e5575349d6c910a630df7cfcf413a049548ae36/license.md).

## Raw SHA-256 digests

- `SKILL.md` — `199c51486618eb7609d8ae6caae613777eb79cdb6b3c0c3dbda22719edc21b44`
- Seven-file skill tree — `61aa5fbf984e9f83c0e4f2c4b5f574000c7ab9b048e6e001471681af0bdd657d`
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
