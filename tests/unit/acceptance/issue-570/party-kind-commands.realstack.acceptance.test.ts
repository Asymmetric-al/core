import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ADMIN_URL } from "../issue-2678/harness";
import { A, household, kindOf, migrated, party, worker } from "./harness";
import {
  audit,
  bindImportedDonor,
  command,
  createHousehold,
  idOf,
  refused,
  writesNothing,
} from "./commands";

const storedTypes = [
  "church",
  "Church",
  " church ",
  "foundation",
  "FOUNDATION",
  "organization",
  "Organization",
];

describe.skipIf(!ADMIN_URL)(
  "AL-570 unknown kinds with existing evidence",
  () => {
    const { db, rollback } = migrated();

    const classify = (
      ids: string[],
      p_kind: string,
      p_org_type: string | null = null,
    ) =>
      command(db, "set_crm_party_kind", {
        p_party_ids: `{${ids.join(",")}}`,
        p_kind,
        p_org_type,
      });

    const existing = async (type: string) => {
      const id = await party(db);
      await db.query(
        "insert into donors(tenant_id,party_id,organization) values ($1,$2,'Official')",
        [A, id],
      );
      await db.query("update donors set type=$2 where party_id=$1", [id, type]);

      return id;
    };

    const changed = (partyId: string) => ({ partyId, outcome: "changed" });

    it("rejects stored organizations as members, heads and contacts without documenting a person", () =>
      rollback(async () => {
        const home = await household(db);

        const org = idOf(
          await command(db, "create_crm_organization", {
            p_operation_id: randomUUID(),
            p_organization: { name: "Center" },
          }),
          "organizationId",
        );

        const ids: string[] = [];

        for (const type of storedTypes) {
          ids.push(await existing(type));
        }

        await writesNothing(db, async () => {
          for (const id of ids) {
            const refusal = refused("not_a_person", id);
            await expect(
              command(db, "add_crm_household_member", {
                p_household_id: home,
                p_person_id: id,
              }),
            ).resolves.toEqual(refusal);
            await expect(
              createHousehold(db, [id], { head_party_id: id }),
            ).resolves.toEqual(refusal);
            await expect(
              command(db, "update_crm_household", {
                p_household_id: home,
                p_values: { head_party_id: id },
              }),
            ).resolves.toEqual(refusal);
            await expect(
              command(db, "add_crm_organization_contact", {
                p_organization_id: org,
                p_person_id: id,
              }),
            ).resolves.toEqual(refusal);
          }
        });
      }));

    it("leaves a stored church skipped by the fill reversible", () =>
      rollback(async () => {
        const id = await existing("Church");
        await bindImportedDonor(db, id);
        await db.query("select * from private.fill_party_kinds(null,1000)");
        await expect(kindOf(db, id)).resolves.toMatchObject([
          { party_kind: null },
        ]);
        await writesNothing(db, async () => {
          await expect(createHousehold(db, [id])).resolves.toEqual(
            refused("not_a_person", id),
          );
        });
        expect(
          (
            await db.query(
              "select touched_at from private.import_bindings where party_id=$1",
              [id],
            )
          ).rows,
        ).toEqual([{ touched_at: null }]);
      }));

    it.each(["person", "org"])(
      "keeps the old evidence in a mixed list deliberately classified as %s",
      (kind) =>
        rollback(async () => {
          const donors = new Map<string, string>();

          for (const type of storedTypes) {
            donors.set(await existing(type), type);
          }

          const unknown = await party(db);
          const home = await household(db);
          await expect(
            classify([...donors.keys(), home, unknown], kind),
          ).resolves.toEqual({
            outcome: "done",
            records: [
              ...[...donors.keys()].map(changed),
              { partyId: home, ...refused("kind_is_set") },
              changed(unknown),
            ],
          });

          for (const [id, stored] of donors) {
            const normalized = stored.trim().toLowerCase();
            const orgType = normalized === "organization" ? null : normalized;
            const toPerson = kind === "person";
            await expect(kindOf(db, id)).resolves.toMatchObject([
              {
                party_kind: kind,
                party_kind_source: "staff",
                org_type: toPerson ? null : orgType,
              },
            ]);
            expect(
              (
                await db.query("select type from donors where party_id=$1", [
                  id,
                ])
              ).rows,
            ).toEqual([{ type: toPerson ? "individual" : normalized }]);

            await audit(
              db,
              id,
              "party.kind_set",
              toPerson
                ? { party_kind: "person", org_type: null }
                : {
                    party_kind: "org",
                    org_type: orgType,
                    legal_name: "Official",
                  },
              toPerson
                ? { party_kind: null, org_type: stored }
                : { party_kind: null },
              "crm_list",
            );
          }

          await expect(kindOf(db, unknown)).resolves.toMatchObject([
            { party_kind: kind, org_type: null },
          ]);
        }),
    );

    it("prefers a supplied organization type over the stored word", () =>
      rollback(async () => {
        const id = await existing("Church");
        await expect(classify([id], "org", "school")).resolves.toEqual({
          outcome: "done",
          records: [changed(id)],
        });
        await audit(
          db,
          id,
          "party.kind_set",
          { party_kind: "org", org_type: "school", legal_name: "Official" },
          { party_kind: null },
          "crm_list",
        );
        expect(
          (await db.query("select type from donors where party_id=$1", [id]))
            .rows,
        ).toEqual([{ type: "organization" }]);
      }));

    it("refuses an unclassified worker in the middle of the list and lets staff record a person", () =>
      rollback(async () => {
        const id = await party(db);
        await db.query(
          "alter table missionaries disable trigger missionaries_record_party_kind",
        );
        await db.query(worker, [id, A]);
        await db.query(
          "alter table missionaries enable trigger missionaries_record_party_kind",
        );
        const first = await party(db);
        const last = await party(db);
        await expect(classify([first, id, last], "org")).resolves.toEqual({
          outcome: "done",
          records: [
            changed(first),
            { partyId: id, ...refused("kind_is_set") },
            changed(last),
          ],
        });
        await expect(kindOf(db, id)).resolves.toMatchObject([
          { party_kind: null },
        ]);

        for (const neighbor of [first, last]) {
          await expect(kindOf(db, neighbor)).resolves.toMatchObject([
            { party_kind: "org" },
          ]);
        }

        await expect(classify([id], "person")).resolves.toEqual({
          outcome: "done",
          records: [changed(id)],
        });
        await expect(kindOf(db, id)).resolves.toMatchObject([
          { party_kind: "person", party_kind_source: "staff" },
        ]);
        await audit(
          db,
          id,
          "party.kind_set",
          { party_kind: "person" },
          { party_kind: null },
          "crm_list",
        );
      }));
  },
);
