# 0013. Keep the document purpose digest independent of its producer

Recorded on 20 December 2026 from the acceptance test for
[criterion 1 of #2068](https://github.com/Asymmetric-al/core/issues/2068#issuecomment-6357332555).
Amended on 22 December 2026 under
[#3537](https://github.com/Asymmetric-al/core/issues/3537): the unit test now
holds the whole contract. The acceptance tests that ran it again in child
processes (#2068 criterion 1 and #2206) are gone.

## Decision

The [catalog unit test](../../unit/packages/api/document-purpose-digest.test.ts)
pins a literal 64-character hexadecimal digest at both public entry points.
This keeps the expected result independent of a change to the code that
computes it. The pre-change and post-change catalog commits each need their
own correct pin. The test also checks the exported serializer version
(`"1"`), the manifest algorithm (`"sha256"`) and the manifest schema version.

The same test changes each primitive catalog value in turn and requires a
digest other than the pin. This catches a serializer that ignores a field,
which the pin alone misses once someone updates it. The manifest must also list
every catalog entry unchanged.

The ICU default locale is fixed at process start, so the test runs itself again
in a fresh process under each of four locales. Each child reports its collation
order, which proves that the locale took effect.
