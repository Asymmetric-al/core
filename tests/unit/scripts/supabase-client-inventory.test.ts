import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { git } from "../../../scripts/lib/quality-base.mjs";
import {
  ALTERNATE_SCHEMA_ALLOWLIST,
  inventory,
  repositoryInventory,
  scanInventory,
  verifyInventorySites,
} from "../../../scripts/verify/supabase-client-inventory.mts";

const sources = {
  "packages/database/types/supabase.generated.ts": `
    export type Fragment = { public: { Tables: {} } };
    export type Database = { public: {
      Tables: { people: { Row: { id: string }, Insert: {}, Update: {}, Relationships: [] } },
      Views: {}, Functions: {}
    }};
  `,
  "packages/db/barrel.ts": `
    export { createClient as make } from "@supabase/supabase-js";
    export type { Database as Schema } from "../database/types/supabase.generated";
  `,
  "packages/db/client.ts": `
    import { make, type Schema } from "./barrel";
    const alias = make;
    export const open = () => alias("", "");
    export const typed = () => alias<Schema>("", "");
    type Database = { public: { Tables: {}, Views: {}, Functions: {} } };
    const partial = make<Database>("", "");
    import type { Fragment } from "../database/types/supabase.generated";
    import { createBrowserClient } from "@supabase/ssr";
    const browser = createBrowserClient<Fragment>("", "");
    import { createServerClient } from "@supabase/ssr";
    export function optional(build?: typeof createServerClient) {
      const client = (build ?? createServerClient)("", "", { cookies: { getAll: () => [] } });
      return { client };
    }
    export function get() { return { client: open() }; }
    type Restricted = { rpc(name: string): PromiseLike<{ data: unknown }> };
    export function restricted(): Restricted { const client: Restricted = open(); return client; }
    const facade = restricted();
  `,
  "apps/admin/read.ts": `
    import { get as acquire, typed } from "../../packages/db/client";
    type Row = { id: string };
    const { client: db } = acquire();
    const { data: items, error } = await db.from("people").select("id");
    const alias = items ?? [];
    const rows = alias as Row[];
    const alreadyTyped = rows[0]!;
    const narrowedTyped = alreadyTyped as { id: string };
    const first = <Row>alias[0];
    const missing = items!;
    const scoped = (await db.schema("public").from("people").select("id")).data as Row[];
    const status = error as Error;
    const checked = (await typed().from("people").select("id")).data as Row[];
    function createClient() { return { from() { return { data: [] }; } }; }
    const unrelated = createClient().from().data as Row[];
  `,
  "scripts/read.mjs": `
    import * as sdk from "@supabase/supabase-js";
    const db = new sdk.SupabaseClient("", "");
    import path from "node:path";
    function copyPlan() { return { from: path.join("source", "file"), to: "folder" }; }
    const plan = copyPlan();
  `,
  "tests/fixtures/server.cjs": `
    const { createServerClient: server } = require("@supabase/ssr");
    const client = server("", "", {});
  `,
  "packages/db/ports.ts": `
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { createServerClient } from "@supabase/ssr";
    type Session = Pick<ReturnType<typeof createServerClient>, "from" | "rpc">;
    type Port = { rpc?(name: string): PromiseLike<{ data: unknown; error: unknown }> };
    async function read(session: Session, port: Port, db: SupabaseClient) {
      const direct = await session.rpc("list");
      if (!port.rpc) return [];
      const narrowed = await port.rpc("list");
      const parse = (value: unknown) => value as number[];
      const load = async (page: () => PromiseLike<{ data: unknown }>) => {
        const { data } = await page();
        return data as string[];
      };
      return [
        direct.data as number[],
        narrowed.data as number[],
        parse((await db.rpc("parse")).data),
        load(() => { const query = db.from("people"); return query.select("id"); }),
      ];
    }
  `,
  "apps/admin/local.ts": `
    export { open as connect } from "../../packages/db/client";
  `,
  "apps/admin/through.ts": `
    import { connect as link } from "@/local";
    const query = () => link().from("transactions").select("id");
    const result = await query();
    const packet = { payload: result.data } satisfies { payload: unknown };
  `,
  "tests/read.test.ts": `
    import { open } from "../packages/db/client";
    import type { SupabaseClient } from "@supabase/supabase-js";
    async function load(db: Pick<SupabaseClient, "rpc">) {
      return db.rpc("list");
    }
    const [result, unrelated] = await Promise.all([load(open()), Promise.resolve(1)]);
    const rows = (result.data ?? []) as unknown as string[];
    const other = unrelated as number;
    const forced = await open().from("people").select().maybeSingle<string>();
    const forcedValue = forced.data!;
    const narrowed = await (open() as { rpc(name: string): Promise<{ data: unknown }> }).rpc("load");
    const payload = narrowed.data as string;
    const local = { rpc: () => ({ data: true }) };
    const safe = local.rpc().data as boolean;
    function read(c: Pick<ReturnType<typeof open>, "from">) {
      return c.from("people").select("id");
    }
    const response = await read(open());
    const ids = response.data?.map(row => row.id as string);

  `,
};

