## 1. The package

- [x] 1.1 Write the entry checks and the package-boundary checks first, and show that each one fails when its rule is broken.
- [x] 1.2 Add `@asym/ontology`, move the CRM's seventeen concepts into it unchanged, and re-export them from `@asym/api/crm`.
- [x] 1.3 Point the enum parity test and the #2257 and #2256 acceptance tests at the moved file, with every assertion kept.
- [x] 1.4 Register the workspace in the lockfile, build, preview, lint and type-check inventories and the architecture documents.

## 2. The accepted text

- [x] 2.1 Amend ADR-0001 so that the lockstep rule binds the CRM's own list only.

## 3. Verification

- [x] 3.1 Run the tests that name the changed files, typecheck and lint for the touched workspaces, the workspace contract, and the OpenSpec and documentation checks.
