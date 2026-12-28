import { readRequiredRow } from "../../../fixtures/pg-results";
import type { Arguments } from "../issue-2552/harness";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { expandStoredValueSpellings } from "../../../../packages/api/src/admin/crm/filter-variants";
import { ADMIN_URL } from "../issue-2678/harness";
import { createAsStaff, valuesOf } from "../issue-620/harness";
import { A, B, denied, household, kindOf, migrated, party } from "./harness";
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
    values: Arguments = {},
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
              [tenant, readRequiredRow(rows[0]).id],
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

        const cases: Arguments[] = [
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
        ];

        for (const values of cases) {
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

      const update = (p_values: Arguments, p_organization_id = id) =>
        command(db, "update_crm_organization", { p_organization_id, p_values });

      const donor = async () =>
        (
          await db.query<{
            name: string;
            type: string;
            organization: string | null;
            email: string;
          }>(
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

        const cases: Arguments[] = [
          {},
          { name: null },
          { email: null },
          { phone: "x" },
          { address_city: "x" },
          { ein: "invalid" },
          { is_matching_gift_company: null },
          { org_type: "other" },
        ];

        for (const values of cases) {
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

  it("keeps the existing donor name on a profile-only edit", () =>
    rollback(async () => {
      const id = idOf(await create(), "organizationId");
      await db.query(
        "update donors set name='Correspondence' where party_id=$1",
        [id],
      );
      await expect(
        command(db, "update_crm_organization", {
          p_organization_id: id,
          p_values: { legal_name: "Legal" },
        }),
      ).resolves.toEqual({ outcome: "changed" });
      expect(
        (
          await db.query(
            "select name,organization from donors where party_id=$1",
            [id],
          )
        ).rows,
      ).toEqual([{ name: "Correspondence", organization: "Legal" }]);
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

  it("classifies a mixed list in the order requested without overwriting a worker or an existing kind", () =>
    rollback(async () => {
      const id = await party(db);
      const who = await party(db);
      const other = await party(db, null, B);
      const closedId = await party(db);
      const existing = await party(db, "org");
      const home = await party(db, "household");
      const missing = randomUUID();
      await db.query(
        "update parties set lifecycle_status='archived' where id=$1",
        [closedId],
      );
      await db.query(
        "insert into donors(tenant_id,party_id,organization) values($1,$2,'  Recorded Ltd  '),($1,$3,null)",
        [A, id, who],
      );

      const worker = readRequiredRow(
        (
          await db.query<{ party_id: string }>(
            "select party_id from missionaries where tenant_id=$1 and party_id is not null limit 1",
            [A],
          )
        ).rows[0],
      ).party_id;

      const set = (
        ids: string[],
        p_kind: string,
        p_org_type: string | null = null,
      ) =>
        command(db, "set_crm_party_kind", {
          p_party_ids: `{${ids.join(",")}}`,
          p_kind,
          p_org_type,
        });

      const ids = [other, closedId, worker, home, id, existing, missing];
      await expect(set(ids, "org", "foundation")).resolves.toEqual({
        outcome: "done",
        records: [
          { partyId: other, ...refused("not_found") },
          { partyId: closedId, ...refused("record_closed") },
          { partyId: worker, ...refused("kind_is_set") },
          { partyId: home, ...refused("kind_is_set") },
          { partyId: id, outcome: "changed" },
          { partyId: existing, outcome: "unchanged" },
          { partyId: missing, ...refused("not_found") },
        ],
      });
      await audit(
        db,
        id,
        "party.kind_set",
        {
          party_kind: "org",
          org_type: "foundation",
          legal_name: "Recorded Ltd",
        },
        { party_kind: null },
        "crm_list",
      );
      expect(
        (
          await db.query(
            "select type,organization,org_type,legal_name from donors d join org_profiles o on o.id=d.party_id where d.party_id=$1",
            [id],
          )
        ).rows,
      ).toEqual([
        {
          type: "foundation",
          organization: "Recorded Ltd",
          org_type: "foundation",
          legal_name: "Recorded Ltd",
        },
      ]);
      await expect(set([who, worker, id], "person")).resolves.toEqual({
        outcome: "done",
        records: [
          { partyId: who, outcome: "changed" },
          { partyId: worker, outcome: "unchanged" },
          { partyId: id, ...refused("kind_is_set") },
        ],
      });
      await audit(
        db,
        who,
        "party.kind_set",
        { party_kind: "person" },
        { party_kind: null },
        "crm_list",
      );
      expect(
        (await db.query("select type from donors where party_id=$1", [who]))
          .rows,
      ).toEqual([{ type: "individual" }]);
      await writesNothing(db, async () => {
        for (const input of [
          [],
          [id, id],
          Array.from({ length: 101 }, () => randomUUID()),
          ["NULL"],
        ]) {
          await expect(set(input, "org")).resolves.toEqual(invalid);
        }

        await expect(set([who], "household")).resolves.toEqual(invalid);
        await expect(set([who], "person", "church")).resolves.toEqual(invalid);
        await expect(set([who], "org", "bad")).resolves.toEqual(invalid);
        await expect(set([id], "org", "church")).resolves.toEqual({
          outcome: "done",
          records: [{ partyId: id, outcome: "unchanged" }],
        });
      });
    }));

  it("uses the entered tenant for an organization donor", () =>
    rollback(async () => {
      const id = await party(db, "org", B);
      await db.query("select tenant_guard.enter($1)", [A]);
      await db.query("set local role tenant_guard");
      await denied(
        db,
        "42501",
        "select private.insert_crm_organization_donor($1,$2,'New',null,null,null,'organization',null)",
        [B, id],
      );
      await db.query("reset role");
      expect(
        (
          await db.query(
            "select id from donors where tenant_id=$1 and party_id=$2",
            [B, id],
          )
        ).rows,
      ).toEqual([]);
    }));

  it("documents people, members, households and organizations at import with the supplied actor and surface", () =>
    rollback(async () => {
      const { user } = await staff(db);
      const member = await party(db);
      const identity = `import/${randomUUID()}/row/`;
      await db.query("select tenant_guard.enter($1)", [A]);
      await db.query("set local role tenant_guard");

      const run = async () =>
        readRequiredRow(
          (
            await db.query<{ home: unknown; org: unknown }>(
              `select tenant_guard.create_household($1,$2,$4,'api',tenant_guard.household_values($5)) as home,
        tenant_guard.create_organization($1,$3,$4,'api',tenant_guard.organization_values($6)) as org`,
              [
                A,
                `${identity}1`,
                `${identity}2`,
                user,
                { name: "Family", members: [{ party_id: member }] },
                { name: "Charity" },
              ],
            )
          ).rows[0],
        );

      const { home, org } = await run();
      const householdId = idOf(home, "householdId");
      const organizationId = idOf(org, "organizationId");
      await expect(run()).resolves.toEqual({
        home: {
          outcome: "added",
          householdId,
          state: "present",
          repeated: true,
        },
        org: {
          outcome: "added",
          organizationId,
          state: "present",
          repeated: true,
        },
      });

      const person = readRequiredRow(
        (
          await db.query<{ id: string }>(
            `select tenant_guard.create_person($1,$2,$3,'api','{"first_name":"Contact","typed_email":null}',null) ->> 'personId' as id`,
            [A, `${identity}3`, user],
          )
        ).rows[0],
      );

      await db.query("reset role");

      for (const [id, kind] of [
        [person.id, "person"],
        [member, "person"],
        [householdId, "household"],
        [organizationId, "org"],
      ] as const) {
        await expect(kindOf(db, id)).resolves.toMatchObject([
          { party_kind: kind, party_kind_source: "import" },
        ]);
      }

      await audit(
        db,
        member,
        "party.kind_set",
        { party_kind: "person" },
        { party_kind: null },
        "api",
      );
      await audit(
        db,
        householdId,
        "household.create",
        {
          display_name: "Family",
          head_party_id: null,
          include_in_name: true,
          include_in_greeting: true,
        },
        null,
        "api",
      );
      await audit(
        db,
        organizationId,
        "organization.create",
        {
          display_name: "Charity",
          org_type: null,
          legal_name: null,
          ein: null,
          is_matching_gift_company: false,
        },
        null,
        "api",
      );
      expect(
        (
          await db.query(
            "select identity from crm_person_receipts where tenant_id=$1 and identity like $2",
            [A, `${identity}%`],
          )
        ).rows,
      ).toHaveLength(3);
    }));

  it("opens a new contact after the previous one ended", () =>
    rollback(async () => {
      const org = idOf(await create(), "organizationId");
      const person = await party(db);

      const add = (p_started_at: string) =>
        command(db, "add_crm_organization_contact", {
          p_organization_id: org,
          p_person_id: person,
          p_started_at,
        });

      const first = idOf(await add("2020-01-01"), "contactId");
      await expect(
        command(db, "end_crm_organization_contact", {
          p_contact_id: first,
          p_ended_at: "2021-01-01",
        }),
      ).resolves.toEqual({ outcome: "changed" });
      const next = idOf(await add("2022-01-01"), "contactId");
      expect(next).not.toBe(first);
      await audit(db, next, "organization.contact_add", {
        org_party_id: org,
        contact_party_id: person,
        started_at: "2022-01-01T00:00:00+00:00",
      });
      expect(
        (
          await db.query(
            "select id, ended_at is null as active from org_contacts where org_party_id=$1 order by started_at",
            [org],
          )
        ).rows,
      ).toEqual([
        { id: first, active: false },
        { id: next, active: true },
      ]);
    }));

  it("repairs only supplied donor copies even when the official values are unchanged", () =>
    rollback(async () => {
      const id = idOf(
        await create({ legal_name: "Official", org_type: "school" }),
        "organizationId",
      );

      await db.query(
        "update donors set name='Prior',organization='Other',type='church' where party_id=$1",
        [id],
      );

      const update = (p_values: Arguments) =>
        command(db, "update_crm_organization", {
          p_organization_id: id,
          p_values,
        });

      const saved = async () =>
        (
          await db.query<{
            name: string | null;
            organization: string | null;
            type: string;
          }>("select name,organization,type from donors where party_id=$1", [
            id,
          ])
        ).rows;

      const official = async () =>
        (
          await db.query<{ party: string; profile: string }>(
            "select p.updated_at::text as party,o.updated_at::text as profile from parties p join org_profiles o using(tenant_id,id) where id=$1",
            [id],
          )
        ).rows;

      const initial = await official();
      await expect(update({ name: "Community" })).resolves.toEqual({
        outcome: "changed",
      });
      await expect(saved()).resolves.toEqual([
        { name: "Community", organization: "Other", type: "church" },
      ]);
      await audit(
        db,
        id,
        "organization.update",
        { display_name: "Community" },
        { display_name: "Prior" },
      );

      const values = {
        name: "Community",
        legal_name: "Official",
        org_type: "school",
      };

      await expect(update(values)).resolves.toEqual({ outcome: "changed" });
      await expect(saved()).resolves.toEqual([
        { name: "Community", organization: "Official", type: "organization" },
      ]);
      await audit(
        db,
        id,
        "organization.update",
        { legal_name: "Official", org_type: "organization" },
        { legal_name: "Other", org_type: "church" },
      );
      await expect(official()).resolves.toEqual(initial);
      await writesNothing(db, async () => {
        await expect(update(values)).resolves.toEqual({ outcome: "unchanged" });
      });
    }));

  it("advances updated_at only on the rows that change, including a newly recorded kind", () =>
    rollback(async () => {
      const age = async (
        table:
          | "parties"
          | "households"
          | "household_members"
          | "org_profiles"
          | "org_contacts"
          | "donors",
        id: string,
      ) => {
        const key = table === "donors" ? "party_id" : "id";
        const row = `tenant_id=$1 and ${key}=$2`;
        await expect(
          db.query(`update ${table} set updated_at='2000-01-01' where ${row}`, [
            A,
            id,
          ]),
        ).resolves.toMatchObject({ rowCount: 1 });

        return async () => {
          const result = await db.query(
            `select updated_at >= transaction_timestamp() as moved from ${table} where ${row}`,
            [A, id],
          );

          expect(result.rows, table).toEqual([{ moved: true }]);
        };
      };

      const person = await party(db);
      const explicit = await party(db);
      const org = idOf(await create(), "organizationId");
      const home = await household(db);
      const personChanged = await age("parties", person);
      const kindChanged = await age("parties", explicit);
      const householdChanged = await age("households", home);
      const profileChanged = await age("org_profiles", org);
      const donorChanged = await age("donors", org);

      const member = idOf(
        await command(db, "add_crm_household_member", {
          p_household_id: home,
          p_person_id: person,
        }),
        "membershipId",
      );

      const contact = idOf(
        await command(db, "add_crm_organization_contact", {
          p_organization_id: org,
          p_person_id: person,
        }),
        "contactId",
      );

      const membershipChanged = await age("household_members", member);
      const contactChanged = await age("org_contacts", contact);

      const set = (p_kind: string) =>
        command(db, "set_crm_party_kind", {
          p_party_ids: `{${explicit}}`,
          p_kind,
        });

      const update = (legal_name: string) =>
        command(db, "update_crm_organization", {
          p_organization_id: org,
          p_values: { legal_name },
        });

      const head = (head_party_id: string) =>
        command(db, "update_crm_household", {
          p_household_id: home,
          p_values: { head_party_id },
        });

      const endMember = (p_ended_at: string | null) =>
        command(db, "end_crm_household_member", {
          p_membership_id: member,
          p_ended_at,
        });

      const endContact = (p_ended_at: string | null) =>
        command(db, "end_crm_organization_contact", {
          p_contact_id: contact,
          p_ended_at,
        });

      await personChanged();
      await expect(set("org")).resolves.toEqual({
        outcome: "done",
        records: [{ partyId: explicit, outcome: "changed" }],
      });
      await kindChanged();
      await expect(update("Official")).resolves.toEqual({ outcome: "changed" });
      await profileChanged();
      await donorChanged();

      const renamed = await age("parties", org);
      await expect(
        command(db, "update_crm_organization", {
          p_organization_id: org,
          p_values: { name: "Renamed" },
        }),
      ).resolves.toEqual({ outcome: "changed" });
      await renamed();
      await expect(head(person)).resolves.toEqual({ outcome: "changed" });
      await householdChanged();

      const headCleared = await age("households", home);
      await writesNothing(db, async () => {
        await expect(set("org")).resolves.toMatchObject({
          records: [{ outcome: "unchanged" }],
        });
        await expect(set("person")).resolves.toMatchObject({
          records: [refused("kind_is_set")],
        });
        await expect(update("Official")).resolves.toEqual({
          outcome: "unchanged",
        });
        await expect(update("x".repeat(201))).resolves.toEqual(invalid);
        await expect(head(person)).resolves.toEqual({ outcome: "unchanged" });
        await expect(head(org)).resolves.toEqual(refused("not_a_person", org));
        await expect(endMember("2001-01-01")).resolves.toEqual(invalid);
        await expect(endContact("2001-01-01")).resolves.toEqual(invalid);
      });
      await expect(endMember(null)).resolves.toEqual({
        outcome: "changed",
        headCleared: true,
      });
      await membershipChanged();
      await headCleared();
      await expect(endContact(null)).resolves.toEqual({ outcome: "changed" });
      await contactChanged();
      await writesNothing(db, async () => {
        await expect(endMember(null)).resolves.toEqual({
          outcome: "unchanged",
        });
        await expect(endContact(null)).resolves.toEqual({
          outcome: "unchanged",
        });
      });
    }));
});
