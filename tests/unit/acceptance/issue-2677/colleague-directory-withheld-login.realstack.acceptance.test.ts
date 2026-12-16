import { readPgFailure } from "../issue-2678/harness";
import { z } from "zod";
import { readRequiredRow } from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import type { QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { GET } from "../../../../packages/api/src/missionaries";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";

import type * as SessionClientModule from "../../../../packages/api/src/shared/request-session-client";
import type * as AuthModule from "../../../../packages/auth/context";

const missionarySession = vi.hoisted(() => ({
  auth: vi.fn(),
  client: vi.fn(),
}));

vi.mock("@asym/auth/context", async (load) => ({
  ...(await load<typeof AuthModule>()),
  getAuthContext: missionarySession.auth,
}));

vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (load) => ({
    ...(await load<typeof SessionClientModule>()),
    createRequestSessionClient: missionarySession.client,
  }),
);

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Ctx = { userId: string; tenantId: string; assignmentId: string };

type Outcome<T> =
  | { ok: true; rows: T[] }
  | { ok: false; code?: string; message: string };

type DirectoryRow = {
  id: string;
  linked_user_id: string | null;
  display_name: string | null;
};

type WorkerSpec = {
  tenant: "A" | "B";
  level: "standard" | "sensitive" | "restricted" | "high_risk";
  doNotPublish: boolean;
  publishable: boolean;
};

const WORKERS = {
  standard: {
    tenant: "A",
    level: "standard",
    doNotPublish: false,
    publishable: true,
  },
  sensitive: {
    tenant: "A",
    level: "sensitive",
    doNotPublish: false,
    publishable: true,
  },
  doNotPublish: {
    tenant: "A",
    level: "standard",
    doNotPublish: true,
    publishable: false,
  },
  restricted: {
    tenant: "A",
    level: "restricted",
    doNotPublish: false,
    publishable: false,
  },
  highRisk: {
    tenant: "A",
    level: "high_risk",
    doNotPublish: false,
    publishable: false,
  },
  tenantB: {
    tenant: "B",
    level: "standard",
    doNotPublish: false,
    publishable: true,
  },
} as const satisfies Record<string, WorkerSpec>;

type WorkerKey = keyof typeof WORKERS;

function isWorkerKey(key: string): key is WorkerKey {
  return Object.hasOwn(WORKERS, key);
}

function workerKey(key: string) {
  if (!isWorkerKey(key)) {
    throw new Error(`Unknown worker ${key}`);
  }

  return key;
}

const WORKER_KEYS = Object.keys(WORKERS).map(workerKey);
const IN_A = WORKER_KEYS.filter((key) => WORKERS[key].tenant === "A");
const WITHHELD = WORKER_KEYS.filter((key) => !WORKERS[key].publishable);
const PUBLISHABLE_A = IN_A.filter((key) => WORKERS[key].publishable);

