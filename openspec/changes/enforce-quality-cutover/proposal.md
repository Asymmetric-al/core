## Why

A developer could receive a green result after lint skipped a requested path, used an unapproved suppression, or ran with a different compiler. Changes could also replace a comment or enlarge a UI exception by updating the ledger in the same patch. These gaps affected both humans and coding assistants.

## What Changes

- Check the running toolchain and the provenance of the compiler executables. Compile central tests in the environments they actually use.
- Apply the same suppression and path controls to the residual, Query and shared UI checks. Treat warnings as failures. Keep partial staging intact and separate safe repairs from changes requiring review.
- Check protected exceptions against the target history, including source text for the comment ban. Extend browser lint to performance specs.
- Give every supported client the same entry instructions and explicit checks when edit hooks do not run. Keep unit tests isolated from external services.

## Capabilities

### Modified Capabilities

- `code-quality-toolchain` gains checks for effective runtimes, program coverage, trusted changes to exceptions, test isolation and targeted feedback.
- `ci-runner-policy` permits one GitHub-hosted Windows job for cold and warm toolchain qualification. Existing required checks and the empty self-hosted runner allowlist remain unchanged.

## Impact

The change affects development setup, automated checks, local repairs, test projects, and the first edit on a new checkout. The product schema and user-facing changes have their own specifications. Production promotion is a separate release with its own database and application checks.
