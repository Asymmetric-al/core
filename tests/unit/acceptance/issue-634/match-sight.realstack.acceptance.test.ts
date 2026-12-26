import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import { createMatchSight } from "../../../../packages/api/src/admin/crm/match-sight";
import type { RestrictedMatch } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asService, asServiceWithin } from "../issue-2547/database-world";
import { clientOf } from "../issue-2547/harness";
import {
  addMember,
  codeOf,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import {
  addPeople,
  linkLogin,
  mergeAway,
  runningCheck,
} from "./people-in-core";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const AUDIT = "public.sensitive_read_audit";
const HIDDEN = { sight: "hidden" };

const ROLLBACK =
  "supabase/migrations/rollback_20270357403000_al634_match_sight.sql";

const FUNCTIONS = [
  "public.crm_match_sight(uuid,uuid,uuid[])",
  "public.crm_staff_parties(uuid,uuid[])",
  "public.record_restricted_matches(uuid,uuid,uuid,text[],uuid[])",
  "tenant_guard.record_restricted_matches(uuid,uuid,uuid,text[],uuid[])",
];

const times = <Item>(count: number, make: (index: number) => Item) =>
  Array.from({ length: count }, (_, index) => make(index));

const uuids = (count: number) => times(count, () => randomUUID());

const wholeName = (value: string) => [
  { field: "first_name", value },
  { field: "last_name", value },
];

const numberIn = (rows: readonly unknown[]) =>
  z.object({ n: z.number() }).parse(rows[0]).n;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#634: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

const matchesOf = (
  world: RealWorld,
  importId: string,
  recordIds: readonly string[],
): RestrictedMatch[] =>
  recordIds.map((recordId, index) => ({
    identity: `${importId}/row/${index + 2}/${recordId}`,
    tenantId: identifier(world.A),
    actorId: identifier(world.personOf(world.A)),
    importId: identifier(importId),
    fileId: identifier(randomUUID()),
    mappingVersion: 1,
    row: index + 2,
    recordId: identifier(recordId),
  }));

describe.skipIf(!ADMIN_URL)("#634 who may see a match", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  let world: RealWorld;

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
    world = await realWorld(db);
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  const live = () => createMatchSight(clientOf(world.work));

  const viewer = (tenant = world.A, person = world.personOf(tenant)) => ({
    tenantId: identifier(tenant),
    personId: identifier(person),
  });

  const profileOf = async (user: string) => {
    const { rows } = await db.query(
      "select id from public.profiles where user_id = $1",
      [user],
    );

    return z.object({ id: z.string() }).parse(rows[0]).id;
  };

  const attempt = async (sql: string, values: unknown[] = []) => {
    await db.query("savepoint attempt");

    try {
      await db.query(sql, values);
      await db.query("release savepoint attempt");

      return "";
    } catch (error) {
      await db.query("rollback to savepoint attempt");

      return codeOf(error);
    }
  };

  const restrictedElsewhere = async (parties: readonly string[]) => {
    for (const party of parties) {
      const { user } = await addMember(db, world.B, { kind: "donor" });

      const [other = ""] = await addPeople(db, world.B, [
        { level: "restricted" },
      ]);

      await linkLogin(db, world.A, party, user);
      await linkLogin(db, world.B, other, user);
    }
  };

  const thousand = async () => {
    const plain = await addPeople(
      db,
      world.A,
      times(930, (index) => ({
        name: `Plain${index} Reyes`,
        email: `plain${index}@example.org`,
        phone: `555-${index}`,
      })),
    );

    const secret = await addPeople(
      db,
      world.A,
      times(40, (index) => ({
        name: `Secret${index} Okoro`,
        email: `secret${index}@example.org`,
        phone: `666-${index}`,
        address: { street: `${index} Hidden Lane`, city: "Quiet Town" },
        level: ["restricted", "high_risk", "standard"][index % 3] ?? "",
      })),
    );

    await restrictedElsewhere(secret.filter((_, index) => index % 3 === 2));

    const foreign = await addPeople(
      db,
      world.B,
      times(10, (index) => ({
        name: `Foreign${index} Cy`,
        email: `foreign${index}@example.org`,
      })),
    );

    const merged = await addPeople(
      db,
      world.A,
      times(10, (index) => ({
        name: `Merged${index} Cy`,
        email: `merged${index}@example.org`,
      })),
    );

    await mergeAway(db, world.A, merged, plain[0] ?? "");

    return {
      plain,
      notSeen: [...secret, ...foreign, ...merged, ...uuids(10)],
    };
  };

  describe("what a member of staff sees", () => {
    it("shows the people nobody protects and answers the same for every other ID", async () => {
      const { plain, notSeen } = await thousand();

      const asked = [...plain, ...notSeen].toSorted((one, other) =>
        one.localeCompare(other),
      );

      expect(asked).toHaveLength(1000);

      const sights = await live().sightOf(viewer(), asked);
      const byId = new Map(asked.map((id, index) => [id, sights[index]]));

      expect(sights).toHaveLength(1000);

      for (const [index, id] of plain.entries()) {
        expect(byId.get(id)).toEqual({
          sight: "seen",
          label: `Plain${index} Reyes`,
          now: [
            { field: "first_name", value: `Plain${index} Reyes` },
            { field: "last_name", value: `Plain${index} Reyes` },
            { field: "email", value: `plain${index}@example.org` },
            { field: "phone", value: `555-${index}` },
          ],
        });
      }

      for (const id of notSeen) {
        expect(byId.get(id)).toStrictEqual(HIDDEN);
      }

      const answer = JSON.stringify(
        await asServiceWithin(db, "crm_match_sight", {
          p_tenant_id: world.A,
          p_viewer_profile_id: world.personOf(world.A),
          p_party_ids: [...notSeen],
        }),
      );

      expect(answer).toBe('{"data":[]}');
    });

    it("names people as the CRM does", async () => {
      const ids = await addPeople(db, world.A, [
        { name: "Mary Ann  de la Cruz", email: "mary@example.org" },
        { name: "Cher" },
        { name: null, phone: "555-1" },
        { name: "Grace Church", type: "church", email: "office@example.org" },
        { name: null, type: "organization", organization: "Hope Trust" },
        { name: "", organization: "Hope Trust" },
        { name: "   " },
        { name: "   ", organization: "Hope Trust" },
        { name: "John and Mary Smith" },
        { name: "Smith, John" },
        { name: "Sensitive Person", level: "sensitive" },
      ]);

      await expect(live().sightOf(viewer(), ids)).resolves.toEqual([
        {
          sight: "seen",
          label: "Mary Ann  de la Cruz",
          now: [
            ...wholeName("Mary Ann  de la Cruz"),
            { field: "email", value: "mary@example.org" },
          ],
        },
        {
          sight: "seen",
          label: "Cher",
          now: wholeName("Cher"),
        },
        {
          sight: "seen",
          label: "Unnamed donor",
          now: [{ field: "phone", value: "555-1" }],
        },
        {
          sight: "seen",
          label: "Grace Church",
          now: [
            ...wholeName("Grace Church"),
            { field: "email", value: "office@example.org" },
          ],
        },
        { sight: "seen", label: "Hope Trust", now: wholeName("Hope Trust") },
        { sight: "seen", label: "Hope Trust", now: wholeName("Hope Trust") },
        { sight: "seen", label: "Unnamed donor", now: [] },
        { sight: "seen", label: "Hope Trust", now: wholeName("Hope Trust") },
        {
          sight: "seen",
          label: "John and Mary Smith",
          now: wholeName("John and Mary Smith"),
        },
        { sight: "seen", label: "Smith, John", now: wholeName("Smith, John") },
        {
          sight: "seen",
          label: "Sensitive Person",
          now: wholeName("Sensitive Person"),
        },
      ]);
    });

    it("shows the parts of the address that hold text or a number", async () => {
      const ids = await addPeople(db, world.A, [
        {
          name: null,
          address: {
            country: "US",
            zip: "00501",
            state: "NY",
            city: " Holtsville ",
            street2: "Floor 2",
            street: "1 Main St",
            county: "Suffolk",
          },
        },
        {
          name: null,
          address: {
            street: "",
            street2: " \u200B\u00A0",
            city: null,
            state: ["NY"],
            zip: true,
            country: { code: "US" },
          },
        },
        { name: null, address: { street: 12, zip: 501 } },
        { name: null, address: {} },
        { name: null, address: null },
      ]);

      await expect(live().sightOf(viewer(), ids)).resolves.toEqual([
        {
          sight: "seen",
          label: "Unnamed donor",
          now: [
            { field: "address_street", value: "1 Main St" },
            { field: "address_street2", value: "Floor 2" },
            { field: "address_city", value: " Holtsville " },
            { field: "address_state", value: "NY" },
            { field: "address_zip", value: "00501" },
            { field: "address_country", value: "US" },
          ],
        },
        { sight: "seen", label: "Unnamed donor", now: [] },
        {
          sight: "seen",
          label: "Unnamed donor",
          now: [
            { field: "address_street", value: "12" },
            { field: "address_zip", value: "501" },
          ],
        },
        ...times(2, () => ({
          sight: "seen",
          label: "Unnamed donor",
          now: [],
        })),
      ]);

      await db.query(
        `update public.donors set address = '"1 Main St"' where party_id = $1`,
        [ids[0]],
      );
      await expect(
        live().sightOf(viewer(), ids.slice(0, 1)),
      ).resolves.toMatchObject([{ now: [] }]);
    });

    it("gives no address of a person who is hidden", async () => {
      const ids = await addPeople(db, world.A, [
        { address: { street: "1 Hidden Lane" }, level: "restricted" },
      ]);

      await expect(live().sightOf(viewer(), ids)).resolves.toStrictEqual([
        HIDDEN,
      ]);
      await expect(
        asServiceWithin(db, "crm_match_sight", {
          p_tenant_id: world.A,
          p_viewer_profile_id: world.personOf(world.A),
          p_party_ids: [...ids],
        }),
      ).resolves.toEqual({ data: [] });
    });

    it("knows an ID in capital letters", async () => {
      const [id = ""] = await addPeople(db, world.A, [{ name: "Ana" }]);
      const { user } = await addMember(db, world.A);
      await linkLogin(db, world.A, id, user);
      const recordIds = [id.toUpperCase(), id];

      await expect(live().sightOf(viewer(), recordIds)).resolves.toMatchObject([
        { sight: "seen", label: "Ana" },
        { sight: "seen", label: "Ana" },
      ]);
      await expect(
        live().staffAmong({ tenantId: world.A, recordIds }),
      ).resolves.toEqual([true, true]);
    });

    it("takes at most a thousand IDs, and a list", async () => {
      for (const p_party_ids of [uuids(1001), null]) {
        for (const [name, viewing] of [
          ["crm_match_sight", { p_viewer_profile_id: world.personOf(world.A) }],
          ["crm_staff_parties", {}],
        ] as const) {
          await expect(
            asServiceWithin(db, name, {
              p_tenant_id: world.A,
              ...viewing,
              p_party_ids,
            }),
            name,
          ).resolves.toEqual({
            code: "22023",
            message: "crm: ask for at most 1000 people",
          });
        }
      }
    });

    it("says who asked not to be contacted", async () => {
      const ids = await addPeople(db, world.A, [
        { doNotContact: true },
        { doNotContact: false },
      ]);

      const answer = await asServiceWithin(db, "crm_match_sight", {
        p_tenant_id: world.A,
        p_viewer_profile_id: world.personOf(world.A),
        p_party_ids: [...ids],
      });

      expect(answer).toMatchObject({
        data: expect.arrayContaining([
          expect.objectContaining({ party_id: ids[0], do_not_contact: true }),
          expect.objectContaining({ party_id: ids[1], do_not_contact: false }),
        ]) as unknown,
      });
    });

    it("answers in the order asked, also for an ID asked twice", async () => {
      const [ana = "", ben = ""] = await addPeople(db, world.A, [
        { name: "Ana" },
        { name: "Ben" },
      ]);

      const sights = await live().sightOf(viewer(), [ben, ana, ben]);

      expect(
        sights.map((sight) => (sight.sight === "seen" ? sight.label : "")),
      ).toEqual(["Ben", "Ana", "Ben"]);
      await expect(live().sightOf(viewer(), [])).resolves.toEqual([]);
    });

    it("hides everybody from a person without the live right", async () => {
      const ids = await addPeople(db, world.A, [{}]);

      const seenBy = async (person = world.personOf(world.A)) => {
        const [sight] = await live().sightOf(viewer(world.A, person), ids);

        return sight;
      };

      await expect(seenBy()).resolves.toMatchObject({ sight: "seen" });

      for (const kind of ["donor", "missionary"]) {
        const { user } = await addMember(db, world.A, { kind });

        await expect(seenBy(await profileOf(user)), kind).resolves.toEqual(
          HIDDEN,
        );
      }

      const former = await addMember(db, world.A, { active: false });

      await expect(seenBy(await profileOf(former.user))).resolves.toEqual(
        HIDDEN,
      );
      await expect(seenBy(world.personOf(world.B))).resolves.toEqual(HIDDEN);
      await expect(seenBy(randomUUID())).resolves.toEqual(HIDDEN);

      await db.query("savepoint closed");
      await db.query(
        "update public.tenants set status = 'suspended' where id = $1",
        [world.A],
      );
      await expect(seenBy()).resolves.toEqual(HIDDEN);
      await db.query("rollback to savepoint closed");

      await expect(seenBy()).resolves.toMatchObject({ sight: "seen" });
      await world.endAssignment(world.A);
      await expect(seenBy()).resolves.toEqual(HIDDEN);
    });

    it("hides everybody from staff whose assignment lacks the CRM right", async () => {
      const ids = await addPeople(db, world.A, [{}]);

      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid)
         returns text[] language sql stable parallel safe set search_path to ''
         as $$ select array['admin.dashboard.access', 'imports.commit'] $$`,
      );

      await expect(live().sightOf(viewer(), ids)).resolves.toEqual([HIDDEN]);
    });

    it("shows another organization's staff their own people only", async () => {
      const [ours = ""] = await addPeople(db, world.A, [{}]);
      const [theirs = ""] = await addPeople(db, world.B, [{}]);

      await expect(
        live().sightOf(viewer(world.B), [ours, theirs]),
      ).resolves.toMatchObject([HIDDEN, { sight: "seen" }]);
    });

    it("sees a change of protection at the next question", async () => {
      const ids = await addPeople(db, world.A, [{}]);

      await expect(live().sightOf(viewer(), ids)).resolves.toMatchObject([
        { sight: "seen" },
      ]);
      await db.query(
        "update public.parties set security_level = 'restricted', public_alias = 'Quiet Helper' where id = $1",
        [ids[0]],
      );
      await expect(live().sightOf(viewer(), ids)).resolves.toEqual([HIDDEN]);
    });
  });

  describe("who is staff, and who is deceased", () => {
    it("knows the live staff of this organization and nobody else", async () => {
      const ids = await addPeople(
        db,
        world.A,
        times(6, () => ({})),
      );

      const [staff = "", former = "", donor = "", away = "", both = ""] = ids;

      const join = async (
        party: string,
        tenant: string,
        member: Parameters<typeof addMember>[2],
      ) => {
        const { user } = await addMember(db, tenant, member);
        await linkLogin(db, world.A, party, user);
      };

      await join(staff, world.A, {});
      await join(former, world.A, { active: false });
      await join(donor, world.A, { kind: "donor" });
      await join(away, world.B, {});
      await join(both, world.A, { active: false });
      await join(both, world.A, {});

      const question = { tenantId: world.A, recordIds: ids };

      await expect(live().staffAmong(question)).resolves.toEqual([
        true,
        false,
        false,
        false,
        true,
        false,
      ]);
      await expect(
        live().staffAmong({ ...question, tenantId: world.B }),
      ).resolves.toEqual(ids.map(() => false));
    });

    it("calls nobody deceased while Core has no place to say so", async () => {
      await expect(
        live().deceasedAmong({
          tenantId: world.A,
          recordIds: [randomUUID(), randomUUID()],
        }),
      ).resolves.toEqual([false, false]);

      const { rows } = await db.query(
        `select c.oid::regclass::text || coalesce('.' || a.attname, '') as place
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
           left join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
          where n.nspname in ('public', 'private', 'authz', 'platform')
            and c.relkind in ('r', 'p', 'v', 'm')
            and (c.relname ~* '(deceas|death|died)' or a.attname ~* '(deceas|death|died)'
                 or (c.oid in ('public.parties'::regclass, 'public.donors'::regclass) and a.attname ~ 'lifecycle'))
         union all
         select conrelid::regclass::text || ' ' || conname from pg_constraint
          where pg_get_constraintdef(oid) ~* 'deceas'
         union all
         select enumtypid::regtype::text from pg_enum where enumlabel ~* 'deceas'`,
      );

      expect(rows, "#2278 must change deceasedAmong with it").toEqual([]);
    });
  });

  describe("the record of a protected match", () => {
    const stored = async () => {
      const { rows } = await db.query(
        `select to_jsonb(a) as entry from ${AUDIT} a where tenant_id = $1 order by record_ref`,
        [world.A],
      );

      return rows.map(
        (row) =>
          z.object({ entry: z.record(z.string(), z.json()) }).parse(row).entry,
      );
    };

    it("counts a thousand attempts once, however often they are sent", async () => {
      const { importId } = await runningCheck(world);
      const matches = matchesOf(world, importId, uuids(1000));

      await expect(live().auditRestrictedMatches(matches)).resolves.toEqual(
        matches.map(() => "counted"),
      );
      await expect(live().auditRestrictedMatches(matches)).resolves.toEqual(
        matches.map(() => "already_counted"),
      );
      await expect(stored()).resolves.toHaveLength(1000);
    });

    it("answers for each entry, in the order given", async () => {
      const { importId } = await runningCheck(world);
      const [one, two, three] = matchesOf(world, importId, uuids(3));

      if (one === undefined || two === undefined || three === undefined) {
        throw new TypeError("Three matches were made");
      }

      await live().auditRestrictedMatches([two]);

      await expect(
        live().auditRestrictedMatches([three, two, one, three]),
      ).resolves.toEqual([
        "counted",
        "already_counted",
        "counted",
        "already_counted",
      ]);
      await expect(live().auditRestrictedMatches([])).resolves.toEqual([]);
    });

    it("counts another identity of the same record again", async () => {
      const { importId } = await runningCheck(world);
      const [match] = matchesOf(world, importId, [randomUUID()]);

      if (match === undefined) {
        throw new TypeError("One match was made");
      }

      await expect(
        live().auditRestrictedMatches([
          match,
          { ...match, identity: "another" },
        ]),
      ).resolves.toEqual(["counted", "counted"]);
    });

    it("counts the same identity of another record, and of another person who checks", async () => {
      const { importId } = await runningCheck(world);
      const [one = "", other = ""] = uuids(2);
      const colleague = await addMember(db, world.A, { admin: true });
      const second = await profileOf(colleague.user);

      const send = async (person: string, records: readonly string[]) =>
        await asServiceWithin(db, "record_restricted_matches", {
          p_expected_tenant_id: world.A,
          p_import_id: importId,
          p_expected_profile_id: person,
          p_identities: records.map(() => "one identity"),
          p_record_ids: [...records],
        });

      await expect(
        send(world.personOf(world.A), [one, other]),
      ).resolves.toMatchObject({ data: { outcomes: ["counted", "counted"] } });

      await db.query(
        "alter table public.imports_migration_imports disable trigger user",
      );
      await db.query(
        "update public.imports_migration_imports set checking_profile_id = $2 where id = $1",
        [importId, second],
      );

      await expect(send(second, [one])).resolves.toMatchObject({
        data: { outcomes: ["counted"] },
      });

      const entries = await stored();

      expect(
        entries.filter(({ record_ref }) => record_ref === one),
      ).toHaveLength(2);
      expect(entries).toHaveLength(3);
    });

    it("refuses an import of another environment", async () => {
      const { importId } = await runningCheck(world);

      await db.query(
        "alter table public.imports_migration_imports disable trigger user",
      );
      await db.query("set local session_replication_role = replica");

      const { rowCount } = await db.query(
        `update public.imports_migration_imports
            set environment = case environment when 'preview' then 'production' else 'preview' end
          where id = $1`,
        [importId],
      );

      await db.query("set local session_replication_role = origin");

      expect(rowCount).toBe(1);
      await expect(
        asServiceWithin(db, "record_restricted_matches", {
          p_expected_tenant_id: world.A,
          p_import_id: importId,
          p_expected_profile_id: world.personOf(world.A),
          p_identities: ["one"],
          p_record_ids: [randomUUID()],
        }),
      ).resolves.toEqual({
        code: "42501",
        message: "imports: this person checks no such import",
      });
      await expect(stored()).resolves.toEqual([]);
    });

    it("holds identifiers, one fixed origin and the time, and nothing of the person", async () => {
      const { s, importId } = await runningCheck(world);

      const [person = ""] = await addPeople(db, world.A, [
        {
          name: "Secret Okoro",
          email: "secret@example.org",
          phone: "666-1",
          level: "restricted",
        },
      ]);

      const [match] = matchesOf(world, importId, [person]);

      if (match === undefined) {
        throw new TypeError("One match was made");
      }

      await live().auditRestrictedMatches([match]);

      const [entry] = await stored();

      expect(entry).toEqual({
        tenant_id: world.A,
        id: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
        ) as unknown,
        actor_profile_id: world.personOf(world.A),
        record_ref: person,
        action: "view",
        reason: null,
        origin: "import.held_match",
        at: expect.any(String) as unknown,
      });
      expect(JSON.stringify(entry)).not.toMatch(
        /secret|okoro|@|666-1|\.csv|row/i,
      );
      expect(JSON.stringify(entry)).not.toContain(importId);
      expect(s.reported).toEqual([]);
    });

    it("answers the same for a protected, a missing and a foreign record", async () => {
      const { importId } = await runningCheck(world);

      const [secret = ""] = await addPeople(db, world.A, [
        { level: "restricted" },
      ]);

      const [foreign = ""] = await addPeople(db, world.B, [{}]);

      await expect(
        live().auditRestrictedMatches(
          matchesOf(world, importId, [secret, randomUUID(), foreign]),
        ),
      ).resolves.toEqual(["counted", "counted", "counted"]);
    });

    it("takes the acting person from the import's own check and refuses another", async () => {
      const { importId } = await runningCheck(world);
      const colleague = await addMember(db, world.A, { admin: true });

      const send = async (change: JsonObject) =>
        await asServiceWithin(db, "record_restricted_matches", {
          p_expected_tenant_id: world.A,
          p_import_id: importId,
          p_expected_profile_id: world.personOf(world.A),
          p_identities: ["one"],
          p_record_ids: [randomUUID()],
          ...change,
        });

      const refused = {
        code: "42501",
        message: "imports: this person checks no such import",
      };

      for (const change of [
        { p_expected_profile_id: await profileOf(colleague.user) },
        { p_expected_profile_id: randomUUID() },
        { p_expected_tenant_id: world.B },
        { p_import_id: randomUUID() },
      ]) {
        await expect(send(change), JSON.stringify(change)).resolves.toEqual(
          refused,
        );
      }

      await expect(stored()).resolves.toEqual([]);

      await db.query(
        "alter table public.imports_migration_imports disable trigger user",
      );
      await db.query(
        `update public.imports_migration_imports
            set checking_revision = null, checking_operation_id = null, checking_profile_id = null,
                checking_actor_id = null, checking_assignment_id = null, checking_started_at = null,
                checking_stopped = null
          where id = $1`,
        [importId],
      );
      await expect(send({})).resolves.toEqual(refused);
      await expect(stored()).resolves.toEqual([]);
    });

    it("takes no list that is empty, too long or uneven", async () => {
      const { importId } = await runningCheck(world);

      for (const [identities, records] of [
        [[], []],
        [times(1001, (index) => `row ${index}`), uuids(1001)],
        [["one", "two"], [randomUUID()]],
        [[""], [randomUUID()]],
        [[null], [randomUUID()]],
        [["one"], [null]],
      ]) {
        await expect(
          asServiceWithin(db, "record_restricted_matches", {
            p_expected_tenant_id: world.A,
            p_import_id: importId,
            p_expected_profile_id: world.personOf(world.A),
            p_identities: identities ?? [],
            p_record_ids: records ?? [],
          }),
        ).resolves.toEqual({
          code: "22023",
          message: "imports: the list of matches is not valid",
        });
      }

      await expect(stored()).resolves.toEqual([]);
    });

    it("leaves nothing behind when the write breaks in the middle, and says nothing of it", async () => {
      const { importId } = await runningCheck(world);
      const records = uuids(1000);
      const matches = matchesOf(world, importId, records);

      await db.query("savepoint broken");
      await db.query(
        `create function public.acc634_break() returns trigger language plpgsql as $$
         begin
           if (select count(*) from ${AUDIT}) >= 500 then
             raise exception 'broken at %', new.record_ref;
           end if;
           return new;
         end $$`,
      );
      await db.query(`alter function public.acc634_break() security definer`);
      await db.query(
        `create trigger acc634_break before insert on ${AUDIT}
           for each row execute function public.acc634_break()`,
      );

      await expect(
        live().auditRestrictedMatches(matches),
      ).rejects.toStrictEqual(new Error("unexpected_failure"));
      await expect(stored()).resolves.toEqual([]);

      await db.query("rollback to savepoint broken");
      await expect(live().auditRestrictedMatches(matches)).resolves.toEqual(
        matches.map(() => "counted"),
      );
    });
  });

  describe("the table", () => {
    it("has the columns, the key and the check of #634", async () => {
      const { rows: columns } = await db.query(
        `select attname as name, format_type(atttypid, atttypmod) as type, attnotnull as required,
                pg_get_expr(d.adbin, d.adrelid) as value
           from pg_attribute a
           left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
          where a.attrelid = $1::regclass and a.attnum > 0 order by a.attnum`,
        [AUDIT],
      );

      const column = (
        name: string,
        type: string,
        required = true,
        value: string | null = null,
      ) => ({ name, type, required, value });

      expect(columns).toEqual([
        column("tenant_id", "uuid"),
        column("id", "uuid"),
        column("actor_profile_id", "uuid"),
        column("record_ref", "uuid"),
        column("action", "text"),
        column("reason", "text", false),
        column("origin", "text"),
        column("at", "timestamp with time zone", true, "now()"),
      ]);

      const { rows: rules } = await db.query(
        `select conname as name, pg_get_constraintdef(oid) as rule from pg_constraint
          where conrelid = $1::regclass and contype in ('p', 'c') order by 1`,
        [AUDIT],
      );

      expect(rules).toEqual([
        {
          name: "sensitive_read_audit_action_chk",
          rule: "CHECK ((action = ANY (ARRAY['view'::text, 'export'::text, 'print'::text])))",
        },
        {
          name: "sensitive_read_audit_pkey",
          rule: "PRIMARY KEY (tenant_id, id)",
        },
      ]);

      const { rows: indexes } = await db.query(
        "select indexdef as rule from pg_indexes where schemaname = 'public' and tablename = 'sensitive_read_audit'",
      );

      const said = JSON.stringify(indexes);

      expect(said).toContain("(actor_profile_id)");
      expect(said).toContain("(at)");
    });

    it("opens to nobody: no browser role, no server key and no policy but the guard's", async () => {
      const { rows } = await db.query(
        `select r.rolname as holder,
                array(select p.name from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p (name)
                       where has_table_privilege(r.rolname, $1, p.name)) as whole,
                array(select a.attname::text from pg_attribute a
                       where a.attrelid = $1::regclass and a.attnum > 0
                         and has_column_privilege(r.rolname, $1, a.attname, 'SELECT') order by a.attnum) as readable
           from pg_roles r
          where r.rolname in ('anon', 'authenticated', 'service_role', 'tenant_guard') order by 1`,
        [AUDIT],
      );

      const nothing = { whole: [], readable: [] };

      expect(rows).toEqual([
        { holder: "anon", ...nothing },
        { holder: "authenticated", ...nothing },
        { holder: "service_role", ...nothing },
        {
          holder: "tenant_guard",
          whole: ["INSERT"],
          readable: ["tenant_id", "id"],
        },
      ]);

      const { rows: security } = await db.query(
        `select relrowsecurity as on, relforcerowsecurity as forced,
                array(select polname::text || ' ' || polroles::regrole[]::text from pg_policy where polrelid = c.oid) as policies
           from pg_class c where oid = $1::regclass`,
        [AUDIT],
      );

      expect(security).toEqual([
        {
          on: true,
          forced: true,
          policies: ["tenant_guard_isolation {tenant_guard}"],
        },
      ]);

      const { rows: runners } = await db.query(
        `select f.name, array(select r.rolname::text from pg_roles r
                  where r.rolname in ('anon', 'authenticated', 'service_role')
                    and has_function_privilege(r.rolname, f.name, 'execute')) as roles
           from unnest($1::text[]) as f (name)`,
        [FUNCTIONS],
      );

      expect(runners).toEqual(
        FUNCTIONS.map((name) => ({ name, roles: ["service_role"] })),
      );
    });

    it("refuses to change, remove or empty for every role", async () => {
      const { importId } = await runningCheck(world);
      await live().auditRestrictedMatches(
        matchesOf(world, importId, [randomUUID()]),
      );

      const changes = [
        `update ${AUDIT} set origin = 'other'`,
        `delete from ${AUDIT}`,
        `truncate ${AUDIT}`,
      ];

      for (const change of changes) {
        await expect(attempt(change), change).resolves.toBe("23514");
      }

      await db.query("set local session_replication_role = replica");

      for (const change of changes) {
        await expect(attempt(change), `${change} replica`).resolves.toBe(
          "23514",
        );
      }

      await db.query("set local session_replication_role = origin");

      for (const role of [
        "anon",
        "authenticated",
        "service_role",
        "tenant_guard",
      ]) {
        await db.query(`set local role ${role}`);

        for (const change of changes) {
          await expect(attempt(change), `${change} ${role}`).resolves.toBe(
            "42501",
          );
        }

        await expect(
          attempt(`select record_ref from ${AUDIT}`),
          role,
        ).resolves.toBe("42501");
        await db.query("reset role");
      }
    });

    it("is hidden on every surface and classified as security", async () => {
      const { rows } = await db.query(
        `select field_key as field, sensitivity_category::text as category, count(*)::int as surfaces
           from public.field_policies
          where record_type = 'sensitive_read_audit' and not (visible or editable or exportable)
          group by 1, 2 order by 1`,
      );

      const column = (field: string, category = "security") => ({
        field,
        category,
        surfaces: 5,
      });

      expect(rows).toEqual([
        column("action", "financial"),
        column("actor_profile_id"),
        column("at"),
        column("id", "internal"),
        column("origin"),
        column("reason", "care"),
        column("record_ref"),
        column("tenant_id", "internal"),
      ]);
    });

    it("shows another organization's guard nothing", async () => {
      const { importId } = await runningCheck(world);
      await live().auditRestrictedMatches(
        matchesOf(world, importId, [randomUUID()]),
      );

      const seenFrom = async (tenant: string) => {
        await db.query("savepoint guard");
        await db.query("select set_config('app.current_tenant_id', '', true)");
        await db.query("set local role tenant_guard");
        await db.query("select tenant_guard.enter($1)", [tenant]);

        const { rows } = await db.query(
          `select count(id)::int as n from ${AUDIT}`,
        );

        await db.query("rollback to savepoint guard");

        return numberIn(rows);
      };

      await expect(seenFrom(world.A)).resolves.toBe(1);
      await expect(seenFrom(world.B)).resolves.toBe(0);
    });

    it("goes away again only while it is empty", async () => {
      const body = readFileSync(ROLLBACK, "utf-8")
        .replace(/^BEGIN;$/m, "")
        .replace(/^COMMIT;$/m, "");

      await expect(attempt(`${body}; select 1/0`)).resolves.toBe("22012");

      const { importId } = await runningCheck(world);
      await live().auditRestrictedMatches(
        matchesOf(world, importId, [randomUUID()]),
      );
      await expect(attempt(body)).resolves.toBe("P0001");
    });
  });

  it("reads by index among a hundred thousand people", async () => {
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.parties (id, tenant_id, display_name)
       select md5('acc634-' || n)::uuid, $1, 'Person ' || n from generate_series(1, 100000) n`,
      [world.A],
    );
    await db.query(
      `insert into public.donors (tenant_id, party_id, name, email)
       select $1, md5('acc634-' || n)::uuid, 'Person ' || n, 'p' || n || '@example.org' from generate_series(1, 100000) n`,
      [world.A],
    );
    await db.query(
      `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
       select $1, md5('acc634-user-' || n)::uuid, md5('acc634-' || n)::uuid, 'invitation' from generate_series(1, 100000) n`,
      [world.A],
    );
    await db.query(
      `insert into authz.memberships (user_id, tenant_id, role, staff_role)
       select md5('acc634-user-' || n)::uuid, $1, 'staff', 'hr' from generate_series(1, 100000) n`,
      [world.A],
    );
    await db.query("set local session_replication_role = origin");
    await db.query(
      "analyze public.parties, public.donors, public.account_links, authz.memberships",
    );

    const scans = async () => {
      const { rows } = await db.query(
        `select jsonb_object_agg(relid::regclass, seq_scan) as n from pg_stat_xact_all_tables
          where relid = any ('{public.parties,public.donors,public.account_links,authz.memberships}'::regclass[])`,
      );

      return z
        .record(z.string(), z.number())
        .parse(z.object({ n: z.json() }).parse(rows[0]).n);
    };

    const { rows } = await db.query(
      "select array_agg(md5('acc634-' || n)::uuid::text) as ids from generate_series(100, 100000, 100) n",
    );

    const { ids } = z.object({ ids: z.array(z.string()) }).parse(rows[0]);
    const before = await scans();

    const sights = await live().sightOf(viewer(), ids);

    const staff = await live().staffAmong({
      tenantId: world.A,
      recordIds: ids,
    });

    expect(sights.filter(({ sight }) => sight === "seen")).toHaveLength(1000);
    expect(staff.filter(Boolean)).toHaveLength(1000);
    await expect(scans()).resolves.toEqual(before);
  }, 120_000);
});

