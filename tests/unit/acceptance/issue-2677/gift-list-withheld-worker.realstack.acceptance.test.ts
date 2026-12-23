import {
  callerTransport,
  postgrestResult,
} from "../issue-2678/worker-record.postgrest-fixture";
import { readPgFailure } from "../issue-2678/harness";
import { z } from "zod";
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import type { QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { GET } from "../../../../packages/api/src/donations";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";

import {
  readColumn,
  readRequiredRow,
  readRow,
} from "../../../fixtures/pg-results";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Ctx = { userId: string; tenantId: string; assignmentId: string };

type Outcome<T> =
  | { ok: true; rows: T[] }
  | { ok: false; code?: string; message: string };

const giftSchema = z.looseObject({ id: z.string() });

type ListedGift = z.infer<typeof giftSchema>;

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
const SELF_WORKERS = WORKER_KEYS.filter((key) => key !== "tenantB");

type SelfWorker = (typeof SELF_WORKERS)[number];

const WITHHELD = SELF_WORKERS.filter((key) => !WORKERS[key].publishable);
const PUBLISHABLE_A = SELF_WORKERS.filter((key) => WORKERS[key].publishable);

describe.skipIf(!ADMIN_URL)(
  "AL-2677: a donor's gift list carries a withheld worker (do_not_publish, restricted or high risk) as its id, public name and record dates only, at the database function and the donations route, while a publishable worker keeps every field the donor surface allows (Phase 10 publication firewall, the audit C1 donor-gift contract; real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const tag = randomUUID().slice(0, 8);
    let savepoint = 0;
    let queue: Promise<unknown> = Promise.resolve();

    const tenant = { A: randomUUID(), B: randomUUID() };
    const entity = { A: randomUUID(), B: randomUUID() };

    const donor = {
      self: {
        user: randomUUID(),
        membership: randomUUID(),
        party: randomUUID(),
        id: randomUUID(),
        tenant: "A" as const,
      },
      sameTenant: {
        user: randomUUID(),
        membership: randomUUID(),
        party: randomUUID(),
        id: randomUUID(),
        tenant: "A" as const,
      },
      tenantB: {
        user: randomUUID(),
        membership: randomUUID(),
        party: randomUUID(),
        id: randomUUID(),
        tenant: "B" as const,
      },
    };

    type DonorKey = keyof typeof donor;

    function makeWorker(key: WorkerKey) {
      const index = WORKER_KEYS.indexOf(key);

      return {
        id: randomUUID(),
        party: randomUUID(),
        login: randomUUID(),
        photo: randomUUID(),
        partyName: `${key} party name ${tag}`,
        alias: `${key} alias ${tag}`,
        approvedName: `${key} approved name ${tag}`,
        missionField: `${key} mission field ${tag}`,
        story: `${key} approved story ${tag}`,
        tagline: `${key} approved tagline ${tag}`,
        fundingGoal: 9_100_017 + index * 101_013,
        currentFunding: 4_300_029 + index * 70_009,
        createdAt: `2026-0${index + 1}-11T08:15:3${index}.125Z`,
        updatedAt: `2026-0${index + 1}-21T17:45:1${index}.250Z`,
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

    const gift = {
      self: {
        standard: randomUUID(),
        sensitive: randomUUID(),
        doNotPublish: randomUUID(),
        restricted: randomUUID(),
        highRisk: randomUUID(),
      } satisfies Record<SelfWorker, string>,
      sameTenantToRestricted: randomUUID(),
      sameTenantToStandard: randomUUID(),
      tenantB: randomUUID(),
    };

    const ctxOf = (who: DonorKey): Ctx => ({
      userId: donor[who].user,
      tenantId: tenant[donor[who].tenant],
      assignmentId: donor[who].membership,
    });

    const withheldLiterals = (key: WorkerKey): string[] => {
      const w = worker[key];

      return [
        w.partyName,
        w.approvedName,
        w.missionField,
        w.story,
        w.tagline,
        String(w.fundingGoal),
        String(w.currentFunding),
        w.photo,
        w.login,
        w.party,
      ];
    };

    const present = (value: unknown) =>
      Object.fromEntries(
        Object.entries(readRow(value ?? {})).filter(
          ([, field]) => field !== null && field !== undefined,
        ),
      );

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
        const sp = `sp_gift_withheld_${++savepoint}`;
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

    function asOwner(
      sql: string,
      params: unknown[] = [],
    ): Promise<Outcome<QueryResultRow>> {
      return serial(async () => {
        const sp = `sp_gift_withheld_${++savepoint}`;
        await db.query(`SAVEPOINT ${sp}`);

        try {
          const res = await db.query(sql, params);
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

    async function giftListAsDonor(who: DonorKey): Promise<ListedGift[]> {
      const outcome = await asCaller<{ gifts: ListedGift[] }>(
        ctxOf(who),
        "SELECT public.donor_own_donations(200, 0) AS gifts",
      );

      expect(outcome.ok, outcome.ok ? "" : outcome.message).toBe(true);

      return outcome.ok ? readRequiredRow(outcome.rows[0]).gifts : [];
    }

    const IDENTIFIER = /^[a-z_]+$/;

    function sessionClientAs(ctx: Ctx) {
      return {
        rpc(name: string, args: { p_limit: number; p_offset: number }) {
          expect(name, "the donations route reads donor_own_donations").toBe(
            "donor_own_donations",
          );

          return asCaller<{ gifts: unknown }>(
            ctx,
            "SELECT public.donor_own_donations($1::integer, $2::integer) AS gifts",
            [args.p_limit, args.p_offset],
          ).then((outcome) =>
            outcome.ok
              ? { data: readColumn(outcome.rows[0], "gifts"), error: null }
              : {
                  data: null,
                  error: { code: outcome.code, message: outcome.message },
                },
          );
        },
        from(table: string) {
          expect(table, "the donations route reads only field_policies").toBe(
            "field_policies",
          );
          let columns: string[] = [];
          const where: string[] = [];
          const params: unknown[] = [];

          const query = {
            select(list: string) {
              columns = list.split(",").map((column) => column.trim());
              expect(columns.every((column) => IDENTIFIER.test(column))).toBe(
                true,
              );

              return query;
            },
            eq(column: string, value: unknown) {
              expect(IDENTIFIER.test(column)).toBe(true);
              params.push(value);
              where.push(`${column} = $${params.length}`);

              return query;
            },
            is(column: string, value: null) {
              expect(IDENTIFIER.test(column)).toBe(true);
              expect(value).toBeNull();
              where.push(`${column} IS NULL`);

              return query;
            },
            execute() {
              return asCaller(
                ctx,
                `SELECT ${columns.join(", ")} FROM public.field_policies WHERE ${where.join(" AND ")}`,
                params,
              ).then((outcome) =>
                outcome.ok
                  ? { data: outcome.rows, error: null }
                  : { data: null, error: { message: outcome.message } },
              );
            },
          };

          return query;
        },
      };
    }

    async function giftListThroughRoute(who: DonorKey) {
      const ctx = ctxOf(who);
      const reader = sessionClientAs(ctx);
      callerTransport(ctx, "donor", async (address, request) => {
        if (address.pathname === "/rest/v1/field_policies") {
          z.literal("GET").parse(request.method);
          const query = reader.from(address.pathname.slice("/rest/v1/".length));
          query.select(z.string().parse(address.searchParams.get("select")));

          for (const [column, filter] of address.searchParams) {
            if (column === "select") {
              continue;
            }

            if (filter.startsWith("eq.")) {
              query.eq(column, filter.slice(3));
            } else {
              z.literal("is.null").parse(filter);
              query.is(column, null);
            }
          }

          return postgrestResult(await query.execute());
        }

        expect(request.method).toBe("POST");

        const args = z
          .object({ p_limit: z.number(), p_offset: z.number() })
          .parse(await request.json());

        return postgrestResult(
          await reader.rpc(address.pathname.replace("/rest/v1/rpc/", ""), args),
        );
      });

      const response = await GET(
        new NextRequest("http://localhost/api/donations?limit=200", {
          headers: {
            authorization: "Bearer fixture",
            "x-asym-role-class": "donor",
            "x-asym-tenant": ctx.tenantId,
            "x-asym-assignment": ctx.assignmentId,
          },
        }),
      );

      const text = await response.text();
      expect(response.status, text).toBe(200);

      return {
        text,
        donations: z
          .object({ donations: z.array(giftSchema) })
          .parse(JSON.parse(text)).donations,
      };
    }

    const giftTo = (gifts: ListedGift[], giftId: string) => {
      const found = gifts.find((row) => row.id === giftId);
      expect(found, `gift ${giftId} is in the list`).toBeDefined();

      return readRequiredRow(found);
    };

    async function prepareGiftList() {
      await db.connect();
      await db.query("BEGIN");

      await db.query(
        `INSERT INTO public.tenants (id, name, slug, status)
         VALUES ($1::uuid, 'Withheld gift A', 'withheld-gift-a-' || $1::text, 'active'),
                ($2::uuid, 'Withheld gift B', 'withheld-gift-b-' || $2::text, 'active')`,
        [tenant.A, tenant.B],
      );
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $3, 'Entity A', 'US', 'usd', 'Entity A'),
                ($2, $4, 'Entity B', 'US', 'usd', 'Entity B')`,
        [entity.A, entity.B, tenant.A, tenant.B],
      );

      const logins = [
        ...Object.values(donor).map((d) => d.user),
        ...WORKER_KEYS.map((key) => worker[key].login),
      ];

      await db.query(
        "INSERT INTO auth.users (id, email) SELECT u, u::text || '@withheld-gift.test' FROM unnest($1::uuid[]) AS u",
        [logins],
      );

      for (const d of Object.values(donor)) {
        await db.query(
          "INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active) VALUES ($1, $2, $3, 'donor', true)",
          [d.membership, d.user, tenant[d.tenant]],
        );
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
          [d.party, tenant[d.tenant], `Donor ${d.membership}`],
        );
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [tenant[d.tenant], d.user, d.party],
        );
        await db.query(
          "INSERT INTO public.donors (id, tenant_id, party_id, name, email) VALUES ($1, $2, $3, $4, $5)",
          [
            d.id,
            tenant[d.tenant],
            d.party,
            `Donor ${d.id}`,
            `${d.id}@withheld-gift.test`,
          ],
        );
      }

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
          `INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id, mission_field, funding_goal, current_funding, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            w.id,
            t,
            w.party,
            entity[spec.tenant],
            w.missionField,
            w.fundingGoal,
            w.currentFunding,
            w.createdAt,
            w.updatedAt,
          ],
        );
        await db.query(
          `INSERT INTO public.media_assets (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type, content_hash, master_key, byte_size, width, height)
           VALUES ($1::uuid, $2, 'ready', 2048, 'image/webp', 'image/webp', encode(sha256(convert_to($1::uuid::text, 'UTF8')), 'hex'), 'withheld-gift/' || $1::uuid::text, 2048, 320, 320)`,
          [w.photo, t],
        );
        await db.query(
          `INSERT INTO public.ministry_profile_revisions (tenant_id, ministry_assignment_id, author_user_id, review_state, display_name, story, tagline, photo_asset_id)
           VALUES ($1, $2, $3, 'approved', $4, $5, $6, $7)`,
          [t, w.id, w.login, w.approvedName, w.story, w.tagline, w.photo],
        );

        if (spec.level !== "standard" || spec.doNotPublish) {
          await db.query(
            "UPDATE public.parties SET security_level = $2, do_not_publish = $3 WHERE id = $1",
            [w.party, spec.level, spec.doNotPublish],
          );
        }
      }

      const gifts: [string, DonorKey, WorkerKey, number][] = [
        ...[...PUBLISHABLE_A, ...WITHHELD].map(
          (key, index) =>
            [gift.self[key], "self", key, 1050 + index * 1001] satisfies [
              string,
              DonorKey,
              WorkerKey,
              number,
            ],
        ),
        [gift.sameTenantToRestricted, "sameTenant", "restricted", 2575],
        [gift.sameTenantToStandard, "sameTenant", "standard", 3125],
        [gift.tenantB, "tenantB", "tenantB", 4480],
      ];

      for (const [giftId, who, key, cents] of gifts) {
        await db.query(
          `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, amount, currency, status, intake_format, gift_date)
           VALUES ($1, $2, $3, $4, $5, 'usd', 'completed', 'legacy_header', '2026-03-01T12:00:00Z')`,
          [
            giftId,
            tenant[donor[who].tenant],
            donor[who].id,
            worker[key].id,
            cents,
          ],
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

    beforeAll(prepareGiftList);

    afterAll(async () => {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    });

    it("the function, called as the donor, lists exactly the donor's own gifts and carries each withheld worker as its id, public alias and record dates, with no field of service, funding figure, previously approved profile, login or name in any string of the result", async () => {
      const gifts = await giftListAsDonor("self");
      expect(gifts.map((row) => row.id).sort()).toEqual(
        Object.values(gift.self).sort(),
      );
      const serialized = JSON.stringify(gifts);

      for (const key of WITHHELD) {
        const w = worker[key];
        const row = giftTo(gifts, gift.self[key]);
        expect(row.missionary_id).toBe(w.id);
        expect(
          Object.keys(present(row.missionary)).sort(),
          `${key}: only the id, public name and record dates`,
        ).toEqual(["created_at", "id", "updated_at", "worker_public_name"]);
        const missionary = readRow(row.missionary);
        const createdAt: unknown = expect.any(String);
        const updatedAt: unknown = expect.any(String);

        expect(missionary).toEqual({
          id: w.id,
          worker_public_name: w.alias,
          created_at: createdAt,
          updated_at: updatedAt,
          tenant_id: null,
          worker_public_profile: null,
          funding_goal: null,
          current_funding: null,
          profile: null,
        });
        expect(missionary.worker_public_name).toBe(w.alias);
        expect(Date.parse(String(missionary.created_at))).toBe(
          Date.parse(w.createdAt),
        );
        expect(Date.parse(String(missionary.updated_at))).toBe(
          Date.parse(w.updatedAt),
        );

        for (const literal of withheldLiterals(key)) {
          expect(
            serialized,
            `${key}: "${literal}" must not reach the donor`,
          ).not.toContain(literal);
        }
      }
    });

    it("the function, called as the donor, keeps every field a publishable worker shows today: tenant, public name, funding goal and current funding, the approved profile and the worker's login, and returns no field of service (AL-3632)", async () => {
      const gifts = await giftListAsDonor("self");

      for (const key of PUBLISHABLE_A) {
        const w = worker[key];
        const missionary = readRow(giftTo(gifts, gift.self[key]).missionary);
        expect(missionary, key).toMatchObject({
          id: w.id,
          tenant_id: tenant.A,
          worker_public_name: w.approvedName,
          funding_goal: w.fundingGoal,
          current_funding: w.currentFunding,
          worker_public_profile: {
            story: w.story,
            tagline: w.tagline,
            photo_url: `/api/media/${w.photo}`,
          },
          profile: { id: w.login },
        });
        expect(Object.keys(missionary).sort(), key).toEqual([
          "created_at",
          "current_funding",
          "funding_goal",
          "id",
          "profile",
          "tenant_id",
          "updated_at",
          "worker_public_name",
          "worker_public_profile",
        ]);
        expect(JSON.stringify(gifts), key).not.toContain(w.missionField);
        expect(Date.parse(String(missionary.created_at))).toBe(
          Date.parse(w.createdAt),
        );
        expect(Date.parse(String(missionary.updated_at))).toBe(
          Date.parse(w.updatedAt),
        );
      }
    });

    it("the donations route's JSON body carries each withheld worker as its id, public alias and record dates only, and no string of the body holds a withheld worker's field of service, funding figure, previously approved profile, photo, login or name", async () => {
      const { text, donations } = await giftListThroughRoute("self");
      expect(donations.map((row) => row.id).sort()).toEqual(
        Object.values(gift.self).sort(),
      );

      for (const key of WITHHELD) {
        const w = worker[key];
        const missionary = giftTo(donations, gift.self[key]).missionary;
        expect(
          Object.keys(present(missionary)).sort(),
          `${key}: only the id, public name and record dates`,
        ).toEqual(["created_at", "id", "updated_at", "worker_public_name"]);
        const createdAt: unknown = expect.any(String);
        const updatedAt: unknown = expect.any(String);

        expect(missionary).toEqual({
          id: w.id,
          worker_public_name: w.alias,
          created_at: createdAt,
          updated_at: updatedAt,
          tenant_id: null,
          bio: null,
          funding_goal: null,
          current_funding: null,
          profile: null,
        });

        for (const literal of withheldLiterals(key)) {
          expect(
            text,
            `${key}: "${literal}" must not reach the donor`,
          ).not.toContain(literal);
        }
      }
    });

    it("the donations route's JSON body keeps every field a publishable worker shows today: funding goal and current funding, the approved story as bio, and the worker's login with the approved photo, and returns no field of service (AL-3632)", async () => {
      const { text, donations } = await giftListThroughRoute("self");

      for (const key of PUBLISHABLE_A) {
        const w = worker[key];

        const missionary = readRow(
          giftTo(donations, gift.self[key]).missionary,
        );

        expect(Object.keys(missionary).sort(), key).toEqual([
          "bio",
          "created_at",
          "current_funding",
          "funding_goal",
          "id",
          "profile",
          "tenant_id",
          "updated_at",
          "worker_public_name",
        ]);
        expect(text, key).not.toContain(w.missionField);
        expect(missionary, key).toMatchObject({
          id: w.id,
          tenant_id: tenant.A,
          worker_public_name: w.approvedName,
          funding_goal: w.fundingGoal,
          current_funding: w.currentFunding,
          bio: w.story,
          profile: { id: w.login, avatar_url: `/api/media/${w.photo}` },
        });
      }
    });

    it("another donor in the same organization and a donor in a second organization each see only their own gifts, and the second organization's publishable worker arrives in full to its own donor", async () => {
      const sameTenant = await giftListAsDonor("sameTenant");
      expect(sameTenant.map((row) => row.id).sort()).toEqual(
        [gift.sameTenantToRestricted, gift.sameTenantToStandard].sort(),
      );
      expect(
        Object.keys(
          present(giftTo(sameTenant, gift.sameTenantToRestricted).missionary),
        ).sort(),
      ).toEqual(["created_at", "id", "updated_at", "worker_public_name"]);

      for (const literal of withheldLiterals("restricted")) {
        expect(JSON.stringify(sameTenant), literal).not.toContain(literal);
      }

      const otherOrganization = await giftListAsDonor("tenantB");
      expect(otherOrganization.map((row) => row.id)).toEqual([gift.tenantB]);
      const w = worker.tenantB;
      expect(readRequiredRow(otherOrganization[0]).missionary).toMatchObject({
        id: w.id,
        tenant_id: tenant.B,
        funding_goal: w.fundingGoal,
        current_funding: w.currentFunding,
        profile: { id: w.login },
      });

      const self = JSON.stringify(await giftListAsDonor("self"));

      for (const literal of [
        gift.tenantB,
        gift.sameTenantToRestricted,
        gift.sameTenantToStandard,
        w.missionField,
        w.login,
      ]) {
        expect(self, literal).not.toContain(literal);
      }
    });

    it("no worker can lack a readable Party: the schema refuses a worker without one, a worker naming another organization's Party, and the removal of a Party a worker names; and the publication predicate, given such a worker, says not publishable", async () => {
      const missing = await asOwner(
        "INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id) VALUES ($1, $2, NULL, $3)",
        [randomUUID(), tenant.A, entity.A],
      );

      expect(missing.ok ? "inserted" : missing.code).toBe("23502");

      const foreign = await asOwner(
        "INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $3, $4)",
        [randomUUID(), tenant.A, worker.tenantB.party, entity.A],
      );

      expect(foreign.ok ? "inserted" : foreign.code).toBe("23503");
      expect(foreign.ok ? "" : foreign.message).toContain(
        "missionaries_party_same_tenant_fk",
      );

      const [loneParty, loneWorker] = [randomUUID(), randomUUID()];

      const seeded = await asOwner(
        `WITH party AS (
           INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $3, 'Lone worker party') RETURNING id
         )
         INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id)
         SELECT $2, $3, party.id, $4 FROM party`,
        [loneParty, loneWorker, tenant.A, entity.A],
      );

      expect(seeded.ok, seeded.ok ? "" : seeded.message).toBe(true);

      const removed = await asOwner(
        "DELETE FROM public.parties WHERE id = $1",
        [loneParty],
      );

      expect(removed.ok ? "deleted" : removed.code).toBe("23503");
      expect(removed.ok ? "" : removed.message).toContain(
        "missionaries_party_same_tenant_fk",
      );

      const orphan = await asOwner(
        "SELECT public.worker_is_publishable(jsonb_populate_record(NULL::public.missionaries, jsonb_build_object('id', $1::uuid, 'tenant_id', $2::uuid, 'party_id', $3::uuid))) AS publishable",
        [randomUUID(), tenant.A, randomUUID()],
      );

      expect(
        orphan.ok ? readColumn(orphan.rows[0], "publishable") : orphan.message,
      ).toBe(false);
    });
  },
);
