/**
 * Scriptable fake for `@supabase/supabase-js` used by the issue #2067
 * acceptance tests. Wire it with:
 *
 *   vi.mock("@supabase/supabase-js", async (importOriginal) =>
 *     (await import("./fake-supabase")).mockSupabaseModule(await importOriginal()),
 *   );
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 *
 * Addendum 4 (Blake-approved 2026-10-20 10:31 PM PT,
 * https://github.com/Asymmetric-al/core/issues/2067#issuecomment-6308840307)
 * replaces the PostgREST read key with a `pg` connection as
 * `document_cutover_reader` (faked in ./fake-postgres.ts). The gate must no
 * longer create a Supabase client at all; `fakeDb.clients` records any that
 * it does. Criterion 10 item 1: this fake now models only the committed
 * exposure, so an unexposed or ungranted read errors as it would in
 * production (Reviewer M1/M2 on PR #2169):
 *
 * - `client.schema(name)` for a schema not listed in `supabase/config.toml`
 *   `[api] schemas` (committed: `public`, `graphql_public`) resolves every
 *   read to PostgREST's `PGRST106` error. That covers
 *   `.schema("supabase_migrations")` and `.schema("document_cutover")`.
 * - `client.auth.admin.*` with any key other than the service-role key fails
 *   with `403 User not allowed` (only a service_role/secret key may call it).
 * - Table reads with any key other than the service-role key return what RLS
 *   gives a restricted PostgREST role on the RLS-protected prototype tables:
 *   zero rows, count 0, no error.
 *
 * Read chains supported: `client.from(table)` / `client.schema(name).from(table)`
 * (`select`, `not(col, "is", null)`, `eq`, `order`, `limit`, `range`,
 * `single`, `maybeSingle`, ...) resolving to `{ data, count, error }`;
 * `client.auth.admin.listUsers()`; `client.storage.listBuckets()` /
 * `client.storage.from(bucket).list()`. Every write method (insert/update/
 * upsert/delete/rpc, storage upload/remove/move/copy, bucket and user writes)
 * records itself and throws.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, vi } from "vitest";

import { isString } from "../../helpers/workflow-values";

/** The only key the fake treats as service_role (never passed by these tests to the gate as a read credential). */
export const FAKE_SERVICE_ROLE_KEY = [
  "acceptance",
  "2067",
  "fake",
  "service",
  "role",
  "key",
].join("-");

const CONFIG_TOML = path.resolve(
  import.meta.dirname,
  "../../../../supabase/config.toml",
);

/** `[api] schemas` from the committed supabase/config.toml. */
export function committedExposedSchemas(): string[] {
  const text = readFileSync(CONFIG_TOML, "utf-8");
  const api = /^\[api\]\s*$([\s\S]*?)(?=^\[)/m.exec(text)?.[1] ?? "";
  const list = /^\s*schemas\s*=\s*\[([^\]]*)\]/m.exec(api)?.[1];

  if (list === undefined) {
    throw new Error(
      "#2067 acceptance: supabase/config.toml has no [api] schemas list",
    );
  }

  return [...list.matchAll(/"([^"]+)"/g)].map((match) => {
    const schema = match[1];

    if (schema === undefined) {
      throw new Error("Missing API schema name");
    }

    return schema;
  });
}

const EXPOSED_SCHEMAS = new Set(committedExposedSchemas());

export type FakeMode =
  | "happy"
  | "permission_denied"
  | "unavailable"
  | "unknown_shape";

type JsonValue =
  | string
  | boolean
  | number
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type FakeTableRow = Record<string, JsonValue | undefined> & {
  tenant_id?: string | null;
};

interface FakeDatabase {
  mode: FakeMode;
  schemaVersion: string | null;
  tableRows: Map<string, FakeTableRow[]>;
  users: FakeTableRow[];
  clients: { url: string; key: string }[];
  writes: string[];
  reads: string[];
  reset: () => void;
}

