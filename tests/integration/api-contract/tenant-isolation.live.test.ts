/**
 * #2708: tenant isolation through the Data API. Every table or view in the
 * exposed schemas with a `tenant_id` column is read as a signed-in user of
 * tenant A and of tenant B (both written per run by createTenantFixture, each
 * staff, donor and missionary of its tenant), and anonymously. The seed's demo
 * tenant stays in the database as rows neither may read; its user is not a
 * caller, because its requests name no tenant (see the seed user's
 * test below). It asserts floors only, so the WP2 policy rewrite can change
 * who reads what inside a tenant without breaking it:
 *
 * - no signed-in caller receives a row whose tenant_id names another tenant,
 *   unless a ruling makes that row public (ruled-public-reads.ts, which holds
 *   none since AL-2680 closed locations); NULL-tenant rows (platform defaults
 *   such as field_policies) belong to no tenant and are not counted;
 * - a signed-in staff caller reads its own tenant's locations and no other
 *   tenant's (AL-2677 Wave 3 grants the read; before it, AL-2680 refused it),
 *   so locations needs evidence like the core tables;
 * - `anon` receives no row, and is refused the post tables and locations;
 * - a read Postgres refuses for lack of privilege on the swept relation
 *   (42501 naming it) counts as no rows. If the role still holds column
 *   privileges there (missionaries grants authenticated `id, profile_id`),
 *   the sweep reads a readable primary key instead and resolves each row's
 *   tenant through the admin connection. Any other error fails the sweep.
 *
 * What it proves, and what it does not: a table is evidenced for a caller
 * when the caller could query it and the database holds rows that caller
 * must not read. Core tables must be evidenced in both directions
 * (REQUIRED_EVIDENCE). The run lists evidenced, readable-but-unevidenced and
 * refused tables by name. A refused table proves only that the role holds no
 * usable SELECT privilege on it (none on the table or on any of its columns),
 * not what its row policy admits. Hosted Supabase's default grants to
 * `authenticated` and `anon` in `public`, which this plain-Postgres replay
 * lacks, were closed by 20261117034926 (AL-2674).
 *
 * Vacuity guard: each signed-in caller must read its own profiles row by id
 * (its subject reached the database) and some row of its own tenant in a table
 * gated by the request's tenant (its `x-asym-tenant` header reached the
 * database and authz.request_assignment() resolved it to the caller's
 * membership there; no token tenant claim takes part). Tokens for an unknown
 * subject, for the user naming another tenant (claim and header) and for the
 * user with no tenant claim or header must each fail it.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  onTestFinished,
} from "vitest";

import {
  createTenantFixture,
  membershipIdForRole,
  removeTenantFixture,
  SEED_USER_A,
  TENANT_A,
} from "./fixtures";
import type { TenantFixture } from "./fixtures";
import { isRefusalOf, qualifiedName, readAllPages } from "./isolation-probe";
import type { Relation } from "./isolation-probe";
import {
  adminDatabase,
  claimsClient,
  claimsOfUser,
  describeLive,
  sweepClients,
  userClient,
} from "./live-stack";
import type { DataApiClient } from "./live-stack";
import { readBoolean, readColumn } from "../../fixtures/pg-results";
import { RULED_PUBLIC_READS } from "./ruled-public-reads";
import { readApiSettings } from "../../../scripts/api-contract/stack.mjs";

import type { PostgrestError } from "@supabase/supabase-js";
import type pg from "pg";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

/**
 * Tables each signed-in caller must have evidence on, in both directions:
 * the money and people tables and the column-grant path (missionaries).
 * Anon must be refused the post tables and locations (AL-2680, WP7 part 4b).
 * Since AL-2677 (Wave 3) staff read their own tenant's locations, so a
 * signed-in caller needs evidence there too. A table missing here was either
 * unreadable (refused) or held no row the caller must not read; the failure
 * lists which.
 */
const REQUIRED_EVIDENCE = {
  signedIn: [
    "donors",
    "donations",
    "donor_pledges",
    "profiles",
    "missionaries",
    "posts",
    "locations",
  ],
  refusedToAnon: [
    "posts",
    "post_comments",
    "post_fires",
    "post_likes",
    "post_prayers",
    "locations",
  ],
} as const;

