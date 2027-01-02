import { filesFrom, redoing } from "./field-files";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { migration } from "../issue-2675/harness";
import { GET } from "../../../../packages/api/src/field-accounts";
import { fieldAccountsDoorwayAnswerSchema } from "../../../../packages/api/src/field-accounts/answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  READ_DOORWAY,
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
  storedRows,
} from "./field-accounts-harness";
import type { FieldAccountCaller } from "./field-accounts-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const ANY_TIME: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

const MORE_THAN_ONE = { outcome: "blocked", reason: "multi_entity_not_ready" };

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

const MIGRATION = "20270313036000_al1134_field_accounts_doorway.sql";

const LATER_MIGRATIONS = [
  ...filesFrom("20270357366785_al1144_live_balance.sql").toReversed(),
  "20270357366768_al1184_expense_program.sql",
  path.basename(migration("_al2983_finance_approvals")),
  "20270357366687_al1140_field_account_occurrences.sql",
  path.basename(migration("_al1137_people_and_access")),
  "20270357366585_al2671_support_source_search_without_accents.sql",
  "20270357365582_al1144_support_sources.sql",
  "20270357296000_al2145_resource_library.sql",
  "20270357270000_al1136_support_assignments.sql",
];

const insideOneTransaction = (file: string) =>
  readFileSync(path.join(MIGRATIONS, file), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1134: the Field Accounts doorway on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: FieldAccountCaller | null = null;

    const requests = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a person first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => await callFieldAccounts(db, who, name, args),
      );
    });

    const signIn = (
      who: FieldAccountCaller,
      kind: "finance" | "admin" | "development" = "finance",
    ) => {
      signedIn = who;
      requests.select(fieldAccountCallerOf(who, kind));
    };

    const read = async (query = "") =>
      await GET(
        new NextRequest(
          `https://admin.example.test/api/admin/field-accounts${query}`,
          { headers: requests.headers() },
        ),
      );

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("tells finance staff and administrators that nothing has started, and names the one legal entity", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const who of [org.finance, await staff(db, org, "admin")]) {
          const { service, calls } = fieldAccountsFor(db, who);

          for (const scope of [{}, { legalEntityId: org.entity }]) {
            await expect(service.getDoorway(scope)).resolves.toEqual({
              outcome: "found",
              doorway: {
                status: "not_started",
                legalEntity: { id: org.entity, name: "Quiet Org Inc." },
                observedAt: ANY_TIME,
              },
            });
          }

          expect(calls).toEqual([
            "read_field_accounts_doorway",
            "read_field_accounts_doorway",
          ]);
        }
      });
    });

    it("says the same on a second read and writes nothing in either organization", async () => {
      await inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const org = await oneEntityTenant(db);
        const other = await staff(db, A, "finance");
        const tenants = [org.tenant, A.tenant, B.tenant];
        const { service } = fieldAccountsFor(db, org.finance);
        const crossed = fieldAccountsFor(db, other).service;
        await service.getDoorway({});
        await crossed.getDoorway({});
        const before = await storedRows(db, tenants);

        await expect(service.getDoorway({})).resolves.toMatchObject({
          outcome: "found",
          doorway: { status: "not_started" },
        });
        await crossed.getDoorway({ legalEntityId: B.entity });
        await expect(storedRows(db, tenants)).resolves.toEqual(before);
      });
    });

    it("does not depend on Accounting: started accounting setup changes nothing here", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await role(db, null);
        await db.query(
          `INSERT INTO public.accounting_roots (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
           VALUES ($1, $2, gen_random_uuid(), $3, $4)`,
          [org.tenant, org.entity, org.finance.user, org.finance.assignment],
        );

        const { service } = fieldAccountsFor(db, org.finance);
        await expect(service.getDoorway({})).resolves.toMatchObject({
          doorway: { status: "not_started" },
        });

        await addEntity(db, org.tenant);
        await expect(service.getDoorway({})).resolves.toMatchObject({
          doorway: { status: "not_started", legalEntity: { id: org.entity } },
        });
      });
    });

    it("answers every foreign, unknown or malformed identity alike", async () => {
      await inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const org = await oneEntityTenant(db);
        const { service, calls } = fieldAccountsFor(db, org.finance);

        for (const poison of [
          { legalEntityId: A.entity },
          { legalEntityId: B.otherEntity },
          { legalEntityId: randomUUID() },
          { legalEntityId: org.tenant },
        ]) {
          await expect(
            service.getDoorway(poison),
            JSON.stringify(poison),
          ).resolves.toEqual(NOT_FOUND);
        }

        expect(calls).toHaveLength(4);

        for (const malformed of [
          { legalEntityId: "' OR 1=1 --" },
          { legalEntityId: { id: org.entity } },
          { tenantId: A.tenant },
          { actorId: org.finance.user },
          { capability: "field_accounts.view" },
          { environment: "production" },
          null,
        ]) {
          await expect(
            service.getDoorway(malformed),
            JSON.stringify(malformed),
          ).resolves.toEqual(NOT_FOUND);
        }

        expect(calls).toHaveLength(4);

        await expect(
          fieldAccountsFor(db, org.finance, {
            tenantId: A.tenant,
          }).service.getDoorway({}),
        ).resolves.toEqual(NOT_FOUND);
      });
    });

    it("picks neither of two legal entities a person holds, and answers for the one they name", async () => {
      await inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        await grantAllEntities(db, finance);
        const { service } = fieldAccountsFor(db, finance);

        await expect(service.getDoorway({})).resolves.toEqual(MORE_THAN_ONE);

        for (const legalEntityId of [A.entity, A.otherEntity]) {
          await expect(
            service.getDoorway({ legalEntityId }),
          ).resolves.toMatchObject({
            outcome: "found",
            doorway: {
              status: "not_started",
              legalEntity: { id: legalEntityId },
            },
          });
        }
      });
    });

    it("hides an entity the person's assignment does not hold, also as a number", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const second = await addEntity(db, org.tenant);
        const { service } = fieldAccountsFor(db, org.finance);
        await expect(
          service.getDoorway({ legalEntityId: second }),
        ).resolves.toEqual(NOT_FOUND);

        for (const scope of [{}, { legalEntityId: org.entity }]) {
          await expect(service.getDoorway(scope)).resolves.toMatchObject({
            outcome: "found",
            doorway: { legalEntity: { id: org.entity } },
          });
        }

        await db.query(
          "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
          [org.finance.assignment],
        );

        for (const scope of [{}, { legalEntityId: org.entity }]) {
          await expect(service.getDoorway(scope)).resolves.toEqual(NOT_FOUND);
        }
      });
    });

    it("says so when the organization has no legal entity", async () => {
      await inTx(db, async () => {
        const tenant = randomUUID();
        await role(db, null);
        await db.query(
          "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Empty', $1::uuid::text)",
          [tenant],
        );

        const { service } = fieldAccountsFor(
          db,
          await staff(db, { tenant }, "finance"),
        );

        await expect(service.getDoorway({})).resolves.toEqual({
          outcome: "blocked",
          reason: "legal_entity_missing",
        });
        await expect(
          service.getDoorway({ legalEntityId: randomUUID() }),
        ).resolves.toEqual(NOT_FOUND);
      });
    });

    it("refuses staff without the right, missionaries and donors", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        const people = [
          await staff(db, org, "development"),
          await staff(db, org, "member_care"),
          await signedUp(db, org.tenant, "missionary"),
          await signedUp(db, org.tenant, "donor"),
        ];

        for (const who of people) {
          await expect(
            fieldAccountsFor(db, who).service.getDoorway({}),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            callFieldAccounts(db, who, "read_field_accounts_doorway", {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
            }),
          ).resolves.toMatchObject({ data: null, error: { code: "42501" } });
        }
      });
    });

    it.each([
      [
        "whose assignment ended",
        "UPDATE authz.memberships SET is_active = false WHERE id = $1",
        "assignment",
      ],
      [
        "moved to a sub-role without the right",
        "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
        "assignment",
      ],
      [
        "in a suspended organization",
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
        "tenant",
      ],
    ] as const)(
      "refuses finance staff %s from the next read on",
      async (_who, sql, key) => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const { service } = fieldAccountsFor(db, org.finance);
          await expect(service.getDoorway({})).resolves.toMatchObject({
            outcome: "found",
          });
          await role(db, null);
          await db.query(sql, [org.finance[key]]);
          await expect(service.getDoorway({})).resolves.toEqual(NOT_FOUND);
        });
      },
    );

    it("is closed to signed-out callers and to the service role", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const denied of ["anon", "service_role"]) {
          for (const sql of [
            READ_DOORWAY,
            READ_DOORWAY.replace("public.", "tenant_guard."),
          ]) {
            await role(db, denied);
            expect(
              (await attempt(db, sql, [org.tenant, org.entity])).code,
              `${denied}: ${sql}`,
            ).toBe("42501");
          }
        }
      });
    });

    it("gives the route and the service the same answer, never stored by a cache", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        signIn(org.finance);
        const response = await read();
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        const body: unknown = await response.json();
        const answer = fieldAccountsDoorwayAnswerSchema.parse(body);
        expect(answer).toEqual(body);

        const viaService = await fieldAccountsFor(
          db,
          org.finance,
        ).service.getDoorway({});

        expect(viaService).toMatchObject({
          outcome: "found",
          doorway: { legalEntity: { id: org.entity } },
        });
        expect(answer).toEqual({
          state: "found",
          doorway: {
            status: "not_started",
            legalEntity: { id: org.entity, name: "Quiet Org Inc." },
            observedAt: ANY_TIME,
          },
        });
      });
    });

    it("gives the route one answer for every foreign, unknown or malformed identity", async () => {
      await inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        signIn(await staff(db, A, "finance"));
        const said = new Set<string>();

        for (const query of [
          `legalEntityId=${B.entity}`,
          `legalEntityId=${randomUUID()}`,
          "legalEntityId=%27%20OR%201%3D1",
          `legalEntityId=${A.entity}&legalEntityId=${B.entity}`,
          `tenantId=${B.tenant}`,
          "capability=field_accounts.view",
        ]) {
          const response = await read(`?${query}`);
          expect(response.status, query).toBe(404);
          const body = readRow(await response.json());
          said.add(JSON.stringify({ ...body, requestId: "requestId" in body }));
        }

        expect([...said]).toHaveLength(1);
      });
    });

    it("stops everyone without the right at the route, before any database call", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const sessions = scopedClient.mock.calls.length;
        signIn(await staff(db, org, "development"), "development");
        expect((await read()).status).toBe(403);

        for (const kind of ["missionary", "donor"] as const) {
          const who = await signedUp(db, org.tenant, kind);
          signedIn = who;
          requests.select({
            ...fieldAccountCallerOf(who, "development"),
            role: kind,
            staffRole: null,
          });
          expect((await read()).status, kind).toBe(403);
        }

        requests.select(null);
        expect((await read()).status).toBe(401);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });

    it("runs the rollback, which leaves every other right as it was, and applies again", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const administrator = await staff(db, org, "admin");

        const rightsOf = async (who: Staff) => {
          await role(db, null);

          const { rows } = await db.query<{ rights: string[] }>(
            "SELECT authz.assignment_capabilities($1) AS rights",
            [who.assignment],
          );

          return rows[0]?.rights ?? [];
        };

        for (const later of LATER_MIGRATIONS) {
          await db.query(insideOneTransaction(`rollback_${later}`));
        }

        const financeRights = await rightsOf(org.finance);
        const administratorRights = await rightsOf(administrator);

        const people = [
          { who: org.finance, held: financeRights },
          { who: administrator, held: administratorRights },
        ];

        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));

        for (const { who, held } of people) {
          expect(held).toContain("field_accounts.view");
          await expect(rightsOf(who)).resolves.toEqual(
            held.filter((right) => right !== "field_accounts.view"),
          );
        }

        const gone = await db.query<{ found: string | null }>(
          `SELECT coalesce(to_regprocedure('public.read_field_accounts_doorway(uuid,uuid)'),
                           to_regprocedure('tenant_guard.read_field_accounts_doorway(uuid,uuid)'))::text AS found`,
        );

        expect(gone.rows).toEqual([{ found: null }]);
        await db.query(insideOneTransaction(MIGRATION));
        await expect(rightsOf(org.finance)).resolves.toEqual(financeRights);
        await expect(
          fieldAccountsFor(db, org.finance).service.getDoorway({}),
        ).resolves.toMatchObject({ outcome: "found" });

        for (const later of redoing(LATER_MIGRATIONS.toReversed())) {
          await db.query(insideOneTransaction(later));
        }
      });
    });
  },
);
