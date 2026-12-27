import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  loadLegalEntityFacts,
  resolveProjection,
} from "../../../../packages/api/src/projection";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { fixture } from "../../packages/api/projection/fixtures";
import {
  addEntity,
  callDoorway,
  callerOf,
  effectsOf,
  oneEntityTenant,
  serviceFor,
} from "../issue-1041/accounting-doorway-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow } from "../issue-2681/postgres-result";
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
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  acceptAs,
  changeStaffRole,
  changed,
  endAssignment,
  entitiesInWorker,
  grantsOf,
  lastRoleChange,
  login,
  scopeAudits,
  setScope,
  staffRow,
} from "./assignment-legal-entities-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const MORE_THAN_ONE = { outcome: "blocked", reason: "multi_entity_not_ready" };

const start = (legalEntityId?: string) => ({
  expectedRevision: 0,
  commandId: randomUUID(),
  ...(legalEntityId !== undefined && { legalEntityId }),
});

const quiet = (entity: string) => ({
  scope: "legal_entity",
  legal_entity_id: entity,
  granted_by: null,
  live: true,
  withdrawn_by: null,
});

function backfill() {
  const migration = readFileSync(
    "supabase/migrations/20270276100000_al3581_assignment_legal_entities.sql",
    "utf-8",
  );

  const statement =
    /^INSERT INTO authz\.assignment_legal_entity_grants[\s\S]*?DO NOTHING;$/m.exec(
      migration,
    );

  if (!statement) {
    throw new Error("The migration has no backfill");
  }

  return statement[0];
}

type Committed = { tenants: string[]; users: string[] };

