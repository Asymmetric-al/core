import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import type { QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import { fixtureSessionId } from "../shared/provider-session";
import { findLockHazards } from "../../../../scripts/lib/migration-locks.mjs";

const MIG = "supabase/migrations";

const INDEXES = [
  {
    version: "20270260010000",
    file: "al2671_audit_logs_resource_index",
    name: "audit_logs_tenant_resource_created_idx",
    table: "audit_logs",
    keys: "(tenant_id, resource_id, created_at DESC)",
    predicate: null,
  },
  {
    version: "20270260020000",
    file: "al2671_audit_logs_actor_index",
    name: "audit_logs_tenant_user_action_created_idx",
    table: "audit_logs",
    keys: "(tenant_id, user_id, action, created_at DESC)",
    predicate: null,
  },
  {
    version: "20270260030000",
    file: "al2671_post_comments_tenant_index",
    name: "post_comments_tenant_created_idx",
    table: "post_comments",
    keys: "(tenant_id, created_at DESC, id DESC)",
    predicate: null,
  },
  {
    version: "20270260040000",
    file: "al2671_post_comments_post_index",
    name: "post_comments_post_created_idx",
    table: "post_comments",
    keys: "(post_id, created_at, id)",
    predicate: null,
  },
  {
    version: "20270260050000",
    file: "al2671_post_comments_parent_index",
    name: "post_comments_parent_idx",
    table: "post_comments",
    keys: "(parent_id)",
    predicate: "parent_id IS NOT NULL",
  },
] as const;

type IndexName = (typeof INDEXES)[number]["name"];

const statements = (sql: string) =>
  sql
    .split(/\r?\n/)
    .filter((line) => !/^\s*--/.test(line))
    .join("\n")
    .split(";")
    .map((statement) => statement.replaceAll(/\s+/g, " ").trim())
    .filter(Boolean);

describe("FR-57 index migration files", () => {
  it.each(INDEXES)(
    "$version builds $name concurrently, alone, after the drop that clears an interrupted build; its rollback only drops it",
    ({ version, file, name, table, keys, predicate }) => {
      const forward = readFileSync(`${MIG}/${version}_${file}.sql`, "utf-8");

      const rollback = readFileSync(
        `${MIG}/rollback_${version}_${file}.sql`,
        "utf-8",
      );

      expect(statements(forward)).toEqual([
        `DROP INDEX CONCURRENTLY IF EXISTS public.${name}`,
        `CREATE INDEX CONCURRENTLY ${name} ON public.${table} ${keys}${predicate ? ` WHERE ${predicate}` : ""}`,
      ]);
      expect(statements(forward).join(";")).not.toMatch(
        /\b(BEGIN|COMMIT|SET|NOT EXISTS)\b/i,
      );
      expect(forward).toContain(`-- Down: rollback_${version}_${file}.sql`);
      expect(statements(rollback)).toEqual([
        `DROP INDEX CONCURRENTLY IF EXISTS public.${name}`,
      ]);
      expect(findLockHazards(forward)).toEqual([]);
    },
  );
});

const planSchema = z.object({
  "Node Type": z.string(),
  "Parent Relationship": z.string().optional(),
  "Relation Name": z.string().optional(),
  "Index Name": z.string().optional(),
  "Index Cond": z.string().optional(),
  "Actual Rows": z.number(),
  "Actual Loops": z.number(),
  "Rows Removed by Filter": z.number().optional(),
  "Rows Removed by Index Recheck": z.number().optional(),
  get Plans() {
    return z.array(planSchema).optional();
  },
});

type Plan = z.infer<typeof planSchema>;

const explainOutputSchema = z.tuple([z.object({ Plan: planSchema })]);

const autoExplainSchema = z.object({
  "Query Text": z.string(),
  Plan: planSchema,
});

type Explained = { query: string; plan: Plan };

type Read<T> = { answer: T; explained: Explained[] };

const nodes = (plan: Plan): Plan[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

const bitmapIndexes = (scan: Plan) =>
  nodes(scan).filter((node) => node["Node Type"] === "Bitmap Index Scan");

const indexNames = (scan: Plan) =>
  scan["Index Name"]
    ? [scan["Index Name"]]
    : bitmapIndexes(scan).flatMap((node) => node["Index Name"] ?? []);

const indexConds = (scan: Plan) =>
  scan["Index Cond"]
    ? [scan["Index Cond"]]
    : bitmapIndexes(scan).flatMap((node) => node["Index Cond"] ?? []);

const examined = (scan: Plan) =>
  (scan["Actual Rows"] +
    (scan["Rows Removed by Filter"] ?? 0) +
    (scan["Rows Removed by Index Recheck"] ?? 0)) *
  scan["Actual Loops"];

const isTableScan = (node: Plan) =>
  node["Node Type"].endsWith("Scan") &&
  node["Node Type"] !== "Bitmap Index Scan" &&
  node["Relation Name"] !== undefined;

const scansOf = (explained: Explained[], table: string) =>
  explained.flatMap(({ query, plan }) =>
    nodes(plan)
      .filter((node) => isTableScan(node) && node["Relation Name"] === table)
      .map((scan) => ({ query, scan })),
  );

const describeScans = (scans: ReturnType<typeof scansOf>) =>
  scans
    .map(
      ({ query, scan }) =>
        `${scan["Node Type"]} ${indexNames(scan).join("+") || "(no index)"} examined ${examined(scan)} in: ${query.replaceAll(/\s+/g, " ").slice(0, 160)}`,
    )
    .join("\n");

const withoutSubqueries = (plan: Plan): Plan => ({
  ...plan,
  Plans: (plan.Plans ?? [])
    .filter(
      (child) =>
        child["Parent Relationship"] !== "InitPlan" &&
        child["Parent Relationship"] !== "SubPlan",
    )
    .map(withoutSubqueries),
});

const leadingColumns = new Map<string, string>();

function expectDescends(label: string, scans: ReturnType<typeof scansOf>) {
  for (const { scan } of scans) {
    for (const name of indexNames(scan)) {
      const leading = leadingColumns.get(name);
      const conds = indexConds(scan);

      expect(
        leading !== undefined &&
          conds.length > 0 &&
          conds.every((cond) => new RegExp(`\\b${leading}\\b`).test(cond)),
        `${label}: every condition on ${name} names its first key column ${leading}, so the scan descends to the reader's rows instead of walking the whole index (the plan's row counts do not show index entries passed over):\n${describeScans(scans)}\n${conds.join("\n")}`,
      ).toBe(true);
    }
  }
}

function expectIndexedRead(
  label: string,
  explained: Explained[],
  table: string,
  indexes: readonly IndexName[],
  leading: RegExp,
  bound: number,
) {
  const scans = scansOf(explained, table);
  const described = describeScans(scans);

  expect(
    scans.length,
    `${label} reads ${table}:\n${described}`,
  ).toBeGreaterThan(0);

  for (const { scan } of scans) {
    const names = indexNames(scan);

    expect(
      names.length === 1 && indexes.some((index) => index === names[0]),
      `${label} reads ${table} only through ${indexes.join(" or ")}, never by a scan of every organization's rows:\n${described}`,
    ).toBe(true);

    for (const cond of indexConds(scan)) {
      expect(cond, `${label} index condition`).toMatch(leading);
    }

    expectDescends(label, [{ query: "", scan }]);

    expect(
      examined(scan),
      `${label} examines at most ${bound} ${table} rows, fixed by its own answer, however many rows lie elsewhere:\n${described}`,
    ).toBeLessThanOrEqual(bound);
  }
}

const KEY_INDEXES = [
  ['"parent_id"', "post_comments_parent_idx"],
  ['"post_id"', "post_comments_post_created_idx"],
] as const;

const keyIndex = (query: string) =>
  KEY_INDEXES.find(([column]) => query.includes(column))?.[1] ??
  "post_comments_pkey";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "FR-57 (AL-2671, plan 9.2 and 9.4): every reader of audit_logs and post_comments reads through an index bounded by its own organization, however many rows the rest of the platform holds",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const ids = fixtureIds();
    const TA = ids.TA ?? "";
    const TB = ids.TB ?? "";
    const id = (key: string) => ids[key] ?? "";

    const operator = randomUUID();
    const otherOperator = randomUUID();
    const stagedGift = randomUUID();
    const postedGift = randomUUID();
    const invitation = randomUUID();
    const selector = randomBytes(24).toString("base64url");
    const verifier = randomBytes(24).toString("base64url");

    const post = randomUUID();
    const roots = [randomUUID(), randomUUID(), randomUUID()];

    const POST_COMMENTS = 12;
    const A_OTHER_POSTS = 190;
    const PLATFORM_POSTS = 8000;
    const COMMENTS_A_POST = 5;
    const A_COMMENTS = POST_COMMENTS + A_OTHER_POSTS * COMMENTS_A_POST;
    const PAGE_WITH_LOOKAHEAD = 20 + 1;

    const notices: string[] = [];

    const collect = ({ message }: { message?: string }) => {
      if (message?.includes('"Query Text"')) {
        notices.push(message);
      }
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      await db.query(fixtureSql(ids));

      await db.query("INSERT INTO auth.users (id) VALUES ($1), ($2)", [
        operator,
        otherOperator,
      ]);

      await db.query(
        `INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details, created_at)
         VALUES ($1, $2, 'staged_gift_posted', 'posted_gift', $4, '{}', now() - interval '3 days'),
                ($1, $2, 'staged_gift_donor_relinked', 'staged_gift', $3, '{}', now() - interval '2 days'),
                ($1, $2, 'receipt_resend_requested', 'posted_gift', $4, '{}', now() - interval '1 day'),
                ($1, NULL, 'payment_applied', 'posted_gift', $4, '{}', now() - interval '3 days')`,
        [TA, id("UFC"), stagedGift, postedGift],
      );
      await db.query(
        `INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details, created_at)
         SELECT $1::uuid, CASE WHEN n % 10 = 0 THEN $3::uuid END,
                CASE WHEN n % 2 = 0 THEN 'staged_gift_posted' ELSE 'payment_applied' END,
                'posted_gift', gen_random_uuid()::text, '{}'::jsonb, now() - make_interval(mins => n)
           FROM generate_series(1, 3000) AS n
         UNION ALL
         SELECT $2::uuid, CASE WHEN n % 10 = 0 THEN $4::uuid END,
                CASE WHEN n % 2 = 0 THEN 'staged_gift_posted' ELSE 'membership_invitation_accepted' END,
                'posted_gift', gen_random_uuid()::text, '{}'::jsonb, now() - make_interval(mins => n)
           FROM generate_series(1, 6000) AS n
         UNION ALL
         SELECT NULL::uuid, $5::uuid, 'operator_mfa_code_refused', 'operator_mfa', NULL::text, '{}'::jsonb,
                now() - make_interval(mins => n)
           FROM generate_series(1, 1500) AS n`,
        [TA, TB, id("UDEV"), id("UB"), otherOperator],
      );
      await db.query(
        `INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, details, created_at)
         SELECT NULL::uuid, $1::uuid, 'operator_mfa_code_refused', 'operator_mfa', '{}'::jsonb, now() - make_interval(hours => n)
           FROM generate_series(1, 6) AS n
         UNION ALL
         SELECT NULL::uuid, $1::uuid, 'operator_mfa_code_refused', 'operator_mfa', '{}'::jsonb, now() - make_interval(days => 2, hours => n)
           FROM generate_series(1, 20) AS n`,
        [operator],
      );

      await db.query(
        `INSERT INTO public.membership_invitations
           (id, tenant_id, email, role, staff_role, purpose, delivery_mode,
            selector, verifier_digest, reason, expires_at, status, accepted_at, accepted_by)
         VALUES ($1, $2, 'fr57@example.test', 'staff', 'finance', 'member_invite',
                 'email', $3, $4, 'FR-57 fixture', now() + interval '1 day', 'accepted', now(), $5)`,
        [
          invitation,
          TA,
          selector,
          createHash("sha256")
            .update(`asym-membership-invitation:v1:${selector}:${verifier}`)
            .digest(),
          id("UFC"),
        ],
      );
      await db.query(
        `INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details, created_at)
         VALUES ($1, $2, 'membership_invitation_accepted', 'membership', $3::text,
                 jsonb_build_object('invitation_id', $4::uuid, 'membership_id', $3::text, 'revived', false),
                 now() - interval '1 minute'),
                ($1, $2, 'membership_invitation_accepted', 'membership', $3::text,
                 jsonb_build_object('invitation_id', gen_random_uuid(), 'membership_id', $3::text, 'revived', false),
                 now() - interval '30 days')`,
        [TA, id("UFC"), id("mFin"), invitation],
      );

      await db.query(
        `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
         VALUES ($1, $2, 'FR-57 update', 'published', 'public')`,
        [post, TA],
      );
      await db.query(
        `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
         SELECT gen_random_uuid(), $1::uuid, 'A other', 'published', 'public' FROM generate_series(1, $2::int)
         UNION ALL
         SELECT gen_random_uuid(), $3::uuid, 'B update', 'published', 'public' FROM generate_series(1, $4::int)`,
        [TA, A_OTHER_POSTS, TB, PLATFORM_POSTS],
      );
      await db.query(
        "UPDATE public.posts SET review_state = 'approved' WHERE tenant_id = ANY($1)",
        [[TA, TB]],
      );
      await db.query(
        `INSERT INTO public.post_comments (id, tenant_id, post_id, user_id, parent_id, content, created_at)
         SELECT r.id, $1, $2, $3, NULL, 'Root ' || r.n, now() - make_interval(days => 1, secs => 7 * r.n)
           FROM unnest($4::uuid[]) WITH ORDINALITY AS r(id, n)`,
        [TA, post, id("UDON"), roots],
      );
      await db.query(
        `INSERT INTO public.post_comments (tenant_id, post_id, user_id, parent_id, content, created_at)
         SELECT $1, $2, $3, r.id, 'Reply ' || r.n || '.' || k, now() - make_interval(hours => 12, secs => 10 * r.n + k)
           FROM unnest($4::uuid[]) WITH ORDINALITY AS r(id, n)
          CROSS JOIN generate_series(1, 3) AS k`,
        [TA, post, id("UFC"), roots],
      );
      await db.query(
        `INSERT INTO public.post_comments (id, tenant_id, post_id, user_id, parent_id, content, created_at)
         SELECT id, tenant_id, post_id, $3, parent_id, 'Other', created_at
           FROM (
             SELECT id, tenant_id, post_id,
                    CASE WHEN tenant_id = $4 AND g < $2::int
                         THEN first_value(id) OVER (PARTITION BY post_id ORDER BY g DESC) END AS parent_id,
                    now() - make_interval(secs => n * 2592000.0 / count(*) OVER (PARTITION BY tenant_id)) AS created_at
               FROM (
                 SELECT gen_random_uuid() AS id, p.tenant_id, p.id AS post_id, g,
                        row_number() OVER (PARTITION BY p.tenant_id ORDER BY g, p.id) AS n
                   FROM public.posts AS p
                  CROSS JOIN generate_series(1, $2::int) AS g
                  WHERE p.tenant_id IN ($1, $4) AND p.id <> $5
               ) AS numbered
           ) AS spread
          ORDER BY created_at`,
        [TA, COMMENTS_A_POST, id("UDEV"), TB, post],
      );

      await db.query(
        "ANALYZE public.audit_logs, public.posts, public.post_comments",
      );

      const { rows: leading } = await db.query<{
        name: string;
        leading: string;
      }>(
        `SELECT c.relname AS name, a.attname AS leading
           FROM pg_catalog.pg_index AS i
           JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
           JOIN pg_catalog.pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
          WHERE i.indrelid IN ('public.audit_logs'::regclass, 'public.post_comments'::regclass)`,
      );

      for (const row of leading) {
        leadingColumns.set(row.name, row.leading);
      }

      await db.query(`SET LOCAL random_page_cost = 1.1;
        SET LOCAL jit = off;
        SET LOCAL work_mem = '2184kB';
        SET LOCAL effective_cache_size = '384MB'`);
      await db.query("LOAD 'auto_explain'");
      db.on("notice", collect);
    });

    afterAll(async () => {
      db.off("notice", collect);
      await db.query("ROLLBACK");
      await db.end();
    });

    async function planned<T>(
      caller:
        | {
            role: "authenticated";
            user: string;
            tenant: string;
            assignment: string;
          }
        | { role: "service_role" | "postgres" },
      fn: () => Promise<Read<T>>,
      { trace = false } = {},
    ): Promise<Read<T>> {
      await db.query("SAVEPOINT fr57");
      notices.length = 0;

      try {
        await db.query(`SET LOCAL auto_explain.log_analyze = on;
          SET LOCAL auto_explain.log_timing = off;
          SET LOCAL auto_explain.log_nested_statements = on;
          SET LOCAL auto_explain.log_format = 'json';
          SET LOCAL client_min_messages = 'log';
          SET LOCAL auto_explain.log_min_duration = -1`);

        if (caller.role === "authenticated") {
          const session = await fixtureSessionId(
            db,
            "authenticated",
            caller.user,
            caller.tenant,
          );

          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true)`,
            [
              JSON.stringify({
                session_id: session,
                sub: caller.user,
                role: "authenticated",
              }),
              JSON.stringify({
                "x-asym-tenant": caller.tenant,
                "x-asym-assignment": caller.assignment,
              }),
            ],
          );
        }

        if (trace) {
          await db.query("SET LOCAL auto_explain.log_min_duration = 0");
        }

        if (caller.role !== "postgres") {
          await db.query(`SET LOCAL ROLE ${caller.role}`);
        }

        const read = await fn();

        await db.query(
          "RESET ROLE; SET LOCAL auto_explain.log_min_duration = -1",
        );

        return {
          answer: read.answer,
          explained: [
            ...read.explained,
            ...notices.map((message) => {
              const parsed = autoExplainSchema.parse(
                JSON.parse(message.slice(message.indexOf("{"))),
              );

              return { query: parsed["Query Text"], plan: parsed.Plan };
            }),
          ],
        };
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT fr57");
      }
    }

    async function explain<Row extends QueryResultRow>(
      sql: string,
      params: unknown[] = [],
    ): Promise<Read<Row[]>> {
      const { rows } = await db.query<Row>(sql, params);

      const { rows: output } = await db.query<{ "QUERY PLAN": unknown }>(
        `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${sql}`,
        params,
      );

      const [{ Plan: plan }] = explainOutputSchema.parse(
        output[0]?.["QUERY PLAN"],
      );

      return { answer: rows, explained: [{ query: sql, plan }] };
    }

    async function traced<Row extends QueryResultRow>(
      sql: string,
      params: unknown[],
    ): Promise<Read<Row | undefined>> {
      const { rows } = await db.query<Row>(sql, params);

      return { answer: rows[0], explained: [] };
    }

    const financeA = {
      role: "authenticated" as const,
      user: id("UFC"),
      tenant: TA,
      assignment: id("mFin"),
    };

    const donorA = {
      role: "authenticated" as const,
      user: id("UDON"),
      tenant: TA,
      assignment: id("mDonA"),
    };

    it("the five indexes exist, valid and ready, with exactly the planned definitions", async () => {
      const { rows } = await db.query<{
        name: string;
        definition: string;
        valid: boolean;
        ready: boolean;
      }>(
        `SELECT c.relname AS name, pg_catalog.pg_get_indexdef(i.indexrelid) AS definition,
                i.indisvalid AS valid, i.indisready AS ready
           FROM pg_catalog.pg_index AS i
           JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
          WHERE i.indexrelid = ANY (ARRAY(SELECT pg_catalog.to_regclass('public.' || n) FROM unnest($1::text[]) AS n))
          ORDER BY c.relname COLLATE "C"`,
        [INDEXES.map((index) => index.name)],
      );

      expect(rows).toEqual(
        [...INDEXES]
          .sort((a, b) => (a.name < b.name ? -1 : 1))
          .map(({ name, table, keys, predicate }) => ({
            name,
            definition: `CREATE INDEX ${name} ON public.${table} USING btree ${keys}${predicate ? ` WHERE (${predicate})` : ""}`,
            valid: true,
            ready: true,
          })),
      );
    });

    it("a contribution's history (admin/contribution-operations/operations.ts) reads only the gift's own audit rows", async () => {
      const { answer, explained } = await planned(financeA, () =>
        explain<{ action: string }>(
          `SELECT id, action, details, created_at FROM public.audit_logs
            WHERE tenant_id = $1 AND resource_id = ANY ($2::text[])
              AND action = ANY ($3::text[])
            ORDER BY created_at DESC LIMIT 50`,
          [
            TA,
            [stagedGift, postedGift],
            [
              "staged_gift_posted",
              "staged_gift_donor_relinked",
              "receipt_resend_requested",
            ],
          ],
        ),
      );

      expect(answer.map((row) => row.action)).toEqual([
        "receipt_resend_requested",
        "staged_gift_donor_relinked",
        "staged_gift_posted",
      ]);
      expectIndexedRead(
        "contribution history",
        explained,
        "audit_logs",
        ["audit_logs_tenant_resource_created_idx"],
        /\btenant_id\b[\s\S]*\bresource_id\b/,
        4,
      );
    });

    it("the operator code ledger (identity/operator-code-ledger.ts) reads only that operator's refused codes of the last day", async () => {
      const { answer, explained } = await planned(
        { role: "service_role" },
        () =>
          explain(
            `SELECT created_at FROM public.audit_logs
              WHERE tenant_id IS NULL AND user_id = $1 AND action = 'operator_mfa_code_refused'
                AND created_at >= now() - interval '1 day'
              ORDER BY created_at DESC LIMIT 30`,
            [operator],
          ),
      );

      expect(answer).toHaveLength(6);
      expectIndexedRead(
        "operator code ledger",
        explained,
        "audit_logs",
        ["audit_logs_tenant_user_action_created_idx"],
        /\btenant_id IS NULL\b[\s\S]*\buser_id\b[\s\S]*\baction\b[\s\S]*\bcreated_at\b/,
        6,
      );
    });

    it("an accepted invitation's replay (private.accepted_invitation_answer) reads only that person's acceptances in the organization", async () => {
      const { answer, explained } = await planned(
        { role: "postgres" },
        () =>
          traced<{ answer: Record<string, string> }>(
            "SELECT private.accepted_invitation_answer($1, $2, $3) AS answer",
            [selector, verifier, id("UFC")],
          ),
        { trace: true },
      );

      expect(answer?.answer).toMatchObject({
        invitation_id: invitation,
        tenant_id: TA,
        membership_id: id("mFin"),
      });
      expectIndexedRead(
        "accepted invitation replay",
        explained,
        "audit_logs",
        ["audit_logs_tenant_user_action_created_idx"],
        /\btenant_id\b[\s\S]*\buser_id\b[\s\S]*\baction\b/,
        2,
      );
    });

    const commentPage = (where: string) =>
      `SELECT c.id, c.created_at
         FROM public.post_comments AS c
        INNER JOIN LATERAL (
          SELECT post.id FROM public.posts AS post
           WHERE post.tenant_id = c.tenant_id AND post.id = c.post_id AND post.tenant_id = $1
           LIMIT 1000 OFFSET 0
        ) AS post ON TRUE
        WHERE ${where}
        ORDER BY c.created_at DESC, c.id DESC LIMIT ${PAGE_WITH_LOOKAHEAD}`;

    const firstPage = `WITH pgrst_source AS (${commentPage("TRUE")}),
      pgrst_source_count AS (
        SELECT 1 FROM public.post_comments AS c
         WHERE EXISTS (
           SELECT 1 FROM public.posts AS post
            WHERE post.tenant_id = c.tenant_id AND post.id = c.post_id AND post.tenant_id = $1
         )
      )
      SELECT (SELECT pg_catalog.count(*) FROM pgrst_source_count)::int AS total, s.id
        FROM pgrst_source AS s`;

    it("the earlier count query still uses tenant indexes on this fixture during rollout", async () => {
      const { answer, explained } = await planned(financeA, () =>
        explain<{ id: string; total: number }>(firstPage, [TA]),
      );

      expect(answer).toHaveLength(PAGE_WITH_LOOKAHEAD);
      expect(answer[0]?.total).toBe(A_COMMENTS);
      expectIndexedRead(
        "admin comment list, first page and its count (through the organization's comments or its posts' comments)",
        explained,
        "post_comments",
        ["post_comments_tenant_created_idx", "post_comments_post_created_idx"],
        /\b(tenant_id|post_id)\b/,
        A_COMMENTS,
      );
      expectIndexedRead(
        "admin comment list, first page (newest first, through the organization's comments)",
        explained.map(({ query, plan }) => ({
          query,
          plan: withoutSubqueries(plan),
        })),
        "post_comments",
        ["post_comments_tenant_created_idx"],
        /\btenant_id\b/,
        A_COMMENTS,
      );
    });

    it("the admin comment list stops at the first page and one lookahead row when every post is visible", async () => {
      const { answer, explained } = await planned(financeA, () =>
        explain(commentPage("TRUE"), [TA]),
      );

      expect(answer).toHaveLength(PAGE_WITH_LOOKAHEAD);
      expectIndexedRead(
        "admin comment list, first page",
        explained,
        "post_comments",
        ["post_comments_tenant_created_idx"],
        /\btenant_id\b/,
        PAGE_WITH_LOOKAHEAD,
      );
    });

    it("the admin comment list's later page starts at its keyset cursor in the organization's index: it never reads the comments before the cursor, as an offset does, nor another organization's", async () => {
      const { rows: ordered } = await db.query<{
        id: string;
        created_at: string;
      }>(
        `SELECT id, created_at::text AS created_at FROM public.post_comments
          WHERE tenant_id = $1 ORDER BY created_at DESC, id DESC`,
        [TA],
      );

      const cursor = ordered[600];

      if (!cursor) {
        throw new TypeError("Expected 600 comments in organization A");
      }

      const { answer, explained } = await planned(financeA, () =>
        explain<{ id: string }>(
          commentPage(
            "c.created_at <= $2::timestamptz AND (c.created_at < $2::timestamptz OR c.id < $3::uuid)",
          ),
          [TA, cursor.created_at, cursor.id],
        ),
      );

      expect(answer.map((row) => row.id)).toEqual(
        ordered.slice(601, 601 + PAGE_WITH_LOOKAHEAD).map((row) => row.id),
      );
      expectIndexedRead(
        "admin comment list, keyset page after 600 comments with unique timestamps",
        explained,
        "post_comments",
        ["post_comments_tenant_created_idx"],
        /\btenant_id\b[\s\S]*\bcreated_at <= /,
        PAGE_WITH_LOOKAHEAD + 1,
      );
    });

    it("the admin comment list for one post reads only that post's comments", async () => {
      const { answer, explained } = await planned(financeA, () =>
        explain(commentPage("c.post_id = $2"), [TA, post]),
      );

      expect(answer).toHaveLength(POST_COMMENTS);
      expectIndexedRead(
        "admin comment list for one post",
        explained,
        "post_comments",
        ["post_comments_post_created_idx"],
        /\bpost_id\b/,
        POST_COMMENTS,
      );
    });

    it("comments under a post (post_comments_for_reader, with its author names) read only that post's comments", async () => {
      const { answer, explained } = await planned(
        donorA,
        async () => {
          const { rows } = await db.query(
            "SELECT * FROM public.post_comments_for_reader($1)",
            [post],
          );

          return { answer: rows, explained: [] };
        },
        { trace: true },
      );

      expect(answer).toHaveLength(POST_COMMENTS);
      expect(
        explained.some(({ query }) =>
          /post_comment_author_names|DISTINCT ON \(c\.user_id\)/.test(query),
        ),
        "the author names were read",
      ).toBe(true);
      expectIndexedRead(
        "comments under a post",
        explained,
        "post_comments",
        ["post_comments_post_created_idx"],
        /\bpost_id\b/,
        POST_COMMENTS,
      );
    });

    it("deleting a comment thread (delete_admin_post_comment_thread) reads only the thread and its replies", async () => {
      const { answer, explained } = await planned(
        financeA,
        () =>
          traced<{ answer: Record<string, boolean | number> }>(
            "SELECT public.delete_admin_post_comment_thread($1, $2, NULL, NULL) AS answer",
            [TA, roots[1]],
          ),
        { trace: true },
      );

      expect(answer?.answer).toMatchObject({ deleted: true, deleted_count: 4 });

      const children = scansOf(explained, "post_comments").filter(
        ({ scan }) => indexNames(scan)[0] !== "post_comments_pkey",
      );

      expect(
        children.length,
        describeScans(scansOf(explained, "post_comments")),
      ).toBeGreaterThan(0);

      for (const { scan } of children) {
        expect(
          indexNames(scan),
          `a reply lookup reads post_comments through post_comments_parent_idx:\n${describeScans(children)}`,
        ).toEqual(["post_comments_parent_idx"]);
        expectDescends("a reply lookup", [{ query: "", scan }]);
        expect(
          examined(scan),
          `a reply lookup examines at most the thread's four comments (Actual Rows is a mean per loop, rounded):\n${describeScans(children)}`,
        ).toBeLessThanOrEqual(4);
      }
    });

    it("deleting a post (its two cascading keys to post_comments and the replies' key) reads only that post's comments", async () => {
      const { answer, explained } = await planned(
        { role: "postgres" },
        () =>
          traced<{ n: number }>(
            `WITH gone AS (
               DELETE FROM public.posts WHERE tenant_id = $1 AND id = $2 RETURNING id
             )
             SELECT count(*)::int AS n FROM gone`,
            [TA, post],
          ),
        { trace: true },
      );

      expect(answer?.n).toBe(1);

      const comments = scansOf(explained, "post_comments");
      const described = describeScans(comments);

      expect(
        comments.filter(({ query }) => query.includes('"post_id"')).length,
        `both cascading keys ran:\n${described}`,
      ).toBeGreaterThanOrEqual(2);

      for (const { query, scan } of comments) {
        const expected = keyIndex(query);

        expect(
          indexNames(scan),
          `each cascade or key check reads post_comments through ${expected}:\n${described}`,
        ).toEqual([expected]);
        expectDescends("a cascade or key check", [{ query, scan }]);
        expect(
          examined(scan),
          `each cascade or key check examines at most the post's ${POST_COMMENTS} comments:\n${described}`,
        ).toBeLessThanOrEqual(POST_COMMENTS);
      }
    });
  },
);
