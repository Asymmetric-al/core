import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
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

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { addMember, callAs, codeOf, realWorld } from "../issue-2557/real-world";
import {
  AUDIT,
  countsOf,
  createAllImported,
  createAsStaff,
  createImported,
  DONORS,
  IMPORTS,
  OUTCOMES,
  PARTIES,
  peopleCount,
  personOf,
  RECEIPTS,
  refused,
  rowsPerTable,
  runningImport,
  takeCrmManage,
  takeImportsRun,
  valueOf,
  valuesOf,
} from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const LOST = { data: { outcome: "authority_lost" } };
const LONG = 200_000;

const ANA = valuesOf({
  first_name: "Ana",
  last_name: "Reyes",
  email: "ana@example.org",
});

const FULL = {
  first_name: "José, 50% (Jr)",
  last_name: "O'Neil",
  email: "Jose.ONeil@Example.org",
  phone: "+66 2 123 4567",
  address_street: "1 Main St, #4",
  address_street2: "Floor 2",
  address_city: "Bangkok",
  address_state: "BKK",
  address_zip: "00120",
  address_country: "Thailand",
};

const NOT_ACCEPTED: readonly (readonly [string, Json])[] = [
  ["a missing list", null],
  ["an object instead of a list", { first_name: "Ana" }],
  ["an empty list", []],
  ["a restriction", [...ANA, { field: "do_not_email", value: "yes" }]],
  ["a source ID", [...ANA, { field: "source_id", value: "77" }]],
  ["a household", [...ANA, { field: "household_id", value: "4" }]],
  ["a tag", [...ANA, { field: "tag", value: "Friend" }]],
  ["a list", [...ANA, { field: "list", value: "News" }]],
  ["an opt-in", [...ANA, { field: "opt_in_date", value: "2026-01-01" }]],
  ["a donor type", [...ANA, { field: "type", value: "Church" }]],
  ["a security level", [...ANA, { field: "security_level", value: "x" }]],
  ["a field without a name", [...ANA, { value: "x" }]],
  ["a field that is NULL", [...ANA, { field: null, value: "x" }]],
  ["an item that is NULL", [...ANA, null]],
  ["an item that is text", [...ANA, "phone"]],
  ["a field without a value", [...ANA, { field: "phone" }]],
  ["a value that is NULL", [...ANA, { field: "phone", value: null }]],
  ["a value that is a number", [...ANA, { field: "phone", value: 5 }]],
  ["a further key", [...ANA, { field: "phone", value: "5", country: "TH" }]],
  ["a field twice", [...ANA, { field: "email", value: "b@example.org" }]],
  ["no name at all", valuesOf({ email: "a@example.org" })],
  [
    "names of spaces and invisible characters",
    valuesOf({ first_name: " \u200B", last_name: "\t" }),
  ],
  ["a first name that is too long", valuesOf({ first_name: "a".repeat(101) })],
  [
    "an e-mail that is no address",
    valuesOf({ first_name: "A", email: "ana.example.org" }),
  ],
  [
    "two e-mails in one value",
    valuesOf({ first_name: "A", email: "a@example.org;b@example.org" }),
  ],
  [
    "a phone that is too long",
    valuesOf({ first_name: "A", phone: "1".repeat(51) }),
  ],
  [
    "a street that is too long",
    valuesOf({ first_name: "A", address_street: "s".repeat(201) }),
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#620: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#620 one command creates a person", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  const refusalOfSql = async (sql: string, values: unknown[] = []) => {
    await db.query("savepoint attempt");

    try {
      await db.query(sql, values);

      return "";
    } catch (error) {
      return codeOf(error);
    } finally {
      await db.query("rollback to savepoint attempt");
    }
  };

  const staffWorld = async () => {
    const world = await realWorld(db);

    return { world, staff: world.staffOf(world.A) };
  };

  describe("staff in the CRM", () => {
    it("writes the Party, the donor, the audit event and the receipt", async () => {
      const { world, staff } = await staffWorld();
      const operationId = randomUUID();

      const { personId, repeated, state } = personOf(
        await createAsStaff(db, staff, valuesOf(FULL), operationId),
      );

      expect({ repeated, state }).toEqual({
        repeated: false,
        state: "present",
      });
      await expect(countsOf(db, world.A)).resolves.toEqual(peopleCount(1));
      await expect(
        valueOf(
          db,
          `select jsonb_build_object('name', p.display_name, 'level', p.security_level,
                    'donor', d.name, 'email', d.email, 'key', d.email_normalized, 'phone', d.phone,
                    'address', d.address, 'type', d.type, 'status', d.status, 'given', d.total_given,
                    'worker', d.missionary_id, 'assignment', d.ministry_assignment_id, 'profile', d.profile_id) as value
             from ${PARTIES} p join ${DONORS} d on d.party_id = p.id where p.id = $1`,
          [personId],
        ),
      ).resolves.toEqual({
        name: "José, 50% (Jr) O'Neil",
        level: await valueOf(
          db,
          `select to_jsonb((regexp_match(pg_get_expr(adbin, adrelid), '''([a-z_]+)'''))[1]) as value
             from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
            where d.adrelid = '${PARTIES}'::regclass and a.attname = 'security_level'`,
        ),
        donor: "José, 50% (Jr) O'Neil",
        email: "Jose.ONeil@Example.org",
        key: "jose.oneil@example.org",
        phone: "+66 2 123 4567",
        address: {
          street: "1 Main St, #4",
          street2: "Floor 2",
          city: "Bangkok",
          state: "BKK",
          zip: "00120",
          country: "Thailand",
        },
        type: "individual",
        status: "active",
        given: 0,
        worker: null,
        assignment: null,
        profile: null,
      });
      await expect(
        valueOf(
          db,
          `select to_jsonb(e) - 'id' - 'created_at' as value from ${AUDIT} e where tenant_id = $1`,
          [world.A],
        ),
      ).resolves.toEqual({
        tenant_id: world.A,
        actor_profile_id: world.personOf(world.A),
        actor_kind: "human",
        operation: "person.create",
        resource_type: "party",
        resource_id: personId,
        source_surface: "crm_record",
        reason: null,
        before_snapshot: null,
        after_snapshot: FULL,
      });
      await expect(
        valueOf(
          db,
          `select jsonb_build_object('identity', identity, 'party', party_id, 'erased', erased_at) as value
             from ${RECEIPTS} where tenant_id = $1`,
          [world.A],
        ),
      ).resolves.toEqual({
        identity: `crm/${operationId}`,
        party: personId,
        erased: null,
      });
    });

    it("writes nothing else: no mail, no task, no activity, no request", async () => {
      const { world, staff } = await staffWorld();
      const before = await rowsPerTable(db, world.A);
      personOf(await createAsStaff(db, staff, valuesOf(FULL)));
      const after = await rowsPerTable(db, world.A);

      expect(
        [...after]
          .flatMap(([name, count]) =>
            before.get(name) === count ? [] : [name],
          )
          .toSorted((one, two) => one.localeCompare(two)),
      ).toEqual([
        "crm_audit_events",
        "crm_person_receipts",
        "donors",
        "parties",
        "private.crm_donor_giving",
        "private.donor_email_provenance",
      ]);
    });

    it("keeps an empty value as not given", async () => {
      const { world, staff } = await staffWorld();

      personOf(
        await createAsStaff(
          db,
          staff,
          valuesOf({
            first_name: "Cher",
            last_name: " ",
            email: "",
            phone: "\u200B",
            address_city: "",
          }),
        ),
      );

      await expect(
        valueOf(
          db,
          `select jsonb_build_array(name, email, phone, address) as value from ${DONORS} where tenant_id = $1`,
          [world.A],
        ),
      ).resolves.toEqual(["Cher", null, null, null]);
    });

    it.each(NOT_ACCEPTED)("refuses %s and writes nothing", async (_, given) => {
      const { world, staff } = await staffWorld();

      await expect(createAsStaff(db, staff, given)).resolves.toEqual(
        refused("value_not_accepted"),
      );
      await expect(countsOf(db, world.A)).resolves.toEqual(peopleCount(0));
    });

    it("answers the same call with the first person and other values not at all", async () => {
      const { world, staff } = await staffWorld();
      const operationId = randomUUID();

      const first = personOf(await createAsStaff(db, staff, ANA, operationId));

      await expect(
        createAsStaff(db, staff, ANA.toReversed(), operationId),
      ).resolves.toEqual({ data: { ...first, repeated: true } });
      await expect(
        createAsStaff(db, staff, valuesOf({ first_name: "Ben" }), operationId),
      ).resolves.toEqual(refused("identity_used"));
      await expect(countsOf(db, world.A)).resolves.toEqual(peopleCount(1));
    });

    it("needs an operation id", async () => {
      const { staff } = await staffWorld();

      await expect(
        callAs(db, staff, "create_crm_person", {
          p_tenant_id: staff.tenant,
          p_operation_id: null,
          p_values: ANA,
        }),
      ).resolves.toMatchObject({ code: "22023" });
    });

    it("says what became of the person since: archived, merged, erased", async () => {
      const { world, staff } = await staffWorld();
      const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];

      const again = async (index: number) =>
        await createAsStaff(
          db,
          staff,
          valuesOf({ first_name: `Person ${index}` }),
          ids[index],
        );

      const people: string[] = [];

      for (const index of ids.keys()) {
        people.push(personOf(await again(index)).personId);
      }

      await db.query(
        `update ${PARTIES} set import_archived_at = now() where id = $1`,
        [people[0]],
      );
      await db.query(
        `update ${DONORS} set status = 'archived' where party_id = $1`,
        [people[1]],
      );
      await db.query(
        `insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id)
         select $1, a.id, b.id from ${DONORS} a, ${DONORS} b where a.party_id = $2 and b.party_id = $3`,
        [world.A, people[2], people[0]],
      );
      await db.query(
        `update ${RECEIPTS} set party_id = null, values_digest = null, erased_at = now() where party_id = $1`,
        [people[3]],
      );

      const answers = [];

      for (const index of ids.keys()) {
        answers.push(await again(index));
      }

      expect(answers).toEqual([
        ...["archived", "archived", "merged"].map((state, index) => ({
          data: {
            outcome: "added",
            personId: people[index],
            repeated: true,
            state,
          },
        })),
        { data: { outcome: "erased" } },
      ]);
    });

    it("answers email_taken alike for an ordinary and for a protected person", async () => {
      const { world, staff } = await staffWorld();
      const answers = [];

      for (const level of ["standard", "restricted", "high_risk"]) {
        const email = `${level.replace("_", "")}@example.org`;

        const { personId } = personOf(
          await createAsStaff(
            db,
            staff,
            valuesOf({ first_name: "One", email }),
          ),
        );

        await db.query(
          `update ${PARTIES} set security_level = $2, security_level_source = 'manual', public_alias = 'Friend' where id = $1`,
          [personId, level],
        );
        answers.push(
          await createAsStaff(
            db,
            staff,
            valuesOf({ first_name: "Two", email: email.toUpperCase() }),
          ),
        );
      }

      expect(answers).toEqual(answers.map(() => refused("email_taken")));
      await expect(countsOf(db, world.A)).resolves.toEqual(peopleCount(3));
    });

    it("takes the same e-mail in another organization", async () => {
      const { world, staff } = await staffWorld();
      personOf(await createAsStaff(db, staff, ANA));
      personOf(await createAsStaff(db, world.staffOf(world.B), ANA));

      await expect(countsOf(db, world.B)).resolves.toEqual(peopleCount(1));
    });

    it("refuses other callers", async () => {
      const { world, staff } = await staffWorld();
      const worker = await addMember(db, world.A, { kind: "missionary" });
      const operationId = randomUUID();

      await expect(
        createAsStaff(db, staff, ANA, operationId, world.B),
      ).resolves.toMatchObject({ code: "42501" });
      await expect(
        createAsStaff(db, world.staffOf(world.B), ANA, operationId, world.A),
      ).resolves.toMatchObject({ code: "42501" });
      await expect(createAsStaff(db, worker, ANA)).resolves.toMatchObject({
        code: "42501",
      });
      await takeCrmManage(db);
      await expect(createAsStaff(db, staff, ANA)).resolves.toMatchObject({
        code: "42501",
      });
      await expect(countsOf(db, world.A)).resolves.toEqual(peopleCount(0));
    });

    it("leaves nothing behind when the audit write fails", async () => {
      const { world, staff } = await staffWorld();
      await db.query(
        `create function pg_temp.fail() returns trigger language plpgsql as $$ begin raise exception 'forced' using errcode = 'P0001'; end $$`,
      );
      await db.query("grant execute on function pg_temp.fail() to public");
      await db.query(
        `create trigger forced before insert on ${AUDIT} for each row execute function pg_temp.fail()`,
      );
      const before = await rowsPerTable(db, world.A);

      await expect(createAsStaff(db, staff, ANA)).resolves.toMatchObject({
        code: "P0001",
      });
      await expect(rowsPerTable(db, world.A)).resolves.toEqual(before);
    });

    it("gives the address no proof: it opens no claim on the record", async () => {
      const { world, staff } = await staffWorld();
      personOf(await createAsStaff(db, staff, ANA));
      const login = randomUUID();
      await db.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, 'ana@example.org', now())",
        [login],
      );
      await db.query("delete from authz.memberships where user_id = $1", [
        login,
      ]);

      const claim = async () => {
        await callAs(
          db,
          { user: login, tenant: world.A },
          "start_account_claim",
          {
            p_tenant_id: world.A,
          },
        );

        const { rows } = await db.query(
          `select details ->> 'outcome' as outcome from public.audit_logs
            where tenant_id = $1 and action = 'account_claim_started' order by created_at, details ->> 'outcome'`,
          [world.A],
        );

        return z
          .array(z.object({ outcome: z.string() }))
          .parse(rows)
          .map(({ outcome }) => outcome);
      };

      await expect(claim()).resolves.toEqual(["email_unproven"]);
      await expect(
        valueOf(
          db,
          "select to_jsonb(count(*)) as value from public.account_claim_requests where tenant_id = $1",
          [world.A],
        ),
      ).resolves.toBe(0);

      await db.query(
        "update private.donor_email_provenance set email_source = 'staff' where tenant_id = $1",
        [world.A],
      );
      await expect(claim()).resolves.toContain("claim_opened");
    });
  });

  describe("an import", () => {
    it(
      "adds 1,000 people once, also when every part runs twice",
      async () => {
        const running = await runningImport(db, 1000);
        const people = await createAllImported(db, running);

        expect(new Set(people.map(({ personId }) => personId)).size).toBe(1000);
        await expect(countsOf(db, running.world.A)).resolves.toEqual(
          peopleCount(1000),
        );
        await expect(createAllImported(db, running)).resolves.toEqual(
          people.map((person) => ({ ...person, repeated: true })),
        );
        await expect(countsOf(db, running.world.A)).resolves.toEqual(
          peopleCount(1000),
        );
      },
      LONG,
    );

    it("writes the audit event for the confirming person and a receipt that names the import", async () => {
      const running = await runningImport(db, 1);
      const { world, id, rows } = running;
      const { personId } = personOf(await createImported(db, running));

      await expect(
        valueOf(
          db,
          `select jsonb_build_object('actor', e.actor_profile_id, 'kind', e.actor_kind, 'surface', e.source_surface,
                    'resource', e.resource_id, 'after', e.after_snapshot, 'identity', r.identity) as value
             from ${AUDIT} e join ${RECEIPTS} r on r.party_id = e.resource_id where e.tenant_id = $1`,
          [world.A],
        ),
      ).resolves.toEqual({
        actor: world.personOf(world.A),
        kind: "human",
        surface: "api",
        resource: personId,
        after: {
          first_name: "Ana1",
          last_name: "Reyes",
          email: "ana1@example.org",
        },
        identity: `import/${id}/row/${rows[0]?.row}`,
      });
    });

    it("refuses values that differ from the confirmed row", async () => {
      const running = await runningImport(db, 2);
      const [first, second] = running.rows;
      const staged = first?.values ?? [];

      for (const values of [
        second?.values ?? [],
        staged.slice(1),
        [...staged, { field: "phone", value: "5" }],
        [...staged, { field: "tag", value: "Friend" }],
        staged.map((held) => ({ ...held, value: `${held.value} ` })),
        [],
        null,
      ]) {
        await expect(
          createImported(db, running, { row: first?.row, values }),
        ).resolves.toEqual(refused("value_not_accepted"));
      }

      personOf(await createImported(db, running));
      await expect(
        createImported(db, running, {
          row: first?.row,
          values: second?.values,
        }),
      ).resolves.toEqual(refused("changed_since_check"));
      await expect(countsOf(db, running.world.A)).resolves.toEqual(
        peopleCount(1),
      );
    });

    it("refuses a staged value the CRM has no place for", async () => {
      const running = await runningImport(db, 1);
      const [row] = running.rows;

      const values = [
        ...(row?.values ?? []),
        { field: "tag", value: "Friend" },
      ];

      await db.query("set local session_replication_role = replica");
      await db.query(
        "alter table public.imports_migration_staged_rows disable trigger user",
      );
      await db.query(
        `update public.imports_migration_staged_rows
            set content = jsonb_set(content, '{effects}', $2::jsonb) where import_id = $1`,
        [running.id, JSON.stringify(values)],
      );
      await db.query("set local session_replication_role = origin");

      await expect(createImported(db, running, { values })).resolves.toEqual(
        refused("value_not_accepted"),
      );
      await expect(countsOf(db, running.world.A)).resolves.toEqual(
        peopleCount(0),
      );
    });

    it("knows no import of another organization, no unknown import and no NULL", async () => {
      const running = await runningImport(db, 1);
      const unknown = { data: { outcome: "unknown_anchor" } };

      for (const asked of [
        { tenant: running.world.B },
        { tenant: null },
        { importId: randomUUID() },
      ]) {
        await expect(createImported(db, running, asked)).resolves.toEqual(
          unknown,
        );
      }

      await expect(countsOf(db, running.world.A)).resolves.toEqual(
        peopleCount(0),
      );
      await expect(countsOf(db, running.world.B)).resolves.toEqual(
        peopleCount(0),
      );
    });

    it("refuses a row that is not in the confirmed plan or already has an outcome", async () => {
      const running = await runningImport(db, 2);
      const [first, second] = running.rows;

      await expect(
        createImported(db, running, { row: 99, values: first?.values }),
      ).resolves.toEqual({ data: { outcome: "row_not_open" } });

      await db.query(
        `insert into ${OUTCOMES} (tenant_id, environment, import_id, row_number, outcome, reason_code, retention_class)
         select tenant_id, environment, id, $2, 'not_added', 'owner_refused', 'run_evidence' from ${IMPORTS} where id = $1`,
        [running.id, second?.row],
      );
      await expect(
        createImported(db, running, { row: second?.row }),
      ).resolves.toEqual({ data: { outcome: "row_not_open" } });
      await expect(countsOf(db, running.world.A)).resolves.toEqual(
        peopleCount(0),
      );
    });

    it("adds nobody for a paused import, but still answers for a person it added", async () => {
      const running = await runningImport(db, 2);
      const [first, second] = running.rows;

      const { personId } = personOf(
        await createImported(db, running, { row: first?.row }),
      );

      await db.query(
        `update ${IMPORTS} set importing_stopped = 'authority_lost' where id = $1`,
        [running.id],
      );

      await expect(
        createImported(db, running, { row: second?.row }),
      ).resolves.toEqual({ data: { outcome: "import_not_running" } });
      await expect(
        createImported(db, running, { row: first?.row }),
      ).resolves.toMatchObject({ data: { personId, repeated: true } });
    });

    it("stops between two rows when a right is taken away", async () => {
      const losses: readonly (readonly [
        string,
        (assignment: string) => Promise<void>,
      ])[] = [
        ["imports.run", async () => await takeImportsRun(db)],
        ["admin.crm.manage", async () => await takeCrmManage(db)],
        [
          "the assignment",
          async (assignment) => {
            await db.query(
              "update authz.memberships set revoked_at = now(), is_active = false where id = $1",
              [assignment],
            );
          },
        ],
      ];

      const running = await runningImport(db, 2);
      const [first, second] = running.rows;
      personOf(await createImported(db, running, { row: first?.row }));

      for (const [name, lose] of losses) {
        await db.query("savepoint loss");
        await lose(running.world.staffOf(running.world.A).assignment ?? "");
        await expect(
          createImported(db, running, { row: second?.row }),
          name,
        ).resolves.toEqual(LOST);
        await expect(
          createImported(db, running, { row: first?.row }),
          name,
        ).resolves.toEqual(LOST);
        await db.query("rollback to savepoint loss");
      }

      await expect(countsOf(db, running.world.A)).resolves.toEqual(
        peopleCount(1),
      );
    });

    it("acts only for the person who confirmed", async () => {
      const running = await runningImport(db, 1);
      const { world } = running;
      await world.addColleague(world.A);

      for (const profile of [world.personOf(world.B), randomUUID(), null]) {
        await expect(createImported(db, running, { profile })).resolves.toEqual(
          LOST,
        );
      }

      await expect(countsOf(db, world.A)).resolves.toEqual(peopleCount(0));
    });

    it("never brings an erased person back", async () => {
      const running = await runningImport(db, 1);
      personOf(await createImported(db, running));
      await db.query(
        `update ${RECEIPTS} set party_id = null, values_digest = null, erased_at = now() where tenant_id = $1`,
        [running.world.A],
      );
      await db.query(`update ${DONORS} set email = null where tenant_id = $1`, [
        running.world.A,
      ]);

      for (const separateFrom of [[], [randomUUID()], null]) {
        await expect(
          createImported(db, running, { separateFrom }),
        ).resolves.toEqual(refused("changed_since_check"));
      }

      await expect(countsOf(db, running.world.A)).resolves.toEqual(
        peopleCount(1),
      );
    });

    it("answers email_taken for an address a person already has", async () => {
      const running = await runningImport(db, 1);
      const { world } = running;
      personOf(
        await createAsStaff(
          db,
          world.staffOf(world.A),
          valuesOf({ first_name: "First", email: "ANA1@example.org" }),
        ),
      );

      await expect(createImported(db, running)).resolves.toEqual(
        refused("email_taken"),
      );
      await expect(countsOf(db, world.A)).resolves.toEqual(peopleCount(1));
    });
  });

  it("cleans names and phones and compares e-mails as the donor's key does", async () => {
    await expect(
      valueOf(
        db,
        `select jsonb_build_array(private.crm_name_text(E' Ana\u200B  Reyes '), private.crm_name_text(' '), private.crm_name_text(null),
                private.crm_phone_text(E' +66 2\t123 '), private.crm_phone_text(''),
                private.crm_email_key(E' ANA@Example.org\u200B'), private.crm_email_key(' ')) as value`,
      ),
    ).resolves.toEqual([
      "Ana Reyes",
      null,
      null,
      "+66 2 123",
      null,
      "ana@example.org",
      null,
    ]);
  });

  it(
    "adds one person by index with 100,000 people present",
    async () => {
      const { world, staff } = await staffWorld();
      await db.query("set local session_replication_role = replica");
      await db.query(
        `with p as (insert into ${PARTIES} (tenant_id, display_name)
                    select $1, 'Person ' || n from generate_series(1, 100000) n returning id, display_name)
         insert into ${DONORS} (tenant_id, party_id, name, email)
         select $1, id, display_name, replace(lower(display_name), ' ', '') || '@example.org' from p`,
        [world.A],
      );
      await db.query(
        `insert into ${RECEIPTS} (tenant_id, identity, values_digest, party_id)
         select tenant_id, 'crm/' || id, repeat('a', 64), id from ${PARTIES} where tenant_id = $1`,
        [world.A],
      );
      await db.query("set local session_replication_role = origin");

      for (const table of [PARTIES, DONORS, RECEIPTS]) {
        await db.query(`analyze ${table}`);
      }

      const scans = async () =>
        await valueOf(
          db,
          `select jsonb_object_agg(relname, seq_scan) as value from pg_stat_xact_user_tables
            where relname in ('parties', 'donors', 'crm_person_receipts', 'crm_audit_events', 'donor_merge_redirects')`,
        );

      const before = await scans();
      const operationId = randomUUID();
      const values = valuesOf(FULL);
      personOf(await createAsStaff(db, staff, values, operationId));
      personOf(await createAsStaff(db, staff, values, operationId));
      await expect(
        createAsStaff(
          db,
          staff,
          valuesOf({ first_name: "P", email: "person77@example.org" }),
        ),
      ).resolves.toEqual(refused("email_taken"));
      await expect(scans()).resolves.toEqual(before);
    },
    LONG,
  );

  describe("the stored rows", () => {
    it("keeps audit events and receipts as they were written", async () => {
      const { world, staff } = await staffWorld();
      personOf(await createAsStaff(db, staff, ANA));

      for (const sql of [
        `update ${AUDIT} set reason = 'x' where tenant_id = '${world.A}'`,
        `delete from ${AUDIT} where tenant_id = '${world.A}'`,
        `truncate ${AUDIT}`,
        `update ${RECEIPTS} set identity = 'x' where tenant_id = '${world.A}'`,
        `update ${RECEIPTS} set party_id = null, erased_at = now() where tenant_id = '${world.A}'`,
        `delete from ${RECEIPTS} where tenant_id = '${world.A}'`,
        `truncate ${RECEIPTS}`,
      ]) {
        await expect(refusalOfSql(sql), sql).resolves.toBe("23514");
      }

      await db.query(
        `update ${RECEIPTS} set party_id = null, values_digest = null, erased_at = now() where tenant_id = $1`,
        [world.A],
      );
      await expect(
        refusalOfSql(
          `update ${RECEIPTS} set erased_at = now() + interval '1 day' where tenant_id = $1`,
          [world.A],
        ),
      ).resolves.toBe("23514");
    });

    it("takes only the named kinds of record and places", async () => {
      const { world } = await staffWorld();

      const insert = (resource: string, surface: string, kind = "human") =>
        `insert into ${AUDIT} (tenant_id, actor_kind, operation, resource_type, resource_id, source_surface)
         values ('${world.A}', '${kind}', 'x.y', '${resource}', gen_random_uuid(), '${surface}')`;

      await expect(refusalOfSql(insert("party", "crm_list"))).resolves.toBe("");
      await expect(refusalOfSql(insert("gift", "api"))).resolves.toBe("23514");
      await expect(refusalOfSql(insert("note", "import"))).resolves.toBe(
        "23514",
      );
      await expect(refusalOfSql(insert("note", "api", "robot"))).resolves.toBe(
        "23514",
      );
    });

    it("gives no client role a right on the tables or on the other entry", async () => {
      const found = await valueOf(
        db,
        `select jsonb_agg(role || ' ' || object order by role, object) as value from (
           select r as role, t as object from unnest(array['anon', 'authenticated', 'service_role']) r,
                  unnest(array['${AUDIT}', '${RECEIPTS}']) t
            where has_table_privilege(r, t, 'select, insert, update, delete, truncate')
           union all
           select r, p.oid::regprocedure::text from unnest(array['anon', 'authenticated', 'service_role']) r,
                  pg_proc p where p.proname in ('create_crm_person', 'create_imported_person', 'create_person',
                    'person_values', 'person_receipt_answer', 'crm_person_state')
              and has_function_privilege(r, p.oid, 'execute')) f`,
      );

      expect(found).toEqual([
        "authenticated create_crm_person(uuid,uuid,jsonb)",
        "authenticated tenant_guard.create_crm_person(uuid,uuid,jsonb)",
        "service_role create_imported_person(uuid,uuid,integer,uuid,jsonb,uuid[])",
        "service_role tenant_guard.create_imported_person(uuid,uuid,integer,uuid,jsonb,uuid[])",
      ]);
    });

    it("answers authority_lost while no assignment holds imports.run", async () => {
      const running = await runningImport(db, 1);
      await takeImportsRun(db);

      await expect(createImported(db, running)).resolves.toEqual(LOST);
    });
  });
});

