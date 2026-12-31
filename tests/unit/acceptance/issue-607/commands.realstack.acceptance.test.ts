import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { A, denied, migrated, party } from "../issue-570/harness";
import {
  actor,
  added,
  commands,
  importedPerson,
  insert,
  staff,
  start,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-607 relationship history", () => {
  const { db, rollback } = migrated();
  const { add, end, change } = commands(db);

  const events = async (ids: string[]) =>
    (
      await db.query<{
        id: string;
        actor_profile_id: string;
        source_surface: string;
        operation: string;
        resource_id: string;
        changed_fields: string[];
        before_snapshot: unknown;
        after_snapshot: unknown;
      }>(
        `select e.id,actor_profile_id,source_surface,operation,resource_id,changed_fields,before_snapshot,after_snapshot
    from crm_audit_events e join private.crm_audit_values v on (v.tenant_id,v.event_id)=(e.tenant_id,e.id)
    where e.tenant_id=$1 and resource_type='relationship' and resource_id=any($2) order by created_at`,
        [A, ids],
      )
    ).rows;

  it("stores one directional row, refuses mirrors, changes ordinary roles in place and permits relinking after end", () =>
    rollback(async () => {
      const from = await party(db, "person");
      const to = await party(db, "person");
      const createId = randomUUID();
      const changeId = randomUUID();
      const endId = randomUUID();

      const { relationshipId: id } = added.parse(
        await add("family", from, to, "child", false, start, createId),
      );

      for (const [a, b] of [
        [from, to],
        [to, from],
      ] as const) {
        await expect(add("family", a, b, "parent")).resolves.toEqual({
          outcome: "already_related",
        });
        await denied(
          db,
          "23505",
          insert,
          [A, "family", a, b, "parent", false],
          "crm_relationships_active_pair",
        );
      }

      await expect(change(id, "sibling", false, changeId)).resolves.toEqual({
        outcome: "changed",
        relationshipId: id,
      });
      expect(
        (
          await db.query(
            "select id,from_party_id,to_party_id,relationship_role from crm_relationships where $1 in (from_party_id,to_party_id)",
            [from],
          )
        ).rows,
      ).toEqual([
        {
          id,
          from_party_id: from,
          to_party_id: to,
          relationship_role: "sibling",
        },
      ]);
      await expect(end(id, start, endId)).resolves.toEqual({
        outcome: "ended",
        relationshipId: id,
      });
      await expect(change(id, "child")).resolves.toEqual({
        outcome: "already_ended",
      });
      await expect(end(id)).resolves.toEqual({ outcome: "already_ended" });

      const other = added.parse(await add("family", from, to, "parent"));
      expect(other.relationshipId).not.toBe(id);

      const common = {
        actor_profile_id: actor,
        source_surface: "crm_record",
        resource_id: id,
      };

      await expect(events([id])).resolves.toEqual([
        {
          ...common,
          id: createId,
          operation: "relationship.add",
          changed_fields: [
            "from_party_id",
            "is_primary",
            "relationship_role",
            "relationship_type",
            "started_at",
            "to_party_id",
          ],
          before_snapshot: null,
          after_snapshot: {
            relationship_type: "family",
            from_party_id: from,
            to_party_id: to,
            relationship_role: "child",
            is_primary: false,
            started_at: "2025-01-01T00:00:00+00:00",
          },
        },
        {
          ...common,
          id: changeId,
          operation: "relationship.change",
          changed_fields: ["relationship_role"],
          before_snapshot: { relationship_role: "child" },
          after_snapshot: { relationship_role: "sibling" },
        },
        {
          ...common,
          id: endId,
          operation: "relationship.end",
          changed_fields: ["ended_at"],
          before_snapshot: { ended_at: null },
          after_snapshot: { ended_at: "2025-01-01T00:00:00+00:00" },
        },
      ]);
      await db.query("set constraints all immediate");
    }));

  it("keeps independent staff roles, refuses collisions atomically and moves the primary with its history", () =>
    rollback(async () => {
      const target = await party(db, "org");

      const assign = (role: string, primary = false) =>
        add("staff_assignment", staff, target, role, primary);

      const { relationshipId: first } = added.parse(
        await assign("donor_rep", true),
      );

      const { relationshipId: second } = added.parse(await assign("mobilizer"));

      await expect(assign("donor_rep", true)).resolves.toEqual({
        outcome: "already_related",
      });
      await expect(assign("regional_rep", true)).resolves.toEqual({
        outcome: "other_primary",
      });
      await expect(change(second, "mobilizer", true)).resolves.toEqual({
        outcome: "other_primary",
      });
      await expect(change(first, "mobilizer", true)).resolves.toEqual({
        outcome: "already_related",
      });
      await expect(change(first, "missing", true)).resolves.toEqual({
        outcome: "role_not_allowed",
      });
      await expect(events([first, second])).resolves.toHaveLength(2);
      await denied(
        db,
        "23514",
        "update crm_relationships set relationship_role='regional_rep' where id=$1",
        [first],
        "crm_relationships_staff_history",
      );
      const changed = await change(first, "regional_rep", null);
      const replacement = changed.relationshipId;

      if (!replacement) {
        throw new Error("Missing replacement edge");
      }

      expect(changed).toEqual({
        outcome: "changed",
        previousRelationshipId: first,
        relationshipId: replacement,
      });
      expect(replacement).not.toBe(first);

      expect(
        (
          await db.query(
            `select id,relationship_role,is_primary,ended_at is null as active from crm_relationships where tenant_id=$1 and to_party_id=$2 order by relationship_role`,
            [A, target],
          )
        ).rows,
      ).toEqual([
        {
          id: first,
          relationship_role: "donor_rep",
          is_primary: true,
          active: false,
        },
        {
          id: second,
          relationship_role: "mobilizer",
          is_primary: false,
          active: true,
        },
        {
          id: replacement,
          relationship_role: "regional_rep",
          is_primary: true,
          active: true,
        },
      ]);
      expect(
        (
          await db.query(
            "select a.ended_at=b.started_at same_time from crm_relationships a join crm_relationships b on a.tenant_id=b.tenant_id where a.id=$1 and b.id=$2",
            [first, replacement],
          )
        ).rows,
      ).toEqual([{ same_time: true }]);
      await expect(events([first, second, replacement])).resolves.toMatchObject(
        [
          { resource_id: first, operation: "relationship.add" },
          { resource_id: second, operation: "relationship.add" },
          { resource_id: first, operation: "relationship.end" },
          {
            resource_id: replacement,
            operation: "relationship.add",
            after_snapshot: {
              relationship_role: "regional_rep",
              is_primary: true,
            },
          },
        ],
      );

      await expect(change(replacement, "regional_rep", false)).resolves.toEqual(
        { outcome: "changed", relationshipId: replacement },
      );
      await expect(change(second, "mobilizer", true)).resolves.toEqual({
        outcome: "changed",
        relationshipId: second,
      });
      await expect(events([second])).resolves.toMatchObject([
        {},
        {
          changed_fields: ["is_primary"],
          before_snapshot: { is_primary: false },
          after_snapshot: { is_primary: true },
        },
      ]);
      await expect(assign("donor_rep")).resolves.toMatchObject({
        outcome: "added",
      });
    }));

  it("can end a duplicate before a merge re-points it beside the active survivor without deletion", () =>
    rollback(async () => {
      const a = await party(db, "person");
      const b = await party(db, "person");
      const c = await party(db, "person");
      const survivor = added.parse(await add("family", a, c, "sibling"));
      const duplicate = added.parse(await add("family", b, c, "sibling"));
      const move = "update crm_relationships set from_party_id=$1 where id=$2";
      const args = [a, duplicate.relationshipId];
      await denied(db, "23505", move, args, "crm_relationships_active_pair");
      await expect(end(duplicate.relationshipId)).resolves.toMatchObject({
        outcome: "ended",
      });
      await db.query(move, args);
      expect(
        (
          await db.query(
            "select id,ended_at is null active from crm_relationships where from_party_id=$1 and to_party_id=$2 order by active desc",
            [a, c],
          )
        ).rows,
      ).toEqual([
        { id: survivor.relationshipId, active: true },
        { id: duplicate.relationshipId, active: false },
      ]);
    }));

  it("allows two staff members to share a role with just one primary", () =>
    rollback(async () => {
      const colleague = await party(db, "person");
      const target = await party(db, "person");
      await db.query(
        `insert into account_links(tenant_id,user_id,party_id,linked_via)
          values ($1,'55555555-5555-5555-5555-555555555555',$2,'invitation')`,
        [A, colleague],
      );
      await expect(
        add("staff_assignment", staff, target, "donor_rep", true),
      ).resolves.toMatchObject({ outcome: "added" });
      await expect(
        add("staff_assignment", colleague, target, "donor_rep", true),
      ).resolves.toEqual({ outcome: "other_primary" });
      await expect(
        add("staff_assignment", colleague, target, "donor_rep"),
      ).resolves.toMatchObject({ outcome: "added" });
      expect(
        (
          await db.query(
            `select count(distinct from_party_id)::int staff, count(*) filter (where is_primary)::int primaries
        from crm_relationships where tenant_id=$1 and to_party_id=$2 and ended_at is null and relationship_role='donor_rep'`,
            [A, target],
          )
        ).rows,
      ).toEqual([{ staff: 2, primaries: 1 }]);
    }));

  it("rolls back the edge with a refused audit write", () =>
    rollback(async () => {
      const target = await party(db, "person");
      const event = randomUUID();

      const { relationshipId: id } = added.parse(
        await add("family", staff, target, "child", false, start, event),
      );

      await db.query("savepoint duplicate_event");
      await expect(end(id, null, event)).rejects.toMatchObject({
        code: "23505",
        constraint: "crm_audit_events_pkey",
      });
      await db.query("rollback to duplicate_event");
      expect(
        (
          await db.query("select ended_at from crm_relationships where id=$1", [
            id,
          ])
        ).rows,
      ).toEqual([{ ended_at: null }]);
      await expect(events([id])).resolves.toHaveLength(1);
    }));

  it.each(["from", "to"])(
    "touches the imported %s party and prevents undo",
    (side) =>
      rollback(async () => {
        const { person, batch, donor } = await importedPerson(db);

        const binding =
          "select touched_at is not null as touched, archived_at from private.import_bindings where tenant_id=$1 and batch_id=$2";

        expect((await db.query(binding, [A, batch])).rows).toEqual([
          { touched: false, archived_at: null },
        ]);
        const from = side === "from" ? person : staff;
        const to = side === "to" ? person : staff;
        added.parse(await add("family", from, to, "child"));
        await db.query(
          "update private.import_batches set state='reversing',phase='reverse' where tenant_id=$1 and id=$2",
          [A, batch],
        );
        await db.query("set local role tenant_guard");

        const undo = await db.query(
          "select tenant_guard.archive_import_person($1,$2,1) result",
          [A, batch],
        );

        await db.query("reset role");
        expect(undo.rows).toEqual([
          { result: { result: "skipped", target_id: donor } },
        ]);
        expect((await db.query(binding, [A, batch])).rows).toEqual([
          { touched: true, archived_at: null },
        ]);
      }),
  );

  it.each([
    ["open", "to"],
    ["ended", "to"],
    ["open", "from"],
    ["ended", "from"],
  ])(
    "moves an %s assignment on the %s side after the colleague leaves",
    (state, side) =>
      rollback(async () => {
        const target = await party(db, "person");
        const loser = side === "from" ? staff : target;
        const survivor = await party(db, "person");

        const { relationshipId: id } = added.parse(
          await add("staff_assignment", staff, target, "donor_rep", true),
        );

        if (state === "ended") {
          await end(id);
        }

        await db.query(
          "update authz.memberships set is_active=false where tenant_id=$1 and user_id=$2 and role='staff'",
          [A, actor],
        );
        await db.query(
          "update parties set merged_into_party_id=$2 where id=$1",
          [loser, survivor],
        );

        const moved = await db.query(
          `update crm_relationships set ${side}_party_id=$2 where id=$1
        returning from_party_id,to_party_id,relationship_role,is_primary,ended_at is not null as ended`,
          [id, survivor],
        );

        expect(moved.rows).toEqual([
          {
            from_party_id: side === "from" ? survivor : staff,
            to_party_id: side === "to" ? survivor : target,
            relationship_role: "donor_rep",
            is_primary: true,
            ended: state === "ended",
          },
        ]);
      }),
  );

  it.each(["open", "ended"])(
    "moves an %s membership after the church is archived",
    (state) =>
      rollback(async () => {
        const church = await party(db, "org");
        const loser = await party(db, "person");

        const { relationshipId: id } = added.parse(
          await add("church_membership", loser, church, "member"),
        );

        if (state === "ended") {
          await end(id);
        }

        await db.query(
          "update parties set lifecycle_status='archived' where id=$1",
          [church],
        );

        const moved = await db.query(
          `update crm_relationships set from_party_id=$2 where id=$1
        returning from_party_id,to_party_id,ended_at is not null as ended`,
          [id, staff],
        );

        expect(moved.rows).toEqual([
          {
            from_party_id: staff,
            to_party_id: church,
            ended: state === "ended",
          },
        ]);
      }),
  );

  it.each(["open", "ended"])(
    "moves an %s relationship after the role is retired",
    (state) =>
      rollback(async () => {
        const loser = await party(db, "person");
        const other = await party(db, "person");

        const { relationshipId: id } = added.parse(
          await add("family", loser, other, "sibling"),
        );

        if (state === "ended") {
          await end(id);
        }

        await db.query(
          "update crm_relationship_types set role_vocabulary=array_remove(role_vocabulary,'sibling') where tenant_id=$1 and key='family'",
          [A],
        );

        const moved = await db.query(
          `update crm_relationships set from_party_id=$2 where id=$1
        returning from_party_id,relationship_role,ended_at is not null as ended`,
          [id, staff],
        );

        expect(moved.rows).toEqual([
          {
            from_party_id: staff,
            relationship_role: "sibling",
            ended: state === "ended",
          },
        ]);
      }),
  );

  it.each([true, false])(
    "sets the requested primary mark to %s with the new staff role",
    (primary) =>
      rollback(async () => {
        const target = await party(db, "person");

        const { relationshipId: id } = added.parse(
          await add("staff_assignment", staff, target, "donor_rep", !primary),
        );

        const result = await change(id, "regional_rep", primary);
        expect(result).toMatchObject({
          outcome: "changed",
          previousRelationshipId: id,
        });

        const saved = await db.query(
          "select relationship_role,is_primary from crm_relationships where id=$1 and ended_at is null",
          [result.relationshipId],
        );

        expect(saved.rows).toEqual([
          { relationship_role: "regional_rep", is_primary: primary },
        ]);
      }),
  );

  it("refuses a new role and a contested primary together without ending or auditing", () =>
    rollback(async () => {
      const target = await party(db, "person");

      const original = added.parse(
        await add("staff_assignment", staff, target, "donor_rep"),
      );

      added.parse(
        await add("staff_assignment", staff, target, "mobilizer", true),
      );
      await expect(
        change(original.relationshipId, "regional_rep", true),
      ).resolves.toEqual({ outcome: "other_primary" });
      await expect(events([original.relationshipId])).resolves.toHaveLength(1);

      const saved = await db.query(
        "select relationship_role, is_primary, ended_at from crm_relationships where to_party_id=$1 order by relationship_role",
        [target],
      );

      expect(saved.rows).toEqual([
        { relationship_role: "donor_rep", is_primary: false, ended_at: null },
        { relationship_role: "mobilizer", is_primary: true, ended_at: null },
      ]);
    }));

  it.each([
    [
      "the colleague leaves",
      "not_staff",
      "update authz.memberships set is_active=false where tenant_id=$1 and user_id=$2 and role='staff'",
    ],
    [
      "the record is archived",
      "party_not_present",
      "update parties set lifecycle_status='archived' where tenant_id=$1 and id=$2",
    ],
    [
      "the record is merged",
      "party_not_present",
      `update parties set merged_into_party_id='${staff}' where tenant_id=$1 and id=$2`,
    ],
  ])(
    "can remove a primary mark after %s, but cannot restore it",
    (_, refusal, update) =>
      rollback(async () => {
        const target = await party(db, "person");

        const { relationshipId: id } = added.parse(
          await add("staff_assignment", staff, target, "donor_rep", true),
        );

        const subject = refusal === "not_staff" ? actor : target;
        expect((await db.query(update, [A, subject])).rowCount).toBe(1);
        await expect(change(id, "donor_rep", false)).resolves.toEqual({
          outcome: "changed",
          relationshipId: id,
        });
        await expect(change(id, "donor_rep", true)).resolves.toEqual({
          outcome: refusal,
        });
        expect(
          (
            await db.query(
              "select is_primary,ended_at from crm_relationships where id=$1",
              [id],
            )
          ).rows,
        ).toEqual([{ is_primary: false, ended_at: null }]);
        await expect(events([id])).resolves.toMatchObject([
          {},
          {
            before_snapshot: { is_primary: true },
            after_snapshot: { is_primary: false },
          },
        ]);
      }),
  );

  it.each(["from", "to"])(
    "reports an archived import binding on the %s side even before the party is archived",
    (side) =>
      rollback(async () => {
        const { person, batch } = await importedPerson(db);
        expect(
          (
            await db.query(
              "update private.import_bindings set archived_at=now() where tenant_id=$1 and batch_id=$2",
              [A, batch],
            )
          ).rowCount,
        ).toBe(1);
        expect(
          (
            await db.query(
              "select import_archived_at from parties where id=$1",
              [person],
            )
          ).rows,
        ).toEqual([{ import_archived_at: null }]);

        const from = side === "from" ? person : staff;
        const to = side === "to" ? person : staff;
        await expect(add("family", from, to, "child")).resolves.toEqual({
          outcome: "party_not_present",
        });
        expect(
          (
            await db.query(
              "select id from crm_relationships where $1 in (from_party_id,to_party_id)",
              [person],
            )
          ).rows,
        ).toEqual([]);
      }),
  );

  it("refuses a relationship audit event without its actor and rolls back the edge", () =>
    rollback(async () => {
      const target = await party(db, "person");
      const event = randomUUID();
      await db.query("savepoint missing_actor");
      await expect(
        commands(db, A, null).add(
          "family",
          staff,
          target,
          "child",
          false,
          start,
          event,
        ),
      ).rejects.toMatchObject({ code: "22004" });
      await db.query("rollback to missing_actor");
      expect(
        (await db.query("select id from crm_audit_events where id=$1", [event]))
          .rows,
      ).toEqual([]);
      expect(
        (
          await db.query(
            "select id from crm_relationships where to_party_id=$1",
            [target],
          )
        ).rows,
      ).toEqual([]);
    }));

  it("advances updated_at when ending a relationship", () =>
    rollback(async () => {
      const target = await party(db, "person");

      const { relationshipId: id } = added.parse(
        await add("family", staff, target, "child"),
      );

      await db.query(
        "update crm_relationships set updated_at=started_at where id=$1",
        [id],
      );
      await expect(end(id)).resolves.toMatchObject({ outcome: "ended" });
      expect(
        (
          await db.query(
            "select updated_at > started_at as advanced from crm_relationships where id=$1",
            [id],
          )
        ).rows,
      ).toEqual([{ advanced: true }]);
    }));

  it.each(["repeatable read", "serializable"] as const)(
    "refuses staff assignment eligibility checks under %s isolation",
    async (level) => {
      const target = await party(db, "person");

      const fresh = await import("pg").then(
        ({ Client }) => new Client({ connectionString: ADMIN_URL }),
      );

      await fresh.connect();

      try {
        await fresh.query(`begin isolation level ${level}`);
        await fresh.query(
          "select set_config('app.current_tenant_id',$1,true)",
          [A],
        );
        await expect(
          commands(fresh).add("staff_assignment", staff, target, "owner", true),
        ).rejects.toMatchObject({ code: "25001" });
        await fresh.query("rollback");
      } finally {
        await fresh.query("delete from parties where tenant_id=$1 and id=$2", [
          A,
          target,
        ]);
        await fresh.end();
      }
    },
  );
});