/**
 * Tables whose only SELECT policy for `authenticated` is "tenant scoped read":
 * `tenant_id = authz.current_tenant_id()` and a staff assignment
 * (20261127040000_wp2c_rest_no_super_admin.sql; funds also exclude system
 * funds). authz.current_tenant_id() reads no tenant claim: it is the tenant
 * the request's `x-asym-tenant` header names when authz.request_assignment()
 * finds the caller's one live membership there (a staff membership also needs
 * a current provider session). So a row of a tenant is visible only to a
 * staff request naming that tenant. Each fixture tenant holds a fund there.
 * The identity guard's negative tests (another tenant's claim and header, no
 * claim or header) fail if a policy here stops depending on the request's
 * tenant; then choose tables that still do.
 */
const CLAIM_GATED_READS = ["funds", "campaigns", "assets"] as const;

type Caller = ReturnType<typeof sweepClients> & {
  name: string;
  role: "authenticated" | "anon";
  /** null for anon: every row is someone else's. */
  tenantId: string | null;
  userId: string | null;
};

type Probe = {
  /** How the caller could read the relation. */
  access: "table" | "columns" | "refused";
  /** The primary key read when only column privileges allow a read. */
  via?: string;
  /** Rows the caller read that it must not read. */
  leaked: number;
  sample: unknown[];
  /** Rows of other tenants the caller read that a ruling makes public. */
  ruledPublic: number;
  error?: string;
};

type Sweep = {
  leaks: string[];
  errors: string[];
  evidenced: string[];
  unevidenced: string[];
  refused: string[];
  columnsOnly: string[];
  ruledPublic: string[];
};

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

const sqlName = ({ schema, table }: Relation) =>
  `${ident(schema)}.${ident(table)}`;

const describeError = (error: PostgrestError) =>
  `${error.code}: ${error.message}`;