const committed: Committed = { tenants: [], users: [] };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3581: which Legal Entities a staff assignment may act in",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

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

    async function limitedToFirst() {
      const org = await oneEntityTenant(db);
      const admin = await staff(db, org, "admin");
      const second = await addEntity(db, org.tenant);

      return { ...org, admin, second };
    }

    async function factsOf(who: Staff) {
      const caller = callerOf(who, "finance");

      const client = createClient<Database>("http://database.test", "fixture", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: {
            "x-asym-tenant": who.tenant,
            "x-asym-assignment": who.assignment,
          },
          fetch: rpcFetch(caller, async (name) => {
            expect(name).toBe("current_assignment_legal_entities");

            const answer = await asCaller(
              db,
              who,
              "SELECT public.current_assignment_legal_entities() AS r",
            );

            return answer.ok
              ? { data: readRow(answer.rows[0]).r, error: null }
              : { data: null, error: { code: answer.code } };
          }),
        },
      });

      return await loadLegalEntityFacts(client, "assignment-v1");
    }

    describe("the quiet default", () => {
      it("gives every new staff assignment its organization's one entity, with no step and no audit row", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const admin = await staff(db, org, "admin");
          const invited = await acceptAs(db, admin, await login(db));

          for (const id of [
            org.finance.assignment,
            admin.assignment,
            invited,
          ]) {
            await expect(grantsOf(db, id)).resolves.toEqual([
              quiet(org.entity),
            ]);
          }

          await expect(scopeAudits(db, org.tenant)).resolves.toEqual([]);
          await expect(
            serviceFor(db, org.finance).service.getReadyForAccounting({}),
          ).resolves.toMatchObject({
            outcome: "found",
            doorway: { legalEntity: { id: org.entity } },
          });
        });
      });

      it("fills the active staff assignments the migration finds, and only those with one entity to have", async () => {
        await inTx(db, async () => {
          const one = await oneEntityTenant(db);
          const kept = await staff(db, one, "admin");
          await changed(db, kept, {
            membership: one.finance.assignment,
            scope: "all_legal_entities",
          });
          await changed(db, kept, {
            membership: one.finance.assignment,
            scope: "all_legal_entities",
            granted: false,
          });
          const { A } = await seedTwoTenants(db);
          const among = await staff(db, A, "finance");
          const { user } = await login(db);
          const ended = await staffRow(db, one.tenant, user, { active: false });
          const before = await grantsOf(db, one.finance.assignment);
          await db.query(
            "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
            [kept.assignment],
          );

          await db.query(backfill());

          await expect(grantsOf(db, kept.assignment)).resolves.toEqual([
            quiet(one.entity),
          ]);
          await expect(grantsOf(db, one.finance.assignment)).resolves.toEqual(
            before,
          );
          await expect(grantsOf(db, among.assignment)).resolves.toEqual([]);
          await expect(grantsOf(db, ended)).resolves.toEqual([]);
        });
      });

      it("chooses nothing where there is no entity, where there are two, for a donor, or for an ended assignment", async () => {
        await inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const among = await staff(db, A, "finance");
          await expect(grantsOf(db, among.assignment)).resolves.toEqual([]);

          const tenant = randomUUID();
          await db.query(
            "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Empty', $1::uuid::text)",
            [tenant],
          );
          const without = await staff(db, { tenant }, "finance");
          await expect(grantsOf(db, without.assignment)).resolves.toEqual([]);

          const org = await oneEntityTenant(db);
          const { user } = await login(db);
          const ended = await staffRow(db, org.tenant, user, { active: false });
          await expect(grantsOf(db, ended)).resolves.toEqual([]);

          const donor = await db.query<{ id: string }>(
            "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true) RETURNING id",
            [user, org.tenant],
          );

          await expect(grantsOf(db, donor.rows[0]?.id ?? "")).resolves.toEqual(
            [],
          );

          await db.query(
            "UPDATE authz.memberships SET is_active = true, revoked_at = NULL WHERE id = $1",
            [ended],
          );
          await expect(grantsOf(db, ended)).resolves.toEqual([
            quiet(org.entity),
          ]);
        });
      });

      it("gives the staff an organization already has its first entity, and never its second", async () => {
        await inTx(db, async () => {
          const tenant = randomUUID();
          await role(db, null);
          await db.query(
            "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Empty', $1::uuid::text)",
            [tenant],
          );

          const early = await staff(db, { tenant }, "finance");
          const left = await staff(db, { tenant }, "finance");
          await db.query(
            "UPDATE authz.memberships SET is_active = false WHERE id = $1",
            [left.assignment],
          );
          const first = await addEntity(db, tenant);
          await addEntity(db, tenant);
          await expect(grantsOf(db, early.assignment)).resolves.toEqual([
            quiet(first),
          ]);
          await expect(grantsOf(db, left.assignment)).resolves.toEqual([]);
        });
      });

      it("leaves a withdrawn entity withdrawn when the assignment ends and is accepted again", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const admin = await staff(db, org, "admin");
          const person = await login(db);
          const membership = await acceptAs(db, admin, person);
          await changed(db, admin, {
            membership,
            entity: org.entity,
            granted: false,
          });
          const before = await grantsOf(db, membership);

          await db.query(
            "UPDATE authz.memberships SET is_active = false WHERE id = $1",
            [membership],
          );
          await expect(acceptAs(db, admin, person)).resolves.toBe(membership);
          await expect(grantsOf(db, membership)).resolves.toEqual(before);
          expect(before).toMatchObject([{ live: false }]);
        });
      });

      it("keeps each person's entities as they were when their role changes to a new or an earlier assignment", async () => {
        await inTx(db, async () => {
          const { admin, finance, entity, second } = await limitedToFirst();
          await changed(db, admin, {
            membership: finance.assignment,
            entity: second,
          });
          await changed(db, admin, {
            membership: finance.assignment,
            entity,
            granted: false,
          });

          const moved = await changeStaffRole(
            db,
            admin,
            finance.assignment,
            "development",
          );

          expect(moved).not.toBe(finance.assignment);
          await expect(
            entitiesInWorker(db, admin.tenant, moved),
          ).resolves.toEqual([second]);

          await changed(db, admin, {
            membership: moved,
            entity: second,
            granted: false,
          });
          await expect(
            changeStaffRole(db, admin, moved, "finance"),
          ).resolves.toBe(finance.assignment);
          await expect(
            entitiesInWorker(db, admin.tenant, finance.assignment),
          ).resolves.toEqual([]);
        });
      });

      it("does not give a withdrawn entity back through a role change in a one-entity organization", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const admin = await staff(db, org, "admin");
          await changed(db, admin, {
            membership: org.finance.assignment,
            entity: org.entity,
            granted: false,
          });

          const moved = await changeStaffRole(
            db,
            admin,
            org.finance.assignment,
            "development",
          );

          await expect(
            entitiesInWorker(db, org.tenant, moved),
          ).resolves.toEqual([]);
        });
      });

      it.each(["legal_entity", "all_legal_entities"] as const)(
        "gives an earlier assignment only what the present one holds when it ended with another %s",
        async (scope) => {
          await inTx(db, async () => {
            const { admin, finance, entity, second, tenant } =
              await limitedToFirst();

            const earlier = await staffRow(db, tenant, finance.user, {
              active: true,
              staffRole: "development",
            });

            const extra = scope === "legal_entity" ? second : null;
            await changed(db, admin, {
              membership: earlier,
              scope,
              entity: extra,
            });
            await endAssignment(db, admin, earlier);

            await expect(
              changeStaffRole(db, admin, finance.assignment, "development"),
            ).resolves.toBe(earlier);
            await expect(
              entitiesInWorker(db, tenant, earlier),
            ).resolves.toEqual([entity]);
            await expect(lastRoleChange(db, tenant)).resolves.toMatchObject({
              withdrawn_legal_entities: [{ scope, legal_entity_id: extra }],
            });
          });
        },
      );
    });

    describe("a withdrawal and the person's other assignments", () => {
      it("keeps a withdrawn entity away when the person is invited back to an earlier role", async () => {
        await inTx(db, async () => {
          const { admin, entity, second, tenant } = await limitedToFirst();
          const person = await login(db);
          const earlier = await acceptAs(db, admin, person);
          await changed(db, admin, { membership: earlier, entity });
          await changed(db, admin, { membership: earlier, entity: second });

          const present = await changeStaffRole(
            db,
            admin,
            earlier,
            "development",
          );

          await changed(db, admin, {
            membership: present,
            entity: second,
            granted: false,
          });

          await expect(acceptAs(db, admin, person)).resolves.toBe(earlier);
          await expect(entitiesInWorker(db, tenant, earlier)).resolves.toEqual([
            entity,
          ]);
          await expect(entitiesInWorker(db, tenant, present)).resolves.toEqual([
            entity,
          ]);
          await expect(scopeAudits(db, tenant)).resolves.toContainEqual(
            expect.objectContaining({
              action: "assignment_legal_entity_withdrawn",
              resource_id: present,
              details: {
                reason: "Year-end cover",
                assignment_id: admin.assignment,
                target_user_id: person.user,
                scope: "legal_entity",
                legal_entity_id: second,
                ended_assignment_ids: [earlier],
              },
            }),
          );
        });
      });

      it("keeps the only entity away in a one-entity organization", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const admin = await staff(db, org, "admin");
          const person = await login(db);
          const earlier = await acceptAs(db, admin, person);

          const present = await changeStaffRole(
            db,
            admin,
            earlier,
            "development",
          );

          await changed(db, admin, {
            membership: present,
            entity: org.entity,
            granted: false,
          });

          await expect(acceptAs(db, admin, person)).resolves.toBe(earlier);
          await expect(
            entitiesInWorker(db, org.tenant, earlier),
          ).resolves.toEqual([]);
        });
      });

      it.each([true, false])(
        "takes All entities from an ended assignment when one entity is withdrawn by name (held now: %s)",
        async (held) => {
          await inTx(db, async () => {
            const { admin, entity, second, tenant } = await limitedToFirst();
            const person = await login(db);
            const earlier = await acceptAs(db, admin, person);
            await changed(db, admin, { membership: earlier, entity });
            await changed(db, admin, {
              membership: earlier,
              scope: "all_legal_entities",
            });

            const present = await staffRow(db, tenant, person.user, {
              active: true,
              staffRole: "development",
            });

            await changed(db, admin, {
              membership: present,
              entity: held ? second : entity,
            });
            await endAssignment(db, admin, earlier);

            const withdrawal = {
              membership: present,
              entity: second,
              granted: false,
            };

            await expect(changed(db, admin, withdrawal)).resolves.toMatchObject(
              { changed: true },
            );
            await expect(changed(db, admin, withdrawal)).resolves.toMatchObject(
              { changed: false },
            );

            await expect(acceptAs(db, admin, person)).resolves.toBe(earlier);
            await expect(
              entitiesInWorker(db, tenant, earlier),
            ).resolves.toEqual([entity]);
          });
        },
      );

      it("leaves the entities of the person's other live assignment, and of other people, alone", async () => {
        await inTx(db, async () => {
          const { admin, finance, entity, second, tenant } =
            await limitedToFirst();

          const other = await staffRow(db, tenant, finance.user, {
            active: true,
            staffRole: "development",
          });

          const colleague = await login(db);
          const left = await acceptAs(db, admin, colleague);

          for (const membership of [finance.assignment, other, left]) {
            await changed(db, admin, { membership, entity: second });
          }

          await endAssignment(db, admin, left);
          const before = await grantsOf(db, left);
          await changed(db, admin, {
            membership: finance.assignment,
            entity: second,
            granted: false,
          });

          await expect(
            entitiesInWorker(db, tenant, finance.assignment),
          ).resolves.toEqual([entity]);
          await expect(entitiesInWorker(db, tenant, other)).resolves.toEqual([
            second,
          ]);
          await expect(grantsOf(db, left)).resolves.toEqual(before);
        });
      });
    });

    describe("the Accounting doorway", () => {
      it("answers an assignment limited to A about B exactly as about an entity that does not exist, with no effect", async () => {
        await inTx(db, async () => {
          const { finance, entity, second, tenant } = await limitedToFirst();
          const { service } = serviceFor(db, finance);
          const unknown = randomUUID();

          for (const id of [second, unknown]) {
            await expect(
              service.getReadyForAccounting({ legalEntityId: id }),
            ).resolves.toEqual(NOT_FOUND);
            await expect(service.startSetup(start(id))).resolves.toEqual(
              NOT_FOUND,
            );
          }

          const said = async (id: string) =>
            await callDoorway(db, finance, "read_accounting_doorway", {
              p_tenant_id: tenant,
              p_legal_entity_id: id,
            });

          await expect(said(second)).resolves.toEqual(await said(unknown));
          await expect(effectsOf(db, [{ tenant }])).resolves.toEqual({
            roots: 0,
            audits: 0,
          });
          await expect(
            service.getReadyForAccounting({ legalEntityId: entity }),
          ).resolves.toEqual(MORE_THAN_ONE);
        });
      });

      it("never shows a limited assignment the setup another entity started", async () => {
        await inTx(db, async () => {
          const { finance, admin, entity, second, tenant } =
            await limitedToFirst();

          await role(db, null);
          await db.query(
            `INSERT INTO public.accounting_roots (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
             VALUES ($1, $2, gen_random_uuid(), gen_random_uuid(), gen_random_uuid())`,
            [tenant, second],
          );
          const { service } = serviceFor(db, finance);
          await expect(service.getReadyForAccounting({})).resolves.toEqual(
            MORE_THAN_ONE,
          );
          await expect(
            service.getReadyForAccounting({ legalEntityId: second }),
          ).resolves.toEqual(NOT_FOUND);

          await changed(db, admin, {
            membership: finance.assignment,
            entity: second,
          });
          await changed(db, admin, {
            membership: finance.assignment,
            entity,
            granted: false,
          });
          await expect(
            service.getReadyForAccounting({}),
          ).resolves.toMatchObject({
            doorway: { legalEntity: { id: second } },
          });
          await expect(
            service.getReadyForAccounting({ legalEntityId: entity }),
          ).resolves.toEqual(NOT_FOUND);
        });
      });

      it("refuses an assignment with no entity, named or not, and infers none", async () => {
        await inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const { service } = serviceFor(db, await staff(db, A, "finance"));

          for (const id of [undefined, A.entity, A.otherEntity]) {
            const named = id === undefined ? {} : { legalEntityId: id };
            await expect(service.getReadyForAccounting(named)).resolves.toEqual(
              NOT_FOUND,
            );
            await expect(service.startSetup(start(id))).resolves.toEqual(
              NOT_FOUND,
            );
          }

          await expect(effectsOf(db, [A])).resolves.toEqual({
            roots: 0,
            audits: 0,
          });
        });
      });

      it("opens nothing for an assignment that holds the entity but not the capability", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const admin = await staff(db, org, "admin");
          const other = await staff(db, org, "development");
          await changed(db, admin, {
            membership: other.assignment,
            scope: "all_legal_entities",
          });

          const { service } = serviceFor(db, other);
          await expect(service.getReadyForAccounting({})).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(service.startSetup(start())).resolves.toEqual(NOT_FOUND);
        });
      });

      it("refuses the next request after a withdrawal and admits the next one after a new grant", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const admin = await staff(db, org, "admin");
          const { service } = serviceFor(db, org.finance);

          const change = {
            membership: org.finance.assignment,
            entity: org.entity,
          };

          await expect(
            service.getReadyForAccounting({}),
          ).resolves.toMatchObject({ outcome: "found" });
          await changed(db, admin, { ...change, granted: false });
          await expect(service.getReadyForAccounting({})).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(service.startSetup(start())).resolves.toEqual(NOT_FOUND);
          await changed(db, admin, change);
          await expect(service.startSetup(start())).resolves.toMatchObject({
            outcome: "applied",
          });
        });
      });

      it("refuses a start that was waiting while the entity was withdrawn, with no effect", async () => {
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        await Promise.all([s1.connect(), s2.connect()]);
        const org = await oneEntityTenant(db);
        const admin = await staff(db, org, "admin");
        committed.tenants.push(org.tenant);
        committed.users.push(org.finance.user, admin.user);

        try {
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          const pid = await pidOf(s2);
          await changed(s1, admin, {
            membership: org.finance.assignment,
            entity: org.entity,
            granted: false,
          });

          const waiting = callDoorway(
            s2,
            org.finance,
            "start_accounting_setup",
            {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
              p_expected_revision: 0,
              p_command_id: randomUUID(),
              p_correlation_id: randomUUID(),
            },
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual({ outcome: "not_found" });
          await s2.query("COMMIT");
          await expect(effectsOf(db, [org])).resolves.toMatchObject({
            roots: 0,
          });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      });
    });

    describe("All entities", () => {
      it("covers the organization's entities at the moment of use, a later one included, and no other organization's", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const admin = await staff(db, org, "admin");
          const { B } = await seedTwoTenants(db);
          const { assignment } = org.finance;
          await changed(db, admin, {
            membership: assignment,
            scope: "all_legal_entities",
          });
          await expect(
            entitiesInWorker(db, org.tenant, assignment),
          ).resolves.toEqual([org.entity]);

          const second = await addEntity(db, org.tenant);
          await expect(
            entitiesInWorker(db, org.tenant, assignment),
          ).resolves.toEqual([org.entity, second].sort());
          await expect(
            entitiesInWorker(db, org.tenant, admin.assignment),
          ).resolves.toEqual([org.entity]);
          await expect(
            serviceFor(db, org.finance).service.getReadyForAccounting({
              legalEntityId: B.entity,
            }),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            serviceFor(db, org.finance).service.getReadyForAccounting({
              legalEntityId: second,
            }),
          ).resolves.toEqual(MORE_THAN_ONE);
        });
      });

      it("is taken back as one grant, which leaves the entities given by name", async () => {
        await inTx(db, async () => {
          const { admin, finance, entity, second, tenant } =
            await limitedToFirst();

          const membership = finance.assignment;
          const all = { membership, scope: "all_legal_entities" } as const;
          await changed(db, admin, all);
          await expect(
            entitiesInWorker(db, tenant, membership),
          ).resolves.toEqual([entity, second].sort());

          const masked = await setScope(db, admin, {
            membership,
            entity,
            granted: false,
          });

          expect(masked.code).toBe("22023");
          await changed(db, admin, { ...all, granted: false });
          await expect(
            entitiesInWorker(db, tenant, membership),
          ).resolves.toEqual([entity]);
        });
      });
    });

    describe("queued work", () => {
      it("finds no entity for the assignment once the entity is withdrawn, the assignment ends or another organization asks", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const admin = await staff(db, org, "admin");
          const { A } = await seedTwoTenants(db);
          const { assignment } = org.finance;
          await expect(
            entitiesInWorker(db, org.tenant, assignment),
          ).resolves.toEqual([org.entity]);
          await expect(
            entitiesInWorker(db, A.tenant, assignment),
          ).resolves.toEqual([]);

          await changed(db, admin, {
            membership: assignment,
            entity: org.entity,
            granted: false,
          });
          await expect(
            entitiesInWorker(db, org.tenant, assignment),
          ).resolves.toEqual([]);

          await db.query(
            "UPDATE authz.memberships SET is_active = false WHERE id = $1",
            [admin.assignment],
          );
          await expect(
            entitiesInWorker(db, org.tenant, admin.assignment),
          ).resolves.toEqual([]);
        });
      });
    });

    describe("the command", () => {
      it("records who gave and took back which entity, once for each change", async () => {
        await inTx(db, async () => {
          const { admin, finance, second, tenant } = await limitedToFirst();
          const membership = finance.assignment;
          const change = { membership, entity: second };
          await expect(changed(db, admin, change)).resolves.toEqual({
            changed: true,
            tenant_id: tenant,
            membership_id: membership,
            scope: "legal_entity",
            legal_entity_id: second,
            is_granted: true,
          });
          await expect(changed(db, admin, change)).resolves.toMatchObject({
            changed: false,
            is_granted: true,
          });
          await changed(db, admin, {
            ...change,
            granted: false,
            reason: "  Cover ended  ",
          });
          await expect(
            changed(db, admin, { ...change, granted: false }),
          ).resolves.toMatchObject({ changed: false, is_granted: false });

          const details = {
            assignment_id: admin.assignment,
            target_user_id: finance.user,
            scope: "legal_entity",
            legal_entity_id: second,
          };

          const record = {
            user_id: admin.user,
            resource_type: "membership",
            resource_id: membership,
          };

          const audits = await scopeAudits(db, tenant);
          expect(audits).toHaveLength(2);
          expect(audits).toEqual(
            expect.arrayContaining([
              {
                ...record,
                action: "assignment_legal_entity_granted",
                details: { ...details, reason: "Year-end cover" },
              },
              {
                ...record,
                action: "assignment_legal_entity_withdrawn",
                details: { ...details, reason: "Cover ended" },
              },
            ]),
          );
          await expect(grantsOf(db, membership)).resolves.toContainEqual({
            scope: "legal_entity",
            legal_entity_id: second,
            granted_by: admin.user,
            live: false,
            withdrawn_by: admin.user,
          });
        });
      });

      it("refuses every caller, target and value it should, and writes nothing", async () => {
        await inTx(db, async () => {
          const { admin, finance, entity, second, tenant } =
            await limitedToFirst();

          const { B } = await seedTwoTenants(db);
          const adminB = await staff(db, B, "admin");
          const ended = await staff(db, { tenant }, "development");
          const operator = await staff(db, { tenant }, "development");
          const { user } = await login(db);
          await db.query(
            "UPDATE authz.memberships SET is_active = false WHERE id = $1",
            [ended.assignment],
          );
          await db.query(
            "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'acceptance-fixture', 'AL-3581')",
            [operator.user],
          );

          const donor = await db.query<{ id: string }>(
            "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true) RETURNING id",
            [user, tenant],
          );

          const membership = finance.assignment;
          const good = { membership, entity: second };
          const before = await grantsOf(db, membership);

          const refusals = [
            [finance, { ...good, membership: admin.assignment }, "42501"],
            [adminB, { ...good, tenant }, "42501"],
            [adminB, good, "P0002"],
            [admin, { ...good, membership: admin.assignment }, "42501"],
            [admin, { ...good, membership: operator.assignment }, "42501"],
            [admin, { ...good, membership: ended.assignment }, "P0002"],
            [admin, { ...good, membership: donor.rows[0]?.id ?? "" }, "P0002"],
            [admin, { ...good, membership: adminB.assignment }, "P0002"],
            [admin, { ...good, membership: randomUUID() }, "P0002"],
            [admin, { ...good, entity: B.entity }, "P0002"],
            [admin, { ...good, entity: randomUUID() }, "P0002"],
            [admin, { membership }, "22023"],
            [admin, { ...good, scope: "all_legal_entities" }, "22023"],
            [admin, { ...good, scope: null }, "22023"],
            [admin, { ...good, granted: null }, "22023"],
            [admin, { ...good, reason: "  " }, "22023"],
            [admin, { ...good, reason: null }, "22023"],
          ] as const;

          for (const [who, change, code] of refusals) {
            const answer = await setScope(db, who, change);
            expect(answer.code, JSON.stringify(change)).toBe(code);
          }

          const foreign = await setScope(db, admin, {
            ...good,
            entity: B.entity,
          });

          const unknown = await setScope(db, admin, {
            ...good,
            entity: randomUUID(),
          });

          expect(foreign.message).toBe(unknown.message);
          await expect(grantsOf(db, membership)).resolves.toEqual(before);
          expect(before).toEqual([quiet(entity)]);
          await expect(scopeAudits(db, tenant)).resolves.toEqual([]);
          await expect(scopeAudits(db, B.tenant)).resolves.toEqual([]);
        });
      });

      it("needs a fresh staff proof, as a role change does", async () => {
        await inTx(db, async () => {
          const { admin, finance, second } = await limitedToFirst();

          const first = await setScope(db, admin, {
            membership: finance.assignment,
            entity: second,
          });

          expect(first.ok).toBe(true);
          await role(db, null);
          await db.query(
            "CREATE OR REPLACE FUNCTION private.staff_proof_is_fresh(p_tenant_id uuid, p_user_id uuid, p_session_id uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false'",
          );

          const stale = await setScope(db, admin, {
            membership: finance.assignment,
            entity: second,
            granted: false,
          });

          expect(stale).toMatchObject({
            code: "42501",
            hint: "FRESH_PROOF_REQUIRED",
          });
        });
      });

      it("lets a second administrator give back what was taken from the first, so nobody is locked out", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const one = await staff(db, org, "admin");
          const two = await staff(db, org, "admin");
          await changed(db, one, {
            membership: two.assignment,
            entity: org.entity,
            granted: false,
          });
          await changed(db, two, {
            membership: one.assignment,
            entity: org.entity,
            granted: false,
          });
          await changed(db, one, {
            membership: two.assignment,
            entity: org.entity,
          });
          await expect(
            entitiesInWorker(db, org.tenant, two.assignment),
          ).resolves.toEqual([org.entity]);
        });
      });
    });

    describe("the table", () => {
      it("cannot name another organization's entity or assignment, a stated entity beside All, or the same grant twice", async () => {
        await inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const inA = await staff(db, A, "finance");

          const insert = async (
            tenant: string,
            assignment: string,
            scope: string,
            entity: string | null,
          ) => {
            await role(db, null);

            return await attempt(
              db,
              "INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id) VALUES ($1, $2, $3, $4)",
              [tenant, assignment, scope, entity],
            );
          };

          const id = inA.assignment;
          await expect(
            insert(A.tenant, id, "legal_entity", B.entity),
          ).resolves.toMatchObject({
            code: "23503",
            constraint: "assignment_legal_entity_grants_same_tenant_entity_fk",
          });
          await expect(
            insert(B.tenant, id, "legal_entity", B.entity),
          ).resolves.toMatchObject({
            code: "23503",
            constraint:
              "assignment_legal_entity_grants_same_tenant_assignment_fk",
          });

          for (const [scope, entity] of [
            ["all_legal_entities", A.entity],
            ["legal_entity", null],
            ["everything", null],
          ] as const) {
            await expect(
              insert(A.tenant, id, scope, entity),
              scope,
            ).resolves.toMatchObject({ code: "23514" });
          }

          for (const [scope, entity] of [
            ["all_legal_entities", null],
            ["legal_entity", A.entity],
          ] as const) {
            expect((await insert(A.tenant, id, scope, entity)).ok).toBe(true);
            await expect(
              insert(A.tenant, id, scope, entity),
              scope,
            ).resolves.toMatchObject({ code: "23505" });
          }
        });
      });

      it("is written by no request role and shown to a signed-in person only for the assignment in use", async () => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          await staff(db, org, "admin");
          const table = "authz.assignment_legal_entity_grants";

          const writes = [
            `INSERT INTO ${table} (tenant_id, assignment_id, scope) VALUES ('${org.tenant}', '${org.finance.assignment}', 'all_legal_entities')`,
            `UPDATE ${table} SET withdrawn_at = NULL`,
            `DELETE FROM ${table}`,
          ];

          for (const sql of [`SELECT * FROM ${table}`, ...writes]) {
            for (const name of ["anon", "service_role"]) {
              await role(db, name);
              expect((await attempt(db, sql)).code, `${name}: ${sql}`).toBe(
                "42501",
              );
            }
          }

          for (const sql of writes) {
            expect((await asCaller(db, org.finance, sql)).code, sql).toBe(
              "42501",
            );
          }

          await role(db, "tenant_guard");
          expect((await attempt(db, `DELETE FROM ${table}`)).code).toBe(
            "42501",
          );

          const own = await asCaller(
            db,
            org.finance,
            `SELECT assignment_id FROM ${table}`,
          );

          expect(own.rows).toEqual([{ assignment_id: org.finance.assignment }]);
        });
      });
    });

    describe("the facts for the projection's entity check", () => {
      const shown = (
        ids: Awaited<ReturnType<typeof factsOf>>,
        entity: string,
      ) => {
        const input = fixture();

        return resolveProjection({
          ...input,
          row: { ...input.row, legal_entity_id: entity },
          auth: { ...input.auth, legalEntities: ids },
          scope: {
            ...input.scope,
            legalEntity: {
              kind: "applicable",
              entityId: entity,
              scopeRevision: ids.revision,
            },
          },
        }).kind;
      };

      it("admits a row of A and refuses a row of B, and admits neither after the withdrawal", async () => {
        await inTx(db, async () => {
          const { admin, finance, entity, second } = await limitedToFirst();
          const facts = await factsOf(finance);
          expect(facts).toEqual({
            revision: "assignment-v1",
            currentRevision: "assignment-v1",
            ids: [entity],
          });
          expect(shown(facts, entity)).toBe("allowed");
          expect(shown(facts, second)).toBe("refused");

          await changed(db, admin, {
            membership: finance.assignment,
            entity,
            granted: false,
          });
          const after = await factsOf(finance);
          expect(after.ids).toEqual([]);
          expect(shown(after, entity)).toBe("refused");
        });
      });

      it("resolves All entities to their ids and gives none to a donor or an ended assignment", async () => {
        await inTx(db, async () => {
          const { admin, finance, entity, second, tenant } =
            await limitedToFirst();

          await changed(db, admin, {
            membership: finance.assignment,
            scope: "all_legal_entities",
          });
          const facts = await factsOf(finance);
          expect([...facts.ids].sort()).toEqual([entity, second].sort());

          const { user } = await login(db);

          const donor = await db.query<{ id: string }>(
            "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true) RETURNING id",
            [user, tenant],
          );

          const asDonor = await asCaller(
            db,
            { user, tenant, assignment: donor.rows[0]?.id ?? "" },
            "SELECT public.current_assignment_legal_entities() AS r",
          );

          expect(asDonor.rows).toEqual([{ r: [] }]);
          await db.query(
            "UPDATE authz.memberships SET is_active = false WHERE id = $1",
            [finance.assignment],
          );
          expect((await factsOf(finance)).ids).toEqual([]);
        });
      });
    });
  },
);
