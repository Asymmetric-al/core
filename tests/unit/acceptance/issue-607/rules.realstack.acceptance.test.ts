import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { A, B, denied, migrated, party } from "../issue-570/harness";
import { added, commands, insert, staff } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const endpoints = [
  ["church_membership", "org", "member"],
  ["sending_church", "org", null],
  ["reports_to", "person", "field_leader"],
  ["family", "person", "parent"],
  ["board_member", "org", null],
  ["volunteer", "org", null],
  ["staff_assignment", "any", "mobilizer"],
] as const;

describe.skipIf(!ADMIN_URL)(
  "AL-607 validation in the core and database",
  () => {
    const { db, rollback } = migrated();
    const { add, end, change } = commands(db);

    it.each(endpoints)(
      "checks every endpoint pair for %s including unknown kinds",
      (key, allowed, role) =>
        rollback(async () => {
          const kinds = ["person", "household", "org", null];

          for (const left of kinds) {
            const from = left === "person" ? staff : await party(db, left);

            for (const right of kinds) {
              const to = await party(db, right);

              const valid =
                left === "person" &&
                right !== null &&
                (allowed === "any" || right === allowed);

              const refusal =
                left && right ? "kind_not_allowed" : "kind_not_known";

              if (!valid) {
                await denied(
                  db,
                  "23514",
                  insert,
                  [A, key, from, to, role, false],
                  "crm_relationships_eligibility",
                );
              }

              await expect(add(key, from, to, role)).resolves.toMatchObject({
                outcome: valid ? "added" : refusal,
              });
            }
          }
        }),
    );

    it("validates changes of endpoint, role and type even for the owner", () =>
      rollback(async () => {
        const a = await party(db, "person");
        const b = await party(db, "person");

        const { relationshipId: id } = added.parse(
          await add("family", a, b, "sibling"),
        );

        for (const set of ["from_party_id=$2", "to_party_id=$2"]) {
          await denied(
            db,
            "23514",
            `update crm_relationships set ${set} where id=$1`,
            [id, await party(db, null)],
            "crm_relationships_eligibility",
          );
        }

        await denied(
          db,
          "23514",
          "update crm_relationships set relationship_role='other' where id=$1",
          [id],
          "crm_relationships_eligibility",
        );
        await denied(
          db,
          "23514",
          `update crm_relationships set relationship_type_id=(select id from crm_relationship_types where tenant_id=$2 and key='volunteer') where id=$1`,
          [id, A],
          "crm_relationships_eligibility",
        );
        await expect(change(id, "other")).resolves.toEqual({
          outcome: "role_not_allowed",
        });
      }));

    it("requires a linked, active staff membership here and preserves earlier assignments after revocation", () =>
      rollback(async () => {
        const target = await party(db, "household");
        const unlinked = await party(db, "person");

        const deniedStaff = async (from: string) => {
          await denied(
            db,
            "23514",
            insert,
            [A, "staff_assignment", from, target, "mobilizer", false],
            "crm_relationships_eligibility",
          );
          await expect(
            add("staff_assignment", from, target, "mobilizer"),
          ).resolves.toEqual({ outcome: "not_staff" });
        };

        await deniedStaff(unlinked);
        await db.query(
          `insert into account_links(tenant_id,user_id,party_id,linked_via)
      select $1,user_id,$2,'invitation' from authz.memberships where tenant_id=$3 and role='staff' limit 1`,
          [A, unlinked, B],
        );
        await deniedStaff(unlinked);

        const { relationshipId: id } = added.parse(
          await add("staff_assignment", staff, target, "donor_rep", true),
        );

        const family = added.parse(
          await add("family", staff, await party(db, "person"), "parent"),
        );

        await db.query(
          `update authz.memberships set is_active=false, revoked_at=now() where role='staff' and tenant_id=$1`,
          [A],
        );
        await deniedStaff(staff);
        await denied(
          db,
          "23514",
          `update crm_relationships r set relationship_type_id=t.id, staff_from=true, relationship_role='mobilizer'
           from crm_relationship_types t where r.id=$1 and t.tenant_id=r.tenant_id and t.key='staff_assignment'`,
          [family.relationshipId],
          "crm_relationships_eligibility",
        );
        await expect(change(id, "regional_rep", true)).resolves.toEqual({
          outcome: "not_staff",
        });
        await expect(end(id)).resolves.toEqual({
          outcome: "ended",
          relationshipId: id,
        });
      }));

    it("enforces the staff-only primary CHECK even in replica mode", () =>
      rollback(async () => {
        const target = await party(db, "person");
        await db.query("set local session_replication_role=replica");
        await expect(
          db.query(insert, [A, "family", staff, target, "child", true]),
        ).rejects.toMatchObject({
          code: "23514",
          constraint: "crm_relationships_primary_check",
        });
      }));

    it.each([
      "ended_at=null",
      "ended_at=started_at",
      "started_at=started_at-interval '1 day'",
      "created_at=created_at-interval '1 day'",
      "is_primary=false",
      "relationship_role='mobilizer'",
    ])("protects ended assignments from %s", (set) =>
      rollback(async () => {
        const target = await party(db, "person");

        const { relationshipId: id } = added.parse(
          await add("staff_assignment", staff, target, "donor_rep", true),
        );

        await expect(end(id)).resolves.toMatchObject({ outcome: "ended" });
        await denied(
          db,
          "23514",
          `update crm_relationships set ${set} where id=$1`,
          [id],
        );
      }),
    );

    it("refuses a change between compatible types on an ended relationship", () =>
      rollback(async () => {
        const org = await party(db, "org");

        const { relationshipId: id } = added.parse(
          await add("board_member", staff, org),
        );

        await expect(end(id)).resolves.toMatchObject({ outcome: "ended" });
        await denied(
          db,
          "23514",
          `update crm_relationships r set relationship_type_id=t.id from crm_relationship_types t
           where r.id=$1 and t.tenant_id=r.tenant_id and t.key='volunteer'`,
          [id],
          "crm_relationships_ended_history",
        );
      }));

    it("does not rewrite an ended family role during a move", () =>
      rollback(async () => {
        const target = await party(db, "person");
        const survivor = await party(db, "person");

        const { relationshipId: id } = added.parse(
          await add("family", staff, target, "sibling"),
        );

        await expect(end(id)).resolves.toMatchObject({ outcome: "ended" });
        await denied(
          db,
          "23514",
          "update crm_relationships set to_party_id=$2, relationship_role='parent' where id=$1",
          [id, survivor],
        );
      }));

    it.each(["infinity", "-infinity", "tomorrow"])(
      "rejects %s as a start",
      (at) =>
        rollback(async () => {
          const target = await party(db, "person");
          await expect(
            add("family", staff, target, "child", false, at),
          ).resolves.toEqual({ outcome: "date_not_accepted" });
          expect(
            (
              await db.query(
                "select id from crm_relationships where to_party_id=$1",
                [target],
              )
            ).rows,
          ).toEqual([]);
        }),
    );

    it.each(["infinity", "-infinity", "tomorrow"])(
      "rejects %s as an end",
      (at) =>
        rollback(async () => {
          const target = await party(db, "person");

          const { relationshipId: id } = added.parse(
            await add("family", staff, target, "child"),
          );

          await expect(end(id, at)).resolves.toEqual({
            outcome: "date_not_accepted",
          });
          expect(
            (
              await db.query(
                "select ended_at from crm_relationships where id=$1",
                [id],
              )
            ).rows,
          ).toEqual([{ ended_at: null }]);
        }),
    );

    it("rejects same-party, role, primary and date violations and binds the staff flag to the local type", () =>
      rollback(async () => {
        const a = await party(db, "person");
        const b = await party(db, "person");
        const org = await party(db, "org");

        for (const [key, from, to, role, primary, outcome] of [
          ["family", a, a, "child", false, "same_party"],
          ["family", a, b, "parent", true, "role_not_allowed"],
          ["family", a, b, null, false, "role_missing"],
          ["family", a, b, "other", false, "role_not_allowed"],
          ["staff_assignment", staff, b, null, false, "role_missing"],
          ["staff_assignment", staff, b, "unknown", false, "role_not_allowed"],
          ["volunteer", a, org, "child", false, "role_not_allowed"],
        ] as const) {
          await denied(db, "23514", insert, [A, key, from, to, role, primary]);
          await expect(add(key, from, to, role, primary)).resolves.toEqual({
            outcome,
          });
        }

        await denied(
          db,
          "23503",
          insert.replace("id,requires_staff_from", "id,false"),
          [A, "staff_assignment", staff, b, "donor_rep", false],
          "crm_relationships_type_fk",
        );

        const { relationshipId: id } = added.parse(
          await add("family", a, b, "child"),
        );

        await denied(
          db,
          "23514",
          "update crm_relationships set ended_at=started_at-interval '1 second' where id=$1",
          [id],
          "crm_relationships_dates_check",
        );
        await expect(end(id, "2024-12-31")).resolves.toEqual({
          outcome: "ends_before_start",
        });
      }));

    it("refuses derived and unknown keys, absent and cross-organization references without writing", () =>
      rollback(async () => {
        const a = await party(db, "person");
        const b = await party(db, "person", B);

        for (const key of ["supports", "household_member", "org_contact"]) {
          await expect(add(key, a, b)).resolves.toEqual({
            outcome: "derived_kind",
          });
        }

        await expect(add("missing", a, b)).resolves.toEqual({
          outcome: "unknown_type",
        });
        await expect(add("family", a, null, "parent")).resolves.toEqual({
          outcome: "unknown_party",
        });
        await expect(add("family", null, a, "parent")).resolves.toEqual({
          outcome: "unknown_party",
        });

        for (const [from, to, column] of [
          [a, b, "to"],
          [b, a, "from"],
        ] as const) {
          await expect(add("family", from, to, "parent")).resolves.toEqual({
            outcome: "unknown_party",
          });
          await denied(
            db,
            "23503",
            insert,
            [A, "family", from, to, "parent", false],
            `crm_relationships_${column}_fk`,
          );
        }

        await denied(
          db,
          "23503",
          insert.replace("select tenant_id", "select $7"),
          [B, "family", a, staff, "parent", false, A],
          "crm_relationships_type_fk",
        );
        await expect(change(randomUUID(), "child")).resolves.toEqual({
          outcome: "unknown_relationship",
        });
        await expect(end(randomUUID())).resolves.toEqual({
          outcome: "unknown_relationship",
        });
        expect(
          (
            await db.query(
              "select 1 from crm_relationships where from_party_id=$1 or to_party_id=$1",
              [a],
            )
          ).rows,
        ).toEqual([]);
      }));

    it("refuses withdrawn, archived and merged parties on both sides but admits deceased people", () =>
      rollback(async () => {
        for (const set of [
          "import_archived_at=now()",
          "lifecycle_status='archived'",
          `merged_into_party_id='${staff}'`,
        ]) {
          const a = await party(db, "person");
          await db.query(`update parties set ${set} where id=$1`, [a]);

          for (const [from, to] of [
            [a, staff],
            [staff, a],
          ] as const) {
            await expect(add("family", from, to, "child")).resolves.toEqual({
              outcome: "party_not_present",
            });
            await denied(
              db,
              "23514",
              insert,
              [A, "family", from, to, "child", false],
              "crm_relationships_eligibility",
            );
          }
        }

        const b = await party(db, "person");
        await db.query(
          "update parties set lifecycle_status='deceased' where id=$1",
          [b],
        );
        await expect(add("family", staff, b, "child")).resolves.toMatchObject({
          outcome: "added",
        });
      }));
  },
);
