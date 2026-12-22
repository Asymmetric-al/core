# 0013. Keep the document purpose digest independent of its producer

Recorded on 20 December 2026 from the acceptance test for
[criterion 1 of #2068](https://github.com/Asymmetric-al/core/issues/2068#issuecomment-6357332555).
This records the existing test contract. Acceptance owns the test, including
its mutations. Implementers must preserve its expectations.

## Decision

The [catalog unit test](../../unit/packages/api/document-purpose-digest.test.ts)
pins a literal 64-character hexadecimal digest at both public entry points.
This keeps the expected result independent of a change to the code that
computes it. The pre-change and post-change catalog commits each need their
own correct pin. The test also checks the exported serializer version
(`"1"`), the manifest algorithm (`"sha256"`) and the manifest schema version.

The [acceptance test](../../unit/acceptance/issue-2068/criterion-1-pinned-digest.acceptance.test.ts)
reads the current pin, mutates each primitive catalog field in turn and checks
that both digests change. It also runs the pinned test in a child Vitest
process. With no mutation the child must pass. With a selected catalog or
serializer mutation it must report an assertion failure. A command that fails
to start would say nothing about whether the pin protects the catalog.