describe.skipIf(!ADMIN_URL)("#634 two connections with one attempt", () => {
  const first = new pg.Client({ connectionString: ADMIN_URL });
  const second = new pg.Client({ connectionString: ADMIN_URL });
  let world: RealWorld;

  beforeAll(async () => {
    await first.connect();
    await second.connect();
  });

  beforeEach(async () => {
    world = await realWorld(first, { commits: true });
  });

  afterEach(async () => {
    await removeWorld(first, world);
  });

  afterAll(async () => {
    await first.end();
    await second.end();
  });

  it.each([
    ["commit", "already_counted"],
    ["rollback", "counted"],
  ])("counts once when the first ends with %s", async (end, expected) => {
    const { importId } = await runningCheck(world);

    const args = {
      p_expected_tenant_id: world.A,
      p_import_id: importId,
      p_expected_profile_id: world.personOf(world.A),
      p_identities: times(50, (index) => `row ${index}`),
      p_record_ids: uuids(50),
    };

    const { rows: backend } = await second.query(
      "select pg_backend_pid() as n",
    );

    const waiter = numberIn(backend);

    await first.query("begin");
    await expect(
      asServiceWithin(first, "record_restricted_matches", args),
    ).resolves.toMatchObject({
      data: { outcomes: times(50, () => "counted") },
    });

    const waiting = asService(second, "record_restricted_matches", {
      ...args,
      p_identities: args.p_identities.toReversed(),
      p_record_ids: args.p_record_ids.toReversed(),
    });

    await expect
      .poll(async () => {
        const { rows } = await first.query(
          "select count(*)::int as n from pg_locks where not granted and pid = $1",
          [waiter],
        );

        return numberIn(rows);
      })
      .toBe(1);

    await first.query(end);
    await expect(waiting).resolves.toMatchObject({
      data: { outcomes: times(50, () => expected) },
    });

    const { rows } = await first.query(
      `select count(*)::int as n from ${AUDIT} where tenant_id = $1`,
      [world.A],
    );

    expect(numberIn(rows)).toBe(50);
  });
});
