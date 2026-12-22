## Context

`CRM_IDENTITY_CONCEPTS` mirrors `public.crm_link_entity_type`, the column type that says what a CRM record link may point to. A parity test derives the enum from the migration chain and compares the two as ordered lists. The acceptance tests of #2257 prove that the parity test fails when either side drifts.

## Decisions

- **A package of its own.** Screens and agent tools need these words without importing server code. The package has no dependency, and its TypeScript configuration leaves out the Node and browser types, so it cannot read or send anything.
- **The CRM's list moves whole, in one file.** The parity and mutation tests then read the moved file instead of the old one, with every assertion kept. `packages/api/src/crm/identity/concepts.ts` re-exports it, so no other import changes.
- **Other concepts get a list of their own.** Adding them to the CRM's list would break its lockstep with the enum.
- **Only concepts have a type.** A type for relationships, roles, policies or actions would be a guess before the first entry exists.
- **For the CRM's concepts, "used" means that a CRM link can store it.** Most of the seventeen are named nowhere else in Core today. The check reads the generated database types, which do not depend on the parity test's own reading of the migrations.
- **A separate change, not `add-missionary-workspace-depth`.** That change publishes the Phase 28 product specification, and its delta is generated from the Phase 28 PRD. This package is shared by every surface and belongs to no phase.

## Risks

A later contributor could add a list and forget its checks. The tests name everything that the package exports, so a new export of any shape fails until it is added to them.
