/**
 * #2708: what the live API contract tests share. The stack comes from
 * scripts/api-contract/stack.mjs (`up` locally, `prepare` in CI), which passes
 * three variables through `stack.mjs test`:
 *
 *   API_CONTRACT_POSTGREST_URL  the run's PostgREST
 *   API_CONTRACT_JWT_SECRET     the run's random HS256 secret
 *   API_CONTRACT_DATABASE_URL   superuser URL of the disposable database,
 *                               used only to write and remove fixtures
 *
 * Without them the live suites skip, unless API_CONTRACT_REQUIRE_STACK=1
 * (set by `stack.mjs test`), which turns a missing stack into a failure.
 */
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClientOptions } from "@supabase/supabase-js";
import type { Database, JsonObject } from "../../../packages/database/types";
import { jsonObjectSchema } from "../../../packages/database/types/json";
import { isRecord } from "../../../packages/api/src/shared/json-coerce";
import { readColumn, readRow, readText } from "../../fixtures/pg-results";
import { Client } from "pg";
import { describe } from "vitest";
import { z } from "zod";
import { createProviderSession } from "../../unit/acceptance/shared/provider-session";

import { claimsForAuthUser, mintToken } from "./tokens";
import type { JwtClaims } from "./tokens";

export type LiveStack = {
  postgrestUrl: string;
  jwtSecret: string;
  databaseUrl: string;
};

export function liveStack(): LiveStack | null {
  const postgrestUrl = process.env.API_CONTRACT_POSTGREST_URL?.trim() ?? "";
  const jwtSecret = process.env.API_CONTRACT_JWT_SECRET?.trim() ?? "";
  const databaseUrl = process.env.API_CONTRACT_DATABASE_URL?.trim() ?? "";

  if (postgrestUrl && jwtSecret && databaseUrl) {
    return { postgrestUrl, jwtSecret, databaseUrl };
  }

  if (process.env.API_CONTRACT_REQUIRE_STACK === "1") {
    throw new Error(
      "API_CONTRACT_REQUIRE_STACK=1 but the stack variables are missing; start it with scripts/api-contract/stack.mjs",
    );
  }

  return null;
}

/** `describe` when the stack is running, `describe.skip` otherwise. */
export function describeLive(
  name: string,
  body: (stack: LiveStack) => void,
): void {
  const stack = liveStack();

  if (stack) {
    describe(name, () => body(stack));
  } else {
    describe.skip(`${name} (no API contract stack)`, () => undefined);
  }
}

/**
 * A real supabase-js client whose Data API requests go to the run's
 * PostgREST. supabase-js addresses `<url>/rest/v1`; the fetch below maps that
 * prefix onto the bare PostgREST URL and changes nothing else.
 */
const base = "http://api-contract.invalid";

function dataApiOptions(
  stack: LiveStack,
  headers?: Record<string, string>,
): SupabaseClientOptions<"public"> {
  return {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      ...(headers && { headers }),
      fetch: (input, init) =>
        fetch(
          String(input instanceof Request ? input.url : input).replace(
            `${base}/rest/v1`,
            stack.postgrestUrl,
          ),
          init,
        ),
    },
  };
}

export function dataApiClient(
  stack: LiveStack,
  token: string,
  headers?: Record<string, string>,
) {
  return createClient<Database>(base, token, dataApiOptions(stack, headers));
}

export type DataApiClient = ReturnType<typeof dataApiClient>;

type ProbeCatalog = Record<
  string,
  {
    Tables: { [_ in never]: never };
    Views: Record<string, { Row: JsonObject; Relationships: [] }>;
    Functions: { [_ in never]: never };
  }
>;

function tokenFor(stack: LiveStack, claims: JwtClaims) {
  return mintToken(claims, stack.jwtSecret);
}