function inFixture<T>(
  files: Record<string, string>,
  inspect: (root: string, files: string[]) => T,
) {
  const root = mkdtempSync(path.join(tmpdir(), "supabase-inventory-"));

  try {
    for (const [file, source] of Object.entries(files)) {
      const target = path.join(root, file);

      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, source);
    }

    return inspect(root, Object.keys(files));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function scan(files: Record<string, string> = sources) {
  return inFixture(files, inventory);
}

function commitBase(root: string) {
  git(root, ["init", "--quiet", "--initial-branch=develop"]);
  git(root, ["add", "--all"]);
  git(root, [
    "-c",
    "user.name=Inventory",
    "-c",
    "user.email=inventory@example.org",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "--quiet",
    "-m",
    "base",
  ]);
  git(root, ["update-ref", "refs/remotes/origin/develop", "HEAD"]);
}

describe("local Supabase inventory", () => {
  const factory = `
    import { createClient } from "@supabase/supabase-js";
    export const open = () => createClient("", "");
  `;

  it("scans only changed files and their importers through a barrel without a committed manifest", () => {
    inFixture(
      {
        "apps/admin/client.ts": factory,
        "packages/db/open.ts": "export const open = () => null;",
        "packages/db/index.ts": 'export { open } from "./open";',
        "apps/admin/read.ts":
          'import { open } from "../../packages/db"; open();',
      },
      (root) => {
        commitBase(root);
        writeFileSync(path.join(root, "packages/db/open.ts"), factory);
        writeFileSync(path.join(root, "packages/db/added.ts"), factory);
        git(root, ["add", "packages/db/added.ts"]);

        const local = repositoryInventory(root, true, {});
        const full = repositoryInventory(root, false, {});

        expect(local.partial).toBe(true);
        expect(full.partial).toBe(false);
        expect(local.inspected).toBe(4);
        expect(full.inspected).toBe(5);
        expect(local.sites).toContainEqual(
          expect.objectContaining({
            file: "apps/admin/read.ts",
            kind: "call",
            name: "open",
          }),
        );
        expect(local.sites).not.toContainEqual(
          expect.objectContaining({
            file: "apps/admin/client.ts",
          }),
        );
        expect(() =>
          verifyInventorySites(local.sites, { full: false }),
        ).toThrow(/untyped Supabase/);
      },
    );
  });

  const typedFactory = `
    import { createClient } from "@supabase/supabase-js";
    import type { Database } from "../database/types/supabase.generated";
    export const open = () => createClient<Database>("", "");
  `;

  it.each([
    ["untyped", typedFactory, factory, 'export * as db from "./open";'],
    [
      "generated",
      factory,
      typedFactory,
      'export /* api */ * as db from "./open.js";',
    ],
  ])(
    "refreshes %s callers through a namespace re-export and deferred import",
    (database, before, after, barrel) => {
      inFixture(
        {
          "packages/database/types/supabase.generated.ts":
            sources["packages/database/types/supabase.generated.ts"],
          "packages/db/open.ts": before,
          "packages/db/index.ts": barrel,
          "apps/admin/client.ts":
            'import { db } from "../../packages/db"; db.open();',
          "apps/admin/deferred.ts":
            'import defer * as db from "../../packages/db/open"; db.open().from("people");',
          "apps/admin/quoted.ts": `const quote = /["']/; import { open } from "../../packages/db/open"; open();`,
          "apps/admin/read.ts":
            'import { db } from "../../packages/db"; db.open().from("people");',
          "apps/admin/unrelated.ts": factory,
        },
        (root) => {
          commitBase(root);
          writeFileSync(path.join(root, "packages/db/open.ts"), after);

          const local = repositoryInventory(root, true, {});
          const full = repositoryInventory(root, false, {});

          expect(local.partial).toBe(true);
          expect(local.inspected).toBeLessThan(full.inspected);
          expect(
            local.sites.filter((site) => site.kind === "call"),
          ).toMatchObject([
            { file: "apps/admin/client.ts", database },
            { file: "apps/admin/deferred.ts", database },
            { file: "apps/admin/quoted.ts", database },
            { file: "apps/admin/read.ts", database },
          ]);
        },
      );
    },
  );

  it("drops stale sites from unchanged importers when the last SDK import goes away", () => {
    inFixture(
      {
        "packages/db/open.ts": factory,
        "apps/admin/read.ts":
          'import { open } from "../../packages/db/open"; open();',
      },
      (root) => {
        commitBase(root);
        writeFileSync(
          path.join(root, "packages/db/open.ts"),
          "export const open = () => null;",
        );

        expect(repositoryInventory(root, true, {})).toMatchObject({
          partial: true,
          sites: [],
        });
      },
    );
  });

  it("drops deleted files by falling back to a full scan", () => {
    inFixture({ "scripts/db.ts": factory }, (root) => {
      commitBase(root);
      git(root, ["rm", "scripts/db.ts"]);

      expect(repositoryInventory(root, true, {})).toMatchObject({
        partial: false,
        sites: [],
      });
    });
  });

  it("keeps CI and missing merge bases on the full scan", () => {
    inFixture({}, (root) => {
      commitBase(root);
      expect(repositoryInventory(root, true, { CI: "1" }).partial).toBe(false);
      expect(
        repositoryInventory(root, true, { GITHUB_ACTIONS: "true" }).partial,
      ).toBe(false);
      git(root, ["update-ref", "-d", "refs/remotes/origin/develop"]);
      expect(repositoryInventory(root, true, {}).partial).toBe(false);
    });
  });

  it.each([
    "bun.lock",
    "apps/admin/tsconfig.json",
    "packages/api/package.json",
    "packages/database/types/supabase.generated.ts",
    "packages/api/src/shared/types.ts",
    "tests/global.d.ts",
    "scripts/verify/supabase-client-inventory.mts",
  ])("falls back to the full scan for %s", (file) => {
    inFixture({}, (root) => {
      commitBase(root);
      const target = path.join(root, file);

      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, "");
      git(root, ["add", file]);
      expect(repositoryInventory(root, true, {}).partial).toBe(false);
    });
  });

  it("enforces all four stateless Supabase client contract invariants directly", () => {
    const allowedSites = ALTERNATE_SCHEMA_ALLOWLIST.map((entry, index) => ({
      ...entry,
      scope: "test",
      line: index + 1,
      column: 1,
      database: "other" as const,
    }));

    expect(() =>
      verifyInventorySites(
        [
          {
            file: "packages/api/src/ok.ts",
            scope: "production",
            line: 1,
            column: 1,
            kind: "factory",
            name: "createClient",
            database: "generated",
            generic: "Database",
          },
          ...allowedSites,
        ],
        { full: true },
      ),
    ).not.toThrow();

    expect(() =>
      verifyInventorySites(
        [
          {
            file: "packages/api/src/ok.ts",
            scope: "production",
            line: 1,
            column: 1,
            kind: "factory",
            name: "createClient",
            database: "generated",
            generic: "Database",
          },
        ],
        { full: true },
      ),
    ).toThrow(/stale ALTERNATE_SCHEMA_ALLOWLIST/);

    expect(() =>
      verifyInventorySites(
        [
          {
            file: "packages/api/src/ok.ts",
            scope: "production",
            line: 1,
            column: 1,
            kind: "factory",
            name: "createClient",
            database: "generated",
            generic: "Database",
          },
        ],
        { full: false },
      ),
    ).not.toThrow();

    expect(() =>
      verifyInventorySites(
        [
          {
            file: "packages/api/src/bad.ts",
            scope: "production",
            line: 10,
            column: 2,
            kind: "factory",
            name: "createClient",
            database: "other",
            generic: "Custom",
          },
        ],
        { full: false },
      ),
    ).toThrow(/non-generated production/);

    expect(() =>
      verifyInventorySites(
        [
          {
            file: "tests/unit/bad.test.ts",
            scope: "test",
            line: 5,
            column: 1,
            kind: "factory",
            name: "createClient",
            database: "other",
            generic: "RogueSchema",
          },
        ],
        { full: false },
      ),
    ).toThrow(/unexpected alternate-schema/);

    expect(() =>
      verifyInventorySites(
        [
          {
            file: "tests/unit/bad.test.ts",
            scope: "test",
            line: 8,
            column: 1,
            kind: "assertion",
            name: "as Row[]",
            database: "untyped",
            reads: ["from"],
          },
        ],
        { full: false },
      ),
    ).toThrow(/database read assertion is banned/);
  });
});

