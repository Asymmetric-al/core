# Tasks

## 1. Delete what no product module reaches

- [x] 1.1 Pin, red first, that no product module of `apps/**` or `packages/**`
      makes a browser database client
      (`tests/unit/packages/database/session-cookie.test.ts`).
- [x] 1.2 For each module to delete, show by search that no product module
      imports it, then delete it with its tests, barrel lines, package exports
      and workflow path filters: the adapter wrapper and its 13 table
      collections, the seeded admin workspace collections, the browser client,
      the data-table mutation and Realtime hooks, four `packages/lib` modules
      and five unused shadcn-studio blocks.

## 2. The gate

- [x] 2.1 Red first, make `scripts/verify/data-boundary-check.mjs` refuse a
      browser database client in any product module of `apps/**` or
      `packages/**`, skipping tests, and drop its browser-helper allowlist.

## 3. The words

- [x] 3.1 Update the five `platform-boundaries` requirements this change
      names, with a new contract section for the first; the other four keep
      their bodies inline.
- [x] 3.2 Update every document that named the browser collections, hooks or
      client as an approved path: the root `AGENTS.md`,
      `packages/database/AGENTS.md`, the three apps' `AGENTS.md`,
      `packages/README.md`, `docs/README.md`, the architecture overview, the
      data-access boundary guide, the client usage matrix, the backend and
      frontend rulebooks, the TanStack guide and inventory, the environment
      variable audit, the Supabase auth, App Router and app architecture
      skills with their mirrors, the comments that named the browser client,
      and the collection registry's kinds and notes. The root, package and
      app `AGENTS.md`, `packages/README.md`, `docs/README.md`, the
      architecture overview, the data-access boundary guide and the backend
      and frontend rulebooks state the one rule (page code reaches data only
      through its own app's API) and the one exception (Storage on the
      project's own host, by path). The others say what replaced the browser
      client where they named it and do not restate the exception; the scope
      comments (`packages/database/document-scope.tsx`,
      `packages/database/request-scope-headers.ts` and the donor dashboard
      layout) name the own-API wrapper.

## 4. Verification

- [x] 4.1 Run the tests that name the changed files, the gate, the OpenSpec
      and docs checks, lint and typecheck of the touched packages, the
      changed browser harness, and the fast preflight.
