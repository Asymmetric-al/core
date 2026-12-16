import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { querySupabaseCollectionOnce } from "../../../../packages/database/collections/query-once";

const supabaseQueryOnceMock = vi.hoisted(() => vi.fn());

vi.mock("@supabase-labs/tanstack-db", () => ({
  queryOnce: supabaseQueryOnceMock,
}));

type QueryOnceCallback = Parameters<
  typeof querySupabaseCollectionOnce
>[0]["callback"];

type QueryCall =
  | ["from", string]
  | ["select", string]
  | ["eq", string, unknown]
  | ["in", string, readonly unknown[]]
  | ["order", string, { ascending: boolean }]
  | ["limit", number]
  | ["range", number, number];

function createSupabaseStub(data: unknown[]) {
  const calls: QueryCall[] = [];

  const client = createClient<Database>("https://example.test", "unit-test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async () => Response.json(data) },
  });

  const from = client.from.bind(client);

  vi.spyOn(client, "from").mockImplementation((tableName) => {
    calls.push(["from", tableName]);
    const table = from(tableName);
    const select = table.select.bind(table);

    table.select = <Projection extends string, Row>(
      columns?: Projection,
      selectOptions?: Parameters<typeof select>[1],
    ): ReturnType<typeof select<Projection, Row>> => {
      if (columns === undefined) {
        throw new Error("Expected an explicit projection");
      }

      calls.push(["select", columns]);
      const query = select<Projection, Row>(columns, selectOptions);
      const eq = query.eq.bind(query);
      const filterIn = query.in.bind(query);
      const limit = query.limit.bind(query);
      const range = query.range.bind(query);

      query.eq = (column, value) => {
        calls.push(["eq", column, value]);

        return eq(column, value);
      };

      query.in = (column, value) => {
        calls.push(["in", column, value]);

        return filterIn(column, value);
      };

      vi.spyOn(query, "order").mockImplementation((column, options) => {
        if (options?.ascending === undefined) {
          throw new Error("Expected an explicit order direction");
        }

        calls.push([
          "order",
          column,
          { ...options, ascending: options.ascending },
        ]);

        return query;
      });
      query.limit = (value) => {
        calls.push(["limit", value]);

        return limit(value);
      };

      query.range = (start, end) => {
        calls.push(["range", start, end]);

        return range(start, end);
      };

      return query;
    };

    return table;
  });

  return { calls, client };
}

function createQueryCallback(
  query: Record<string, unknown>,
): QueryOnceCallback {
  return (() => ({
    _getQuery: () => query,
  })) as unknown as QueryOnceCallback;
}

function createCollectionQuery(overrides: Record<string, unknown> = {}) {
  return {
    from: {
      type: "collectionRef",
      collection: { id: "posts" },
    },
    ...overrides,
  };
}

const BINDING_FIXTURE_PATH = path
  .resolve(import.meta.dirname, "__query_once_binding_fixture__.ts")
  .replaceAll("\\", "/");

const BINDING_FIXTURE = `import type { Collection } from "@tanstack/db";

import { querySupabaseCollectionOnce } from "../../../../packages/database/collections/query-once";
import type { ServerSupabaseClient } from "../../../../packages/database/supabase/server";
import type { Tables } from "../../../../packages/database/types";

declare const posts: Collection<Tables<"posts">, string>;
declare const tenants: Collection<Tables<"tenants">, string>;
declare const server: ServerSupabaseClient;

const postList = await querySupabaseCollectionOnce({ callback: (q) => q.from({ post: posts }), table: "posts", cardinality: "many" }, server);
const postRow = await querySupabaseCollectionOnce({ callback: (q) => q.from({ post: posts }).findOne(), table: "posts", cardinality: "one" }, server);
const tenantList = await querySupabaseCollectionOnce({ callback: (q) => q.from({ tenant: tenants }), table: "tenants", cardinality: "many" }, server);
const tenantsAsPosts = await querySupabaseCollectionOnce({ callback: (q) => q.from({ tenant: tenants }), table: "posts", cardinality: "many" }, server);

export const rows: Partial<Tables<"posts">>[] = postList;
export const row: Partial<Tables<"posts">> | undefined = postRow;
export const content: string | null | undefined = postList[0]?.content;
export const slug: string | undefined = tenantList[0]?.slug;

export const virtualField = postList[0]?.$synced;
export const tenantColumn = tenantsAsPosts[0]?.slug;
export const listAsRow: Partial<Tables<"posts">> | undefined = postList;
export const profiles = querySupabaseCollectionOnce({ callback: (q) => q.from({ post: posts }), table: "profiles", cardinality: "many" }, server);
export const manyForOne = querySupabaseCollectionOnce({ callback: (q) => q.from({ post: posts }).findOne(), table: "posts", cardinality: "many" }, server);
export const oneForMany = querySupabaseCollectionOnce({ callback: (q) => q.from({ post: posts }), table: "posts", cardinality: "one" }, server);
`;

