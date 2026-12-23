import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { GET, POST } from "../../../../packages/api/src/admin/accounting";
import { accountingDoorwayAnswerSchema } from "../../../../packages/api/src/admin/accounting/answer";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  DOORWAY_CALLS,
  addEntity,
  callDoorway,
  callerOf,
  effectsOf,
  grantAllEntities,
  oneEntityTenant,
  rootsOf,
  serviceFor,
} from "./accounting-doorway-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const MORE_THAN_ONE = { outcome: "blocked", reason: "multi_entity_not_ready" };

const start = (extra: JsonObject = {}) => ({
  expectedRevision: 0,
  commandId: randomUUID(),
  ...extra,
});

const startArguments = (org: { tenant: string; entity: string }) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_expected_revision: 0,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
});

type CommittedFixtures = { tenants: string[]; users: string[] };

const committed: CommittedFixtures = { tenants: [], users: [] };

async function withTwoSessions(
  db: Client,
  run: (sessions: {
    org: Awaited<ReturnType<typeof oneEntityTenant>>;
    s1: Client;
    s2: Client;
    pid: number;
  }) => Promise<void>,
) {
  const s1 = new Client({ connectionString: ADMIN_URL });
  const s2 = new Client({ connectionString: ADMIN_URL });
  await Promise.all([s1.connect(), s2.connect()]);
  const org = await oneEntityTenant(db);
  committed.tenants.push(org.tenant);
  committed.users.push(org.finance.user);

  try {
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({ org, s1, s2, pid: await pidOf(s2) });
  } finally {
    await Promise.all([s1.end(), s2.end()]);
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1041: the Accounting doorway on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: Staff | null = null;

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => await callDoorway(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "admin" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const read = async (query = "") =>
      await GET(
        new NextRequest(
          `https://admin.example.test/api/admin/accounting${query}`,
          { headers: caller.headers() },
        ),
      );

    const send = async (body: JsonObject) =>
      await POST(
        new NextRequest("https://admin.example.test/api/admin/accounting", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...caller.headers(),
          },
          body: JSON.stringify(body),
        }),
      );

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
        assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
      } finally {
        await db.end();
      }
    });

    it("answers a one-entity organization without asking which entity, and names that exact entity", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = serviceFor(db, org.finance);

        const before = await service.getReadyForAccounting({});
        expect(before).toMatchObject({
          outcome: "found",
          doorway: {
            view: "ready_for_accounting",
            legalEntity: { id: org.entity, name: "Quiet Org Inc." },
            setup: { status: "not_started", revision: 0, startedAt: null },
            freshness: { basis: "projection" },
          },
        });
        await expect(rootsOf(db, [org.tenant])).resolves.toEqual([]);

        const commandId = randomUUID();

        const applied = await service.startSetup(
          start({ commandId, legalEntityId: org.entity }),
        );

        expect(applied).toMatchObject({
          outcome: "applied",
          legalEntityId: org.entity,
          revision: 1,
        });
        await expect(rootsOf(db, [org.tenant])).resolves.toEqual([
          {
            tenant_id: org.tenant,
            legal_entity_id: org.entity,
            revision: 1,
            start_command_id: commandId,
            started_by: org.finance.user,
            started_by_assignment_id: org.finance.assignment,
          },
        ]);

        await expect(service.getReadyForAccounting({})).resolves.toMatchObject({
          doorway: { setup: { status: "started", revision: 1 } },
        });
      });
    });

    it("never infers one authority from another: starting setup leaves every authority as it was", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = serviceFor(db, org.finance);

        const authorities = [
          { authority: "source_records", status: "not_available" },
          { authority: "payment_processor", status: "not_available" },
          { authority: "bank", status: "not_set_up" },
          { authority: "asym_release", status: "not_available" },
          { authority: "books", status: "not_set_up" },
        ];

        await expect(service.getReadyForAccounting({})).resolves.toMatchObject({
          doorway: { authorities },
        });
        await service.startSetup(start());
        await expect(service.getReadyForAccounting({})).resolves.toMatchObject({
          doorway: { authorities },
        });
      });
    });

    it("replays the same command once and refuses a stale revision with no effect", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = serviceFor(db, org.finance);
        const early = await service.startSetup(start({ expectedRevision: 3 }));
        expect(early).toEqual({ outcome: "stale", currentRevision: 0 });
        await expect(effectsOf(db, [org])).resolves.toEqual({
          roots: 0,
          audits: 0,
        });

        const first = start();
        await expect(service.startSetup(first)).resolves.toMatchObject({
          outcome: "applied",
        });
        const after = await effectsOf(db, [org]);
        expect(after).toEqual({ roots: 1, audits: 1 });

        await expect(service.startSetup(first)).resolves.toMatchObject({
          outcome: "exact_replay",
          revision: 1,
        });
        await expect(service.startSetup(start())).resolves.toEqual({
          outcome: "stale",
          currentRevision: 1,
        });
        await expect(effectsOf(db, [org])).resolves.toEqual(after);
      });
    });

    it("answers every foreign, unknown or malformed identity alike, with no effect in either organization", async () => {
      await inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const { service, calls } = serviceFor(db, finance);
        const none = await effectsOf(db, [A, B]);

        for (const poison of [
          { legalEntityId: B.entity },
          { legalEntityId: B.otherEntity },
          { legalEntityId: randomUUID() },
          { legalEntityId: B.tenant },
          { legalEntityId: "' OR 1=1 --" },
          { legalEntityId: { id: A.entity } },
          { tenantId: B.tenant },
          { provider: "quickbooks" },
          { environment: "production" },
        ]) {
          await expect(
            service.getReadyForAccounting(poison),
            JSON.stringify(poison),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            service.startSetup(start(poison)),
            JSON.stringify(poison),
          ).resolves.toEqual(NOT_FOUND);
        }

        expect(calls).toHaveLength(8);
        await expect(effectsOf(db, [A, B])).resolves.toEqual(none);

        const forged = serviceFor(db, finance, { tenantId: B.tenant }).service;
        await expect(forged.getReadyForAccounting({})).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(
          forged.startSetup(start({ legalEntityId: B.entity })),
        ).resolves.toEqual(NOT_FOUND);
        await expect(effectsOf(db, [A, B])).resolves.toEqual(none);
      });
    });

    it("starts neither of two Legal Entities, named or not, and never picks one for the caller", async () => {
      await inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const none = await effectsOf(db, [A, B]);

        for (const side of [A, B]) {
          const finance = await staff(db, side, "finance");
          await grantAllEntities(db, finance);
          const { service } = serviceFor(db, finance);

          for (const scope of [
            {},
            { legalEntityId: side.entity },
            { legalEntityId: side.otherEntity },
          ]) {
            await expect(service.getReadyForAccounting(scope)).resolves.toEqual(
              MORE_THAN_ONE,
            );
            await expect(service.startSetup(start(scope))).resolves.toEqual(
              MORE_THAN_ONE,
            );
          }
        }

        await expect(effectsOf(db, [A, B])).resolves.toEqual(none);
      });
    });

    it("keeps an entity started while it was the only one, and still repeats its command, after a second is added", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = serviceFor(db, org.finance);
        const first = start();
        await service.startSetup(first);
        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);
        const after = await effectsOf(db, [org]);

        for (const scope of [{}, { legalEntityId: org.entity }]) {
          await expect(
            service.getReadyForAccounting(scope),
          ).resolves.toMatchObject({
            doorway: {
              legalEntity: { id: org.entity },
              setup: { status: "started" },
            },
          });
          await expect(
            service.startSetup({ ...first, ...scope }),
          ).resolves.toMatchObject({
            outcome: "exact_replay",
            legalEntityId: org.entity,
          });
        }

        await expect(
          service.getReadyForAccounting({ legalEntityId: second }),
        ).resolves.toEqual(MORE_THAN_ONE);
        await expect(
          service.startSetup(start({ legalEntityId: second })),
        ).resolves.toEqual(MORE_THAN_ONE);
        await expect(
          service.startSetup(start({ legalEntityId: randomUUID() })),
        ).resolves.toEqual(NOT_FOUND);
        await expect(effectsOf(db, [org])).resolves.toEqual(after);
      });
    });

    it("refuses a command id used again by another person or with another revision, with no effect", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const first = start();
        await serviceFor(db, org.finance).service.startSetup(first);
        const after = await effectsOf(db, [org]);
        const other = await staff(db, org, "finance");

        await expect(
          serviceFor(db, other).service.startSetup(first),
        ).resolves.toEqual({ outcome: "semantic_conflict" });
        await expect(
          serviceFor(db, org.finance).service.startSetup({
            ...first,
            expectedRevision: 1,
          }),
        ).resolves.toEqual({ outcome: "semantic_conflict" });

        signIn(other);
        const response = await send(first);
        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
        await expect(effectsOf(db, [org])).resolves.toEqual(after);
      });
    });

    it("refuses the read and the start in a suspended organization, with no effect", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = serviceFor(db, org.finance);
        await db.query(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [org.tenant],
        );
        await expect(service.getReadyForAccounting({})).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(service.startSetup(start())).resolves.toEqual(NOT_FOUND);
        await expect(effectsOf(db, [org])).resolves.toEqual({
          roots: 0,
          audits: 0,
        });
      });
    });

    it("says so when the organization has no Legal Entity", async () => {
      await inTx(db, async () => {
        const tenant = randomUUID();
        await role(db, null);
        await db.query(
          "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Empty', $1::uuid::text)",
          [tenant],
        );

        const { service } = serviceFor(
          db,
          await staff(db, { tenant }, "finance"),
        );

        const blocked = { outcome: "blocked", reason: "legal_entity_missing" };
        await expect(service.getReadyForAccounting({})).resolves.toEqual(
          blocked,
        );
        await expect(service.startSetup(start())).resolves.toEqual(blocked);
      });
    });

    it("refuses staff without the capability and staff whose assignment ended, with no effect", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const kind of ["development", "member_care"] as const) {
          const { service } = serviceFor(db, await staff(db, org, kind));
          await expect(service.getReadyForAccounting({})).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(service.startSetup(start())).resolves.toEqual(NOT_FOUND);
        }

        const { service } = serviceFor(db, org.finance);
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [org.finance.assignment],
        );
        await expect(service.getReadyForAccounting({})).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(service.startSetup(start())).resolves.toEqual(NOT_FOUND);
        await expect(effectsOf(db, [org])).resolves.toEqual({
          roots: 0,
          audits: 0,
        });
      });
    });

    it("lets a tenant administrator in", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = serviceFor(db, await staff(db, org, "admin"));
        await expect(service.startSetup(start())).resolves.toMatchObject({
          outcome: "applied",
        });
      });
    });

    it("closes the table to every request role, the service role included", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await serviceFor(db, org.finance).service.startSetup(start());

        const writes = [
          "SELECT * FROM public.accounting_roots",
          `INSERT INTO public.accounting_roots (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
           VALUES ('${org.tenant}', '${org.entity}', gen_random_uuid(), gen_random_uuid(), gen_random_uuid())`,
          "UPDATE public.accounting_roots SET revision = 9",
          "DELETE FROM public.accounting_roots",
        ];

        for (const sql of writes) {
          for (const name of ["anon", "service_role"]) {
            await role(db, name);
            expect((await attempt(db, sql)).code, `${name}: ${sql}`).toBe(
              "42501",
            );
          }

          expect((await asCaller(db, org.finance, sql)).code, sql).toBe(
            "42501",
          );
        }

        for (const sql of writes.slice(2)) {
          await role(db, "tenant_guard");
          expect((await attempt(db, sql)).code, sql).toBe("42501");
        }

        for (const [name, sql] of Object.entries(DOORWAY_CALLS)) {
          for (const denied of ["anon", "service_role"]) {
            await role(db, denied);
            const params = [org.tenant, org.entity];

            const refused = await attempt(
              db,
              sql,
              name === "read_accounting_doorway"
                ? params
                : [...params, 0, randomUUID(), randomUUID()],
            );

            expect(refused.code, `${denied}: ${name}`).toBe("42501");
          }
        }

        await expect(rootsOf(db, [org.tenant])).resolves.toHaveLength(1);
      });
    });

    it("refuses a root that joins one organization to another's Legal Entity, even for the table owner", async () => {
      await inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        await role(db, null);

        const crossed = await attempt(
          db,
          `INSERT INTO public.accounting_roots (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
           VALUES ($1, $2, gen_random_uuid(), gen_random_uuid(), gen_random_uuid())`,
          [A.tenant, B.entity],
        );

        expect(crossed).toMatchObject({
          code: "23503",
          constraint: "accounting_roots_legal_entity_same_tenant_fk",
        });
      });
    });

    it("records who started setup, for which entity, with the request's correlation id and no other fact", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const commandId = randomUUID();
        const correlationId = randomUUID();
        await serviceFor(db, org.finance, {
          correlationId,
        }).service.startSetup(start({ commandId }));
        await role(db, null);

        const audits = readRows(
          (
            await db.query(
              "SELECT user_id, action, resource_type, resource_id, details FROM public.audit_logs WHERE tenant_id = $1",
              [org.tenant],
            )
          ).rows,
        );

        expect(audits).toEqual([
          {
            user_id: org.finance.user,
            action: "accounting_setup_started",
            resource_type: "legal_entity",
            resource_id: org.entity,
            details: {
              assignment_id: org.finance.assignment,
              revision: 1,
              command_id: commandId,
              correlation_id: correlationId,
            },
          },
        ]);
      });
    });

    it("gives the server route and the service the same answers", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = serviceFor(db, org.finance);
        signIn(org.finance);

        const viaService = await service.getReadyForAccounting({});
        const response = await read();
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toContain("no-store");
        const viaRoute: unknown = await response.json();

        if (viaService.outcome !== "found") {
          throw new Error("Expected the service to find the doorway");
        }

        const answer = accountingDoorwayAnswerSchema.parse(viaRoute);

        if (answer.state !== "found") {
          throw new Error("Expected the route to find the doorway");
        }

        expect(answer).toEqual(viaRoute);
        expect({
          ...answer.doorway,
          freshness: viaService.doorway.freshness,
        }).toEqual(viaService.doorway);

        const command = start();
        const applied = await send(command);
        expect(applied.status).toBe(200);
        await expect(applied.json()).resolves.toMatchObject({
          outcome: "applied",
          legalEntityId: org.entity,
          revision: 1,
        });
        await expect(service.startSetup(command)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        const stale = await send(start());
        expect(stale.status).toBe(409);
        await expect(stale.json()).resolves.toMatchObject({
          code: "stale",
          currentRevision: 1,
        });
        await expect(rootsOf(db, [org.tenant])).resolves.toHaveLength(1);
      });
    });

    it("gives the route one answer for every foreign, unknown or malformed identity", async () => {
      await inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        signIn(await staff(db, A, "finance"));
        const none = await effectsOf(db, [A, B]);
        const said = new Set<string>();

        const note = async (response: Response) => {
          expect(response.status).toBe(404);
          const body = readRow(await response.json());
          said.add(JSON.stringify({ ...body, requestId: "requestId" in body }));
        };

        for (const query of [
          `legalEntityId=${B.entity}`,
          `legalEntityId=${randomUUID()}`,
          "legalEntityId=%27%20OR%201%3D1",
          `legalEntityId=${A.entity}&legalEntityId=${B.entity}`,
          `tenantId=${B.tenant}`,
          "provider=xero",
          "environment=production",
        ]) {
          await note(await read(`?${query}`));
        }

        for (const extra of [
          { legalEntityId: B.entity },
          { legalEntityId: randomUUID() },
          { tenantId: B.tenant },
          { provider: "quickbooks" },
          { environment: "production" },
        ]) {
          await note(await send(start(extra)));
        }

        expect([...said]).toHaveLength(1);
        await expect(effectsOf(db, [A, B])).resolves.toEqual(none);
      });
    });

    it("stops staff without the capability at the route, before any database call", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await read()).status).toBe(403);
        expect((await send(start())).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
        await expect(effectsOf(db, [org])).resolves.toEqual({
          roots: 0,
          audits: 0,
        });
      });
    });

    it("lets one of two simultaneous starts through", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const first = await callDoorway(
          s1,
          org.finance,
          "start_accounting_setup",
          startArguments(org),
        );

        expect(first.data).toMatchObject({ outcome: "applied" });

        const waiting = callDoorway(
          s2,
          org.finance,
          "start_accounting_setup",
          startArguments(org),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toMatchObject({
          outcome: "stale",
          revision: 1,
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org])).resolves.toEqual({
          roots: 1,
          audits: 1,
        });
      });
    });

    it.each([
      [
        "the assignment is revoked",
        "UPDATE authz.memberships SET is_active = false WHERE tenant_id = $1",
      ],
      [
        "the organization is suspended",
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
      ],
    ])(
      "refuses a start that was waiting while %s, with no effect",
      async (_change, sql) => {
        await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
          await s1.query(sql, [org.tenant]);

          const waiting = callDoorway(
            s2,
            org.finance,
            "start_accounting_setup",
            startArguments(org),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          const refused = await waiting;
          await s2.query("COMMIT");
          expect(refused.error?.code).toBe("42501");
          await expect(effectsOf(db, [org])).resolves.toEqual({
            roots: 0,
            audits: 0,
          });
        });
      },
    );
  },
);
