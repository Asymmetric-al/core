import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import {
  A,
  B,
  denied,
  donor,
  household,
  joinHousehold,
  kindOf,
  migrated,
  party,
  setKind,
  worker,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-570 documented party kinds", () => {
  const { db, rollback } = migrated();

  const profile =
    "insert into public.org_profiles(tenant_id,id,org_type,ein) values ($1,$2,$3,$4)";

  const contact =
    "insert into public.org_contacts(tenant_id,org_party_id,contact_party_id) values ($1,$2,$3)";

  it("accepts a documented kind once, never converts an existing party to a household", () =>
    rollback(async () => {
      const id = await party(db);

      for (const kind of ["group", "individual", "church", "household"]) {
        await denied(db, "23514", setKind, [id, kind]);
      }

      for (const set of [
        "party_kind='person'",
        "party_kind_source='staff'",
        "party_kind='org', party_kind_source='name'",
      ]) {
        await denied(
          db,
          "23514",
          `update public.parties set ${set} where id=$1`,
          [id],
        );
      }

      await db.query(setKind, [id, "person"]);
      await denied(db, "23514", setKind, [id, "org"]);
      await denied(
        db,
        "23514",
        "update public.parties set party_kind=null,party_kind_source=null where id=$1",
        [id],
      );
      await denied(
        db,
        "23514",
        "update public.parties set party_kind_source='import' where id=$1",
        [id],
      );
      await expect(kindOf(db, id)).resolves.toMatchObject([
        { party_kind: "person", party_kind_source: "staff" },
      ]);
    }));

  it("records only an explicit organization type at donor creation and trims the legal name once", () =>
    rollback(async () => {
      for (const [type, name, orgType, legal] of [
        ["Church", "  Test  ", "church", "Test"],
        ["FOUNDATION", "   ", "foundation", null],
        [" Organization ", null, null, null],
      ]) {
        const id = await party(db);
        await db.query(donor, [A, id, type, name]);
        await db.query(
          "update public.donors set type='individual',organization='Other' where party_id=$1",
          [id],
        );
        await expect(kindOf(db, id)).resolves.toEqual([
          {
            party_kind: "org",
            party_kind_source: "donor_type",
            org_type: orgType,
            legal_name: legal,
          },
        ]);
      }
    }));

  it("neither the default individual, a login, names, spouse, organization, missing or unknown types nor subsequent edits supply a fact", () =>
    rollback(async () => {
      for (const type of [
        undefined,
        null,
        "Individual",
        "household",
        "company",
        "agency",
        "school",
        "person",
        "unknown",
      ]) {
        const id = await party(db);

        if (type === undefined) {
          await db.query(
            "insert into public.donors(tenant_id,party_id) values($1,$2)",
            [A, id],
          );
          const user = randomUUID();
          await db.query("insert into auth.users(id) values($1)", [user]);
          await db.query(
            "insert into public.account_links(tenant_id,user_id,party_id,linked_via) values($1,$2,$3,'account_claim')",
            [A, user, id],
          );
        } else {
          await db.query(donor, [A, id, type, "Church Ministry"]);
        }

        expect(
          (
            await db.query("select type from public.donors where party_id=$1", [
              id,
            ])
          ).rows,
        ).toEqual([{ type: type === undefined ? "individual" : type }]);
        await db.query(
          "update public.donors set type='church',organization='Test' where party_id=$1",
          [id],
        );
        await db.query("select * from private.fill_party_kinds(null,1000)");
        await db.query("select * from private.fill_party_kinds(null,1000)");
        await expect(kindOf(db, id)).resolves.toEqual([
          {
            party_kind: null,
            party_kind_source: null,
            org_type: null,
            legal_name: null,
          },
        ]);
      }
    }));

  it("never changes a known kind or creates a profile on a person, including when a donor moves", () =>
    rollback(async () => {
      for (const kind of ["person", "org"]) {
        const id = await party(db, kind);

        if (kind === "org") {
          await db.query(profile, [A, id, "business", "123456789"]);
        }

        await db.query(donor, [A, id, "Church", "Ignored"]);
        await db.query(
          "update public.donors set type='foundation' where party_id=$1",
          [id],
        );
        await expect(kindOf(db, id)).resolves.toEqual([
          {
            party_kind: kind,
            party_kind_source: "staff",
            org_type: kind === "org" ? "business" : null,
            legal_name: null,
          },
        ]);
        const other = await party(db);
        await db.query(
          "update public.donors set party_id=$1 where party_id=$2",
          [other, id],
        );
        await db.query("select * from private.fill_party_kinds(null,1000)");
        await db.query("select * from private.fill_party_kinds(null,1000)");
        await expect(kindOf(db, other)).resolves.toMatchObject([
          { party_kind: null, party_kind_source: null },
        ]);
      }
    }));

  it("keeps a known organization when its first donor takes the individual default", () =>
    rollback(async () => {
      const id = await party(db, "org");
      await db.query(profile, [A, id, "business", null]);
      const before = await kindOf(db, id);
      expect(
        (
          await db.query(
            "insert into public.donors(tenant_id,party_id) values($1,$2) returning party_id,type",
            [A, id],
          )
        ).rows,
      ).toEqual([{ party_id: id, type: "individual" }]);
      await expect(kindOf(db, id)).resolves.toEqual(before);
    }));

  it.each([false, true])(
    "a legacy worker takes precedence over a new church donor, already filled %s",
    (filled) =>
      rollback(async () => {
        const id = await party(db);
        await db.query(
          "alter table public.missionaries disable trigger missionaries_record_party_kind",
        );
        await db.query(worker, [id, A]);
        await db.query(
          "alter table public.missionaries enable trigger missionaries_record_party_kind",
        );

        if (filled) {
          await db.query("select * from private.fill_party_kinds(null,1000)");
        }

        await expect(kindOf(db, id)).resolves.toMatchObject([
          { party_kind: filled ? "person" : null },
        ]);
        await db.query(donor, [A, id, "Church", "Test"]);
        await expect(kindOf(db, id)).resolves.toEqual([
          {
            party_kind: "person",
            party_kind_source: "ministry",
            org_type: null,
            legal_name: null,
          },
        ]);
        expect(
          (
            await db.query("select 1 from public.org_profiles where id=$1", [
              id,
            ])
          ).rows,
        ).toEqual([]);
      }),
  );

  it("the fill uses creation receipts after ministry assignments and before donor types", () =>
    rollback(async () => {
      const staff = await party(db);
      const imported = await party(db, null, B);
      const assigned = await party(db);
      const erased = await party(db, null, B);
      await db.query(
        "alter table public.missionaries disable trigger missionaries_record_party_kind",
      );
      await db.query(worker, [assigned, A]);
      await db.query(
        "alter table public.missionaries enable trigger missionaries_record_party_kind",
      );
      await db.query(
        "alter table public.donors disable trigger donors_record_party_kind",
      );
      await db.query(donor, [A, staff, "church", null]);
      await db.query(
        "alter table public.donors enable trigger donors_record_party_kind",
      );
      await db.query(
        `insert into public.crm_person_receipts(tenant_id,identity,values_digest,party_id) values
          ($1,'crm/' || gen_random_uuid(),repeat('a',64),$3),
          ($2,'import/' || gen_random_uuid() || '/row/1',repeat('b',64),$4),
          ($1,'crm/' || gen_random_uuid(),repeat('c',64),$5),
          ($2,'crm/' || gen_random_uuid(),repeat('d',64),$6)`,
        [A, B, staff, imported, assigned, erased],
      );
      await db.query(
        "update public.crm_person_receipts set party_id=null,values_digest=null,erased_at=now() where party_id=$1",
        [erased],
      );
      await db.query("select * from private.fill_party_kinds(null,1000)");
      await expect(kindOf(db, staff)).resolves.toMatchObject([
        { party_kind: "person", party_kind_source: "staff", org_type: null },
      ]);
      await expect(kindOf(db, imported)).resolves.toMatchObject([
        { party_kind: "person", party_kind_source: "import" },
      ]);
      await expect(kindOf(db, assigned)).resolves.toMatchObject([
        { party_kind: "person", party_kind_source: "ministry" },
      ]);
      await expect(kindOf(db, erased)).resolves.toMatchObject([
        { party_kind: null, party_kind_source: null },
      ]);
    }));

  it("the oldest creation receipt determines the person's source", () =>
    rollback(async () => {
      const id = await party(db);
      await db.query(
        `insert into public.crm_person_receipts(tenant_id,identity,values_digest,party_id,created_at) values
          ($1,'crm/' || gen_random_uuid(),repeat('a',64),$2,'2026-12-02T00:00:00Z'),
          ($1,'import/' || gen_random_uuid() || '/row/1',repeat('b',64),$2,'2026-12-01T00:00:00Z')`,
        [A, id],
      );
      await db.query("select * from private.fill_party_kinds(null,1000)");
      await expect(kindOf(db, id)).resolves.toMatchObject([
        { party_kind: "person", party_kind_source: "import" },
      ]);
    }));

  it("the fill ignores another tenant's creation receipt even without the foreign key", () =>
    rollback(async () => {
      const id = await party(db);
      await db.query(
        "alter table public.crm_person_receipts drop constraint crm_person_receipts_party_fkey",
      );
      await db.query(
        `insert into public.crm_person_receipts(tenant_id,identity,values_digest,party_id)
          values ($1,'crm/' || gen_random_uuid(),repeat('a',64),$2)`,
        [B, id],
      );
      await db.query("select * from private.fill_party_kinds(null,1000)");
      await expect(kindOf(db, id)).resolves.toMatchObject([
        { party_kind: null, party_kind_source: null },
      ]);
    }));

  it("the fill leaves default, missing and unknown donor types undocumented, including after a later type edit", () =>
    rollback(async () => {
      const ids = [
        await party(db),
        await party(db),
        await party(db),
        await party(db),
      ];

      await db.query(
        "alter table public.donors disable trigger donors_record_party_kind",
      );
      await db.query(
        "insert into public.donors(tenant_id,party_id,type) values ($1,$2,default),($1,$3,null),($1,$4,'unknown'),($1,$5,default)",
        [A, ...ids],
      );
      await db.query(
        "alter table public.donors enable trigger donors_record_party_kind",
      );
      await db.query(
        "update public.donors set type='church' where party_id=$1",
        [ids[3]],
      );
      await db.query("select * from private.fill_party_kinds(null,1000)");
      await db.query("select * from private.fill_party_kinds(null,1000)");

      for (const id of ids) {
        await expect(kindOf(db, id)).resolves.toEqual([
          {
            party_kind: null,
            party_kind_source: null,
            org_type: null,
            legal_name: null,
          },
        ]);
      }
    }));

  it("rejects a household donor on insert and re-point and requires the donor's organization", () =>
    rollback(async () => {
      const home = await household(db);
      const id = await party(db);
      await denied(db, "23514", donor, [A, home, "church", null]);
      await db.query(donor, [A, id, null, null]);
      await denied(
        db,
        "23514",
        "update public.donors set party_id=$1 where party_id=$2",
        [home, id],
      );
      await denied(
        db,
        "23503",
        "update public.donors set tenant_id=$1 where party_id=$2",
        [B, id],
      );
      await denied(
        db,
        "23514",
        "update public.donors set tenant_id=null where party_id=$1",
        [id],
      );
      await denied(db, "23503", donor, [B, id, null, null]);
      expect(
        (
          await db.query(
            "select 1 from public.donations g join public.donors d on d.id=g.donor_id join public.parties p on p.id=d.party_id where p.party_kind='household'",
          )
        ).rows,
      ).toEqual([]);
    }));

  it("documents a worker on insert or re-point and checks both directions even for a preexisting worker", () =>
    rollback(async () => {
      const first = await party(db);
      const second = await party(db);
      await db.query(worker, [first, A]);
      await db.query(
        "update public.missionaries set party_id=$1 where party_id=$2",
        [second, first],
      );

      for (const id of [first, second]) {
        await expect(kindOf(db, id)).resolves.toMatchObject([
          { party_kind: "person", party_kind_source: "ministry" },
        ]);
      }

      for (const kind of ["org", "household"]) {
        const id = await party(db, kind);
        await denied(db, "23514", worker, [id, A]);
        await denied(
          db,
          "23514",
          "update public.missionaries set party_id=$1 where party_id=$2",
          [id, second],
        );
      }

      const old = await party(db);
      await db.query(
        "alter table public.missionaries disable trigger missionaries_record_party_kind",
      );
      await db.query(worker, [old, A]);
      await db.query(
        "alter table public.missionaries enable trigger missionaries_record_party_kind",
      );
      await denied(db, "23514", setKind, [old, "org"]);
    }));

  it("rejects missing, wrong-kind, unknown and foreign parties on every subtype and link", () =>
    rollback(async () => {
      const home = await household(db);
      const person = await party(db, "person");
      const org = await party(db, "org");
      await db.query(profile, [A, org, "school", null]);
      const otherOrg = await party(db, "org", B);
      await db.query(profile, [B, otherOrg, null, null]);
      const missing = randomUUID();
      const unknown = await party(db);
      const foreignHome = await household(db, B);

      for (const bad of [missing, person, unknown, foreignHome]) {
        await denied(
          db,
          "23503",
          "insert into public.households(tenant_id,id) values ($1,$2)",
          [A, bad],
        );
      }

      for (const bad of [missing, person, unknown, otherOrg]) {
        await denied(db, "23503", profile, [A, bad, null, null]);
      }

      for (const bad of [missing, org, unknown, await party(db, "person", B)]) {
        await denied(
          db,
          "23503",
          "update public.households set head_party_id=$1 where id=$2",
          [bad, home],
        );
        await denied(db, "23503", joinHousehold, [
          A,
          home,
          bad,
          "2020-01-01",
          null,
          null,
        ]);
        await denied(db, "23503", contact, [A, org, bad]);
      }

      for (const bad of [missing, person, foreignHome]) {
        await denied(db, "23503", joinHousehold, [
          A,
          bad,
          person,
          "2020-01-01",
          null,
          null,
        ]);
      }

      for (const bad of [missing, person, otherOrg]) {
        await denied(db, "23503", contact, [A, bad, person]);
      }

      await denied(db, "23514", profile, [
        A,
        await party(db, "org"),
        "club",
        null,
      ]);
      await denied(db, "23514", profile, [
        A,
        await party(db, "org"),
        null,
        "12-3456789",
      ]);
      await db.query(contact, [A, org, person]);
      await denied(db, "23505", contact, [A, org, person]);
      await denied(
        db,
        "23514",
        "update public.org_contacts set ended_at=started_at where org_party_id=$1",
        [org],
      );
      await db.query(
        "update public.org_contacts set ended_at=started_at+interval '1 day' where org_party_id=$1",
        [org],
      );
      await db.query(contact, [A, org, person]);
      expect(
        (
          await db.query(
            "select ended_at is null active from public.org_contacts where org_party_id=$1 order by active",
            [org],
          )
        ).rows,
      ).toEqual([{ active: false }, { active: true }]);
    }));

  it("checks intervals before comparing them and prevents overlap across all households on insert and update", () =>
    rollback(async () => {
      const home = await household(db);
      const other = await household(db);
      const id = await party(db, "person");
      await db.query(joinHousehold, [
        A,
        home,
        id,
        "2010-01-01",
        "2020-01-01",
        "partner",
      ]);

      for (const target of [home, other]) {
        await denied(db, "23P01", joinHousehold, [
          A,
          target,
          id,
          "2015-01-01",
          "2018-01-01",
          "spouse",
        ]);
      }

      await denied(
        db,
        "23514",
        joinHousehold,
        [A, home, id, "2015-01-01", "2014-01-01", null],
        "household_members_interval_check",
      );
      await denied(
        db,
        "23514",
        joinHousehold,
        [A, home, id, "2015-01-01", "2015-01-01", null],
        "household_members_interval_check",
      );
      await denied(db, "23514", joinHousehold, [
        A,
        home,
        id,
        "2020-01-01",
        null,
        "head",
      ]);
      await db.query(joinHousehold, [
        A,
        other,
        id,
        "2020-01-01",
        null,
        "child",
      ]);
      await denied(db, "23P01", joinHousehold, [
        A,
        home,
        id,
        "2021-01-01",
        null,
        null,
      ]);
      await denied(
        db,
        "23P01",
        "update public.household_members set ended_at=null where household_id=$1",
        [home],
      );
      expect(
        (
          await db.query(
            `select household_id,include_in_name,include_in_greeting from public.household_members
      where member_party_id=$1 and started_at<=now() and (ended_at is null or ended_at>now())`,
            [id],
          )
        ).rows,
      ).toEqual([
        {
          household_id: other,
          include_in_name: true,
          include_in_greeting: true,
        },
      ]);
    }));

  it("rejects a single second of overlap at either end and on moving the end", () =>
    rollback(async () => {
      const home = await household(db);
      const other = await household(db);
      const id = await party(db, "person");
      expect.hasAssertions();
      const start = "2020-02-01T00:00:00Z";
      const end = "2020-03-01T00:00:00Z";
      const into = "2020-02-01T00:00:01Z";
      const earlier = "2020-01-01T00:00:00Z";
      await db.query(joinHousehold, [A, home, id, start, end, null]);
      await denied(db, "23P01", joinHousehold, [
        A,
        other,
        id,
        earlier,
        into,
        null,
      ]);
      await denied(db, "23P01", joinHousehold, [
        A,
        other,
        id,
        "2020-02-29T23:59:59Z",
        null,
        null,
      ]);
      await db.query(joinHousehold, [A, other, id, earlier, start, null]);
      await denied(
        db,
        "23P01",
        "update public.household_members set ended_at=$2 where household_id=$1",
        [other, into],
      );
    }));

  it("keeps the member, their identity and all gifts when a membership ends", () =>
    rollback(async () => {
      const gifts = () =>
        db.query<{ id: string; donor: string; gift: string }>(
          `select p.id,d.id donor,g.id gift from public.parties p join public.donors d on d.party_id=p.id
      join public.donations g on g.donor_id=d.id where p.tenant_id=$1 and p.party_kind='person' order by g.id`,
          [A],
        );

      const before = await gifts();
      expect(before.rows.length).toBeGreaterThan(0);
      const id = before.rows.at(0)?.id;
      await db.query(
        "delete from public.household_members where member_party_id=$1",
        [id],
      );
      await db.query(joinHousehold, [
        A,
        await household(db),
        id,
        "2011-01-01",
        null,
        null,
      ]);
      await db.query(
        "update public.household_members set ended_at=now() where member_party_id=$1",
        [id],
      );
      expect(
        (
          await db.query(
            "select member_party_id from public.household_members where member_party_id=$1",
            [id],
          )
        ).rows,
      ).toEqual([{ member_party_id: id }]);
      expect((await gifts()).rows).toEqual(before.rows);
    }));
});