export const fakeDb: FakeDatabase = {
  mode: "happy",
  /** Applied schema version the target DB reports; null => unreadable. */
  schemaVersion: null,
  tableRows: new Map(),
  users: [],
  clients: [],
  writes: [],
  reads: [],
  reset(): void {
    this.mode = "happy";
    this.schemaVersion = null;
    this.tableRows = new Map();
    this.users = [];
    this.clients = [];
    this.writes = [];
    this.reads = [];
  },
};

export function forbidSupabaseRequests() {
  let requests = 0;
  beforeEach(() => {
    requests = 0;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      requests += 1;
      const request = new Request(input, init);
      const route = new URL(request.url).pathname;

      if (route.startsWith("/rest/v1/rpc/")) {
        fakeDb.writes.push("client.rpc");
      } else if (request.method === "GET" || request.method === "HEAD") {
        const schema = request.headers.get("Accept-Profile");
        fakeDb.reads.push(schema ? `${schema}.${route}` : route);
      } else {
        fakeDb.writes.push(request.method);
      }

      throw new Error("#2067 acceptance: unexpected network request");
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();

    if (requests !== 0) {
      throw new Error("#2067 acceptance: unexpected network request");
    }
  });
}

const WRITE_METHODS = new Set([
  "insert",
  "update",
  "upsert",
  "delete",
  "rpc",
  "upload",
  "remove",
  "move",
  "copy",
  "createBucket",
  "updateBucket",
  "deleteBucket",
  "emptyBucket",
  "createSignedUploadUrl",
  "uploadToSignedUrl",
  "createUser",
  "updateUserById",
  "deleteUser",
  "inviteUserByEmail",
  "generateLink",
]);

function writeSpy(trail: string, method: string) {
  return (..._args: unknown[]) => {
    fakeDb.writes.push(`${trail}.${method}`);
    throw new Error(`#2067 acceptance: forbidden write ${trail}.${method}`);
  };
}

function failureResult() {
  if (fakeDb.mode === "permission_denied") {
    return {
      data: null,
      count: null,
      error: {
        message: "permission denied for relation (acceptance fake)",
        code: "42501",
      },
      status: 403,
    };
  }

  if (fakeDb.mode === "unavailable") {
    return {
      data: null,
      count: null,
      error: {
        message: "fetch failed: connect ECONNREFUSED (acceptance fake)",
        code: "",
      },
      status: 0,
    };
  }

  return fakeDb.mode === "unknown_shape"
    ? {
        data: { unexpected: "shape" },
        count: null,
        error: null,
        status: 200,
      }
    : undefined;
}

interface QueryContext {
  key: string;
  schema?: string;
  table: string;
  head: boolean;
  single: boolean;
  notNull: string[];
}

function respond(ctx: QueryContext) {
  fakeDb.reads.push(`${ctx.schema ? `${ctx.schema}.` : ""}${ctx.table}`);

  if (ctx.schema !== undefined && !EXPOSED_SCHEMAS.has(ctx.schema)) {
    return {
      data: null,
      count: null,
      error: {
        message: `The schema must be one of the following: ${[...EXPOSED_SCHEMAS].join(", ")}`,
        code: "PGRST106",
      },
      status: 406,
    };
  }

  const failure = failureResult();

  if (failure) {
    return failure;
  }

  if (ctx.key !== FAKE_SERVICE_ROLE_KEY) {
    // RLS on the prototype tables filters every row for a restricted role.
    return {
      data: ctx.single || ctx.head ? null : [],
      count: 0,
      error: null,
      status: 200,
    };
  }

  const isMigrations =
    /migrations/i.test(ctx.table) || /migrations/i.test(ctx.schema ?? "");

  let rows: FakeTableRow[];

  if (isMigrations) {
    if (fakeDb.schemaVersion === null) {
      return {
        data: null,
        count: null,
        error: {
          message: `relation "${ctx.table}" does not exist (acceptance fake)`,
          code: "42P01",
        },
        status: 404,
      };
    }

    rows = [{ version: fakeDb.schemaVersion, name: "acceptance" }];
  } else {
    rows = fakeDb.tableRows.get(ctx.table) ?? [];
  }

  for (const column of ctx.notNull) {
    rows = rows.filter(
      (row) => row[column] !== null && row[column] !== undefined,
    );
  }

  const count = rows.length;

  if (ctx.single) {
    return { data: rows[0] ?? null, count, error: null, status: 200 };
  }

  return {
    data: ctx.head ? null : rows.map((row) => ({ ...row })),
    count,
    error: null,
    status: 200,
  };
}

