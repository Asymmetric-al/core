# `@asym/ontology`

Core's shared vocabulary: what the things in Core are called and what they
mean, as typed constants that screens, the server and agent tools can import.

It describes and never decides. It holds no record, permission, threshold or
setting, does no input or output, and imports no other workspace package.

## What is in it

`src/crm-concepts.ts` holds the CRM's seventeen concepts. `@asym/api/crm`
exports the same list.

The vocabulary is meant for five kinds of entry: concepts, relationships,
roles, policies and actions. Only concepts exist so far. The change that needs
the first entry of another kind adds that kind's type.

## Adding an entry

- Add it in the change that ships the feature it describes.
- **The CRM's list is locked to the database.** Its ids and
  `public.crm_link_entity_type` change together, and only by appending
  ([ADR-0001](../../docs/adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md),
  Amendments). Do not add a concept there unless a CRM record link must point
  to it.
- Put any other concept in a list of its own beside the CRM's, export it from
  `src/index.ts`, and add it to the checks in
  `tests/unit/packages/ontology/entries.test.ts`. They fail on any new export
  until you do.

## Checks

`bunx vitest run tests/unit/packages/ontology tests/unit/packages/api/crm-identity`

They fail when an entry points to something missing, two entries of a kind
share a name, an entry is used nowhere, the CRM's list and the database enum
differ, or the package imports anything outside itself. `tsconfig.json` leaves
out the Node and browser types, so `fetch` or `process` does not compile here.

For the CRM's concepts, "used" means that a CRM record link can store it. A
list with another use names that use in its own check.