export function sweepClients(
  stack: LiveStack,
  claims: JwtClaims,
  headers?: Record<string, string>,
) {
  const token = tokenFor(stack, claims);
  const options = dataApiOptions(stack, headers);
  const catalog = createClient<ProbeCatalog>(base, token, options);

  function probeRelation(
    schema: string | null,
    table: string,
  ): Pick<ReturnType<typeof catalog.from>, "select"> {
    return (schema === null ? catalog : catalog.schema(schema)).from(table);
  }

  return {
    client: createClient<Database>(base, token, options),
    probeRelation,
  };
}

export const serviceClient = (stack: LiveStack) =>
  dataApiClient(stack, tokenFor(stack, { role: "service_role" }));

export const anonClient = (stack: LiveStack) =>
  dataApiClient(stack, tokenFor(stack, { role: "anon" }));

const authUser = z.looseObject({
  id: z.string(),
  email: z.string().nullable(),
  raw_app_meta_data: jsonObjectSchema.nullable(),
  raw_user_meta_data: jsonObjectSchema.nullable(),
});

/** The access-token claims GoTrue would issue for `userId`. */
export async function claimsOfUser(db: Client, userId: string) {
  const { rows } = await db.query(
    "select id::text, email, raw_app_meta_data, raw_user_meta_data from auth.users where id = $1",
    [userId],
  );

  if (rows[0] === undefined) {
    throw new Error(`auth.users has no row ${userId}`);
  }

  return {
    ...claimsForAuthUser(authUser.parse(rows[0])),
    session_id: await createProviderSession(db, userId),
  };
}

/** A client whose token carries exactly `claims`, with optional request headers. */
export const claimsClient = (
  stack: LiveStack,
  claims: JwtClaims,
  headers?: Record<string, string>,
) => dataApiClient(stack, tokenFor(stack, claims), headers);

/** A client signed in as `userId`, with the claims GoTrue would issue. */
export async function userClient(
  stack: LiveStack,
  db: Client,
  userId: string,
  headers?: Record<string, string>,
) {
  return claimsClient(stack, await claimsOfUser(db, userId), headers);
}

export async function adminDatabase(stack: LiveStack): Promise<Client> {
  const client = new Client({ connectionString: stack.databaseUrl });
  await client.connect();

  return client;
}

export type FixtureDatabase = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
};

const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * Inserts (or updates on `conflict`) one fixture row through only the columns
 * the table has today, so a column the in-flight schema work drops does not
 * break the fixture; a NOT NULL column it adds fails loudly by name.
 */
export async function upsertFixture(
  db: FixtureDatabase,
  qualifiedTable: string,
  values: JsonObject,
  conflict: readonly string[] = ["id"],
) {
  const [schema, table] = qualifiedTable.split(".");

  const { rows: columns } = await db.query(
    "select column_name from information_schema.columns where table_schema = $1 and table_name = $2",
    [schema, table],
  );

  const present = new Set(
    columns.map((c) => readText(readColumn(c, "column_name"))),
  );

  if (present.size === 0 || schema === undefined || table === undefined) {
    throw new Error(`${qualifiedTable} does not exist`);
  }

  const keys = Object.keys(values).filter((key) => present.has(key));
  const target = `${quoteIdent(schema)}.${quoteIdent(table)}`;

  const updates = keys
    .filter((key) => !conflict.includes(key))
    .map((key) => `${quoteIdent(key)} = excluded.${quoteIdent(key)}`);

  const sql = `insert into ${target} (${keys.map(quoteIdent).join(", ")})
    values (${keys.map((_, i) => `$${i + 1}`).join(", ")})
    on conflict (${conflict.map(quoteIdent).join(", ")})
    ${updates.length > 0 ? `do update set ${updates.join(", ")}` : "do nothing"}
    returning *`;

  const { rows } = await db.query(
    sql,
    keys.map((key) => {
      const value = values[key];

      return isRecord(value) ? JSON.stringify(value) : value;
    }),
  );

  return readRow(rows[0] ?? {});
}