interface ReadQuery extends PromiseLike<ReturnType<typeof respond>> {
  select: (columns?: string, options?: { head?: boolean }) => ReadQuery;
  not: (column: string, operator: string, value: unknown) => ReadQuery;
  single: () => ReadQuery;
  maybeSingle: () => ReadQuery;
}

function queryBuilder(ctx: QueryContext): ReadQuery {
  const single = () => queryBuilder({ ...ctx, single: true });

  const query = Object.assign(
    Promise.withResolvers<ReturnType<typeof respond>>().promise,
    {
      select: (_columns?: string, options?: { head?: boolean }) =>
        queryBuilder({ ...ctx, head: options?.head === true }),
      not: (column: string, operator: string, value: unknown) =>
        queryBuilder(
          operator === "is" && value === null
            ? { ...ctx, notNull: [...ctx.notNull, column] }
            : ctx,
        ),
      single,
      maybeSingle: single,
    },
  );

  const builder: ReadQuery = new Proxy(query, {
    get(target, prop) {
      if (prop === "then") {
        const read: ReadQuery["then"] = (...handlers) =>
          Promise.resolve(respond(ctx)).then(...handlers);

        return read;
      }

      if (isString(prop) && WRITE_METHODS.has(prop)) {
        return writeSpy(ctx.table, prop);
      }

      if (
        prop === "select" ||
        prop === "not" ||
        prop === "single" ||
        prop === "maybeSingle"
      ) {
        return target[prop];
      }

      // eq, neq, is, in, order, limit, range, filter, match, ...
      return isString(prop) ? (..._args: unknown[]) => builder : undefined;
    },
  });

  return builder;
}

function storageResult(data: FakeTableRow[]) {
  const failure = failureResult();

  if (failure) {
    return failure.error
      ? { data: null, error: failure.error }
      : { data: failure.data, error: null };
  }

  return { data, error: null };
}

function writeMethods(trail: string) {
  return Object.fromEntries(
    [...WRITE_METHODS].map((method) => [method, writeSpy(trail, method)]),
  );
}

export function makeFakeClient(key = "") {
  const from = (schema?: string) => (table: string) =>
    queryBuilder({
      key,
      schema,
      table,
      head: false,
      single: false,
      notNull: [],
    });

  const bucket = (name: string) => ({
    list: async () => storageResult([]),
    ...writeMethods(`storage.${name}`),
  });

  const storage = {
    listBuckets: async () => storageResult([]),
    from: bucket,
    ...writeMethods("storage"),
  };

  const admin = {
    listUsers: async () => {
      fakeDb.reads.push("auth.admin.listUsers");

      if (key !== FAKE_SERVICE_ROLE_KEY) {
        return {
          data: { users: [] },
          error: {
            message: "User not allowed",
            status: 403,
            code: "not_admin",
          },
        };
      }

      const failure = failureResult();

      if (failure) {
        return failure.error
          ? { data: { users: [] }, error: failure.error }
          : { data: failure.data, error: null };
      }

      return {
        data: { users: fakeDb.users.map((user) => ({ ...user })) },
        error: null,
      };
    },
    ...writeMethods("auth.admin"),
  };

  return {
    from: from(),
    schema: (name: string) => ({
      from: from(name),
      rpc: writeSpy(`schema.${name}`, "rpc"),
    }),
    rpc: writeSpy("client", "rpc"),
    storage,
    auth: { admin },
  };
}

export function mockSupabaseModule(
  actual: typeof import("@supabase/supabase-js"),
) {
  return {
    ...actual,
    createClient: (url: string, key: string) => {
      fakeDb.clients.push({ url, key });

      return makeFakeClient(key);
    },
  };
}