function compileBindingFixture(
  sourceText: string,
): [number, string | undefined][] {
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    noUncheckedIndexedAccess: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    paths: {
      "@tanstack/db": [
        realpathSync(
          path.resolve(
            import.meta.dirname,
            "../../../../packages/database/node_modules/@tanstack/db",
          ),
        ),
      ],
    },
  };

  const host = ts.createCompilerHost(options);
  const readSourceFile = host.getSourceFile.bind(host);

  const isFixture = (fileName: string) =>
    fileName.replaceAll("\\", "/") === BINDING_FIXTURE_PATH;

  host.fileExists = (fileName) =>
    isFixture(fileName) || ts.sys.fileExists(fileName);

  host.readFile = (fileName) =>
    isFixture(fileName) ? sourceText : ts.sys.readFile(fileName);

  host.getSourceFile = (fileName, languageVersion, ...rest) =>
    isFixture(fileName)
      ? ts.createSourceFile(fileName, sourceText, languageVersion, true)
      : readSourceFile(fileName, languageVersion, ...rest);

  const program = ts.createProgram([BINDING_FIXTURE_PATH], options, host);
  const sourceFile = program.getSourceFile(BINDING_FIXTURE_PATH);

  if (!sourceFile) {
    throw new Error("The binding fixture was not loaded.");
  }

  return ts.getPreEmitDiagnostics(program, sourceFile).map((diagnostic) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(
      diagnostic.start ?? 0,
    );

    const lineText = sourceFile.text.slice(
      sourceFile.getPositionOfLineAndCharacter(line, 0),
    );

    return [diagnostic.code, /^export const (\w+)/.exec(lineText)?.[1]];
  });
}

