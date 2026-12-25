import {
  callerTransport,
  postgrestResult,
} from "../issue-2678/worker-record.postgrest-fixture";
import { readPgFailure } from "../issue-2678/harness";
import type { JsonObject } from "@asym/database/types";
import { z } from "zod";
import {
  readRequiredRow,
  readRowId,
  readRow,
} from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { NextRequest } from "next/server";
import { Client } from "pg";
import type { QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { GET as listFollowerRequests } from "../../../../packages/api/src/follower-requests";
import { PATCH as decideFollowerRequest } from "../../../../packages/api/src/follower-requests/request";
import { redactAnonymousGiftDonors } from "../../../../packages/api/src/missionaries/metrics";
import { PATCH as patchPartner } from "../../../../packages/api/src/missionary-portal/donor";
import { buildMissionaryDonorRows } from "../../../../packages/api/src/missionary-portal/donors";
import {
  ANONYMOUS_DONOR_LABEL,
  isAnonymousToRecipient,
} from "../../../../packages/api/src/missionary-portal/redaction";
import { listMissionaryTasks } from "../../../../packages/api/src/missionary-portal/service";
import { createRequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";

type ReaderResult = { data: unknown; error: unknown };

type RouteRpc = (
  fn: string,
  args: JsonObject,
  params: URLSearchParams,
) => Promise<ReaderResult>;

let routeRpc: RouteRpc | null = null;

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const BMP = "N";
const SUPPLEMENTARY = "\u{20000}";

const NOT_TRIMMED = [
  0x00_1c, 0x00_85, 0x18_0e, 0x20_0b, 0x20_0c, 0x20_0d, 0x20_60, 0x31_64,
];

function codePointsJavaScriptTrims() {
  const trimmed: number[] = [];

  for (let cp = 0; cp <= 0x10_ff_ff; cp += 1) {
    if (cp >= 0xd8_00 && cp <= 0xdf_ff) {
      continue;
    }

    if (String.fromCodePoint(cp).trim() === "") {
      trimmed.push(cp);
    }
  }

  return trimmed;
}

function generatedNames(trimmed: number[]) {
  const edges = [...trimmed, ...NOT_TRIMMED].map((cp) =>
    String.fromCodePoint(cp),
  );

  const cores = new Set(["Ann Lee"]);

  for (const n of [1, 2, 240, 241]) {
    cores.add(BMP.repeat(n));
    cores.add(SUPPLEMENTARY.repeat(n));
    cores.add(BMP.repeat(n - 1) + SUPPLEMENTARY);
    cores.add(SUPPLEMENTARY.repeat(Math.floor(n / 2)) + BMP.repeat(n % 2));
  }

  const names = new Set(["", ...cores]);

  for (const edge of edges) {
    names.add(edge);
    names.add(edge + edge);

    for (const core of cores) {
      names.add(edge + core);
      names.add(core + edge);
    }
  }

  return [...names];
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Ctx = { userId: string; tenantId: string; assignmentId: string };

type Outcome<T> =
  | { ok: true; rows: T[] }
  | { ok: false; code?: string; message: string };

type Row = ReturnType<typeof readRow>;

const OLD_COLUMNS = [
  "donor_giving_preferences",
  "donor_is_restricted_party",
] as const;

const READERS = [
  {
    fn: "public.missionary_own_tasks()",
    owner: "postgres",
    definer: true,
    volatility: "s",
  },
  {
    fn: "public.missionary_own_follower_requests()",
    owner: "postgres",
    definer: true,
    volatility: "s",
  },
  {
    fn: "tenant_guard.decide_follower_request(uuid,text,uuid,text,text)",
    owner: "tenant_guard",
    definer: true,
    volatility: "v",
  },
  {
    fn: "public.decide_follower_request(uuid,text,uuid,text,text)",
    owner: "postgres",
    definer: false,
    volatility: "v",
  },
] as const;

describe.skipIf(!ADMIN_URL)(
  "AL-2671 lane A4b: the task and follower-request readers return only whether a donor is named, never why a donor is withheld (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let seq = 0;

    const id = {
      tenant: randomUUID(),
      entity: randomUUID(),
      userA: randomUUID(),
      userB: randomUUID(),
      memA: randomUUID(),
      memB: randomUUID(),
      partyA: randomUUID(),
      partyB: randomUUID(),
      partyNamed: randomUUID(),
      partyAnon: randomUUID(),
      partyRestricted: randomUUID(),
      partyOther: randomUUID(),
      workerA: randomUUID(),
      workerB: randomUUID(),
      donorNamed: randomUUID(),
      donorAnon: randomUUID(),
      donorRestricted: randomUUID(),
      donorOther: randomUUID(),
      taskNamed: randomUUID(),
      taskAnon: randomUUID(),
      taskRestricted: randomUUID(),
      taskOther: randomUUID(),
      taskNone: randomUUID(),
      requestNamed: randomUUID(),
      requestAnon: randomUUID(),
      requestRestricted: randomUUID(),
      requestOther: randomUUID(),
      pledgeOther: randomUUID(),
    };

    const ctxA: Ctx = {
      userId: id.userA,
      tenantId: id.tenant,
      assignmentId: id.memA,
    };

    const identity = {
      named: {
        name: "Named Partner",
        email: "named@a4b.test",
        avatar: "https://cdn.example/named.png",
      },
      other: {
        name: "Other Worker Partner",
        email: "other@a4b.test",
        avatar: "https://cdn.example/other.png",
      },
    };

    async function asCaller<T extends QueryResultRow>(
      ctx: Ctx,
      sql: string,
      params: unknown[] = [],
      keep = true,
    ): Promise<Outcome<T>> {
      const sp = `sp_a4b_${++seq}`;
      await db.query(`SAVEPOINT ${sp}`);

      try {
        const sessionId = await fixtureSessionId(
          db,
          "authenticated",
          ctx.userId,
        );

        await db.query("SET LOCAL ROLE authenticated");
        await db.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.headers', $3, true)",
          [
            ctx.userId,
            JSON.stringify({
              sub: ctx.userId,
              role: "authenticated",
              session_id: sessionId,
            }),
            JSON.stringify({
              "x-asym-tenant": ctx.tenantId,
              "x-asym-assignment": ctx.assignmentId,
            }),
          ],
        );
        const res = await db.query<T>(sql, params);
        await db.query("RESET ROLE");

        if (!keep) {
          await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        }

        await db.query(`RELEASE SAVEPOINT ${sp}`);

        return { ok: true, rows: res.rows };
      } catch (error) {
        await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        await db.query(`RELEASE SAVEPOINT ${sp}`);
        const e = readPgFailure(error);
        const message = e.message ?? String(error);

        if (error === null || error === undefined) {
          throw new TypeError("Expected a PostgreSQL failure", {
            cause: error,
          });
        }

        return { ok: false, code: e.code, message };
      }
    }

    function rowsOf<T>(outcome: Outcome<T>): T[] {
      expect(outcome.ok, outcome.ok ? "" : outcome.message).toBe(true);

      return outcome.ok ? outcome.rows : [];
    }

    async function tasks() {
      const rows = rowsOf(
        await asCaller<Row>(
          ctxA,
          "SELECT * FROM public.missionary_own_tasks()",
        ),
      );

      return new Map(rows.map((row) => [readRowId(row), row]));
    }

    async function requests() {
      const rows = rowsOf(
        await asCaller<Row>(
          ctxA,
          "SELECT * FROM public.missionary_own_follower_requests()",
        ),
      );

      return new Map(rows.map((row) => [readRowId(row), row]));
    }

    async function decided(requestId: string) {
      const rows = rowsOf(
        await asCaller<Row>(
          ctxA,
          "SELECT * FROM public.decide_follower_request($1, 'update', $2, 'approved', 'view')",
          [id.tenant, requestId],
          false,
        ),
      );

      expect(rows, `decide_follower_request(${requestId})`).toHaveLength(1);

      return readRequiredRow(rows[0]);
    }

    async function partners(donorIds: string[] | null) {
      const rows = rowsOf(
        await asCaller<Row>(
          ctxA,
          donorIds === null
            ? "SELECT * FROM public.missionary_own_partners()"
            : "SELECT * FROM public.missionary_own_partners($1::uuid[])",
          donorIds === null ? [] : [donorIds],
        ),
      );

      return new Map(rows.map((row) => [readRowId(row), row]));
    }

    function updatePartner(patch: unknown, keep = false) {
      return asCaller<{ id: string | null }>(
        ctxA,
        "SELECT public.update_missionary_partner($1, $2, $3::jsonb) AS id",
        [id.tenant, id.donorNamed, JSON.stringify(patch)],
        keep,
      );
    }

    async function updateThenRead(patches: unknown[]) {
      await db.query("SAVEPOINT sp_a4b_partner_write");

      try {
        const outcomes = [];

        for (const patch of patches) {
          outcomes.push(await updatePartner(patch, true));
        }

        const read = await db.query<{
          name: string | null;
          phone: string | null;
        }>("SELECT name, phone FROM public.donors WHERE id = $1", [
          id.donorNamed,
        ]);

        return { outcomes, donor: read.rows[0] };
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_a4b_partner_write");
        await db.query("RELEASE SAVEPOINT sp_a4b_partner_write");
      }
    }

    type Stored = { name: string | null; phone: string | null };

    type Entry = {
      label: string;
      body: { name?: unknown; phone?: string };
      patch: unknown;
    };

    async function storedPartner(): Promise<Stored | undefined> {
      const read = await db.query<Stored>(
        "SELECT name, phone FROM public.donors WHERE id = $1",
        [id.donorNamed],
      );

      return read.rows[0];
    }

    async function rolledBack<T>(work: () => Promise<T>): Promise<T> {
      await db.query("SAVEPOINT sp_a4b_name_parity");

      try {
        return await work();
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_a4b_name_parity");
        await db.query("RELEASE SAVEPOINT sp_a4b_name_parity");
      }
    }

    function directEdit(patch: unknown) {
      return rolledBack(async () => ({
        outcome: await updatePartner(patch, true),
        stored: await storedPartner(),
      }));
    }

    function connectRoute() {
      callerTransport(
        ctxA,
        "missionary",
        async (address, request) => {
          if (!routeRpc) {
            throw new Error("Missing route RPC");
          }

          expect(request.method).toBe("POST");

          const args = z
            .record(z.string(), z.json())
            .parse(await request.json());

          return postgrestResult(
            await routeRpc(
              address.pathname.replace("/rest/v1/rpc/", ""),
              args,
              address.searchParams,
            ),
          );
        },
        "caller-token",
      );
    }

    function routeEdit(body: unknown) {
      connectRoute();

      return rolledBack(async () => {
        const sent: unknown[] = [];
        routeRpc = async (fn, args) => {
          if (fn !== "update_missionary_partner") {
            throw new Error(`unexpected RPC ${fn}`);
          }

          sent.push(args.p_patch);

          const outcome = await asCaller<{ id: string | null }>(
            ctxA,
            "SELECT public.update_missionary_partner($1, $2, $3::jsonb) AS id",
            [args.p_tenant_id, args.p_donor_id, JSON.stringify(args.p_patch)],
          );

          return outcome.ok
            ? { data: outcome.rows[0]?.id ?? null, error: null }
            : {
                data: null,
                error: {
                  code: outcome.code,
                  message: outcome.message,
                  details: null,
                  hint: null,
                },
              };
        };

        try {
          const response = await patchPartner(
            new NextRequest(
              `https://app.test/api/missionary/donors/${id.donorNamed}`,
              {
                method: "PATCH",
                headers: {
                  authorization: "Bearer caller-token",
                  "x-asym-role-class": "missionary",
                  "sec-fetch-site": "same-origin",
                  "content-type": "application/json",
                },
                body: JSON.stringify(body),
              },
            ),
            { params: Promise.resolve({ donorId: id.donorNamed }) },
          );

          return {
            status: response.status,
            sent,
            stored: await storedPartner(),
          };
        } finally {
          routeRpc = null;
        }
      });
    }

    function nameEntries(): Entry[] {
      const names = generatedNames(codePointsJavaScriptTrims());

      const entries: Entry[] = names.map((name) => ({
        label: JSON.stringify(name),
        body: { name },
        patch: { name },
      }));

      for (const [label, name] of [
        ["JSON null", null],
        ["a number", 42],
        ["a boolean", true],
        ["an object", { first: "Ann" }],
        ["an array", ["Ann"]],
      ] as const) {
        entries.push({ label, body: { name }, patch: { name } });
      }

      entries.push(
        {
          label: "a patch without the name key",
          body: { phone: "555-0100" },
          patch: { phone: "555-0100" },
        },
        {
          label: "a patch that clears another field",
          body: { phone: "" },
          patch: { phone: null },
        },
      );

      return entries;
    }

    function isText(value: unknown): value is string {
      return typeof value === "string";
    }

    function expectedName(entry: Entry): string | null {
      const body = entry.body;

      if (!("name" in body)) {
        return identity.named.name;
      }

      return isText(body.name) ? body.name.trim() : null;
    }

    const READER_SQL = {
      missionary_own_tasks: () => [
        "SELECT * FROM public.missionary_own_tasks()",
        [],
        true,
      ],
      missionary_own_follower_requests: () => [
        "SELECT * FROM public.missionary_own_follower_requests()",
        [],
        true,
      ],
      decide_follower_request: (args) => [
        "SELECT * FROM public.decide_follower_request($1, $2, $3, $4, $5)",
        [
          args.p_tenant_id,
          args.p_operation,
          args.p_request_id,
          args.p_status,
          args.p_access_level,
        ],
        false,
      ],
    } satisfies Record<
      string,
      (args: JsonObject) => [string, unknown[], boolean]
    >;

    function isReader(fn: string): fn is keyof typeof READER_SQL {
      return Object.hasOwn(READER_SQL, fn);
    }

    function readerRpc(
      fn: string,
      args: JsonObject,
      paramsIn: URLSearchParams,
    ) {
      if (!isReader(fn)) {
        throw new Error(`unexpected RPC ${fn}`);
      }

      const reader = READER_SQL[fn];

      const [sql, params, keep] = reader(args);
      const columns: string[] = [];
      const filters: [string, unknown][] = [];
      const after: [string, string][] = [];
      let limit = Number.POSITIVE_INFINITY;

      for (const [column, value] of paramsIn) {
        if (column === "select") {
          columns.push(...value.split(",").map((item) => item.trim()));
        } else if (column === "limit") {
          limit = Number(value);
        } else if (value.startsWith("eq.")) {
          filters.push([column, value.slice(3)]);
        } else if (value.startsWith("gt.")) {
          after.push([column, value.slice(3)]);
        } else if (column !== "order") {
          throw new Error(`Unexpected reader filter ${column}`);
        }
      }

      const byId = paramsIn.get("order") === "id.asc";

      return Promise.resolve().then(async (): Promise<ReaderResult> => {
        const outcome = await asCaller<Row>(ctxA, sql, params, keep);

        if (!outcome.ok) {
          return {
            data: null,
            error: {
              code: outcome.code,
              message: outcome.message,
              details: null,
              hint: null,
            },
          };
        }

        const rows = outcome.rows
          .filter(
            (row) =>
              filters.every(([column, value]) => row[column] === value) &&
              after.every(([column, value]) => String(row[column]) > value),
          )
          .toSorted((left, right) =>
            byId ? String(left.id).localeCompare(String(right.id)) : 0,
          )
          .slice(0, limit)
          .map((row) =>
            columns.length === 0
              ? row
              : Object.fromEntries(
                  columns.map((column) => [column, row[column]]),
                ),
          );

        return { data: rows, error: null };
      });
    }

    async function throughRoutes<T>(work: () => Promise<T>): Promise<T> {
      connectRoute();
      routeRpc = readerRpc;

      try {
        return await work();
      } finally {
        routeRpc = null;
      }
    }

    const routeHeaders = {
      authorization: "Bearer caller-token",
      "x-asym-role-class": "missionary",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    };

    let parity:
      | Promise<
          {
            entry: Entry;
            route: Awaited<ReturnType<typeof routeEdit>>;
            direct: Awaited<ReturnType<typeof directEdit>>;
          }[]
        >
      | undefined;

    function parityResults() {
      parity ??= (async () => {
        const results = [];

        for (const entry of nameEntries()) {
          results.push({
            entry,
            route: await routeEdit(entry.body),
            direct: await directEdit(entry.patch),
          });
        }

        return results;
      })();

      return parity;
    }

    const withoutIds = (row: Row | undefined) => {
      expect(row).toBeDefined();
      const { id: _id, donor_id: _donorId, ...rest } = readRequiredRow(row);

      return rest;
    };

    const withoutId = (row: Row | undefined) => {
      expect(row).toBeDefined();
      const { id: _id, ...rest } = readRequiredRow(row);

      return rest;
    };

    const naming = (row: Row | undefined) => ({
      donor_named_to_worker: row?.donor_named_to_worker,
      donor_giving_preferences: row?.donor_giving_preferences,
      donor_is_restricted_party: row?.donor_is_restricted_party,
    });

    const named = {
      donor_named_to_worker: true,
      donor_giving_preferences: null,
      donor_is_restricted_party: null,
    };

    const withheld = {
      donor_named_to_worker: false,
      donor_giving_preferences: null,
      donor_is_restricted_party: null,
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      await db.query(
        `INSERT INTO public.tenants (id, name, slug, status)
         VALUES ($1::uuid, 'A4b Naming', 'a4b-naming-' || $1::text, 'active')`,
        [id.tenant],
      );
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $2, 'LE A4b', 'US', 'usd', 'LE A4b')`,
        [id.entity, id.tenant],
      );
      const users = [id.userA, id.userB];
      await db.query(
        "INSERT INTO auth.users (id, email) SELECT u, u::text || '@a4b.test' FROM unnest($1::uuid[]) AS u",
        [users],
      );
      await db.query(
        `INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, display_name)
         SELECT u, u, u::text || '@a4b.test', 'A4b', 'Worker', 'A4b Worker', 'A4b Worker'
           FROM unnest($1::uuid[]) AS u
         ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id`,
        [users],
      );
      await db.query(
        `INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active)
         VALUES ($1, $3, $5, 'missionary', true),
                ($2, $4, $5, 'missionary', true)`,
        [id.memA, id.memB, id.userA, id.userB, id.tenant],
      );
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name, security_level, public_alias)
         VALUES ($1, $7, 'Worker A', 'standard', NULL),
                ($2, $7, 'Worker B', 'standard', NULL),
                ($3, $7, 'Named Partner', 'standard', NULL),
                ($4, $7, 'Anonymous Partner', 'standard', NULL),
                ($5, $7, 'Restricted Partner', 'restricted', 'Restricted Alias'),
                ($6, $7, 'Other Worker Partner', 'standard', NULL)`,
        [
          id.partyA,
          id.partyB,
          id.partyNamed,
          id.partyAnon,
          id.partyRestricted,
          id.partyOther,
          id.tenant,
        ],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $4, 'profile_backfill'),
                ($1, $3, $5, 'profile_backfill')`,
        [id.tenant, id.userA, id.userB, id.partyA, id.partyB],
      );
      await db.query(
        `INSERT INTO public.missionaries (id, tenant_id, profile_id, party_id, legal_entity_id, bio, location, health_status)
         VALUES ($1, $3, $4, $6, $8, 'Bio A', 'Lima', 'healthy'),
                ($2, $3, $5, $7, $8, 'Bio B', 'Quito', 'healthy')`,
        [
          id.workerA,
          id.workerB,
          id.tenant,
          id.userA,
          id.userB,
          id.partyA,
          id.partyB,
          id.entity,
        ],
      );
      await db.query(
        `INSERT INTO public.donors (id, tenant_id, party_id, ministry_assignment_id, name, email, avatar_url, giving_preferences)
         VALUES ($1, $5, $6, $10, $12, $13, $14, '{"defaultAnonymousToRecipient": false}'::jsonb),
                ($2, $5, $7, $10, 'Anonymous Partner Name', 'anon@a4b.test', 'https://cdn.example/anon.png', '{"defaultAnonymousToRecipient": true}'::jsonb),
                ($3, $5, $8, $10, 'Restricted Partner Name', 'restricted@a4b.test', 'https://cdn.example/restricted.png', '{"defaultAnonymousToRecipient": false}'::jsonb),
                ($4, $5, $9, $11, $15, $16, $17, '{"defaultAnonymousToRecipient": false}'::jsonb)`,
        [
          id.donorNamed,
          id.donorAnon,
          id.donorRestricted,
          id.donorOther,
          id.tenant,
          id.partyNamed,
          id.partyAnon,
          id.partyRestricted,
          id.partyOther,
          id.workerA,
          id.workerB,
          identity.named.name,
          identity.named.email,
          identity.named.avatar,
          identity.other.name,
          identity.other.email,
          identity.other.avatar,
        ],
      );
      await db.query(
        `INSERT INTO public.missionary_tasks (id, tenant_id, ministry_assignment_id, donor_id, title, description, task_type, status, priority, sort_key, due_date, created_at, updated_at)
         SELECT t.id, $1, $2, t.donor_id, 'Follow up', 'Same task', 'call', 'pending', 'medium', 1,
                '2026-12-20T00:00:00Z', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z'
           FROM unnest($3::uuid[], $4::uuid[]) AS t(id, donor_id)`,
        [
          id.tenant,
          id.workerA,
          [
            id.taskNamed,
            id.taskAnon,
            id.taskRestricted,
            id.taskOther,
            id.taskNone,
          ],
          [
            id.donorNamed,
            id.donorAnon,
            id.donorRestricted,
            id.donorOther,
            null,
          ],
        ],
      );
      await db.query(
        `INSERT INTO public.follower_requests (id, tenant_id, donor_id, ministry_assignment_id, status, access_level, created_at, updated_at)
         SELECT r.id, $1, r.donor_id, $2, 'pending', 'view', '2026-12-03T00:00:00Z', '2026-12-04T00:00:00Z'
           FROM unnest($3::uuid[], $4::uuid[]) AS r(id, donor_id)`,
        [
          id.tenant,
          id.workerA,
          [
            id.requestNamed,
            id.requestAnon,
            id.requestRestricted,
            id.requestOther,
          ],
          [id.donorNamed, id.donorAnon, id.donorRestricted, id.donorOther],
        ],
      );
      await db.query(
        `INSERT INTO public.donor_pledges (id, tenant_id, donor_id, missionary_id, amount, frequency, status, currency)
         VALUES ($1, $2, $3, $4, 2500, 'monthly', 'cancelled', 'usd')`,
        [id.pledgeOther, id.tenant, id.donorOther, id.workerA],
      );
    });

    afterAll(async () => {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    });

    it("the task reader names the same donors as before: its own named donor only, with the donor id of every own donor kept", async () => {
      const rows = await tasks();

      const identityOf = (taskId: string) => {
        const row = rows.get(taskId);
        expect(row, `task ${taskId}`).toBeDefined();

        return {
          donor_id: row?.donor_id,
          donor_name: row?.donor_name,
          donor_email: row?.donor_email,
          donor_avatar_url: row?.donor_avatar_url,
        };
      };

      expect(identityOf(id.taskNamed), "(a) own donor, named").toEqual({
        donor_id: id.donorNamed,
        donor_name: identity.named.name,
        donor_email: identity.named.email,
        donor_avatar_url: identity.named.avatar,
      });
      expect(identityOf(id.taskAnon), "(b) own donor, anonymous").toEqual({
        donor_id: id.donorAnon,
        donor_name: null,
        donor_email: null,
        donor_avatar_url: null,
      });
      expect(
        identityOf(id.taskRestricted),
        "(c) own donor, restricted",
      ).toEqual({
        donor_id: id.donorRestricted,
        donor_name: null,
        donor_email: null,
        donor_avatar_url: null,
      });
      expect(
        identityOf(id.taskOther),
        "(d) a donor who belongs to another worker",
      ).toEqual({
        donor_id: null,
        donor_name: null,
        donor_email: null,
        donor_avatar_url: null,
      });
      expect(identityOf(id.taskNone), "a task with no donor").toEqual({
        donor_id: null,
        donor_name: null,
        donor_email: null,
        donor_avatar_url: null,
      });
    });

    it("the task reader returns donor_named_to_worker true exactly where it names the donor, and both old columns null in every row", async () => {
      const rows = await tasks();
      expect(naming(rows.get(id.taskNamed)), "(a)").toEqual(named);
      expect(naming(rows.get(id.taskAnon)), "(b)").toEqual(withheld);
      expect(naming(rows.get(id.taskRestricted)), "(c)").toEqual(withheld);
      expect(naming(rows.get(id.taskOther)), "(d)").toEqual(withheld);
      expect(naming(rows.get(id.taskNone)), "no donor").toEqual(withheld);

      for (const row of rows.values()) {
        for (const column of OLD_COLUMNS) {
          expect(row[column], `${readRowId(row)}.${column}`).toBeNull();
        }

        expect(row.donor_named_to_worker === true).toBe(
          row.donor_name !== null,
        );
      }
    });

    it("the task reader's rows for an anonymous and a restricted own donor are equal in every column but the ids", async () => {
      const rows = await tasks();
      expect(withoutIds(rows.get(id.taskRestricted))).toEqual(
        withoutIds(rows.get(id.taskAnon)),
      );
    });

    it("the follower-request reader names the same donors as before: any named donor, the worker's own or not, and no id for a withheld one", async () => {
      const rows = await requests();

      const identityOf = (requestId: string) => {
        const row = rows.get(requestId);
        expect(row, `request ${requestId}`).toBeDefined();

        return {
          donor_id: row?.donor_id,
          donor_name: row?.donor_name,
          donor_avatar_url: row?.donor_avatar_url,
          donor_total_given: row?.donor_total_given,
        };
      };

      expect(identityOf(id.requestNamed), "(e) named").toEqual({
        donor_id: id.donorNamed,
        donor_name: identity.named.name,
        donor_avatar_url: identity.named.avatar,
        donor_total_given: "0",
      });
      expect(
        identityOf(id.requestOther),
        "(e) named, another worker's donor: no own-donor condition",
      ).toEqual({
        donor_id: id.donorOther,
        donor_name: identity.other.name,
        donor_avatar_url: identity.other.avatar,
        donor_total_given: "0",
      });

      for (const requestId of [id.requestAnon, id.requestRestricted]) {
        expect(identityOf(requestId), "(e) withheld").toEqual({
          donor_id: null,
          donor_name: null,
          donor_avatar_url: null,
          donor_total_given: "0",
        });
      }
    });

    it("the follower-request reader returns donor_named_to_worker true exactly where it names the donor, and both old columns null in every row", async () => {
      const rows = await requests();
      expect(naming(rows.get(id.requestNamed))).toEqual(named);
      expect(naming(rows.get(id.requestOther))).toEqual(named);
      expect(naming(rows.get(id.requestAnon))).toEqual(withheld);
      expect(naming(rows.get(id.requestRestricted))).toEqual(withheld);

      for (const row of rows.values()) {
        for (const column of OLD_COLUMNS) {
          expect(row[column], `${readRowId(row)}.${column}`).toBeNull();
        }

        expect(row.donor_named_to_worker === true).toBe(
          row.donor_name !== null,
        );
      }
    });

    it("the follower-request reader's rows for an anonymous and a restricted donor are equal in every column but the ids", async () => {
      const rows = await requests();
      expect(withoutIds(rows.get(id.requestRestricted))).toEqual(
        withoutIds(rows.get(id.requestAnon)),
      );
    });

    it("deciding a follower request names the same donors as before and returns only the flag: true exactly where it names, both old columns null", async () => {
      const byRequest = new Map<string, Row>();

      for (const requestId of [
        id.requestNamed,
        id.requestOther,
        id.requestAnon,
        id.requestRestricted,
      ]) {
        byRequest.set(requestId, await decided(requestId));
      }

      expect(byRequest.get(id.requestNamed)).toMatchObject({
        donor_id: id.donorNamed,
        donor_name: identity.named.name,
        donor_avatar_url: identity.named.avatar,
        status: "approved",
        ...named,
      });
      expect(byRequest.get(id.requestOther)).toMatchObject({
        donor_id: id.donorOther,
        donor_name: identity.other.name,
        donor_avatar_url: identity.other.avatar,
        ...named,
      });

      for (const requestId of [id.requestAnon, id.requestRestricted]) {
        expect(byRequest.get(requestId)).toMatchObject({
          donor_id: null,
          donor_name: null,
          donor_avatar_url: null,
          status: "approved",
          ...withheld,
        });
      }

      expect(withoutIds(byRequest.get(id.requestRestricted))).toEqual(
        withoutIds(byRequest.get(id.requestAnon)),
      );
    });

    it("AL-3339 ISM-11: a follower request is decided once: a later decision returns no row and leaves its status, access level and resolution time alone", async () => {
      const stored = async () => {
        const read = await db.query<Row>(
          "SELECT status, access_level, resolved_at FROM public.follower_requests WHERE id = $1",
          [id.requestNamed],
        );

        return readRequiredRow(read.rows[0]);
      };

      const decide = (status: string, level: string) =>
        asCaller<Row>(
          ctxA,
          "SELECT * FROM public.decide_follower_request($1, 'update', $2, $3, $4)",
          [id.tenant, id.requestNamed, status, level],
        );

      await db.query("SAVEPOINT sp_a4b_decided_once");

      try {
        expect(rowsOf(await decide("approved", "view"))).toHaveLength(1);
        await db.query(
          "UPDATE public.follower_requests SET resolved_at = '2026-12-05T00:00:00Z' WHERE id = $1",
          [id.requestNamed],
        );
        const settled = await stored();
        expect(settled).toEqual({
          status: "approved",
          access_level: "view",
          resolved_at: new Date("2026-12-05T00:00:00Z"),
        });

        for (const { status, level } of [
          { status: "rejected", level: "view" },
          { status: "approved", level: "comment" },
        ]) {
          const later = await decide(status, level);
          await expect(stored(), `${status}/${level}`).resolves.toEqual(
            settled,
          );
          expect(rowsOf(later), `${status}/${level}`).toHaveLength(0);
        }
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_a4b_decided_once");
        await db.query("RELEASE SAVEPOINT sp_a4b_decided_once");
      }
    });

    it("keeps each function's signature, owner, grants, security, volatility, parallel mark and search path, with the flag added after the two old columns", async () => {
      const attrs = await db.query<{
        fn: string;
        owner: string;
        definer: boolean;
        volatility: string;
        parallel: string;
        config: string[] | null;
        acl: string;
        result: string;
      }>(
        `SELECT p.oid::regprocedure::text AS fn,
                pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                p.prosecdef AS definer,
                p.provolatile::text AS volatility,
                p.proparallel::text AS parallel,
                p.proconfig AS config,
                p.proacl::text AS acl,
                pg_catalog.pg_get_function_result(p.oid) AS result
           FROM pg_catalog.pg_proc AS p
          WHERE p.oid = ANY ($1::regprocedure[])`,
        [READERS.map((reader) => reader.fn)],
      );

      expect(attrs.rows).toHaveLength(READERS.length);

      for (const reader of READERS) {
        const row = attrs.rows.find(
          (candidate) =>
            candidate.fn.replace(/^public\./, "") ===
            reader.fn.replace(/^public\./, ""),
        );

        expect(row, reader.fn).toBeDefined();
        expect(row).toMatchObject({
          owner: reader.owner,
          definer: reader.definer,
          volatility: reader.volatility,
          parallel: "u",
          config: ['search_path=""'],
          acl: `{${reader.owner}=X/${reader.owner},authenticated=X/${reader.owner}}`,
        });
        expect(readRequiredRow(row).result).toMatch(
          /donor_giving_preferences jsonb, donor_is_restricted_party boolean, donor_named_to_worker boolean\)$/,
        );
      }
    });

    it("the partner reader's list gives no restricted-party mark for a withheld own donor: the anonymous and the restricted donor's rows are equal in every column but the id, and the named donor's mark is false", async () => {
      const rows = await partners(null);
      expect([...rows.keys()].sort()).toEqual(
        [id.donorNamed, id.donorAnon, id.donorRestricted].sort(),
      );
      expect(rows.get(id.donorRestricted)).toMatchObject({
        name: null,
        named_to_worker: false,
        donor_is_restricted_party: null,
      });
      expect(withoutId(rows.get(id.donorRestricted))).toEqual(
        withoutId(rows.get(id.donorAnon)),
      );
      expect(rows.get(id.donorNamed)).toMatchObject({
        name: identity.named.name,
        named_to_worker: true,
        donor_is_restricted_party: false,
      });
    });

    it("the partner reader by ID gives no restricted-party mark for a withheld donor, own or another worker's, and false for the named donor", async () => {
      const rows = await partners([
        id.donorNamed,
        id.donorAnon,
        id.donorRestricted,
        id.donorOther,
      ]);

      expect([...rows.keys()].sort()).toEqual(
        [id.donorNamed, id.donorAnon, id.donorRestricted, id.donorOther].sort(),
      );
      expect(rows.get(id.donorRestricted)).toMatchObject({
        name: null,
        named_to_worker: false,
        donor_is_restricted_party: null,
      });
      expect(withoutId(rows.get(id.donorRestricted))).toEqual(
        withoutId(rows.get(id.donorAnon)),
      );
      expect(rows.get(id.donorNamed)).toMatchObject({
        name: identity.named.name,
        named_to_worker: true,
        donor_is_restricted_party: false,
      });
      expect(
        rows.get(id.donorOther),
        "a donor outside this worker's ministry",
      ).toMatchObject({
        name: null,
        named_to_worker: false,
        donor_is_restricted_party: null,
      });
    });

    it.each([
      ["list", null],
      ["by ID", "all"],
    ] as const)(
      "the product's partner rule names only the named donor over the partner reader's rows (%s), as it does on develop's database",
      async (_mode, which) => {
        const rows = await partners(
          which === null
            ? null
            : [id.donorNamed, id.donorAnon, id.donorRestricted, id.donorOther],
        );

        const namedIds = [...rows.values()].flatMap((row) =>
          isAnonymousToRecipient({
            namedToWorker: row.named_to_worker,
            restrictedParty: row.donor_is_restricted_party,
          })
            ? []
            : [row.id],
        );

        expect(namedIds).toEqual([id.donorNamed]);
      },
    );

    it("a donor named to the worker with no name on file stays named: every reader gives the flag true, the donor id and every other identifying column, and no name, and the product shows a named partner with its fallback label, never the anonymous label", async () => {
      await db.query("SAVEPOINT sp_a4b_nameless");

      try {
        await db.query("UPDATE public.donors SET name = NULL WHERE id = $1", [
          id.donorNamed,
        ]);
        expect((await tasks()).get(id.taskNamed), "task reader").toMatchObject({
          donor_id: id.donorNamed,
          donor_name: null,
          donor_email: identity.named.email,
          donor_avatar_url: identity.named.avatar,
          ...named,
        });

        const nameless = {
          donor_id: id.donorNamed,
          donor_name: null,
          donor_avatar_url: identity.named.avatar,
          ...named,
        };

        expect(
          (await requests()).get(id.requestNamed),
          "follower-request reader",
        ).toMatchObject(nameless);
        await expect(
          decided(id.requestNamed),
          "decision",
        ).resolves.toMatchObject({
          ...nameless,
          status: "approved",
        });

        const partnerRow = {
          name: null,
          email: identity.named.email,
          avatar_url: identity.named.avatar,
          named_to_worker: true,
          donor_is_restricted_party: false,
        };

        const listed = (await partners(null)).get(id.donorNamed);
        const byId = (await partners([id.donorNamed])).get(id.donorNamed);
        expect(listed, "partner reader, list").toMatchObject(partnerRow);
        expect(byId, "partner reader, by ID").toMatchObject(partnerRow);

        const shownTasks = await throughRoutes(
          async () =>
            await listMissionaryTasks({
              sessionClient: await createRequestSessionClient(
                new NextRequest("https://app.test/api/missionary/tasks", {
                  headers: routeHeaders,
                }),
                ctxA,
              ),
              profileId: id.userA,
              tenantId: id.tenant,
              assignmentId: id.memA,
            }),
        );

        const shownTask = (taskId: string) =>
          shownTasks.find((task) => task.id === taskId)?.donor;

        expect(shownTask(id.taskNamed), "task view").toEqual({
          id: id.donorNamed,
          name: "Donor",
          email: identity.named.email,
          avatar_url: identity.named.avatar,
        });
        expect(shownTask(id.taskAnon)).toMatchObject({
          name: ANONYMOUS_DONOR_LABEL,
          email: null,
        });

        const listedRequests = await throughRoutes(async () => {
          const response = await listFollowerRequests(
            new NextRequest("https://app.test/api/follower-requests", {
              headers: routeHeaders,
            }),
          );

          expect(response.status).toBe(200);

          return z
            .object({ requests: z.array(z.looseObject({ id: z.string() })) })
            .parse(await response.json()).requests;
        });

        const shownRequest = (requestId: string) =>
          listedRequests.find((request) => request.id === requestId);

        expect(shownRequest(id.requestNamed), "follower list").toMatchObject({
          donor_id: id.donorNamed,
          name: "Unknown Donor",
          avatar_url: identity.named.avatar,
          initials: "UD",
        });
        expect(shownRequest(id.requestAnon)).toMatchObject({
          donor_id: null,
          name: ANONYMOUS_DONOR_LABEL,
        });

        const decidedRequest = await throughRoutes(async () => {
          const response = await decideFollowerRequest(
            new NextRequest(
              `https://app.test/api/follower-requests/${id.requestNamed}`,
              {
                method: "PATCH",
                headers: routeHeaders,
                body: JSON.stringify({
                  status: "approved",
                  access_level: "view",
                }),
              },
            ),
            { params: Promise.resolve({ requestId: id.requestNamed }) },
          );

          expect(response.status).toBe(200);

          return z
            .object({ request: z.looseObject({}) })
            .parse(await response.json()).request;
        });

        expect(decidedRequest, "follower decision").toMatchObject({
          donor_id: id.donorNamed,
          donor: {
            id: id.donorNamed,
            name: null,
            avatar_url: identity.named.avatar,
          },
          name: "Unknown Donor",
          initials: "UD",
        });

        for (const row of [listed, byId]) {
          expect(
            isAnonymousToRecipient({
              namedToWorker: row?.named_to_worker,
              restrictedParty: row?.donor_is_restricted_party,
            }),
          ).toBe(false);
        }

        expect(
          buildMissionaryDonorRows({
            workerId: id.workerA,
            monthlyDonorIds: [],
            donors: [
              {
                ...z
                  .looseObject({
                    id: z.string(),
                    name: z.string().nullable(),
                    email: z.string().nullable(),
                    avatar_url: z.string().nullable(),
                    named_to_worker: z.boolean(),
                    donor_is_restricted_party: z.boolean(),
                  })
                  .parse(listed),
                ministry_assignment_id: id.workerA,
              },
            ],
            activities: [],
            pledges: [],
          }),
          "partner list and detail",
        ).toMatchObject([
          {
            id: id.donorNamed,
            name: identity.named.email,
            initials: "N",
            email: identity.named.email,
            avatar_url: identity.named.avatar,
            is_anonymous: false,
          },
        ]);
        expect(
          redactAnonymousGiftDonors(
            [{ id: "gift", donor_id: id.donorNamed }],
            [{ ...byId, id: readRowId(byId) }],
          ),
          "metrics",
        ).toEqual([{ id: "gift", donor_id: id.donorNamed }]);
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_a4b_nameless");
        await db.query("RELEASE SAVEPOINT sp_a4b_nameless");
      }
    });

    const unchanged = { name: identity.named.name, phone: null };

    const described = (entry: Entry) => {
      const name = entry.body.name;

      if (!isText(name)) {
        return entry.label;
      }

      const cps = Array.from(name, (c) => {
        const point = c.codePointAt(0);

        if (point === undefined) {
          throw new TypeError("Expected a code point");
        }

        return point.toString(16);
      });

      return `${cps.length} code points, ${name.length} UTF-16 units, first U+${cps[0] ?? "-"}, last U+${cps.at(-1) ?? "-"}`;
    };

    it("the partner update refuses exactly the names the HTTP edit route refuses, with an argument code, and stores what the route stores (generated set)", async () => {
      const results = await parityResults();
      let bothAccept = 0;
      let bothRefuse = 0;
      let decisionsDiffer = 0;
      let storedDiffers = 0;
      const disagreements: string[] = [];

      for (const { entry, route: viaRoute, direct } of results) {
        const routeAccepts = viaRoute.status !== 400;

        const directId = direct.outcome.ok
          ? direct.outcome.rows[0]?.id
          : undefined;

        const agreed =
          routeAccepts === direct.outcome.ok &&
          (routeAccepts
            ? viaRoute.status === 200 &&
              viaRoute.sent.length === 1 &&
              directId === id.donorNamed
            : viaRoute.sent.length === 0 &&
              !direct.outcome.ok &&
              direct.outcome.code === "22023" &&
              isDeepStrictEqual(direct.stored, unchanged));

        const storedAlike =
          !routeAccepts ||
          (viaRoute.stored?.name === expectedName(entry) &&
            isDeepStrictEqual(viaRoute.stored, direct.stored));

        if (agreed && storedAlike) {
          if (routeAccepts) {
            bothAccept += 1;
          } else {
            bothRefuse += 1;
          }

          continue;
        }

        if (agreed) {
          storedDiffers += 1;
        } else {
          decisionsDiffer += 1;
        }

        disagreements.push(
          `${described(entry)}: route ${viaRoute.status}, partner update ${
            direct.outcome.ok
              ? `stored ${direct.stored?.name === expectedName(entry) ? "the trimmed name" : "another value"}`
              : direct.outcome.code
          }`,
        );
      }

      expect({
        generated: results.length,
        bothAccept,
        bothRefuse,
        decisionsDiffer,
        storedDiffers,
        firstDisagreements: disagreements.slice(0, 6),
      }).toEqual({
        generated: 1012,
        bothAccept: 597,
        bothRefuse: 415,
        decisionsDiffer: 0,
        storedDiffers: 0,
        firstDisagreements: [],
      });
    }, 600_000);

    it("every name the HTTP edit route accepts reaches the partner update and is stored exactly as the route sends it, trimmed, as on develop's database", async () => {
      const results = await parityResults();
      const accepted = results.filter(({ route: r }) => r.status !== 400);
      expect(accepted).toHaveLength(597);

      const differing = accepted
        .filter(({ entry, route: r }) => {
          const body = entry.body;
          const sent = r.sent[0] === undefined ? undefined : readRow(r.sent[0]);

          return !(
            r.status === 200 &&
            r.sent.length === 1 &&
            r.stored?.name === expectedName(entry) &&
            (!("name" in body) || sent?.name === expectedName(entry))
          );
        })
        .map(({ entry, route: r }) => `${described(entry)}: ${r.status}`);

      expect(differing.slice(0, 6)).toEqual([]);
    }, 600_000);

    it.each([
      [
        "239 BMP letters then U+20000 (240 code points, 241 UTF-16 units), which the route accepts",
        BMP.repeat(239) + SUPPLEMENTARY,
        200,
      ],
      [
        "U+20000 alone (1 code point, 2 UTF-16 units), which the route refuses",
        SUPPLEMENTARY,
        400,
      ],
      ["one letter between spaces, which the route refuses", "  A  ", 400],
    ] as const)(
      "the partner update agrees with the HTTP edit route on %s",
      async (_label, name, status) => {
        const viaRoute = await routeEdit({ name });
        const direct = await directEdit({ name });
        expect(viaRoute.status).toBe(status);

        const accepted = status === 200;
        expect(
          direct.outcome.ok,
          direct.outcome.ok ? "" : direct.outcome.message,
        ).toBe(accepted);

        const result = direct.outcome.ok
          ? { rows: direct.outcome.rows, stored: viaRoute.stored }
          : { code: direct.outcome.code };

        expect(result).toEqual(
          accepted
            ? { rows: [{ id: id.donorNamed }], stored: direct.stored }
            : { code: "22023" },
        );
        expect(direct.stored).toEqual(
          accepted ? { name: name.trim(), phone: null } : unchanged,
        );
      },
    );

    it("a direct call with surrounding whitespace stores the trimmed name, the name the route stores", async () => {
      const name = "　 Renamed Partner \t﻿";
      const direct = await directEdit({ name });
      const viaRoute = await routeEdit({ name });
      expect(rowsOf(direct.outcome)).toEqual([{ id: id.donorNamed }]);
      expect(direct.stored).toEqual({ name: "Renamed Partner", phone: null });
      expect(viaRoute.status).toBe(200);
      expect(viaRoute.sent).toEqual([{ name: "Renamed Partner" }]);
      expect(viaRoute.stored).toEqual(direct.stored);
    });

    it.each([
      ["JSON null", null],
      ["empty", ""],
      ["U+20000 alone", SUPPLEMENTARY],
    ] as const)(
      "a name the route refuses (%s) writes nothing beside it through the partner update",
      async (_label, name) => {
        const body = { name, phone: "555-0100" };
        expect((await routeEdit(body)).status).toBe(400);
        const direct = await directEdit(body);
        expect(direct.outcome.ok ? "stored" : direct.outcome.code).toBe(
          "22023",
        );
        expect(direct.stored).toEqual(unchanged);
      },
    );

    it("a partner patch without the name key leaves the name alone, and the other fields stay clearable", async () => {
      const { outcomes, donor } = await updateThenRead([
        { phone: "555-0100" },
        { phone: null, location: "Lima" },
      ]);

      for (const outcome of outcomes) {
        expect(rowsOf(outcome)).toEqual([{ id: id.donorNamed }]);
      }

      expect(donor).toEqual({ name: identity.named.name, phone: null });
      const set = await updateThenRead([{ phone: "555-0100" }]);
      expect(set.donor).toEqual({
        name: identity.named.name,
        phone: "555-0100",
      });
    });

    it("keeps the partner reader's and the partner update's signature, owner, grants, security, volatility, parallel mark and search path", async () => {
      const attrs = await db.query<{
        fn: string;
        owner: string;
        definer: boolean;
        volatility: string;
        parallel: string;
        config: string[] | null;
        acl: string;
        args: string;
        result: string;
      }>(
        `SELECT p.oid::regprocedure::text AS fn,
                pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                p.prosecdef AS definer,
                p.provolatile::text AS volatility,
                p.proparallel::text AS parallel,
                p.proconfig AS config,
                p.proacl::text AS acl,
                pg_catalog.pg_get_function_arguments(p.oid) AS args,
                pg_catalog.pg_get_function_result(p.oid) AS result
           FROM pg_catalog.pg_proc AS p
          WHERE p.oid = ANY ($1::regprocedure[])
          ORDER BY 1`,
        [
          [
            "public.missionary_own_partners(uuid[],integer,integer)",
            "tenant_guard.update_missionary_partner(uuid,uuid,jsonb)",
          ],
        ],
      );

      const partnerResult: unknown = expect.stringMatching(
        /, donor_is_restricted_party boolean, named_to_worker boolean\)$/,
      );

      expect(attrs.rows).toEqual([
        {
          fn: "missionary_own_partners(uuid[],integer,integer)",
          owner: "postgres",
          definer: true,
          volatility: "s",
          parallel: "u",
          config: ['search_path=""'],
          acl: "{postgres=X/postgres,authenticated=X/postgres}",
          args: "p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT NULL::integer, p_offset integer DEFAULT 0",
          result: partnerResult,
        },
        {
          fn: "tenant_guard.update_missionary_partner(uuid,uuid,jsonb)",
          owner: "tenant_guard",
          definer: true,
          volatility: "v",
          parallel: "u",
          config: ['search_path=""'],
          acl: "{tenant_guard=X/tenant_guard,authenticated=X/tenant_guard}",
          args: "p_tenant_id uuid, p_donor_id uuid, p_patch jsonb",
          result: "uuid",
        },
      ]);
    });
  },
);
