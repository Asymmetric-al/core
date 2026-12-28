import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Arguments } from "../issue-2552/harness";
import { addMember, callAs } from "../issue-2557/real-world";
import { ADMIN_URL } from "../issue-2678/harness";
import { takeCrmManage } from "../issue-620/harness";
import { A, B, denied, household, migrated, party } from "./harness";
import {
  closed,
  command,
  createHousehold,
  idOf,
  missingRecord,
  refused,
  staff,
  writesNothing,
} from "./commands";

const list = (id: string) => ({ p_party_ids: `{${id}}`, p_kind: "person" });

describe.skipIf(!ADMIN_URL)("AL-570 command boundaries", () => {
  const { db, rollback } = migrated();

  const fixtures = async (tenant: string) => {
    const family = await household(db, tenant);
    const person = await party(db, null, tenant);
    const member = await party(db, "person", tenant);

    const org = idOf(
      await command(
        db,
        "create_crm_organization",
        { p_operation_id: randomUUID(), p_organization: { name: "Local" } },
        tenant,
      ),
      "organizationId",
    );

    const membership = idOf(
      await command(
        db,
        "add_crm_household_member",
        { p_household_id: family, p_person_id: member },
        tenant,
      ),
      "membershipId",
    );

    const contact = idOf(
      await command(
        db,
        "add_crm_organization_contact",
        { p_organization_id: org, p_person_id: member },
        tenant,
      ),
      "contactId",
    );

    return { family, person, member, org, membership, contact };
  };

  it.each([A, B])(
    "allows only staff with CRM authority in %s",
    (tenant) =>
      rollback(async () => {
        const { family, person, org, membership, contact } =
          await fixtures(tenant);

        const member = await party(db, "person", tenant);

        const args = {
          create_crm_household: {
            p_operation_id: randomUUID(),
            p_household: { name: "One", members: [{ party_id: member }] },
          },
          update_crm_household: {
            p_household_id: family,
            p_values: { name: "Family" },
          },
          add_crm_household_member: {
            p_household_id: family,
            p_person_id: person,
          },
          end_crm_household_member: { p_membership_id: membership },
          create_crm_organization: {
            p_operation_id: randomUUID(),
            p_organization: { name: "New" },
          },
          update_crm_organization: {
            p_organization_id: org,
            p_values: { name: "Updated" },
          },
          add_crm_organization_contact: {
            p_organization_id: org,
            p_person_id: person,
          },
          end_crm_organization_contact: { p_contact_id: contact },
          set_crm_party_kind: list(await party(db, null, tenant)),
        } satisfies Record<string, Arguments>;

        const owner = await staff(db, tenant);

        const users = [
          await addMember(db, tenant, { kind: "donor" }),
          await addMember(db, tenant, { kind: "missionary" }),
          await staff(db, tenant === A ? B : A),
        ];

        await writesNothing(db, async () => {
          for (const [name, data] of Object.entries(args)) {
            const values = { p_tenant_id: tenant, ...data };

            for (const user of users) {
              await expect(
                callAs(db, user, name, values),
                name,
              ).resolves.toMatchObject({ code: "42501" });
            }

            for (const role of ["anon", "service_role"]) {
              await db.query(`set local role ${role}`);

              const bindings = Object.keys(values)
                .map((k, index) => `${k} => $${index + 1}`)
                .join(",");

              await denied(
                db,
                "42501",
                `select public.${name}(${bindings})`,
                Object.values(values),
              );
              await db.query("reset role");
            }
          }

          await db.query("savepoint no_capability");
          await takeCrmManage(db);

          for (const [name, data] of Object.entries(args)) {
            await expect(
              callAs(db, owner, name, { p_tenant_id: tenant, ...data }),
              name,
            ).resolves.toMatchObject({ code: "42501" });
          }

          await db.query("rollback to no_capability");
        });

        for (const [name, data] of Object.entries(args)) {
          const creates = name.startsWith("create_") || name.startsWith("add_");
          const mutation = creates ? "added" : "changed";
          const outcome = name === "set_crm_party_kind" ? "done" : mutation;

          await expect(
            command(db, name, data, tenant),
            name,
          ).resolves.toMatchObject({ outcome });
        }
      }),
    30_000,
  );

  it("treats every foreign id, including the head and each member, as absent", () =>
    rollback(async () => {
      const here = await fixtures(A);
      const there = await fixtures(B);
      await writesNothing(db, async () => {
        for (const foreign of [
          there,
          {
            family: randomUUID(),
            person: randomUUID(),
            member: randomUUID(),
            org: randomUUID(),
            membership: randomUUID(),
            contact: randomUUID(),
          },
        ]) {
          const { family, person, org, contact, membership } = foreign;
          const absent = refused("not_found", person);
          await expect(createHousehold(db, [person])).resolves.toEqual(absent);
          await expect(
            createHousehold(db, [here.person], { head_party_id: person }),
          ).resolves.toEqual(absent);
          await expect(
            command(db, "update_crm_household", {
              p_household_id: here.family,
              p_values: { head_party_id: person },
            }),
          ).resolves.toEqual(absent);
          await expect(
            command(db, "add_crm_household_member", {
              p_household_id: here.family,
              p_person_id: person,
            }),
          ).resolves.toEqual(absent);
          await expect(
            command(db, "add_crm_organization_contact", {
              p_organization_id: here.org,
              p_person_id: person,
            }),
          ).resolves.toEqual(absent);
          await expect(
            command(db, "set_crm_party_kind", list(person)),
          ).resolves.toEqual({
            outcome: "done",
            records: [{ partyId: person, ...missingRecord }],
          });

          for (const [name, args] of [
            [
              "update_crm_household",
              { p_household_id: family, p_values: { name: "X" } },
            ],
            [
              "add_crm_household_member",
              { p_household_id: family, p_person_id: here.person },
            ],
            ["end_crm_household_member", { p_membership_id: membership }],
            [
              "update_crm_organization",
              { p_organization_id: org, p_values: { name: "X" } },
            ],
            [
              "add_crm_organization_contact",
              { p_organization_id: org, p_person_id: here.person },
            ],
            ["end_crm_organization_contact", { p_contact_id: contact }],
          ] as const) {
            await expect(command(db, name, args), name).resolves.toEqual(
              missingRecord,
            );
          }
        }
      });
    }));

  it.each(["archived", "merged", "withdrawn"] as const)(
    "rejects a %s party at either end of the relationship",
    (mode) =>
      rollback(async () => {
        const { family, member, org } = await fixtures(A);
        const other = await fixtures(A);

        for (const [id, target] of [
          [member, other.member],
          [family, other.family],
          [org, other.org],
        ]) {
          const assignment = {
            merged: "merged_into_party_id=$2",
            archived: "lifecycle_status='archived'",
            withdrawn: "import_archived_at=now()",
          }[mode];

          await db.query(
            `update parties set ${assignment} where id=$1`,
            mode === "merged" ? [id, target] : [id],
          );
        }

        await writesNothing(db, async () => {
          for (const [name, args] of [
            [
              "update_crm_household",
              { p_household_id: family, p_values: { name: "X" } },
            ],
            [
              "add_crm_household_member",
              { p_household_id: family, p_person_id: other.person },
            ],
            [
              "update_crm_organization",
              { p_organization_id: org, p_values: { name: "X" } },
            ],
            [
              "add_crm_organization_contact",
              { p_organization_id: org, p_person_id: other.person },
            ],
          ] as const) {
            await expect(command(db, name, args), name).resolves.toEqual(
              closed,
            );
          }

          const reason = refused("record_closed", member);
          await expect(createHousehold(db, [member])).resolves.toEqual(reason);
          await expect(
            command(db, "update_crm_household", {
              p_household_id: other.family,
              p_values: { head_party_id: member },
            }),
          ).resolves.toEqual(reason);
          await expect(
            command(db, "add_crm_household_member", {
              p_household_id: other.family,
              p_person_id: member,
            }),
          ).resolves.toEqual(reason);
          await expect(
            command(db, "add_crm_organization_contact", {
              p_organization_id: other.org,
              p_person_id: member,
            }),
          ).resolves.toEqual(reason);
          await expect(
            command(db, "set_crm_party_kind", list(member)),
          ).resolves.toEqual({
            outcome: "done",
            records: [{ partyId: member, ...closed }],
          });
        });
      }),
  );
});