describe("querySupabaseCollectionOnce", () => {
  beforeEach(() => {
    supabaseQueryOnceMock.mockReset();
  });

  it("runs bare collection reads without requiring optional clauses", async () => {
    const { calls, client } = createSupabaseStub([
      { id: "post-1", content: "Published update" },
    ]);

    const callback = createQueryCallback(createCollectionQuery());

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([{ id: "post-1", content: "Published update" }]);
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
    ]);
    expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
  });

  it("runs limit reads without orderBy through the supplied Supabase client", async () => {
    const { calls, client } = createSupabaseStub([{ id: "post-1" }]);
    const callback = createQueryCallback(createCollectionQuery({ limit: 1 }));

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([{ id: "post-1" }]);
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["limit", 1],
    ]);
    expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
  });

  it("runs filtered reads without requiring orderBy", async () => {
    const { calls, client } = createSupabaseStub([{ id: "post-1" }]);

    const callback = createQueryCallback(
      createCollectionQuery({
        where: [
          {
            type: "func",
            name: "eq",
            args: [
              { type: "ref", path: ["post", "id"] },
              { type: "val", value: "post-1" },
            ],
          },
        ],
      }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([{ id: "post-1" }]);
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["eq", "id", "post-1"],
    ]);
  });

  it("runs filtered limit reads without orderBy through the supplied Supabase client", async () => {
    const { calls, client } = createSupabaseStub([{ id: "post-1" }]);

    const callback = createQueryCallback(
      createCollectionQuery({
        where: [
          {
            type: "func",
            name: "eq",
            args: [
              { type: "ref", path: ["post", "id"] },
              { type: "val", value: "post-1" },
            ],
          },
        ],
        limit: 3,
      }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([{ id: "post-1" }]);
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["eq", "id", "post-1"],
      ["limit", 3],
    ]);
    expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
  });

  it('translates TanStack Func("in", ...) filters to Supabase in filters', async () => {
    const { calls, client } = createSupabaseStub([{ id: "post-1" }]);

    const callback = createQueryCallback(
      createCollectionQuery({
        where: [
          {
            type: "func",
            name: "in",
            args: [
              { type: "ref", path: ["post", "status"] },
              { type: "val", value: ["published", "scheduled"] },
            ],
          },
        ],
      }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([{ id: "post-1" }]);
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["in", "status", ["published", "scheduled"]],
    ]);
    expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
  });

  it.each(["$synced", "$origin", "$key"])(
    "delegates filters on virtual row property row.%s to upstream queryOnce",
    async (virtualProperty) => {
      const delegatedResult = [{ id: "delegated-row" }];
      supabaseQueryOnceMock.mockResolvedValueOnce(delegatedResult);

      const { calls, client } = createSupabaseStub([
        { id: "unsafe-unfiltered-row" },
      ]);

      const callback = createQueryCallback(
        createCollectionQuery({
          where: [
            {
              type: "func",
              name: "eq",
              args: [
                { type: "ref", path: ["row", virtualProperty] },
                { type: "val", value: "virtual-value" },
              ],
            },
          ],
        }),
      );

      const result = await querySupabaseCollectionOnce(
        { callback, table: "posts", cardinality: "many" },
        client,
      );

      expect(result).toBe(delegatedResult);
      expect(calls).toEqual([]);
      expect(supabaseQueryOnceMock).toHaveBeenCalledExactlyOnceWith(
        callback,
        client,
      );
    },
  );

  it("delegates filters on refs without a physical column segment", async () => {
    const delegatedResult = [{ id: "delegated-row" }];
    supabaseQueryOnceMock.mockResolvedValueOnce(delegatedResult);

    const { calls, client } = createSupabaseStub([
      { id: "unsafe-unfiltered-row" },
    ]);

    const callback = createQueryCallback(
      createCollectionQuery({
        where: [
          {
            type: "func",
            name: "eq",
            args: [
              { type: "ref", path: ["row"] },
              { type: "val", value: "post-1" },
            ],
          },
        ],
      }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toBe(delegatedResult);
    expect(calls).toEqual([]);
    expect(supabaseQueryOnceMock).toHaveBeenCalledExactlyOnceWith(
      callback,
      client,
    );
  });

  it("runs ordered reads without requiring where", async () => {
    const { calls, client } = createSupabaseStub([{ id: "post-1" }]);

    const callback = createQueryCallback(
      createCollectionQuery({
        orderBy: [
          {
            expression: { type: "ref", path: ["post", "created_at"] },
            compareOptions: { direction: "desc" },
          },
        ],
      }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([{ id: "post-1" }]);
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["order", "created_at", { ascending: false }],
    ]);
  });

  it.each(["$synced", "$origin", "$key"])(
    "fails closed for ordering on virtual row property row.%s",
    async (virtualProperty) => {
      const { calls, client } = createSupabaseStub([
        { id: "unsafe-unfiltered-row" },
      ]);

      const callback = createQueryCallback(
        createCollectionQuery({
          orderBy: [
            {
              expression: { type: "ref", path: ["row", virtualProperty] },
              compareOptions: { direction: "asc" },
            },
          ],
        }),
      );

      await expect(
        querySupabaseCollectionOnce(
          { callback, table: "posts", cardinality: "many" },
          client,
        ),
      ).rejects.toThrow(
        "queryOnce orderBy must use physical table column references.",
      );

      expect(calls).toEqual([]);
      expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
    },
  );

  it("fails closed for ordering on refs without a physical column segment", async () => {
    const { calls, client } = createSupabaseStub([
      { id: "unsafe-unfiltered-row" },
    ]);

    const callback = createQueryCallback(
      createCollectionQuery({
        orderBy: [
          {
            expression: { type: "ref", path: ["row"] },
            compareOptions: { direction: "asc" },
          },
        ],
      }),
    );

    await expect(
      querySupabaseCollectionOnce(
        { callback, table: "posts", cardinality: "many" },
        client,
      ),
    ).rejects.toThrow(
      "queryOnce orderBy must use physical table column references.",
    );

    expect(calls).toEqual([]);
    expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
  });

  it("runs non-aggregate filtered reads through the supplied Supabase client", async () => {
    const { calls, client } = createSupabaseStub([
      { id: "post-1", content: "Published update", created_at: "2026-06-25" },
    ]);

    const callback = createQueryCallback(
      createCollectionQuery({
        where: [
          {
            type: "func",
            name: "eq",
            args: [
              { type: "ref", path: ["post", "id"] },
              { type: "val", value: "post-1" },
            ],
          },
        ],
        orderBy: [
          {
            expression: { type: "ref", path: ["post", "created_at"] },
            compareOptions: { direction: "asc" },
          },
        ],
        limit: 5,
      }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([
      { id: "post-1", content: "Published update", created_at: "2026-06-25" },
    ]);
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["eq", "id", "post-1"],
      ["order", "created_at", { ascending: true }],
      ["limit", 5],
    ]);
  });

  it("runs ordered limit and offset reads through the supplied Supabase client", async () => {
    const { calls, client } = createSupabaseStub([
      { id: "post-6", content: "Later update", created_at: "2026-06-30" },
    ]);

    const callback = createQueryCallback(
      createCollectionQuery({
        orderBy: [
          {
            expression: { type: "ref", path: ["post", "created_at"] },
            compareOptions: { direction: "desc" },
          },
        ],
        limit: 5,
        offset: 10,
      }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([
      { id: "post-6", content: "Later update", created_at: "2026-06-30" },
    ]);
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["order", "created_at", { ascending: false }],
      ["limit", 5],
      ["range", 10, 14],
    ]);
    expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
  });

  it("returns the first row for single-result reads", async () => {
    const { calls, client } = createSupabaseStub([
      { id: "post-1" },
      { id: "post-2" },
    ]);

    const callback = createQueryCallback(
      createCollectionQuery({ singleResult: true }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "one" },
      client,
    );

    expect(result).toEqual({ id: "post-1" });
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["limit", 1],
    ]);
  });

  it("returns undefined for empty single-result reads", async () => {
    const { client } = createSupabaseStub([]);

    const callback = createQueryCallback(
      createCollectionQuery({ singleResult: true }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "one" },
      client,
    );

    expect(result).toBeUndefined();
  });

  it("materializes the query once and executes simple reads with the first query IR", async () => {
    const { calls, client } = createSupabaseStub([{ id: "post-1" }]);

    const firstQuery = createCollectionQuery({
      where: [
        {
          type: "func",
          name: "eq",
          args: [
            { type: "ref", path: ["post", "id"] },
            { type: "val", value: "post-1" },
          ],
        },
      ],
    });

    const secondQuery = createCollectionQuery({
      from: {
        type: "collectionRef",
        collection: { id: "comments" },
      },
      where: [
        {
          type: "func",
          name: "eq",
          args: [
            { type: "ref", path: ["comment", "id"] },
            { type: "val", value: "comment-1" },
          ],
        },
      ],
    });

    const queryQueue = [firstQuery, secondQuery];

    const callback = vi.fn(() => ({
      _getQuery: () => queryQueue.shift(),
    })) as unknown as QueryOnceCallback;

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([{ id: "post-1" }]);
    expect(callback).toHaveBeenCalledOnce();
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["eq", "id", "post-1"],
    ]);
    expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
  });

  it.each(["fnSelect", "fnWhere", "fnHaving"])(
    "delegates %s queries to upstream queryOnce",
    async (functionalClause) => {
      const delegatedError = new Error(`${functionalClause} delegated`);
      supabaseQueryOnceMock.mockRejectedValueOnce(delegatedError);

      const { calls, client } = createSupabaseStub([
        { id: "unsafe-unfiltered-row" },
      ]);

      const callback = createQueryCallback(
        createCollectionQuery({
          [functionalClause]: () => ({ type: "raw" }),
        }),
      );

      await expect(
        querySupabaseCollectionOnce(
          { callback, table: "posts", cardinality: "many" },
          client,
        ),
      ).rejects.toThrow(`${functionalClause} delegated`);

      expect(calls).toEqual([]);
      expect(supabaseQueryOnceMock).toHaveBeenCalledExactlyOnceWith(
        callback,
        client,
      );
    },
  );

  const unsupportedWhereCases: [string, Record<string, unknown>][] = [
    [
      "or",
      {
        type: "func",
        name: "or",
        args: [
          {
            type: "func",
            name: "eq",
            args: [
              { type: "ref", path: ["post", "id"] },
              { type: "val", value: "post-1" },
            ],
          },
          {
            type: "func",
            name: "eq",
            args: [
              { type: "ref", path: ["post", "id"] },
              { type: "val", value: "post-2" },
            ],
          },
        ],
      },
    ],
    [
      "like",
      {
        type: "func",
        name: "like",
        args: [
          { type: "ref", path: ["post", "title"] },
          { type: "val", value: "%update%" },
        ],
      },
    ],
    [
      "ilike",
      {
        type: "func",
        name: "ilike",
        args: [
          { type: "ref", path: ["post", "title"] },
          { type: "val", value: "%update%" },
        ],
      },
    ],
    [
      "not",
      {
        type: "func",
        name: "not",
        args: [
          {
            type: "func",
            name: "eq",
            args: [
              { type: "ref", path: ["post", "id"] },
              { type: "val", value: "post-1" },
            ],
          },
        ],
      },
    ],
    [
      "isUndefined",
      {
        type: "func",
        name: "isUndefined",
        args: [{ type: "ref", path: ["post", "deleted_at"] }],
      },
    ],
  ];

  it.each(unsupportedWhereCases)(
    "delegates unsupported %s filters to upstream queryOnce",
    async (_name, whereExpression) => {
      const delegatedResult = [{ id: "delegated-row" }];
      supabaseQueryOnceMock.mockResolvedValueOnce(delegatedResult);

      const { calls, client } = createSupabaseStub([
        { id: "unsafe-unfiltered-row" },
      ]);

      const callback = createQueryCallback(
        createCollectionQuery({
          where: [whereExpression],
        }),
      );

      const result = await querySupabaseCollectionOnce(
        { callback, table: "posts", cardinality: "many" },
        client,
      );

      expect(result).toBe(delegatedResult);
      expect(calls).toEqual([]);
      expect(supabaseQueryOnceMock).toHaveBeenCalledExactlyOnceWith(
        callback,
        client,
      );
    },
  );

  it("delegates offset-only reads without injecting a synthetic 1000-row range", async () => {
    const delegatedResult = [{ id: "delegated-row" }];
    supabaseQueryOnceMock.mockResolvedValueOnce(delegatedResult);

    const { calls, client } = createSupabaseStub([
      { id: "unsafe-unfiltered-row" },
    ]);

    const callback = createQueryCallback(
      createCollectionQuery({
        offset: 250,
      }),
    );

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toBe(delegatedResult);
    expect(calls).toEqual([]);
    expect(supabaseQueryOnceMock).toHaveBeenCalledExactlyOnceWith(
      callback,
      client,
    );
  });

  it("delegates offset and limit reads without orderBy to upstream queryOnce", async () => {
    const delegatedError = new Error("offset limit requires upstream ordering");
    supabaseQueryOnceMock.mockRejectedValueOnce(delegatedError);

    const { calls, client } = createSupabaseStub([
      { id: "unsafe-unfiltered-row" },
    ]);

    const callback = createQueryCallback(
      createCollectionQuery({
        limit: 25,
        offset: 250,
      }),
    );

    await expect(
      querySupabaseCollectionOnce(
        { callback, table: "posts", cardinality: "many" },
        client,
      ),
    ).rejects.toBe(delegatedError);

    expect(calls).toEqual([]);
    expect(supabaseQueryOnceMock).toHaveBeenCalledExactlyOnceWith(
      callback,
      client,
    );
  });

  const delegatedQueryCases: [string, Record<string, unknown>][] = [
    [
      "projection selects",
      createCollectionQuery({
        select: {
          id: { type: "ref", path: ["post", "id"] },
        },
      }),
    ],
    [
      "joins",
      createCollectionQuery({
        join: [
          {
            type: "join",
          },
        ],
      }),
    ],
    [
      "distinct reads",
      createCollectionQuery({
        distinct: true,
      }),
    ],
  ];

  it.each(delegatedQueryCases)(
    "delegates %s to upstream queryOnce",
    async (_name, query) => {
      const delegatedResult = [{ id: "delegated-row" }];
      supabaseQueryOnceMock.mockResolvedValueOnce(delegatedResult);

      const { calls, client } = createSupabaseStub([
        { id: "unsafe-unfiltered-row" },
      ]);

      const callback = createQueryCallback(query);

      const result = await querySupabaseCollectionOnce(
        { callback, table: "posts", cardinality: "many" },
        client,
      );

      expect(result).toBe(delegatedResult);
      expect(calls).toEqual([]);
      expect(supabaseQueryOnceMock).toHaveBeenCalledExactlyOnceWith(
        callback,
        client,
      );
    },
  );

  it("exposes the helper through the @asym/database package export map", async () => {
    const packageDir = path.resolve(
      import.meta.dirname,
      "../../../../packages/database",
    );

    const packageJson = JSON.parse(
      readFileSync(path.join(packageDir, "package.json"), "utf-8"),
    ) as {
      exports?: Record<string, { types?: string; default?: string }>;
    };

    const exportEntry = packageJson.exports?.["./collections/query-once"];
    expect(exportEntry?.default).toBe("./collections/query-once.ts");
    expect(exportEntry?.types).toBe("./collections/query-once.ts");

    const exportedModule = (await import(
      pathToFileURL(path.join(packageDir, "collections/query-once.ts")).href
    )) as Record<string, unknown>;

    expect(exportedModule.querySupabaseCollectionOnce).toBeTypeOf("function");
  });

  it("stays a server module: no client directive, and its client type comes from the server client module", () => {
    const source = readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../../packages/database/collections/query-once.ts",
      ),
      "utf-8",
    );

    expect(source).not.toContain('"use client"');
    expect(source).toContain("../supabase/server");
    expect(source).toContain("querySupabaseCollectionOnce");
  });

  it("parses real @tanstack/db query builders on the fast path (IR contract guard)", async () => {
    // Import @tanstack/db through its resolved real path so the test shares
    // the exact module instance the helper uses (Bun isolated-linker layout).
    const tanstackDbDir = realpathSync(
      path.resolve(
        import.meta.dirname,
        "../../../../packages/database/node_modules/@tanstack/db",
      ),
    );

    const tanstackDb = (await import(
      pathToFileURL(path.join(tanstackDbDir, "dist/esm/index.js")).href
    )) as {
      createCollection: (options: unknown) => unknown;
      localOnlyCollectionOptions: (config: unknown) => unknown;
      eq: (left: unknown, right: unknown) => unknown;
    };

    const { calls, client } = createSupabaseStub([{ id: "post-1" }]);

    interface PostRow {
      id: string;
      status: string;
      created_at: string;
    }

    const postsCollection = tanstackDb.createCollection(
      tanstackDb.localOnlyCollectionOptions({
        id: "posts",
        getKey: (row: PostRow) => row.id,
      }),
    );

    const callback = ((queryBuilder: {
      from(source: unknown): {
        where(predicate: unknown): {
          orderBy(
            selector: unknown,
            direction: "asc" | "desc",
          ): { limit(count: number): unknown };
        };
      };
    }) =>
      queryBuilder
        .from({ post: postsCollection })
        .where(({ post }: { post: PostRow }) =>
          tanstackDb.eq(post.status, "published"),
        )
        .orderBy(({ post }: { post: PostRow }) => post.created_at, "desc")
        .limit(3)) as unknown as QueryOnceCallback;

    const result = await querySupabaseCollectionOnce(
      { callback, table: "posts", cardinality: "many" },
      client,
    );

    expect(result).toEqual([{ id: "post-1" }]);
    expect(calls).toEqual([
      ["from", "posts"],
      ["select", "*"],
      ["eq", "status", "published"],
      ["order", "created_at", { ascending: false }],
      ["limit", 3],
    ]);
    expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
  });

  const bindingMismatchCases: [
    string,
    ReturnType<typeof createCollectionQuery>,
    "posts" | "tenants",
    "one" | "many",
    string,
  ][] = [
    [
      "another table",
      createCollectionQuery(),
      "tenants",
      "many",
      "queryOnce reads posts, not the bound table tenants.",
    ],
    [
      "another table on a distinct query",
      createCollectionQuery({ distinct: true }),
      "tenants",
      "many",
      "queryOnce reads posts, not the bound table tenants.",
    ],
    [
      "many rows for a delegated single-result query",
      createCollectionQuery({ singleResult: true, distinct: true }),
      "posts",
      "many",
      "queryOnce result cardinality does not match the bound many read.",
    ],
    [
      "many rows for a single-result query",
      createCollectionQuery({ singleResult: true }),
      "posts",
      "many",
      "queryOnce result cardinality does not match the bound many read.",
    ],
    [
      "one row for a list query",
      createCollectionQuery(),
      "posts",
      "one",
      "queryOnce result cardinality does not match the bound one read.",
    ],
  ];

  it.each(bindingMismatchCases)(
    "refuses a binding to %s before any read",
    async (_name, query, table, cardinality, message) => {
      const { calls, client } = createSupabaseStub([{ id: "post-1" }]);
      const callback = createQueryCallback(query);

      await expect(
        querySupabaseCollectionOnce({ callback, table, cardinality }, client),
      ).rejects.toThrow(message);

      expect(calls).toEqual([]);
      expect(supabaseQueryOnceMock).not.toHaveBeenCalled();
    },
  );

  it("types direct reads by the bound table and cardinality, without TanStack virtual fields", () => {
    expect(compileBindingFixture(BINDING_FIXTURE)).toEqual([
      [2339, "virtualField"],
      [2339, "tenantColumn"],
      [2322, "listAsRow"],
      [2322, "profiles"],
      [2322, "manyForOne"],
      [2322, "oneForMany"],
    ]);
  });
});
