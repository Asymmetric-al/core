# The server-entry load gate

Release 9 passed every gate and thirteen route handlers answered an empty `500`
on hosting: a dependency `require()`d an ES module, which the hosting runtime's
Node refuses (`ERR_REQUIRE_ESM`). Local Node allows it, so nothing local saw it.
The gate loads the server's entries the way hosting loads them, on a Node that
refuses it too.

It runs in `bun run test:unit` (`tests/unit/scripts/server-entries-load.test.ts`),
so in `ci:preflight` and `release:production` as well. By hand:

```bash
NODE_BINARY="$(command -v node)" bun scripts/verify/server-entries-load.mjs
```

It prints one line of JSON (`built`, `loaded`, `failures`) and exits `1` on any
failure.

## What it loads

`scripts/verify/server-entries-load.mjs` bundles these entries as the hosting
build bundles them, then loads each once with `node
--no-experimental-require-module`:

- every export of `packages/api` whose target is a TypeScript file, and each
  module a wildcard export reaches (the Support Hub reads and mutations);
- the three `@asym/lib` server entries: the post link policy, the HTML
  sanitizer and `SafeHtml`;
- every route file under `apps/admin/app`, `apps/donor/app` and
  `apps/missionary/app`, the GraphQL and Payload routes among them.

An export whose file is missing fails as `MISSING_FILE`; it is never dropped.

## What it keeps external, and how it loads it

A package the hosting build keeps external is loaded at run time, not bundled,
so the gate keeps it external too. The list is Next's own
(`next/dist/lib/server-external-packages.jsonc`), `next`, `react` and
`react-dom`, and what the wrappers each app's `next.config.ts` imports add:
`withSentryConfig` (all three apps) and `withPayload` (admin). The gate asks the
wrappers themselves, so an upgrade that changes their lists changes the gate's.
It builds all entries at once with the three apps' lists together: an entry of
donor or missionary is then held to Payload's list as well, which is stricter,
never weaker.

Hosting loads an external through `require()` when the package has a CommonJS
entry, so the gate resolves it as `require()` does: the CommonJS branch of a
dual package (`pg/lib/index.js`, not `pg/esm/index.mjs`). A package with only an
ES module entry is imported, as hosting imports it.

The gate runs under Bun, whose built-in list includes `undici` and `ws`. It
takes Node's own built-in list from the Node binary that loads the entries, and
bundles a package that only Bun has built in from its installed copy.

The loader starts with only the system variables a process needs, no secret,
`NODE_ENV=test` (so Payload's fixed local secret stands in) and
`SKIP_ENV_VALIDATION=1`.

## What it does not cover

- Server components (pages and layouts), the server render of client
  components, and Server Actions.
- Jobs: an Inngest function's body. The route that serves them is loaded.
- A `require()` or `import()` made only when a handler runs: the gate loads
  each module, it does not call it.
- Routes a build adds that are not files under `app/`, such as `withEve`'s
  `/eve/v1/`, metadata files such as `manifest.ts`, and each app's `proxy.ts`.

## Packages that would fail the same way, and why each is safe today

- `html-react-parser@6.1.9`: its CommonJS build requires the ES-module-only
  `domhandler@6.0.1`, and both `require()` and `import()` of it fail on such a
  Node. It is safe while it is bundled: no external list names it, and the gate
  bundles it the same way.
- `pino-pretty`: Next keeps it external. Its command-line entry (`bin.js`)
  requires the ES-module-only `strip-json-comments@5.0.3`, but no server entry
  loads the command line; its library entry loads.
- `file-type@22`: ES modules only, kept external by `withPayload`. Payload
  imports it from ES module code, and an import of an ES module is allowed.

A package that moves onto an external list, or starts to be required from
CommonJS, fails the gate.

## The `jsdom` pin

`packages/lib` pins `jsdom@26.1.0` for the server sanitizer, because
`jsdom@30`'s graph requires ES modules through `require()`. Revisit the pin
when a newer `jsdom`'s whole graph loads without `require()` of an ES module
(raise the pin and run the gate), or when the hosting runtime allows
`require()` of ES modules. The repository root keeps `jsdom@30` for Vitest,
which runs on local Node.