describe("Supabase source inventory", () => {
  let sites: ReturnType<typeof inventory>;

  beforeAll(() => {
    sites = scan();
  });

  it("resolves SDK declarations through re-exports, aliases, namespaces and CommonJS", () => {
    expect(sites.filter((site) => site.kind === "factory")).toMatchObject([
      {
        name: "createClient",
        database: "untyped",
        scope: "production",
        generic: null,
      },
      {
        name: "createClient",
        database: "generated",
        scope: "production",
        generic: "Schema",
      },
      {
        name: "createClient",
        database: "other",
        scope: "production",
        generic: "Database",
      },
      {
        name: "createBrowserClient",
        database: "other",
        scope: "production",
        generic: "Fragment",
      },
      { name: "createServerClient", database: "untyped", scope: "production" },
      { name: "SupabaseClient", database: "untyped", scope: "script" },
      { name: "createServerClient", database: "untyped", scope: "fixture" },
    ]);
  });

  it("sees typed and untyped SDK construction inside call-through mocks", () => {
    const schema = "packages/database/types/supabase.generated.ts";
    const file = "tests/observe.test.ts";

    const observed = scan({
      [schema]: sources[schema],
      [file]: `
        import { vi } from "vitest";
        import type { Database } from "../packages/database/types/supabase.generated";
        vi.mock("@supabase/supabase-js", async (original) => {
          const sdk = await original<typeof import("@supabase/supabase-js")>();
          return { ...sdk, createClient: () => sdk.createClient<Database>("", "") };
        });
        vi.mock("@supabase/ssr", async (original) => {
          const sdk = await original<typeof import("@supabase/ssr")>();
          return { ...sdk, createServerClient: () => sdk.createServerClient("", "", {}) };
        });
      `,
    });

    expect(observed.filter((site) => site.kind === "factory")).toMatchObject([
      {
        file,
        name: "createClient",
        database: "generated",
        generic: "Database",
      },
      { file, name: "createServerClient", database: "untyped", generic: null },
    ]);
  });

  it("does not label an unrelated from field with missing external types as a client", () => {
    expect(
      sites.filter((site) => site.file === "scripts/read.mjs"),
    ).toMatchObject([{ kind: "factory", name: "SupabaseClient" }]);
  });

  it("preserves optional factories, wrapper calls, unions and generic results", () => {
    const file = "packages/db/optional.ts";
    const schema = "packages/database/types/supabase.generated.ts";

    const observed = scan({
      [schema]: sources[schema],
      [file]: `
        import { createClient } from "@supabase/supabase-js";
        import type { Database } from "../database/types/supabase.generated";
        const open = () => createClient("", "");
        const typed = () => createClient<Database>("", "");
        declare const deps: {
          createClient?: typeof createClient;
          factory?: { make: typeof createClient };
          open?: typeof open | null;
          typed?: typeof typed;
        };
        deps.createClient?.<Database>("", "");
        deps.factory?.make("", "");
        deps.open?.();
        deps.typed?.();
        declare const pick: typeof open | typeof typed;
        pick();
        function identity<T>(value: T): T { return value; }
        const client = identity(open());
        const result = (await client.rpc("list")).data as string[];
        function expect(value: unknown) { return { make: open }; }
        expect(true).make();
      `,
    });

    expect(observed).toMatchObject([
      { kind: "wrapper", name: "open", database: "untyped" },
      { kind: "factory", name: "createClient", database: "untyped" },
      { kind: "wrapper", name: "typed", database: "generated" },
      { kind: "factory", name: "createClient", database: "generated" },
      {
        kind: "factory",
        name: "createClient",
        generic: "Database",
        database: "generated",
      },
      { kind: "factory", name: "createClient", database: "untyped" },
      { kind: "call", name: "open", database: "untyped" },
      { kind: "call", name: "typed", database: "generated" },
      { kind: "call", name: "open", database: "untyped" },
      { kind: "call", name: "identity", database: "untyped" },
      { kind: "call", name: "open", database: "untyped" },
      { kind: "assertion", name: "as string[]", database: "untyped" },
      { kind: "call", name: "open", database: "untyped" },
    ]);
  });

  it("avoids expanding every RPC signature for spies and unrelated calls", () => {
    const functions = Array.from(
      { length: 200 },
      (_, index) => `rpc_${index}: { Args: { key: string }, Returns: number }`,
    ).join(";");

    const { sites: observed, instantiations } = inFixture(
      {
        "packages/database/types/supabase.generated.ts": `
          export type Database = { public: {
            Tables: {}, Views: {}, Functions: { ${functions} }
          }};
        `,
        "tests/read.test.ts": `
          import { createClient } from "@supabase/supabase-js";
          import { vi, expect } from "vitest";
          import type { Database } from "../packages/database/types/supabase.generated";
          function observe() {
            const client = createClient<Database>("", "");
            return { client, rpc: vi.spyOn(client, "rpc") };
          }
          const { client, rpc } = observe();
          const { error } = await client.rpc("unknown");
          expect(error).not.toBeNull();
          expect(rpc).toHaveBeenCalled();
          expect(createClient("", "")).toBeTruthy();
        `,
      },
      scanInventory,
    );

    expect(observed).toMatchObject([
      { kind: "wrapper", name: "observe", database: "generated" },
      { kind: "factory", name: "createClient", database: "generated" },
      { kind: "call", name: "observe", database: "generated" },
      { kind: "factory", name: "createClient", database: "untyped" },
    ]);
    expect(instantiations).toBeLessThan(100_000);
  });

  it("tracks client wrappers, including object returns and renamed calls", () => {
    expect(sites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "wrapper",
          name: "restricted",
          database: "structural",
        }),
        expect.objectContaining({
          kind: "call",
          name: "restricted",
          database: "structural",
        }),
        expect.objectContaining({
          kind: "wrapper",
          name: "open",
          database: "untyped",
        }),
        expect.objectContaining({
          kind: "wrapper",
          name: "typed",
          database: "generated",
        }),
        expect.objectContaining({
          kind: "wrapper",
          name: "get",
          database: "untyped",
        }),
        expect.objectContaining({
          kind: "call",
          name: "get",
          file: "apps/admin/read.ts",
        }),
      ]),
    );
  });

  it("follows rows, excluding errors, unrelated values and generated reads", () => {
    expect(
      sites.filter(
        (site) =>
          site.kind === "assertion" &&
          site.file !== "packages/db/ports.ts" &&
          site.file !== "apps/admin/through.ts",
      ),
    ).toMatchObject([
      { name: "as Row[]", scope: "production" },
      { name: "<Row>", scope: "production" },
      { name: "!", scope: "production" },
      { name: "as Row[]", scope: "production" },
      { name: "as string[]", scope: "test" },
      { name: "maybeSingle<string>", scope: "test" },
      { name: "as string", scope: "test" },
      { name: "as string", scope: "test" },
    ]);
  });

  it("includes local query helpers and separates erased RPC contracts from resolved SDK methods", () => {
    expect(
      sites.filter(
        (site) =>
          site.file === "packages/db/ports.ts" && site.kind === "assertion",
      ),
    ).toMatchObject([
      {
        name: "as number[]",
        database: "untyped",
        reads: [expect.stringContaining("rpc(parse)")],
      },
      {
        name: "as string[]",
        database: "untyped",
        reads: [expect.stringContaining("from(people)")],
      },
      { name: "as number[]", database: "structural" },
      { name: "as number[]", database: "structural" },
    ]);
  });

  it("resolves workspace aliases and traces a query result inside an asserted object", () => {
    expect(
      sites.filter((site) => site.file === "apps/admin/through.ts"),
    ).toMatchObject([
      { kind: "call", name: "open" },
      {
        kind: "assertion",
        name: "satisfies { payload: unknown }",
        reads: [expect.stringContaining("from(transactions)")],
      },
    ]);
  });

  it("detects an added or removed source cast without flagging the unchanged factory", () => {
    const source = `
      import { createClient } from "@supabase/supabase-js";
      const db = createClient("", "");
      const { data } = await db.from("missionaries").select("id, party_id");
      const rows = (data ?? [])
    `;

    const before = scan({ "packages/db/read.ts": source });

    const after = scan({
      "packages/db/read.ts": `${source.trimEnd()} as { id: string; party_id: string | null }[]`,
    });

    expect(before).toHaveLength(1);
    expect(after).toHaveLength(2);
    expect(after[0]).toEqual(before[0]);
    expect(after[1]?.reads).toEqual([
      "packages/db/read.ts:4 from(missionaries)",
    ]);
    expect(() => verifyInventorySites(after, { full: false })).toThrow(
      /database read assertion is banned/,
    );
  });

  it("rejects both untyped clients and database read assertions on a fixture scan", () => {
    const withoutAssertions = sites.filter((site) => site.kind !== "assertion");

    expect(() => verifyInventorySites(sites, { full: false })).toThrow(
      /database read assertion is banned/,
    );
    expect(() =>
      verifyInventorySites(withoutAssertions, { full: false }),
    ).toThrow(/untyped Supabase/);
  });

  it("tracks distinct Promise.all tuple slots and aggregate assertions without a slot", () => {
    const found = scan({
      "packages/db/tuple.ts": `
        import { createClient } from "@supabase/supabase-js";
        const db = createClient("", "");
        const [fallback, result] = await Promise.all([
          Promise.resolve(null),
          db.rpc("list"),
        ]);
        const merged = (fallback ?? result.data) as { id: string }[];
        const aggregate = (await Promise.all([db.rpc("other")])) as [
          { data: { id: string }[] },
        ];
      `,
    });

    expect(found.filter((site) => site.kind === "assertion")).toMatchObject([
      {
        name: "as { id: string }[]",
        reads: ["packages/db/tuple.ts:6 rpc(list)"],
      },
      {
        name: "as [ { data: { id: string }[] }, ]",
        reads: ["packages/db/tuple.ts:9 rpc(other)"],
      },
    ]);
  });
});
