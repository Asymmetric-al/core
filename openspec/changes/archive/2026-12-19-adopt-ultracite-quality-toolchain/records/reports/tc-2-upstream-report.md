# Draft for anti-slop issue #60 — generic aliases capture unrelated caller bindings

Not posted. This example reproduces a false positive, not the plugin crash.

**Affected build tested:** the MIT-attributed anti-slop bundle at `13909c9e07590f5a85d93c62712259fe14a883f7` shipped by `ultracite@8.3.0`; `oxlint@1.94.0`.

**Minimal reproducible symptom:** enable only `anti-slop/no-unsafe-dictionary-type` and lint this valid TypeScript:

```ts
type Amount = number;
type Totals = Record<string, Amount>;
type Projection<Amount> = Totals;
export type DailyTotals = Projection<unknown>;
```

Put the source in `example.ts`. Use the following config beside it as `config.json`, with the bundled plugin copied beside it as `plugin.mjs`:

```json
{
  "categories": {
    "correctness": "off"
  },
  "jsPlugins": [
    {
      "name": "anti-slop",
      "specifier": "./plugin.mjs"
    }
  ],
  "rules": {
    "anti-slop/no-unsafe-dictionary-type": "error"
  }
}
```

Run the pinned `oxlint -c config.json --format json --threads 1 example.ts`. Observed with the unmodified build: exit 1, `anti-slop(no-unsafe-dictionary-type)` on line 4. Expected and observed with the patch: exit 0, no diagnostic. `Totals` refers to the top-level numeric `Amount`, not the unused type parameter of `Projection`. A separate regression confirmed the same erroneous capture affected the widening classifier.

**Cause and fix:** The dictionary-type resolver seeded each new alias with the previous alias’s parameter map. That made bindings from the caller visible inside the declaration of an unrelated alias. Create a fresh binding map per declaration. Store explicit arguments with their caller environment, and defaults with a snapshot of just the earlier parameters in that declaration. At each of the four reads, evaluate the bound type in its own stored environment. The old eager substitution and bare-reference helpers are then unused and can be removed. The sibling matcher already consumes scoped pairs; no change is needed to it.

**Verification scope:** exact-ID/line checks on two non-crashing fixtures retained genuine findings for both affected rules. The patch only changes `config/oxlint/anti-slop/plugin.mjs`, not attribution or licensing. The separate crash reproduction was not run for this draft.
