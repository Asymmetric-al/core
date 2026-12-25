# Proposal

## Why

Core's Oxlint policy already enforces 34 JSX accessibility rules in first-party
TSX and JSX across the three apps, shared packages and tests. The former
six-rule Next.js ESLint inventory no longer describes the lint gate.

Two gaps remain. Wrappers can hide native markup from static rules, and a
clean lint run can miss behavior that depends on focus or live state. For
example, the current rules reject a bare span in the tab order but accept a
focusable separator that omits its current position. See the scope measurements
and probes in `design.md`.

## What Changes

- Preserve existing Oxlint coverage and verify it with failing and corrected
  examples at the real lint entry point, including package renderers.
- Extend native-element checks to shared components whose default element can
  be established. Check aliases, collisions and composition before enabling
  mappings. Keep rendered tests for behavior static analysis cannot verify.
- Repair findings before adoption. Add no accessibility debt allowance,
  suppression ledger, new inline exceptions or broader tab-index exemption.

## Authority

**Proposed. Not ratified.** The owner must approve the remaining lint and
component coverage work before implementation.

On 2026-11-18 the owner replied “Do #2” to the option that retired the
Shadscan gate and described the proposed JSX accessibility baseline as “a new
ledger”. The ruling covered retirement only. The original accessibility plan
moved here from `make-shadscan-advisory` that day.

The 2026-12-20 re-evaluation updates this proposal for the accepted
`code-quality-toolchain` contract. The ledger option has been removed. The
existing Oxlint rules and independent fixes to shared UI defects do not
constitute approval of this proposal.

## Capabilities

### New Capabilities

- `ui-quality-audits` adds accessibility coverage requirements alongside the
  separately proposed advisory audit requirements.

### Modified Capabilities

None. The accepted `code-quality-toolchain` requirements remain in force.

## Impact

Future work would affect the root Oxlint policy, lint fixtures and shared
component consumers. The existing lint gate remains the enforcement point.
There is no new dependency, design system, CI job or change to the advisory
reports, browser severity policy, product routes, data or access control.

## Rollback

Revert the added checks and mappings together if they misclassify supported
composition. Preserve the existing rules, independent UI repairs and their
behavior tests.
