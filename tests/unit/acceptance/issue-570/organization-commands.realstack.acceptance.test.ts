import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { expandStoredValueSpellings } from "../../../../packages/api/src/admin/crm/filter-variants";
import { ADMIN_URL } from "../issue-2678/harness";
import { createAsStaff, valuesOf } from "../issue-620/harness";
import { A, B, migrated, party } from "./harness";
import {
  audit,
  command,
  idOf,
  invalid,
  refused,
  staff,
  writesNothing,
} from "./commands";

describe.skipIf(!ADMIN_URL)("AL-570 organization records", () => {
  const { db, rollback } = migrated();

  const create = (
    values: Record<string, string | boolean | number | null> = {},
    operation: string = randomUUID(),
    tenant = A,
  ) =>
    command(
      db,
      "create_crm_organization",
      {
        p_operation_id: operation,
        p_organization: { name: "Community", ...values },
      },
      tenant,
    );

  it.each([A, B])(
    "creates one organization and a donor the old church filter finds in %s",
    (tenant) =>
      rollback(async () => {
        const operation = randomUUID();

        const details = {
          name: " Community ",
          org_type: "church",
          legal_name: " Charity ",
          ein: "12-3456789",
          is_matching_gift_company: true,
          email: " contact@example.test ",
          phone: " 555 ",
          address_street: " Lane ",
          address_country: " GB ",
        };

        const id = idOf(
          await create(details, operation, tenant),
          "organizationId",
        );

        const { rows } = await db.query<{ id: string }>(
          `select d.id from donors d join parties p on (p.tenant_id,p.id)=(d.tenant_id,d.party_id)
 where d.tenant_id=$1 and p.id=$2 and d.type=any($3) and p.party_kind='org' and p.party_kind_source='staff'`,
          [tenant, id, expandStoredValueSpellings(["church"])],
        );

        expect(rows).toHaveLength(1);
        expect(
          (
            await db.query(
              "select name,type,organization,email,phone,address from donors where tenant_id=$1 and id=$2",
              [tenant, rows[0].id],
            )
          ).rows,
        ).toEqual([
          {
            name: "Community",
            type: "church",
            organization: "Charity",
            email: "contact@example.test",
            phone: "555",
            address: { street: "Lane", country: "GB" },
          },
        ]);
        await audit(
          db,
          id,
          "organization.create",
          {
            display_name: "Community",
            org_type: "church",
            legal_name: "Charity",
            ein: "123456789",
            is_matching_gift_company: true,
            email: "contact@example.test",
            phone: "555",
            address_street: "Lane",
            address_country: "GB",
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
          await expect(
            create({ ...details, ein: "123456789" }, operation, tenant),
          ).resolves.toEqual({
            outcome: "added",
            organizationId: id,
            repeated: true,
            state: "present",
          });
          await expect(create({}, operation, tenant)).resolves.toEqual(
            refused("identity_used"),
          );
          await expect(
            create({ email: "CONTACT@example.test" }, randomUUID(), tenant),
          ).resolves.toEqual(refused("email_taken"));
        });
      }),
  );

  it("shares identity with people, validates the whole input, and allows retry after refusal", () =>
    rollback(async () => {
      const previous = randomUUID();
      const operation = randomUUID();
      await expect(
        createAsStaff(
          db,
          await staff(db),
          valuesOf({ first_name: "One" }),
          previous,
        ),
      ).resolves.toMatchObject({ data: { outcome: "added" } });
      await writesNothing(db, async () => {
        await expect(create({}, previous)).resolves.toEqual(
          refused("identity_used"),
        );

        for (const values of [
          { name: null },
          { name: "  " },
          { name: 8 },
          { name: "x".repeat(201) },
          { org_type: "company" },
          { legal_name: "a".repeat(201) },
          { legal_name: 4 },
          { ein: 123_456_789 },
          { ein: "123-456789" },
          { ein: "12345678a" },
          { is_matching_gift_company: null },
          { phone: 5 },
          { address_zip: true },
          { address_city: "x".repeat(201) },
          { email: "bad" },
          { first_name: "x" },
          { unrecognized: true },
        ]) {
          await expect(
            create(values, operation),
            JSON.stringify(values),
          ).resolves.toEqual(invalid);
        }
      });
      idOf(await create({}, operation), "organizationId");
    }));

  it("edits profile fields alone and mirrors changed names and types for old readers", () =>
    rollback(async () => {
      const id = idOf(
        await create({
          org_type: "church",
          legal_name: "Old",
          ein: "123456789",
          email: "abc@example.test",
        }),
        "organizationId",
      );

      const update = (
        p_values: Record<string, string | null | boolean>,
        p_organization_id = id,
      ) =>
        command(db, "update_crm_organization", { p_organization_id, p_values });

      const donor = async () =>
        (
          await db.query(
            "select type,organization,name,email from donors where party_id=$1",
            [id],
          )
        ).rows;

      const patch = {
        org_type: "foundation",
        name: " Updated ",
        legal_name: "Now",
        ein: "12-3456789",
      };

      await expect(update(patch)).resolves.toEqual({ outcome: "changed" });
      await audit(
        db,
        id,
        "organization.update",
        { display_name: "Updated", org_type: "foundation", legal_name: "Now" },
        { display_name: "Community", org_type: "church", legal_name: "Old" },
      );
      await expect(donor()).resolves.toEqual([
        {
          type: "foundation",
          organization: "Now",
          name: "Updated",
          email: "abc@example.test",
        },
      ]);
      const person = await party(db, "person");
      await writesNothing(db, async () => {
        await expect(update(patch)).resolves.toEqual({ outcome: "unchanged" });
        await expect(update(patch, person)).resolves.toEqual(
          refused("not_an_organization"),
        );

        for (const values of [
          {},
          { name: null },
          { email: null },
          { phone: "x" },
          { address_city: "x" },
          { ein: "invalid" },
          { is_matching_gift_company: null },
          { org_type: "other" },
        ]) {
          await expect(update(values)).resolves.toEqual(invalid);
        }
      });

      const remove = {
        org_type: null,
        legal_name: null,
        ein: null,
        is_matching_gift_company: true,
      };

      await expect(update(remove)).resolves.toEqual({ outcome: "changed" });
      await audit(db, id, "organization.update", remove, {
        org_type: "foundation",
        legal_name: "Now",
        ein: "123456789",
        is_matching_gift_company: false,
      });
      await expect(donor()).resolves.toEqual([
        {
          type: "organization",
          organization: null,
          name: "Updated",
          email: "abc@example.test",
        },
      ]);
    }));

  it("adds a contact once per pair and records only identifiers and dates", () =>
    rollback(async () => {
      const id = idOf(await create(), "organizationId");
      const person = await party(db);

      const add = (
        p_person_id: string,
        p_organization_id = id,
        p_started_at: string | null = "2022-01-01T00:00:00Z",
      ) =>
        command(db, "add_crm_organization_contact", {
          p_person_id,
          p_organization_id,
          p_started_at,
        });

      const contactId = idOf(await add(person), "contactId");
      await audit(
        db,
        person,
        "party.kind_set",
        { party_kind: "person" },
        { party_kind: null },
      );
      await audit(db, contactId, "organization.contact_add", {
        org_party_id: id,
        contact_party_id: person,
        started_at: "2022-01-01T00:00:00+00:00",
      });
      await writesNothing(db, async () => {
        await expect(add(person)).resolves.toEqual({
          outcome: "unchanged",
          contactId,
        });
        await expect(add(id)).resolves.toEqual(refused("not_a_person", id));
        await expect(add(person, person)).resolves.toEqual(
          refused("not_an_organization"),
        );
        await expect(add(person, id, "2999-01-01")).resolves.toEqual(invalid);
      });
      idOf(
        await add(person, idOf(await create(), "organizationId"), null),
        "contactId",
      );
    }));

  it("ends a contact on closed records without deleting history", () =>
    rollback(async () => {
      const org = idOf(await create(), "organizationId");
      const person = await party(db);

      const id = idOf(
        await command(db, "add_crm_organization_contact", {
          p_organization_id: org,
          p_person_id: person,
          p_started_at: "2022-01-01T00:00:00Z",
        }),
        "contactId",
      );

      const finish = (p_ended_at: string | null) =>
        command(db, "end_crm_organization_contact", {
          p_contact_id: id,
          p_ended_at,
        });

      await db.query(
        "update parties set lifecycle_status='archived' where id=any($1)",
        [[org, person]],
      );
      await writesNothing(db, async () => {
        for (const date of ["2021-01-01", "2022-01-01", "2999-01-01"]) {
          await expect(finish(date)).resolves.toEqual(invalid);
        }
      });
      const date = "2023-01-01T00:00:00+00:00";
      await expect(finish(date)).resolves.toEqual({ outcome: "changed" });
      await audit(
        db,
        id,
        "organization.contact_end",
        { ended_at: date },
        { ended_at: null },
      );
      await expect(finish(null)).resolves.toEqual({ outcome: "unchanged" });
      expect(
        (
          await db.query(
            "select ended_at=$2::timestamptz as ended from org_contacts where id=$1",
            [id, date],
          )
        ).rows,
      ).toEqual([{ ended: true }]);
    }));
});
