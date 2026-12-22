# Tasks

## 1. Re-evaluation and authority

- [x] 1.1 Recount effective Oxlint rules and component mappings across apps, packages and tests. Record the source revision, ordered overrides, vendor boundary and diagnostic probes in `design.md`.
- [ ] 1.2 Record the owner's dated ruling on the remaining shared-component and coverage work in `proposal.md`. Keep implementation pending until ratified. If declined, follow the owner's disposition without changing lint.

## 2. Accessibility lint after ratification

- [ ] 2.1 Reproduce the inventory at the implementation revision. Write failing tests for missing coverage in a discovered JSX workspace, including a package outside the shadcn bridge. Preserve the current checks and the exact vendored boundary.
- [ ] 2.2 Exercise inaccessible and corrected examples through the real lint entry point for images, anchors, labels, roles, keyboard access and tab order. Include an ordinary span with a tab stop and a correctly valued separator.
- [ ] 2.3 Classify shared exports and verify native defaults. Test direct, aliased, namespace, internally imported and rebound uses, including `ButtonLink`. Cover name collisions, composite components and Base UI composition before enabling mappings.
- [ ] 2.4 Repair findings at their owners with red-green behavior tests. Verify no new exceptions, debt ledger, suppression counts, ignored paths or broader tab-index allowance. Check existing directive validation and typed unused-directive reporting.
- [ ] 2.5 Verify rendered keyboard and pointer behavior and axe results for affected controls. Confirm the column separator's value and range follow its displayed width and that the fixed case stays out of the tab order. A removed current value must fail a behavior test.

## 3. Integration verification

- [ ] 3.1 Run affected tests, `bun run lint`, `bun run format:check`, `bun run openspec -- validate enforce-jsx-a11y-lint --strict` and `bun run verify:openspec-deltas`. Check rollback preserves the existing coverage.
- [ ] 3.2 Verify the required lint job on the exact implementation head. Keep this proposal independent of the advisory audit changes and archive only after acceptance and merge.