describe.skipIf(!ADMIN_URL)(
  "AL-2677: the missionary colleague directory carries a withheld colleague (do_not_publish, restricted or high risk) without its login, at the database function and the missionaries route, while a publishable colleague keeps its login (Phase 10 publication firewall; real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const tag = randomUUID().slice(0, 8);
    let savepoint = 0;
    let queue: Promise<unknown> = Promise.resolve();

    const tenant = { A: randomUUID(), B: randomUUID() };
    const entity = { A: randomUUID(), B: randomUUID() };

    function makeWorker(key: WorkerKey) {
      return {
        id: randomUUID(),
        party: randomUUID(),
        login: randomUUID(),
        partyName: `${key} party name ${tag}`,
        alias: `${key} alias ${tag}`,
      };
    }

    const worker = {
      standard: makeWorker("standard"),
      sensitive: makeWorker("sensitive"),
      doNotPublish: makeWorker("doNotPublish"),
      restricted: makeWorker("restricted"),
      highRisk: makeWorker("highRisk"),
      tenantB: makeWorker("tenantB"),
    } satisfies Record<WorkerKey, ReturnType<typeof makeWorker>>;

    const callers = (["standard", "restricted"] as const).map((key) => ({
      key,
      userId: worker[key].login,
      tenantId: tenant.A,
      assignmentId: randomUUID(),
    }));

    function serial<T>(work: () => Promise<T>): Promise<T> {
      const next = queue.then(work);
      queue = next.catch(() => undefined);

      return next;
    }

    function asCaller<T extends QueryResultRow>(
      ctx: Ctx,
      sql: string,
      params: unknown[] = [],
    ): Promise<Outcome<T>> {
      return serial(async () => {
        const sp = `sp_directory_withheld_${++savepoint}`;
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
          await db.query(`RELEASE SAVEPOINT ${sp}`);

          return { ok: true as const, rows: res.rows };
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

          return {
            ok: false as const,
            code: e.code,
            message,
          };
        }
      });
    }

    function sessionClientAs(ctx: Ctx) {
      return {
        rpc(name: string, args: { p_limit: number; p_offset: number }) {
          expect(
            name,
            "the missionaries route reads missionary_tenant_directory",
          ).toBe("missionary_tenant_directory");

          return asCaller<DirectoryRow>(
            ctx,
            "SELECT id::text AS id, linked_user_id::text AS linked_user_id, display_name FROM public.missionary_tenant_directory($1::integer, $2::integer)",
            [args.p_limit, args.p_offset],
          ).then((outcome) =>
            outcome.ok
              ? { data: outcome.rows, error: null }
              : {
                  data: null,
                  error: { code: outcome.code, message: outcome.message },
                },
          );
        },
      };
    }

    const rowFor = <T extends { id: string }>(rows: T[], key: WorkerKey) => {
      const found = rows.find((row) => row.id === worker[key].id);
      expect(found, `${key} is in the directory`).toBeDefined();

      return readRequiredRow(found);
    };

    async function prepareDirectory() {
      await db.connect();
      await db.query("BEGIN");

      await db.query(
        `INSERT INTO public.tenants (id, name, slug, status)
         VALUES ($1::uuid, 'Withheld directory A', 'withheld-directory-a-' || $1::text, 'active'),
                ($2::uuid, 'Withheld directory B', 'withheld-directory-b-' || $2::text, 'active')`,
        [tenant.A, tenant.B],
      );
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $3, 'Entity A', 'US', 'usd', 'Entity A'),
                ($2, $4, 'Entity B', 'US', 'usd', 'Entity B')`,
        [entity.A, entity.B, tenant.A, tenant.B],
      );
      await db.query(
        "INSERT INTO auth.users (id, email) SELECT u, u::text || '@withheld-directory.test' FROM unnest($1::uuid[]) AS u",
        [WORKER_KEYS.map((key) => worker[key].login)],
      );

      for (const key of WORKER_KEYS) {
        const spec: WorkerSpec = WORKERS[key];
        const w = worker[key];
        const t = tenant[spec.tenant];
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name, public_alias) VALUES ($1, $2, $3, $4)",
          [w.party, t, w.partyName, spec.publishable ? null : w.alias],
        );
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [t, w.login, w.party],
        );
        await db.query(
          "INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $3, $4)",
          [w.id, t, w.party, entity[spec.tenant]],
        );

        if (spec.level !== "standard" || spec.doNotPublish) {
          await db.query(
            "UPDATE public.parties SET security_level = $2, do_not_publish = $3 WHERE id = $1",
            [w.party, spec.level, spec.doNotPublish],
          );
        }
      }

      for (const caller of callers) {
        await db.query(
          "INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active) VALUES ($1, $2, $3, 'missionary', true)",
          [caller.assignmentId, caller.userId, caller.tenantId],
        );
      }

      const publishability = await db.query<{
        id: string;
        publishable: boolean;
      }>(
        "SELECT m.id::text AS id, public.worker_is_publishable(m) AS publishable FROM public.missionaries AS m WHERE m.id = ANY($1::uuid[])",
        [WORKER_KEYS.map((key) => worker[key].id)],
      );

      expect(
        Object.fromEntries(
          publishability.rows.map((row) => [row.id, row.publishable]),
        ),
        "the fixture's workers are publishable exactly as the requirement classes them",
      ).toEqual(
        Object.fromEntries(
          WORKER_KEYS.map((key) => [worker[key].id, WORKERS[key].publishable]),
        ),
      );
    }

    beforeAll(prepareDirectory);

    afterAll(async () => {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    });

    it.each(callers)(
      "the function, called by the $key missionary, lists every worker of the organization, carries a withheld colleague with its id and public alias and no login, and keeps a publishable colleague's login",
      async (caller) => {
        const outcome = await asCaller<DirectoryRow>(
          caller,
          "SELECT id::text AS id, linked_user_id::text AS linked_user_id, display_name FROM public.missionary_tenant_directory(200, 0)",
        );

        expect(outcome.ok, outcome.ok ? "" : outcome.message).toBe(true);
        const rows = outcome.ok ? outcome.rows : [];

        expect(rows.map((row) => row.id).sort()).toEqual(
          IN_A.map((key) => worker[key].id).sort(),
        );

        for (const key of WITHHELD) {
          expect(rowFor(rows, key), `${key}: id and public alias only`).toEqual(
            {
              id: worker[key].id,
              linked_user_id: null,
              display_name: worker[key].alias,
            },
          );
        }

        for (const key of PUBLISHABLE_A) {
          expect(
            rowFor(rows, key).linked_user_id,
            `${key}: the colleague's login`,
          ).toBe(worker[key].login);
        }

        const text = JSON.stringify(rows);

        for (const key of WITHHELD) {
          expect(text).not.toContain(worker[key].login);
          expect(text).not.toContain(worker[key].partyName);
        }
      },
    );

    it.each(callers)(
      "for the $key caller, the missionaries route's JSON body carries a withheld colleague with no profile and no string of the body holds its login, while a publishable colleague keeps its login as the profile id",
      async (caller) => {
        missionarySession.client.mockReturnValue(sessionClientAs(caller));
        missionarySession.auth.mockResolvedValue({
          userId: caller.userId,
          email: null,
          tenantId: caller.tenantId,
          role: "missionary",
          memberships: membershipsForRole("missionary", caller.tenantId),
          profileId: caller.userId,
          isAuthenticated: true,
          assignment: {
            assignmentId: caller.assignmentId,
            userId: caller.userId,
            tenantId: caller.tenantId,
            revision: "1",
            membershipRole: "missionary",
            staffRole: null,
            isTenantAdmin: false,
          },
        });

        const response = await GET(
          new NextRequest("http://localhost/api/missionaries?limit=200", {
            headers: {
              authorization: "Bearer fixture",
              "x-asym-tenant": caller.tenantId,
              "x-asym-assignment": caller.assignmentId,
            },
          }),
        );

        const text = await response.text();
        expect(response.status, text).toBe(200);

        const { missionaries } = z
          .object({
            missionaries: z.array(
              z.looseObject({
                id: z.string(),
                profile: z.looseObject({ id: z.string() }).nullable(),
              }),
            ),
          })
          .parse(JSON.parse(text));

        expect(missionaries.map((row) => row.id).sort()).toEqual(
          IN_A.map((key) => worker[key].id).sort(),
        );

        for (const key of WITHHELD) {
          expect(rowFor(missionaries, key), `${key}: no login`).toEqual({
            id: worker[key].id,
            profile: null,
          });
          expect(text).not.toContain(worker[key].login);
        }

        for (const key of PUBLISHABLE_A) {
          expect(rowFor(missionaries, key).profile).toEqual({
            id: worker[key].login,
          });
        }
      },
    );
  },
);
