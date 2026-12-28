import { readRequiredRow } from "../../../fixtures/pg-results";
import type { Arguments } from "../issue-2552/harness";
import { callAs } from "../issue-2557/real-world";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ADMIN_URL } from "../issue-2678/harness";
import { createAsStaff, personOf, valuesOf } from "../issue-620/harness";
import { A, B, household, kindOf, migrated, party, worker } from "./harness";
import {
  audit,
  command,
  createHousehold,
  future,
  idOf,
  invalid,
  refused,
  staff,
  start,
  writesNothing,
} from "./commands";

describe.skipIf(!ADMIN_URL)("AL-570 staff households", () => {
  const { db, rollback } = migrated();

  it.each([A, B])(
    "creates a household and documents members once in %s",
    (tenant) =>
      rollback(async () => {
        const person = await party(db, null, tenant);
        const operation = randomUUID();

        const values = {
          name: "  A family  ",
          head_party_id: person,
          include_in_name: false,
          members: [
            {
              party_id: person,
              role: "partner",
              started_at: start,
              include_in_greeting: false,
            },
          ],
        };

        const create = () => createHousehold(db, [], values, operation, tenant);
        const id = idOf(await create(), "householdId");
        await expect(kindOf(db, person)).resolves.toMatchObject([
          { party_kind: "person", party_kind_source: "staff" },
        ]);
        await expect(kindOf(db, id)).resolves.toMatchObject([
          { party_kind: "household", party_kind_source: "staff" },
        ]);
        expect(
          (await db.query("select id from donors where party_id=$1", [id]))
            .rows,
        ).toEqual([]);

        const { rows } = await db.query<{ id: string }>(
          "select id from household_members where household_id=$1 and member_party_id=$2",
          [id, person],
        );

        expect(rows).toHaveLength(1);
        await audit(
          db,
          id,
          "household.create",
          {
            display_name: "A family",
            head_party_id: person,
            include_in_name: false,
            include_in_greeting: true,
          },
          null,
          "crm_record",
          tenant,
        );
        await audit(
          db,
          person,
          "party.kind_set",
          { party_kind: "person" },
          { party_kind: null },
          "crm_record",
          tenant,
        );
        await audit(
          db,
          readRequiredRow(rows[0]).id,
          "household.member_add",
          {
            household_id: id,
            member_party_id: person,
            role: "partner",
            include_in_name: true,
            include_in_greeting: false,
            started_at: start,
          },
          null,
          "crm_record",
          tenant,
        );
        expect(
          (
            await db.query(
              "select party_id from crm_person_receipts where tenant_id=$1 and identity=$2",
              [tenant, `crm/${operation}`],
            )
          ).rows,
        ).toEqual([{ party_id: id }]);
        await writesNothing(db, async () => {
          await expect(create()).resolves.toEqual({
            outcome: "added",
            householdId: id,
            repeated: true,
            state: "present",
          });
          await expect(
            createHousehold(db, [person], {}, operation, tenant),
          ).resolves.toEqual(refused("identity_used"));
        });
      }),
  );

  it("keeps a restricted worker's identity out of the household and its history", () =>
    rollback(async () => {
      const person = await party(db);
      await db.query(
        "update parties set security_level='restricted',security_level_source='manual',public_alias='Alias' where id=$1",
        [person],
      );
      await db.query(worker, [person, A]);
      await db.query(
        "insert into donors(tenant_id,party_id,email) values($1,$2,'private@example.test')",
        [A, person],
      );

      const id = idOf(
        await createHousehold(db, [], {
          members: [{ party_id: person, started_at: start }],
        }),
        "householdId",
      );

      const membership = readRequiredRow(
        (
          await db.query<{ id: string }>(
            "select id from household_members where household_id=$1",
            [id],
          )
        ).rows[0],
      );

      await audit(db, id, "household.create", {
        display_name: "The family",
        head_party_id: null,
        include_in_name: true,
        include_in_greeting: true,
      });
      await audit(db, membership.id, "household.member_add", {
        household_id: id,
        member_party_id: person,
        role: null,
        include_in_name: true,
        include_in_greeting: true,
        started_at: start,
      });
      expect(
        (await db.query("select display_name from parties where id=$1", [id]))
          .rows,
      ).toEqual([{ display_name: "The family" }]);
      expect(
        (
          await db.query(
            "select operation from crm_audit_events where resource_id=any($1::uuid[]) order by operation",
            [[person, id, membership.id]],
          )
        ).rows,
      ).toEqual([
        { operation: "household.create" },
        { operation: "household.member_add" },
      ]);
    }));

  it("records a new CRM person as staff and reserves the identity across kinds", () =>
    rollback(async () => {
      const operation = randomUUID();

      const person = personOf(
        await createAsStaff(
          db,
          await staff(db),
          valuesOf({ first_name: "One" }),
          operation,
        ),
      ).personId;

      await expect(kindOf(db, person)).resolves.toMatchObject([
        { party_kind: "person", party_kind_source: "staff" },
      ]);
      await expect(
        createHousehold(db, [person], {}, operation),
      ).resolves.toEqual(refused("identity_used"));
    }));

  it("rejects malformed households before writing and lets staff reuse the operation", () =>
    rollback(async () => {
      const person = await party(db);
      const operation = randomUUID();
      const member = { party_id: person };
      await writesNothing(db, async () => {
        const cases: Arguments[] = [
          { name: " " },
          { name: null },
          { name: 3 },
          { name: "a".repeat(201) },
          { alias: "x" },
          { include_in_name: null },
          { include_in_greeting: "true" },
          { head_party_id: "bad" },
          { members: null },
          { members: [] },
          { members: [null] },
          { members: [{}, member] },
          { members: [member, member] },
          {
            members: Array.from({ length: 51 }, () => ({
              party_id: randomUUID(),
            })),
          },
          ...Array.of<Arguments>(
            { role: "head" },
            { role: 5 },
            { party_id: "bad" },
            { started_at: "bad" },
            { started_at: future },
            { include_in_greeting: 1 },
            { other: true },
          ).map((v) => ({ members: [{ ...member, ...v }] })),
        ];

        for (const values of cases) {
          await expect(
            createHousehold(db, [person], values, operation),
            JSON.stringify(values),
          ).resolves.toEqual(invalid);
        }

        await expect(
          command(db, "create_crm_household", {
            p_operation_id: null,
            p_household: { name: "Family", members: [member] },
          }),
        ).resolves.toEqual(invalid);
      });
      idOf(await createHousehold(db, [person], {}, operation), "householdId");
    }));

  it("checks the last of five members and the proposed head before creating anything", () =>
    rollback(async () => {
      const people: string[] = [];

      for (let n = 0; n < 4; n++) {
        people.push(await party(db));
      }

      const wrong = await party(db, "org");
      const missing = await party(db, null, B);
      const archived = await party(db);
      await db.query(
        "update parties set lifecycle_status='archived' where id=$1",
        [archived],
      );
      const other = await party(db, "person");
      const held = idOf(await createHousehold(db, [other]), "householdId");
      await writesNothing(db, async () => {
        for (const [id, code] of [
          [wrong, "not_a_person"],
          [archived, "record_closed"],
          [missing, "not_found"],
          [randomUUID(), "not_found"],
        ] as const) {
          await expect(createHousehold(db, [...people, id])).resolves.toEqual(
            refused(code, id),
          );
        }

        await expect(
          createHousehold(db, people, { head_party_id: other }),
        ).resolves.toEqual(refused("head_not_a_member", other));
        await expect(createHousehold(db, [...people, other])).resolves.toEqual({
          ...refused("already_in_household", other),
          householdId: held,
        });
      });
    }));

  it("changes only the requested household fields and requires an open head", () =>
    rollback(async () => {
      const member = await party(db);
      const id = idOf(await createHousehold(db, [member]), "householdId");

      const update = (values: Arguments, householdId = id) =>
        command(db, "update_crm_household", {
          p_household_id: householdId,
          p_values: values,
        });

      const fields = {
        name: "  New  ",
        head_party_id: member,
        include_in_greeting: false,
        include_in_name: true,
      };

      await expect(update(fields)).resolves.toEqual({ outcome: "changed" });
      await audit(
        db,
        id,
        "household.update",
        {
          display_name: "New",
          head_party_id: member,
          include_in_greeting: false,
        },
        {
          display_name: "The family",
          head_party_id: null,
          include_in_greeting: true,
        },
      );
      await writesNothing(db, async () => {
        await expect(update(fields)).resolves.toEqual({ outcome: "unchanged" });

        const cases: Arguments[] = [
          {},
          { name: null },
          { name: "   " },
          { name: "a".repeat(201) },
          { include_in_name: "true" },
          { include_in_greeting: null },
          { head_party_id: "bad" },
          { members: true },
        ];

        for (const values of cases) {
          await expect(update(values)).resolves.toEqual(invalid);
        }

        await expect(update(fields, member)).resolves.toEqual(
          refused("not_a_household"),
        );
        await expect(update({ head_party_id: id })).resolves.toEqual(
          refused("not_a_person", id),
        );
      });
      await expect(update({ head_party_id: null })).resolves.toEqual({
        outcome: "changed",
      });
      expect(
        (
          await db.query("select head_party_id from households where id=$1", [
            id,
          ])
        ).rows,
      ).toEqual([{ head_party_id: null }]);
    }));

  it("adds a member once, checking both records and the complete interval", () =>
    rollback(async () => {
      const person = await party(db);

      const id = idOf(
        await createHousehold(db, [await party(db)]),
        "householdId",
      );

      const add = (who: string, fields: Arguments = {}, house = id) =>
        command(db, "add_crm_household_member", {
          p_household_id: house,
          p_person_id: who,
          ...fields,
        });

      const membershipId = idOf(
        await add(person, {
          p_role: "child",
          p_include_in_name: false,
          p_started_at: start,
        }),
        "membershipId",
      );

      await audit(db, membershipId, "household.member_add", {
        household_id: id,
        member_party_id: person,
        role: "child",
        include_in_name: false,
        include_in_greeting: true,
        started_at: start,
      });
      await audit(
        db,
        person,
        "party.kind_set",
        { party_kind: "person" },
        { party_kind: null },
      );
      const other = await party(db, "person");
      const house = idOf(await createHousehold(db, [other]), "householdId");
      const former = await party(db, "person");
      await db.query(
        "insert into household_members(tenant_id,household_id,member_party_id,started_at,ended_at) values($1,$2,$3,'2021-01-01','2022-06-01')",
        [A, house, former],
      );
      await writesNothing(db, async () => {
        await expect(add(person)).resolves.toEqual({
          outcome: "unchanged",
          membershipId,
        });
        await expect(add(other)).resolves.toEqual({
          ...refused("already_in_household", other),
          householdId: house,
        });
        await expect(add(id)).resolves.toEqual(refused("not_a_person", id));
        await expect(add(former, {}, person)).resolves.toEqual(
          refused("not_a_household"),
        );
        await expect(add(former, { p_started_at: start })).resolves.toEqual(
          refused("dates_overlap", former),
        );
        await expect(
          createHousehold(db, [], {
            members: [{ party_id: former, started_at: start }],
          }),
        ).resolves.toEqual(refused("dates_overlap", former));

        const cases: Arguments[] = [
          { p_role: "head" },
          { p_include_in_name: null },
          { p_include_in_greeting: null },
          { p_started_at: future },
        ];

        for (const fields of cases) {
          await expect(add(former, fields)).resolves.toEqual(invalid);
        }
      });
      idOf(
        await add(former, { p_started_at: "2022-06-01T00:00:00Z" }),
        "membershipId",
      );
    }));

  it("ends a membership once, clears its head, and permits a replacement even after closing the first person", () =>
    rollback(async () => {
      const first = await party(db);
      const second = await party(db);

      const house = idOf(
        await createHousehold(db, [], {
          head_party_id: first,
          members: [
            { party_id: first, started_at: start },
            { party_id: second, started_at: start },
          ],
        }),
        "householdId",
      );

      const membership = async (id: string) =>
        readRequiredRow(
          (
            await db.query<{ id: string }>(
              "select id from household_members where member_party_id=$1",
              [id],
            )
          ).rows[0],
        ).id;

      const id = await membership(first);

      const finish = (p_ended_at: string, p_membership_id = id) =>
        command(db, "end_crm_household_member", {
          p_membership_id,
          p_ended_at,
        });

      const head = (head_party_id: string) =>
        command(db, "update_crm_household", {
          p_household_id: house,
          p_values: { head_party_id },
        });

      await writesNothing(db, async () => {
        for (const date of [start, "2001-01-01", future]) {
          await expect(finish(date)).resolves.toEqual(invalid);
        }
      });
      const date = "2023-01-01T00:00:00+00:00";
      await expect(finish(date)).resolves.toEqual({
        outcome: "changed",
        headCleared: true,
      });
      await audit(
        db,
        id,
        "household.member_end",
        { ended_at: date },
        { ended_at: null },
      );
      await audit(
        db,
        house,
        "household.update",
        { head_party_id: null },
        { head_party_id: first },
      );
      expect(
        (
          await db.query("select head_party_id from households where id=$1", [
            house,
          ])
        ).rows,
      ).toEqual([{ head_party_id: null }]);
      await expect(head(first)).resolves.toEqual(
        refused("head_not_a_member", first),
      );
      await expect(head(second)).resolves.toEqual({ outcome: "changed" });
      await db.query(
        "update parties set lifecycle_status='archived' where id=any($1)",
        [[house, first, second]],
      );
      await expect(finish(date)).resolves.toEqual({ outcome: "unchanged" });
      const next = await membership(second);
      await expect(finish(date, next)).resolves.toEqual({
        outcome: "changed",
        headCleared: true,
      });
    }));

  it("keeps a fixed snapshot from admitting overlapping memberships", async () => {
    const member = randomUUID();

    for (const isolation of ["repeatable read", "serializable"]) {
      await db.query(`begin isolation level ${isolation}`);

      try {
        const house = await household(db);
        await db.query(
          "insert into parties(tenant_id,id,display_name) values($1,$2,'Member')",
          [A, member],
        );
        const owner = await staff(db);

        const memberships = await db.query<{ id: string }>(
          "select distinct on (ended_at is null) id from household_members where tenant_id=$1 order by (ended_at is null),id",
          [A],
        );

        expect(memberships.rows).toHaveLength(2);

        for (const membership of memberships.rows) {
          await expect(
            callAs(db, owner, "end_crm_household_member", {
              p_tenant_id: A,
              p_membership_id: membership.id,
            }),
          ).resolves.toMatchObject({ code: "25001" });
        }

        await expect(
          callAs(db, owner, "add_crm_household_member", {
            p_tenant_id: A,
            p_household_id: house,
            p_person_id: member,
          }),
        ).resolves.toMatchObject({ code: "25001" });
        await expect(
          callAs(db, owner, "create_crm_household", {
            p_tenant_id: A,
            p_operation_id: randomUUID(),
            p_household: { name: "Family", members: [{ party_id: member }] },
          }),
        ).resolves.toMatchObject({ code: "25001" });
      } finally {
        await db.query("rollback");
      }
    }
  });

  it.each(["inactive", "deceased"])(
    "allows a person who is %s and returns the household's latest state on replay",
    (status) =>
      rollback(async () => {
        const member = await party(db, "person");
        await db.query("update parties set lifecycle_status=$2 where id=$1", [
          member,
          status,
        ]);
        const operation = randomUUID();
        const create = () => createHousehold(db, [member], {}, operation);
        const id = idOf(await create(), "householdId");
        await db.query(
          "update parties set lifecycle_status='archived' where id=$1",
          [id],
        );
        await expect(create()).resolves.toEqual({
          outcome: "added",
          householdId: id,
          state: "archived",
          repeated: true,
        });
        await db.query(
          "update parties set merged_into_party_id=$2 where id=$1",
          [id, await household(db)],
        );
        await expect(create()).resolves.toEqual({
          outcome: "added",
          householdId: id,
          state: "merged",
          repeated: true,
        });
      }),
  );

  it("writes exactly four events for two members and one new kind, all in the household transaction", () =>
    rollback(async () => {
      const a = await party(db);
      const b = await party(db);
      const unknown = a < b ? a : b;
      const known = a < b ? b : a;
      await db.query(
        "update parties set party_kind='person',party_kind_source='staff',lifecycle_status='archived' where id=$1",
        [known],
      );
      const operation = randomUUID();
      const create = () => createHousehold(db, [unknown, known], {}, operation);

      const before = await db.query<{ id: string }>(
        "select id from crm_audit_events",
      );

      const events = async () =>
        (
          await db.query<{
            operation: string;
            resource_type: string;
            resource_id: string;
            changed_fields: string[];
          }>(
            'select operation,resource_type,resource_id,changed_fields from crm_audit_events where id <> all($1::uuid[]) order by operation collate "C",resource_id',
            [before.rows.map(({ id }) => id)],
          )
        ).rows;

      await expect(create()).resolves.toEqual(refused("record_closed", known));
      await expect(events()).resolves.toEqual([]);
      await expect(kindOf(db, unknown)).resolves.toMatchObject([
        { party_kind: null },
      ]);

      await db.query(
        "update parties set lifecycle_status='active' where id=$1",
        [known],
      );
      await db.query("savepoint compound");
      const home = idOf(await create(), "householdId");

      const members = await db.query<{ id: string; member_party_id: string }>(
        "select id, member_party_id from household_members where household_id=$1 order by id",
        [home],
      );

      expect(members.rows.map((row) => row.member_party_id).sort()).toEqual([
        unknown,
        known,
      ]);

      const expected = [
        {
          operation: "household.create",
          resource_type: "party",
          resource_id: home,
          changed_fields: [
            "display_name",
            "head_party_id",
            "include_in_greeting",
            "include_in_name",
          ],
        },
        ...members.rows.map(({ id }) => ({
          operation: "household.member_add",
          resource_type: "relationship",
          resource_id: id,
          changed_fields: [
            "household_id",
            "include_in_greeting",
            "include_in_name",
            "member_party_id",
            "role",
            "started_at",
          ],
        })),
        {
          operation: "party.kind_set",
          resource_type: "party",
          resource_id: unknown,
          changed_fields: ["party_kind"],
        },
      ];

      await expect(events()).resolves.toEqual(expected);
      await expect(create()).resolves.toEqual({
        outcome: "added",
        householdId: home,
        repeated: true,
        state: "present",
      });
      await expect(events()).resolves.toEqual(expected);
      await db.query("rollback to compound");
      await expect(events()).resolves.toEqual([]);
      await expect(kindOf(db, unknown)).resolves.toMatchObject([
        { party_kind: null },
      ]);
      await expect(
        db.query("select id from households where id=$1", [home]),
      ).resolves.toMatchObject({ rowCount: 0 });
    }));
});
