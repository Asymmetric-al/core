# The server-entry load gate

Release 9 passed every gate and thirteen route handlers answered an empty `500`
on hosting: a dependency `require()`d an ES module, which the hosting runtime's
Node refuses (`ERR_REQUIRE_ESM`). Local Node allows it, so nothing local saw it.
The gate loads the server's entries the way hosting loads them, on a Node that
refuses it too.

It runs in `bun run test:unit` (`tests/unit/scripts/server-entries-load.test.ts`),
so in `ci:preflight` and, through the full profile that a push to `production`
runs, in every release as well. By hand:

```bash
bun scripts/verify/server-entries-load.mjs
```

It loads with the `node` on the `PATH`; set `NODE_BINARY` to use another Node
binary. It prints one line of JSON (`built`, `loaded`, `failures`, `wrote`) and
exits `1` on any failure.

## What it loads

`scripts/verify/server-entries-load.mjs` bundles these entries with
`process.env.NODE_ENV` defined as `production`, as the production build defines
it, then loads each once with `node --no-experimental-require-module`:

- every export of `packages/api`, and each module a wildcard export reaches,
  at any depth (the Support Hub reads and mutations);
- the three `@asym/lib` server entries: the post link policy, the HTML
  sanitizer and `SafeHtml`;
- every route file under `apps/admin/app`, `apps/donor/app` and
  `apps/missionary/app`, the GraphQL and Payload routes among them.

An export it cannot load fails by its name; none is dropped. A missing file
fails as `MISSING_FILE`, a wildcard that matches no file as `NO_MATCH`, and a
target that is not one TypeScript file (a conditional object, a JSON file) as
`UNSUPPORTED_EXPORT`. A build that fails is reported beside the exports refused
before it.

## What it keeps external, and how it loads it

A package the hosting build keeps external is loaded at run time, not bundled,
so the gate keeps it external too. The list is:

- Next's own (`next/dist/lib/server-external-packages.jsonc`), with `next`,
  `react` and `react-dom`;
- what each app lists itself in `serverExternalPackages`, read with the
  TypeScript parser, so comments are ignored. Anything but one array of string
  literals (a spread, a name, a call, a `.concat`) fails the gate, naming the
  app;
- what the wrappers each app's `next.config.ts` imports (by its import
  declarations) add: `withSentryConfig`
  (all three apps) and `withPayload` (admin). The gate asks the wrappers
  themselves, as for a production build whatever `NODE_ENV` it runs under, so an
  upgrade that changes their lists changes the gate's.

It builds all entries at once with the three apps' lists together: an entry of
donor or missionary is then held to Payload's list as well, which is stricter,
never weaker.

The two shims write no path of an external: each use of one becomes a call that
the loader answers. A `require.resolve` is the exception, below.

- **Resolving and loading:** the loader's own Node resolves the package from the
  importing file's directory as `require()` resolves it (`require`, `node` and
  `default`; neither `module-sync` nor `bun`), and loads it with `require()`, as
  hosting loads an external that has a CommonJS entry. A JSON file is
  required. A `require()` in bundled code is always a `require()`, so it fails
  on an ES-module-only package as hosting fails.
- **ES modules:** only an `import` of a package whose resolved entry is an ES
  module, or that has no `require` entry, is imported instead, before the
  entries load, as hosting imports it.
- **Interop:** an entry receives the external's own value, untouched. A default
  import is the `require()` value itself, its `default` when the value sets
  `__esModule`, or an ES module's own default. A named import, and a namespace
  import's names, follow Turbopack's interop: the value's own and inherited
  properties, without `__esModule` and, for a function, without its `length`,
  `name` and `prototype`.
- **Failures:** an external that fails to load fails every entry that reaches
  it, whether or not another entry caught the throw.
- **`require.resolve`:** a `require.resolve` of an external is answered when the
  bundle is built, by the loader's own Node, from the importing directory, and
  that path is written into the bundle.

Where this differs from hosting:

- Turbopack decides at build time whether an external is required or imported;
  the gate decides at load time, from the same resolution.
- A dynamic `import()` of an external gets the value's own properties and the
  whole value as its `default`, so for a module marked `__esModule`, or an ES
  module, that default is not a static import's (a limit).
- A namespace import of an ES module that has no default export still has a
  `default` key, `undefined` (a limit).
- A JSON file that a package exports for `import` only fails with
  `ERR_IMPORT_ATTRIBUTE_MISSING`.
- A module marked `__esModule` that has no `default` gives `undefined` as its
  default import; Turbopack gives the whole value.
- An ES module's default is read once, at load, not live.
- A CommonJS module whose `Symbol.toStringTag` is `"Module"` gives its `default`
  property as its default.
- Bun, not Turbopack, bundles everything that is not external. The build
  defines `process.env.NODE_ENV` as a production build does, but not the other
  values a Next production build defines: `process.env.NEXT_RUNTIME`,
  `process.env.TURBOPACK` and `process.turbopack`, `process.browser`, and the
  configuration's own `env`.

The gate runs under Bun, whose built-in list includes `undici` and `ws`. It
takes Node's own built-in list from the Node binary that loads the entries, and
bundles a package that only Bun has built in from its installed copy.

## The loader's environment

The loader starts with only these:

- the system variables a process needs, and no value of the gate's own
  environment;
- `NODE_ENV=production` and `SKIP_ENV_VALIDATION=1`;
- `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`, set to example
  values;
- a placeholder made for the run wherever an entry needs a value only to load:
  random, never a real value, never printed.

Today there is one placeholder: `PAYLOAD_SECRET`, which
`apps/admin/app/(payload)/web-studio/api/[...slug]/route.ts` needs to load
under production. Without it, that route alone fails. The placeholder is there
for every entry in the run, so an entry of another app that came to need
`PAYLOAD_SECRET` at load would pass here: a limit.

The loader writes its result to a file, so an entry that prints while it loads
cannot break the report; `wrote` names each such entry.

The loader has 180 seconds (`LOAD_LIMIT_MS`); a normal run takes a few seconds.
When the time runs out the loader is ended with every process it started (its
process group; on Windows, the loader itself), and the entry it was loading
fails as `LOAD_TIMEOUT`. The report keeps what the loader had recorded: the
entries it loaded or failed, and those that printed.

## What it does not cover

A change in one of these can still pass the gate and fail on hosting:

- Server components (pages and layouts), the server render of client
  components, and Server Actions.
- Each app's `instrumentation.ts`, and what it loads at a cold start
  (`sentry.server.config.ts`).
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

A package that moves onto an external list and has a CommonJS entry is loaded
by `require()` from then on, and fails the gate if its CommonJS graph requires
an ES module.

## The `jsdom` pin

`packages/lib` pins `jsdom@26.1.0` for the server sanitizer, because
`jsdom@30`'s graph requires ES modules through `require()`. Revisit the pin
when a newer `jsdom`'s whole graph loads without `require()` of an ES module
(raise the pin and run the gate), or when the hosting runtime allows
`require()` of ES modules. The repository root keeps `jsdom@30` for Vitest,
which runs on local Node.