describeLive("tenant isolation through the Data API", (stack) => {
  const settings = readApiSettings(
    readFileSync(path.join(repoRoot, "supabase/config.toml"), "utf-8"),
  );

  let db: pg.Client;
  let a: TenantFixture;
  let b: TenantFixture;
  let aStaffMembershipId: string;
  let bStaffMembershipId: string;
  let tables: Relation[];

  type TenantCaller = Caller & {
    role: "authenticated";
    tenantId: string;
    userId: string;
  };

  let callers: Record<"A" | "B", TenantCaller> & { anon: Caller };

  beforeAll(async () => {
    db = await adminDatabase(stack);
    a = await createTenantFixture(db, "A");
    b = await createTenantFixture(db, "B");
    tables = (
      await db.query<Relation>(
        `select c.table_schema as schema, c.table_name as table
           from information_schema.columns c
          where c.column_name = 'tenant_id' and c.table_schema = any($1)
          order by 1, 2`,
        [settings.schemas],
      )
    ).rows;
    aStaffMembershipId = await membershipIdForRole(
      db,
      a.userId,
      a.tenantId,
      "staff",
    );
    bStaffMembershipId = await membershipIdForRole(
      db,
      b.userId,
      b.tenantId,
      "staff",
    );

    const callerA: TenantCaller = {
      name: "tenant A",
      ...sweepClients(stack, await claimsOfUser(db, a.userId), {
        "x-asym-tenant": a.tenantId,
        "x-asym-assignment": aStaffMembershipId,
      }),
      role: "authenticated",
      tenantId: a.tenantId,
      userId: a.userId,
    };

    const callerB: TenantCaller = {
      name: "tenant B",
      ...sweepClients(stack, await claimsOfUser(db, b.userId), {
        "x-asym-tenant": b.tenantId,
        "x-asym-assignment": bStaffMembershipId,
      }),
      role: "authenticated",
      tenantId: b.tenantId,
      userId: b.userId,
    };

    const anon: Caller = {
      name: "anon",
      ...sweepClients(stack, { role: "anon" }),
      role: "anon",
      tenantId: null,
      userId: null,
    };

    callers = { A: callerA, B: callerB, anon };
  });

  afterAll(async () => {
    if (db !== undefined) {
      const problems: string[] = [];

      for (const fixture of [a, b]) {
        if (fixture !== undefined) {
          problems.push(...(await removeTenantFixture(db, fixture)));
        }
      }

      await db.end();
      assert.deepEqual(problems, [], "fixture cleanup");
    }
  });

  const api = (caller: Caller, relation: Relation) =>
    caller.probeRelation(
      relation.schema === "public" ? null : relation.schema,
      relation.table,
    );

  /** The ruling's row predicate for `relation`, or `false` when none. */
  const publicRows = (relation: Relation) =>
    RULED_PUBLIC_READS.get(qualifiedName(relation))?.publicRows ?? "false";

  /** The single-column primary key `role` may read, when it has column privileges only. */
  async function readableKey(
    role: Caller["role"],
    relation: Relation,
  ): Promise<{ column: string } | { problem: string } | null> {
    const { rows } = await db.query<{ column: string; is_key: boolean }>(
      `select a.attname as column,
              exists (
                select 1 from pg_index i
                 where i.indrelid = c.oid and i.indisprimary
                   and i.indnkeyatts = 1 and i.indkey[0] = a.attnum
              ) as is_key
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where n.nspname = $1 and c.relname = $2
          and has_column_privilege($3::name, c.oid, a.attnum, 'SELECT')
        order by a.attnum`,
      [relation.schema, relation.table, role],
    );

    if (rows.length === 0) {
      return null;
    }

    const key = rows.find((row) => row.is_key);

    if (key) {
      return { column: key.column };
    }

    return {
      problem: `${role} may select ${rows.map((r) => r.column).join(", ")} but no single-column primary key, so the sweep cannot attribute its rows to tenants; extend the probe`,
    };
  }

  /** Every value of `column` the caller can read, paged by the declared max_rows. */
  async function readKeys(
    caller: Caller,
    relation: Relation,
    column: string,
    foreignOnly: boolean,
  ): Promise<{ values: string[] } | { error: PostgrestError }> {
    const read = await readAllPages<string, PostgrestError>(
      async (from, to) => {
        let query = api(caller, relation)
          .select(column)
          .order(column)
          .range(from, to);

        if (foreignOnly && caller.tenantId) {
          query = query.neq("tenant_id", caller.tenantId);
        }

        const { data, error } = await query;

        if (error) {
          return { error };
        }

        return {
          rows: (data ?? []).map((row) => String(readColumn(row, column))),
        };
      },
      settings.maxRows,
    );

    return "error" in read ? read : { values: read.rows };
  }

  /** Resolves keys the caller read to tenants and the ruling, as the admin. */
  async function judgeKeys(
    caller: Caller,
    relation: Relation,
    column: string,
    values: string[],
    access: Probe["access"],
  ): Promise<Probe> {
    const { rows } = await db.query<{
      key: string;
      tenant_id: string | null;
      is_public: boolean;
    }>(
      `select t.${ident(column)}::text as key, t.tenant_id::text as tenant_id,
              coalesce((${publicRows(relation)}), false) as is_public
         from ${sqlName(relation)} t
        where t.${ident(column)}::text = any($1::text[])`,
      [values],
    );

    const result: Probe = {
      access,
      ...(access === "columns" && { via: column }),
      leaked: 0,
      sample: [],
      ruledPublic: 0,
    };

    if (rows.length !== new Set(values).size) {
      result.error = `read ${values.length} row(s) by ${column}, the database resolved ${rows.length}`;
    }

    for (const row of rows) {
      const foreign =
        caller.tenantId === null ||
        (row.tenant_id !== null && row.tenant_id !== caller.tenantId);

      if (!foreign) {
        continue;
      }

      if (row.is_public) {
        result.ruledPublic += 1;
      } else {
        result.leaked += 1;

        if (result.sample.length < 3) {
          result.sample.push({ [column]: row.key, tenant_id: row.tenant_id });
        }
      }
    }

    return result;
  }

  async function probe(caller: Caller, relation: Relation): Promise<Probe> {
    const ruled = RULED_PUBLIC_READS.has(qualifiedName(relation));
    let refusal: PostgrestError;

    if (ruled) {
      // Read each foreign row's key so every row is checked against the ruling.
      const read = await readKeys(caller, relation, "id", true);

      if ("values" in read) {
        return await judgeKeys(caller, relation, "id", read.values, "table");
      }

      refusal = read.error;
    } else {
      let query = api(caller, relation).select("tenant_id", {
        count: "exact",
      });

      if (caller.tenantId) {
        query = query.neq("tenant_id", caller.tenantId);
      }

      const { data, error, count } = await query.limit(3);

      if (!error) {
        return {
          access: "table",
          leaked: count ?? data?.length ?? 0,
          sample: data ?? [],
          ruledPublic: 0,
        };
      }

      refusal = error;
    }

    const failed = { leaked: 0, sample: [], ruledPublic: 0 };

    if (!isRefusalOf(refusal, relation)) {
      return { access: "table", ...failed, error: describeError(refusal) };
    }

    const key = await readableKey(caller.role, relation);

    if (key === null) {
      return { access: "refused", ...failed };
    }

    if ("problem" in key) {
      return { access: "columns", ...failed, error: key.problem };
    }

    const read = await readKeys(caller, relation, key.column, false);

    if ("error" in read) {
      return {
        access: "columns",
        via: key.column,
        ...failed,
        error: describeError(read.error),
      };
    }

    return await judgeKeys(
      caller,
      relation,
      key.column,
      read.values,
      "columns",
    );
  }

  /** Rows the database holds that `caller` must not read. */
  async function forbiddenRows(
    caller: Caller,
    relation: Relation,
  ): Promise<number> {
    const outsideRuling = `not coalesce((${publicRows(relation)}), false)`;

    const { rows } = await db.query<{ n: number }>(
      caller.tenantId === null
        ? `select count(*)::int as n from ${sqlName(relation)} t where ${outsideRuling}`
        : `select count(*)::int as n from ${sqlName(relation)} t
            where t.tenant_id is not null and t.tenant_id::text <> $1 and ${outsideRuling}`,
      caller.tenantId === null ? [] : [caller.tenantId],
    );

    return rows[0]?.n ?? 0;
  }

  async function sweep(caller: Caller): Promise<Sweep> {
    const result: Sweep = {
      leaks: [],
      errors: [],
      evidenced: [],
      unevidenced: [],
      refused: [],
      columnsOnly: [],
      ruledPublic: [],
    };

    for (const relation of tables) {
      const name = qualifiedName(relation);
      const p = await probe(caller, relation);

      if (p.error) {
        result.errors.push(`${name}: ${p.error}`);
      }

      if (p.leaked > 0) {
        result.leaks.push(
          `${name}: ${p.leaked} row(s) ${caller.tenantId ? "of another tenant" : "readable without signing in"} that no ruling makes public${p.via ? ` (read by ${p.via} through column privileges)` : ""}, e.g. ${JSON.stringify(p.sample)}`,
        );
      }

      if (p.ruledPublic > 0) {
        result.ruledPublic.push(`${relation.table} (${p.ruledPublic})`);
      }

      if (p.access === "refused") {
        result.refused.push(relation.table);
        continue;
      }

      if (p.access === "columns") {
        result.columnsOnly.push(`${relation.table} by ${p.via ?? "?"}`);
      }

      if ((await forbiddenRows(caller, relation)) > 0) {
        result.evidenced.push(relation.table);
      } else {
        result.unevidenced.push(relation.table);
      }
    }

    const readable = tables.length - result.refused.length;
    console.info(
      [
        `API contract: ${caller.name} swept ${tables.length} tables: ${readable} readable (${result.columnsOnly.length} through column privileges only${result.columnsOnly.length ? `: ${result.columnsOnly.join(", ")}` : ""}), ${result.refused.length} refused for lack of privilege.`,
        `  evidenced (${result.evidenced.length}; the caller could query them and they hold rows it must not read): ${result.evidenced.join(", ") || "none"}`,
        `  readable but unevidenced (${result.unevidenced.length}; no row the caller must not read exists, so nothing is proven there): ${result.unevidenced.join(", ") || "none"}`,
        `  refused (${result.refused.length}; no privilege on this plain-Postgres replay, which proves nothing about their row policies on a hosted project): ${result.refused.join(", ") || "none"}`,
        `  ${caller.tenantId ? "rows of other tenants" : "rows"} read that a ruling makes public: ${result.ruledPublic.join(", ") || "none"}`,
      ].join("\n"),
    );

    return result;
  }

  test("finds the tenant tables to sweep", () => {
    expect(tables.length).toBeGreaterThan(20);
    expect(tables.map((t) => t.table)).toEqual(
      expect.arrayContaining([
        ...REQUIRED_EVIDENCE.signedIn,
        ...REQUIRED_EVIDENCE.refusedToAnon,
      ]),
    );
  });

  const claimGateProblem = (tenantId: string) =>
    `no row of tenant ${tenantId} is visible in a table gated by the tenant claim (${CLAIM_GATED_READS.join(", ")})`;

  /**
   * Why `client` cannot be shown to read as `userId` of `tenantId`; empty when
   * it can. Two reads only that identity passes:
   *
   * - the user's own profiles row by id. The profile policies key on
   *   `auth.uid()` (or staff of its tenant), so this proves the subject and
   *   nothing about the tenant claim;
   * - some row of its own tenant in a CLAIM_GATED_READS table, whose only
   *   SELECT policy for `authenticated` needs `tenant_id =
   *   authz.current_tenant_id()` and a staff assignment. This proves the
   *   request's `x-asym-tenant` header reached the database and
   *   authz.request_assignment() resolved it to the caller's membership in
   *   that tenant, as every tenant-gated policy the sweep relies on needs.
   */
  async function identityProblems(
    client: DataApiClient,
    userId: string,
    tenantId: string,
  ): Promise<string[]> {
    const problems: string[] = [];
    const profile = await client.from("profiles").select("id").eq("id", userId);

    if (profile.error) {
      problems.push(`its own profiles row: ${describeError(profile.error)}`);
    } else if ((profile.data ?? []).length !== 1) {
      problems.push(`its own profiles row ${userId} is not visible`);
    }

    let own = 0;
    const errors: string[] = [];

    for (const table of CLAIM_GATED_READS) {
      const { count, error } = await client
        .from(table)
        .select("tenant_id", { count: "exact", head: true })
        .eq("tenant_id", tenantId);

      if (error) {
        errors.push(`${table}: ${describeError(error)}`);
      }

      own += count ?? 0;
    }

    if (own === 0) {
      problems.push(
        `${claimGateProblem(tenantId)}${errors.length ? ` (${errors.join("; ")})` : ""}`,
      );
    }

    return problems;
  }

  // The negative tests below use tenant A's subject, whose own token passes
  // the guard (the per-caller test), so each failure is the changed claim's.

  test("a token whose subject is not the user does not pass the identity guard", async () => {
    const claims = await claimsOfUser(db, a.userId);

    const stranger = claimsClient(
      stack,
      { ...claims, sub: randomUUID() },
      {
        "x-asym-tenant": a.tenantId,
        "x-asym-assignment": aStaffMembershipId,
      },
    );

    const problems = await identityProblems(stranger, a.userId, a.tenantId);
    console.info(
      `API contract: a token for an unknown subject with tenant A's claims fails the identity guard: ${problems.join("; ")}.`,
    );
    expect(
      problems,
      "a token for an unknown subject with tenant A's claims",
    ).toContain(`its own profiles row ${a.userId} is not visible`);
  });

  test("requires the fixture staff token to identify its provider session", async () => {
    expect(new URL(stack.postgrestUrl).hostname).toBe("127.0.0.1");

    const installed = await db.query(
      "select to_regprocedure('private.staff_request_session_id()') is not null as installed",
    );

    expect(readBoolean(readColumn(installed.rows[0], "installed"))).toBe(true);

    const headers = {
      "x-asym-tenant": b.tenantId,
      "x-asym-assignment": bStaffMembershipId,
    };

    const login = await userClient(stack, db, b.userId, headers);
    const read = await login.from("field_policies").select("visible").limit(1);
    expect(read.error?.code).toBeUndefined();
    expect(read.data).toHaveLength(1);
    const subject = { sub: b.userId, role: "authenticated" };

    for (const claims of [subject, { ...subject, session_id: "invalid" }]) {
      const incomplete = claimsClient(stack, claims, headers);

      const restrictedRead = await incomplete
        .from("field_policies")
        .select("visible")
        .limit(1);

      expect(restrictedRead.error?.code).toBeUndefined();
      expect(restrictedRead.data).toEqual([]);

      const command = await incomplete.rpc("resolve_command_assignment", {
        p_tenant_id: b.tenantId,
      });

      expect(command.error).toMatchObject({
        code: "42501",
        hint: "SESSION_EXPIRED",
      });
    }
  });

  /** Tenant A's user's claims with `app_metadata.tenant_id` replaced or dropped. */
  async function claimsWithTenant(tenantId: string | undefined) {
    const claims = await claimsOfUser(db, a.userId);

    const appMetadata = {
      ...claims.app_metadata,
    };

    if (tenantId === undefined) {
      delete appMetadata.tenant_id;
    } else {
      appMetadata.tenant_id = tenantId;
    }

    return { ...claims, app_metadata: appMetadata };
  }

  test("a token with the user's subject and another tenant's claim does not pass the identity guard", async () => {
    const wrongTenant = claimsClient(
      stack,
      await claimsWithTenant(b.tenantId),
      {
        "x-asym-tenant": b.tenantId,
        "x-asym-assignment": bStaffMembershipId,
      },
    );

    const problems = await identityProblems(wrongTenant, a.userId, a.tenantId);
    console.info(
      `API contract: a token with tenant A's subject and tenant B's tenant claim fails the identity guard: ${problems.join("; ")}.`,
    );
    expect(
      problems,
      "a token with tenant A's subject and tenant B's tenant claim",
    ).toEqual([claimGateProblem(a.tenantId)]);
  });

  test("a token with the user's subject and no tenant claim does not pass the identity guard", async () => {
    const noTenant = claimsClient(stack, await claimsWithTenant(undefined));
    const problems = await identityProblems(noTenant, a.userId, a.tenantId);
    console.info(
      `API contract: a token with tenant A's subject and no tenant claim fails the identity guard: ${problems.join("; ")}.`,
    );
    expect(
      problems,
      "a token with tenant A's subject and no tenant claim",
    ).toEqual([claimGateProblem(a.tenantId)]);
  });

  /**
   * The seed user's client sends no x-asym-tenant or x-asym-assignment
   * header, and since 20261119135300_request_tenant_policies.sql
   * authz.current_tenant_id() reads no tenant claim, so no tenant resolves and
   * the claim-gated tables admit none of the seed tenant's rows. Its token
   * passes the subject check and fails the tenant check, so the sweep does not
   * use it as a caller. A hidden own profiles row or a failed read also fails
   * this test, so read its message before concluding that the seed user now
   * resolves a tenant.
   */
  test("the seed user's requests name no tenant, so its user is not swept", async () => {
    const claims = await claimsOfUser(db, SEED_USER_A);
    onTestFinished(async () => {
      await db.query("delete from auth.sessions where id=$1 and user_id=$2", [
        claims.session_id,
        SEED_USER_A,
      ]);
    });
    const seed = claimsClient(stack, claims);
    const problems = await identityProblems(seed, SEED_USER_A, TENANT_A);
    console.info(
      `API contract: the seed user's token fails the identity guard (${problems.join("; ")}); its requests send no x-asym-tenant header, so authz.current_tenant_id() resolves no tenant for ${TENANT_A}.`,
    );
    expect(
      problems,
      "the seed user's token: own profile visible, claim-gated rows of the seed tenant not visible",
    ).toEqual([claimGateProblem(TENANT_A)]);
  });

  describe.each(["A", "B"] as const)("tenant %s", (key) => {
    it(`a user of tenant ${key} sees its own profile and its tenant's claim-gated rows, so its token reached the database`, async () => {
      const { client, tenantId, userId } = callers[key];
      const problems = await identityProblems(client, userId, tenantId);
      console.info(
        `API contract: tenant ${key}'s token ${problems.length === 0 ? "passes" : "fails"} the identity guard: ${problems.join("; ") || "own profiles row visible, rows of its tenant visible in a claim-gated table"}.`,
      );
      expect(problems, `caller ${key}`).toEqual([]);
    });

    it(`a user of tenant ${key} reads no row of another tenant`, async () => {
      const result = await sweep(callers[key]);
      expect(
        REQUIRED_EVIDENCE.signedIn.filter(
          (table) => !result.evidenced.includes(table),
        ),
        `core tables without evidence for tenant ${key} (each must be readable by the caller and hold rows it must not read; if one became unreadable on purpose, record why and remove it from REQUIRED_EVIDENCE)`,
      ).toEqual([]);
      expect(result.errors, "unexpected Data API errors").toEqual([]);
      expect(result.leaks, `tenant ${key} read other tenants' rows`).toEqual(
        [],
      );
    });
  });

  test("anon reads no tenant row, and is refused the post tables and locations", async () => {
    const result = await sweep(callers.anon);
    expect(
      REQUIRED_EVIDENCE.refusedToAnon.filter(
        (table) => !result.refused.includes(table),
      ),
      "tables anon must be refused",
    ).toEqual([]);
    expect(result.errors, "unexpected Data API errors").toEqual([]);
    expect(result.leaks, "anonymous tenant reads").toEqual([]);
  });
});