describe.skipIf(!ADMIN_URL)("#620 two callers at once", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const other = new pg.Client({ connectionString: ADMIN_URL });
  const tenant = randomUUID();
  const users: string[] = [];

  beforeAll(async () => {
    await Promise.all([db.connect(), other.connect()]);
    await db.query(
      "insert into public.tenants (id, name, slug) values ($1, 'acc620', $2)",
      [tenant, `acc620-${tenant}`],
    );
  });

  afterAll(async () => {
    await other.query("rollback");
    await db.query("rollback");
    await db.query("begin");

    for (const table of [AUDIT, RECEIPTS]) {
      await db.query(`alter table ${table} disable trigger user`);
    }

    await db.query("set local session_replication_role = replica");

    for (const name of (await rowsPerTable(db, tenant)).keys()) {
      await db.query(`delete from ${name} where tenant_id = $1`, [tenant]);
    }

    await db.query("set local session_replication_role = origin");
    await db.query("delete from auth.users where id = any ($1::uuid[])", [
      users,
    ]);
    await db.query("delete from public.tenants where id = $1", [tenant]);
    await db.query(
      `alter table ${AUDIT} enable always trigger crm_audit_events_append_only`,
    );
    await db.query(
      `alter table ${AUDIT} enable always trigger crm_audit_events_no_truncate`,
    );
    await db.query(
      `alter table ${RECEIPTS} enable always trigger crm_person_receipts_guard`,
    );
    await db.query(
      `alter table ${RECEIPTS} enable always trigger crm_person_receipts_no_truncate`,
    );
    await db.query("commit");
    await Promise.all([db.end(), other.end()]);
  });

  const blocked = async (client: pg.Client) => {
    const { rows } = await client.query("select pg_backend_pid() as pid");
    const { pid } = z.object({ pid: z.number() }).parse(rows[0]);

    return async () =>
      await valueOf(
        db,
        "select to_jsonb(cardinality(pg_blocking_pids($1)) > 0) as value",
        [pid],
      );
  };

  it.each([
    ["one e-mail", false],
    ["one operation", true],
  ])("with %s they make one person", async (_, same) => {
    const members = [
      await addMember(db, tenant, { admin: true }),
      await addMember(db, tenant, { admin: true }),
    ];

    const [one, two] = members;
    users.push(...members.map(({ user }) => user));

    if (one === undefined || two === undefined) {
      throw new TypeError("Two members are needed");
    }

    const start = (await countsOf(db, tenant)).parties;
    const operationId = randomUUID();

    const values = valuesOf({
      first_name: "Race",
      email: `race-${same}@example.org`,
    });

    const isBlocked = await blocked(other);

    await db.query("begin");
    await other.query("begin");
    const first = personOf(await createAsStaff(db, one, values, operationId));

    const waiting = createAsStaff(
      other,
      two,
      values,
      same ? operationId : randomUUID(),
    );

    await expect.poll(isBlocked, { timeout: 10_000 }).toBe(true);
    await db.query("commit");
    await expect(waiting).resolves.toEqual(
      same ? { data: { ...first, repeated: true } } : refused("email_taken"),
    );
    await other.query("commit");
    await expect(countsOf(db, tenant)).resolves.toEqual(peopleCount(start + 1));
  });
});
