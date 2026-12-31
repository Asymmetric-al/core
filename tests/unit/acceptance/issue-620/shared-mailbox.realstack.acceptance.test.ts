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
} from "vitest";
import { z } from "zod";

import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { addMember } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import {
  addPerson,
  mergeInto,
  ownerWithin,
  partyOf,
  row as personRow,
} from "../issue-2569/live-people";
import { asItIsNow } from "../issue-2569/match-owner-contract";
import {
  added,
  AUDIT,
  AUDIT_VALUES,
  changeStored,
  createAsStaff,
  createImported,
  DONORS,
  RECEIPTS,
  refused,
  rowsPerTable,
  runningImport,
  STAGED,
  valueOf,
  valuesOf,
} from "./harness";
import type { Running } from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const SHARED = "public.crm_shared_mailboxes";
const MAIL = "ana1@example.org";

const withoutEmail = added.extend({ leftOut: z.tuple([z.literal("email")]) });

const sharerIn = (answer: unknown) =>
  z.object({ data: withoutEmail }).parse(answer).data;

const personIn = (answer: unknown) =>
  z.object({ data: added }).parse(answer).data;

const decide = async (
  db: pg.Client,
  { id, rows }: Running,
  fitted: readonly string[],
  row = rows[0]?.row,
) => {
  await changeStored(
    db,
    `update ${STAGED} set reason_code = 'first_name_differs', decision = 'add_as_new', fitted_record_ids = $3
      where import_id = $1 and row_number = $2`,
    [id, row, [...fitted]],
  );
};

const peopleOf = async (db: pg.Client, tenant: string) =>
  await valueOf(
    db,
    `select coalesce(jsonb_agg(jsonb_build_array(name, email) order by name), '[]') as value from ${DONORS} where tenant_id = $1`,
    [tenant],
  );

const sharedOf = async (db: pg.Client, tenant: string) =>
  await valueOf(
    db,
    `select coalesce(jsonb_agg(jsonb_build_array(party_id, email_normalized, identity) order by party_id), '[]') as value
       from ${SHARED} where tenant_id = $1`,
    [tenant],
  );

describe.skipIf(!ADMIN_URL)("#620 a person who shares a mailbox", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  let running: Running;
  let world: RealWorld;

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
    running = await runningImport(db, 3);
    ({ world } = running);
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  const staff = () => world.staffOf(world.A);

  const known = async (name: string, email: string | null = MAIL) =>
    personIn(
      await createAsStaff(
        db,
        staff(),
        valuesOf({ first_name: name, ...(email !== null && { email }) }),
      ),
    ).personId;

  const protect = async (person: string) => {
    await db.query(
      "update public.parties set security_level = 'restricted', public_alias = 'Alias' where tenant_id = $1 and id = $2",
      [world.A, person],
    );
  };

  const markSharer = async (person: string) => {
    await db.query(
      `insert into ${SHARED} (tenant_id, party_id, email_normalized, identity) values ($1,$2,$3,$4)`,
      [world.A, person, MAIL, randomUUID()],
    );
  };

  const release = async (person: string) => {
    await db.query(`update ${DONORS} set email = null where party_id = $1`, [
      person,
    ]);
  };

  const rowsNow = async () => await rowsPerTable(db, world.A);

  const addsNobody = async (code: string, separateFrom: Json = []) => {
    const before = await rowsNow();

    await expect(
      createImported(db, running, {
        separateFrom: z.array(z.string()).nullable().parse(separateFrom),
      }),
    ).resolves.toEqual(refused(code));
    await expect(rowsNow()).resolves.toEqual(before);
  };

  const asking = () => ({
    actingPerson: {
      tenantId: identifier(world.A),
      personId: identifier(world.personOf(world.A)),
    },
    importId: running.id,
  });

  const sharedPair = async () => {
    const holder = await known("Mary");
    await decide(db, running, [holder]);

    const { personId: sharer } = sharerIn(
      await createImported(db, running, { separateFrom: [holder] }),
    );

    return { holder, sharer };
  };

  const mailbox = { row: 2, values: personRow({ email: MAIL }) };

  const findMailbox = async () =>
    await ownerWithin(db, world).findPeople({
      ...asking(),
      people: [mailbox],
    });

  it.each(["Ana1 Reyes", "Other"])(
    "gives the same refusal for an unlisted protected holder whatever the name (case %#)",
    async (name) => {
      expect.hasAssertions();
      const holder = await known(name);
      await protect(holder);
      await addsNobody("email_taken");
      await decide(db, running, [holder]);
      await addsNobody("changed_since_check", [holder]);
    },
  );

  it.each([
    { held: true, restricted: false },
    { held: true, restricted: true },
    { held: false, restricted: false },
    { held: false, restricted: true },
  ])(
    "sends a row with an unlisted sharer back to the check, protected or not ($held, $restricted)",
    async ({ held, restricted }) => {
      expect.hasAssertions();
      const listed = await known("Mary", held ? MAIL : null);
      const sharer = await known("Other", null);
      await decide(db, running, [listed]);
      await markSharer(sharer);

      if (restricted) {
        await protect(sharer);
      }

      await addsNobody("changed_since_check", [listed]);
    },
  );

  it.each([
    { beside: "an unlisted sharer", restricted: false },
    { beside: "an unlisted sharer", restricted: true },
    { beside: "a protected person on the list", restricted: false },
    { beside: "a protected person on the list", restricted: true },
  ])(
    "gives the answer for $beside, whoever else holds the address (protected: $restricted)",
    async ({ beside, restricted }) => {
      expect.hasAssertions();
      const holder = await known("Mary");
      const listed = await known("Anna", null);
      await decide(db, running, [listed]);

      await (beside === "an unlisted sharer"
        ? markSharer(await known("Other", null))
        : protect(listed));

      if (restricted) {
        await protect(holder);
      }

      await addsNobody("changed_since_check", [listed]);
    },
  );

  it("checks, adds and replays a shared address with a combining caron", async () => {
    const email = "J\u030Cana@x.org";
    const holder = await known("Mary", email);
    const fields = { first_name: "Ana1", last_name: "Reyes", email };
    const values = valuesOf(fields);

    const person = {
      row: 2,
      values: personRow(fields),
      separateFrom: [holder],
    };

    await expect(
      ownerWithin(db, world).validate({ ...asking(), people: [person] }),
    ).resolves.toEqual([
      { outcome: "accepted", changes: [], leftOut: ["email"] },
    ]);
    await changeStored(
      db,
      `update ${STAGED} set reason_code = 'first_name_differs', decision = 'add_as_new', fitted_record_ids = $3,
              content = jsonb_set(content, '{effects}', $4)
        where import_id = $1 and row_number = $2`,
      [running.id, running.rows[0]?.row, [holder], JSON.stringify(values)],
    );
    const asked = { separateFrom: [holder], values };
    const answer = await createImported(db, running, asked);
    expect(answer).toMatchObject({
      data: { outcome: "added", repeated: false, leftOut: ["email"] },
    });
    const first = sharerIn(answer);
    await expect(createImported(db, running, asked)).resolves.toEqual({
      data: { ...first, repeated: true },
    });
    await expect(sharedOf(db, world.A)).resolves.toEqual([
      [
        first.personId,
        "j\u030Cana@x.org",
        `import/${running.id}/row/${running.rows[0]?.row}`,
      ],
    ]);
  });

  it("rechecks an unlisted sharer with a different name only for an otherwise valid decision", async () => {
    const { holder } = await sharedPair();
    const owner = ownerWithin(db, world);
    const fields = { first_name: "Other", email: MAIL };
    const person = { row: 2, values: personRow(fields) };

    await expect(
      owner.validate({ ...asking(), people: [person] }),
    ).resolves.toEqual([{ outcome: "refused", fields: ["email"] }]);
    await expect(
      owner.validate({
        ...asking(),
        people: [{ ...person, separateFrom: [holder] }],
      }),
    ).rejects.toThrow("crm_people_moved");
    await expect(
      owner.validate({
        ...asking(),
        people: [
          {
            row: 2,
            values: personRow({ ...fields, phone: "1".repeat(51) }),
            separateFrom: [holder],
          },
        ],
      }),
    ).resolves.toEqual([{ outcome: "refused", fields: ["phone"] }]);
  });

  it("offers the address to the sharer again once the holder releases it", async () => {
    const { holder, sharer } = await sharedPair();
    await release(holder);
    const owner = ownerWithin(db, world);
    const record = await asItIsNow(owner, world.A, sharer);
    await expect(
      owner.validate({ ...asking(), people: [{ ...mailbox, record }] }),
    ).resolves.toEqual([
      {
        outcome: "accepted",
        changes: [{ field: "email", kept: false, result: MAIL }],
      },
    ]);
  });

  it("lists a holder with a marker only once", async () => {
    const { holder, sharer } = await sharedPair();
    await release(holder);
    await db.query(`update ${DONORS} set email = $2 where party_id = $1`, [
      sharer,
      MAIL,
    ]);
    await expect(findMailbox()).resolves.toMatchObject([
      { found: "shared_mailbox", records: [{ id: sharer }] },
    ]);
  });

  it("reports a stale record revision even when the mailbox is unchanged", async () => {
    const id = await known("Mary");
    const owner = ownerWithin(db, world);

    const [revision] = await owner.revisionsOf({
      tenantId: world.A,
      recordIds: [id],
    });

    const person = {
      ...mailbox,
      record: { id, revision: z.string().parse(revision) },
      emailMatch: { ids: [id], marked: false },
    };

    const validate = async () =>
      await owner.validate({ ...asking(), people: [person] });

    await expect(validate()).resolves.toEqual([
      { outcome: "accepted", changes: [] },
    ]);
    await db.query(
      `update ${DONORS} set phone = '1234567' where party_id = $1`,
      [id],
    );
    await expect(validate()).rejects.toThrow("crm_people_moved");
  });

  it("accepts the sharer without changing the address while it has a holder", async () => {
    const { sharer } = await sharedPair();
    const owner = ownerWithin(db, world);
    const record = await asItIsNow(owner, world.A, sharer);
    await expect(
      owner.validate({ ...asking(), people: [{ ...mailbox, record }] }),
    ).resolves.toEqual([{ outcome: "accepted", changes: [] }]);
  });

  it.each(["holder", "sharer"] as const)(
    "keeps the likely spouses label after merging the %s",
    async (side) => {
      const pair = await sharedPair();
      const survivor = await known("Other", null);
      await mergeInto(db, world.A, pair[side], survivor);
      await expect(
        ownerWithin(db, world).fileDuplicates({
          ...asking(),
          people: [
            {
              identity: `import/${running.id}/row/2/duplicate`,
              row: 2,
              personId: pair.sharer,
              matchedId: pair.holder,
              reason: "shared_mailbox",
            },
          ],
        }),
      ).resolves.toMatchObject([
        {
          outcome: "filed",
          kind: "likely_spouses",
          otherId: side === "holder" ? survivor : pair.holder,
        },
      ]);
    },
  );

  it("still finds a shared mailbox after the sharer merges into the only holder", async () => {
    const { holder, sharer } = await sharedPair();
    await mergeInto(db, world.A, sharer, holder);
    await expect(findMailbox()).resolves.toMatchObject([
      { found: "shared_mailbox", records: [{ id: holder }] },
    ]);
  });

  it("still finds a shared mailbox when only a marker is left", async () => {
    const party = await partyOf(db, world.A, "Other");
    await db.query(
      `insert into ${SHARED} (tenant_id, party_id, email_normalized, identity) values ($1,$2,$3,$4)`,
      [world.A, party, MAIL, randomUUID()],
    );
    await expect(findMailbox()).resolves.toEqual([
      { found: "shared_mailbox", records: [] },
    ]);
  });

  it("checks a missing decision against the single holder and an explicit decision against every candidate", async () => {
    const holder = await known("Ana1 Reyes");
    const owner = ownerWithin(db, world);

    const values = personRow({
      first_name: "Ana1",
      last_name: "Reyes",
      email: MAIL,
    });

    const person = { row: 2, values };

    const check = async (separateFrom?: readonly string[]) =>
      await owner.validate({
        ...asking(),
        people: [{ ...person, separateFrom }],
      });

    await expect(check()).rejects.toThrow("crm_people_moved");
    await expect(check([])).rejects.toThrow("crm_people_moved");
    await expect(check([holder])).resolves.toEqual([
      { outcome: "accepted", changes: [], leftOut: ["email"] },
    ]);

    const hidden = "ana1\u200B@example.org";
    const other = await known("Other", null);
    await db.query(`update ${DONORS} set email = $2 where party_id = $1`, [
      other,
      hidden,
    ]);

    const two = {
      row: 2,
      values: personRow({
        first_name: "Ana1",
        last_name: "Reyes",
        email: hidden,
      }),
    };

    await expect(
      owner.validate({ ...asking(), people: [two] }),
    ).resolves.toEqual([{ outcome: "refused", fields: ["email"] }]);
    await expect(
      owner.validate({
        ...asking(),
        people: [{ ...two, separateFrom: [other] }],
      }),
    ).rejects.toThrow("crm_people_moved");
    await expect(
      owner.validate({
        ...asking(),
        people: [{ ...two, separateFrom: [other, holder] }],
      }),
    ).resolves.toEqual([
      { outcome: "accepted", changes: [], leftOut: ["email"] },
    ]);
  });

  it("returns both people for review and detects a marker added after the search", async () => {
    const holder = await known("Mary");
    const owner = ownerWithin(db, world);

    const person = {
      row: 2,
      values: personRow({
        first_name: "Ana1",
        last_name: "Reyes",
        email: MAIL,
      }),
    };

    const find = async () =>
      await owner.findPeople({ ...asking(), people: [person] });

    await expect(find()).resolves.toMatchObject([
      { found: "one_person", record: { id: holder } },
    ]);
    await decide(db, running, [holder]);

    const sharer = sharerIn(
      await createImported(db, running, { separateFrom: [holder] }),
    ).personId;

    await expect(find()).resolves.toMatchObject([
      {
        found: "shared_mailbox",
        records: [
          { id: holder, firstName: "differs" },
          { id: sharer, firstName: "agrees" },
        ],
      },
    ]);

    const check = async (ids: string[], marked: boolean) =>
      await owner.validate({
        ...asking(),
        people: [
          {
            ...person,
            separateFrom: [holder, sharer],
            emailMatch: { ids, marked },
          },
        ],
      });

    await expect(check([holder], false)).rejects.toThrow("crm_people_moved");
    await expect(check([holder, sharer], false)).rejects.toThrow(
      "crm_people_moved",
    );
    await expect(check([holder, sharer], true)).resolves.toEqual([
      { outcome: "accepted", changes: [], leftOut: ["email"] },
    ]);
  });

  it("labels only the pair with evidence of sharing as likely spouses", async () => {
    const holder = await known("Mary");
    const other = await known("John", null);
    await decide(db, running, [holder]);

    const { personId } = sharerIn(
      await createImported(db, running, { separateFrom: [holder] }),
    );

    const owner = ownerWithin(db, world);

    await expect(
      owner.fileDuplicates({
        ...asking(),
        people: [holder, other].map((matchedId, index) => ({
          identity: `import/${running.id}/row/${index + 2}/duplicate`,
          row: index + 2,
          personId,
          matchedId,
          reason: "shared_mailbox",
        })),
      }),
    ).resolves.toMatchObject([
      { outcome: "filed", kind: "likely_spouses", otherId: holder },
      { outcome: "filed", kind: "possible_duplicate", otherId: other },
    ]);
  });

  it("ignores another organization's marker for the same address", async () => {
    const holder = await known("Mary");
    await db.query("select set_config('app.current_tenant_id', '', true)");
    const foreign = await addPerson(db, world.B, { name: "Ana1 Reyes" });

    await db.query(
      `insert into ${SHARED} (tenant_id, party_id, email_normalized, identity) values ($1,$2,$3,$4)`,
      [world.B, foreign, MAIL, randomUUID()],
    );

    const owner = ownerWithin(db, world);

    await expect(
      owner.findPeople({
        ...asking(),
        people: [
          { row: 2, values: personRow({ first_name: "Ana1", email: MAIL }) },
        ],
      }),
    ).resolves.toMatchObject([{ found: "one_person", record: { id: holder } }]);
    await decide(db, running, [holder]);
    await expect(
      createImported(db, running, { separateFrom: [holder] }),
    ).resolves.toMatchObject({
      data: { outcome: "added", leftOut: ["email"] },
    });
  });

  it("is added without the address that somebody in the decision holds", async () => {
    const mary = await known("Mary");
    await decide(db, running, [mary]);

    const { personId, ...answer } = sharerIn(
      await createImported(db, running, { separateFrom: [mary] }),
    );

    expect(answer).toEqual({
      outcome: "added",
      repeated: false,
      state: "present",
      leftOut: ["email"],
    });
    await expect(peopleOf(db, world.A)).resolves.toEqual([
      ["Ana1 Reyes", null],
      ["Mary", MAIL],
    ]);
    await expect(sharedOf(db, world.A)).resolves.toEqual([
      [personId, MAIL, `import/${running.id}/row/${running.rows[0]?.row}`],
    ]);
  });

  it("has an audit event that says what was left out, and not the address", async () => {
    const mary = await known("Mary");
    await decide(db, running, [mary]);

    const { personId } = sharerIn(
      await createImported(db, running, { separateFrom: [mary] }),
    );

    const event = await valueOf(
      db,
      "select to_jsonb(e) as value from private.crm_audit_history($1, 'party', $2) e",
      [world.A, personId],
    );

    expect(event).toMatchObject({
      operation: "person.create",
      changed_fields: ["first_name", "last_name"],
      left_out: ["email"],
      after_snapshot: { first_name: "Ana1", last_name: "Reyes" },
    });
    expect(JSON.stringify(event)).not.toContain("example.org");
  });

  it("keeps omissions after a deliberate clear and cannot recreate erased evidence on retry", async () => {
    const mary = await known("Mary");
    await decide(db, running, [mary]);
    const asked = { separateFrom: [mary] };
    const { personId } = sharerIn(await createImported(db, running, asked));
    const target = [world.A, personId];

    await db.query(
      "select private.erase_crm_audit_values($1, 'party', $2)",
      target,
    );
    await expect(sharedOf(db, world.A)).resolves.toHaveLength(1);
    await db.query(
      `update ${RECEIPTS} set party_id = null, values_digest = null, erased_at = now()
        where tenant_id = $1 and party_id = $2`,
      target,
    );
    await db.query(
      `delete from ${SHARED} where tenant_id = $1 and party_id = $2`,
      target,
    );

    await expect(createImported(db, running, asked)).resolves.toEqual(
      refused("changed_since_check"),
    );
    await expect(sharedOf(db, world.A)).resolves.toEqual([]);
    const erasedAt: unknown = expect.any(String);

    await expect(
      valueOf(
        db,
        "select jsonb_agg(to_jsonb(e)) as value from private.crm_audit_history($1, 'party', $2) e",
        target,
      ),
    ).resolves.toMatchObject([
      {
        actor_profile_id: world.personOf(world.A),
        operation: "person.create",
        changed_fields: ["first_name", "last_name"],
        left_out: ["email"],
        after_snapshot: null,
        erased_at: erasedAt,
      },
    ]);
    await expect(
      valueOf(
        db,
        "select after_snapshot -> 'email' as value from private.crm_audit_history($1, 'party', $2)",
        [world.A, mary],
      ),
    ).resolves.toBe(MAIL);
  });

  it("gets the same answer again, also once the address is free, and nothing is written twice", async () => {
    const mary = await known("Mary");
    await decide(db, running, [mary]);
    const asked = { separateFrom: [mary] };
    const first = sharerIn(await createImported(db, running, asked));
    const before = await rowsNow();

    for (const free of [false, true]) {
      if (free) {
        await release(mary);
      }

      await expect(createImported(db, running, asked)).resolves.toEqual({
        data: { ...first, repeated: true },
      });
      await expect(rowsNow()).resolves.toEqual(before);
    }

    await expect(peopleOf(db, world.A)).resolves.toContainEqual([
      "Ana1 Reyes",
      null,
    ]);
  });

  it("is added with the address when nobody holds it any more", async () => {
    const mary = await known("Mary");
    await decide(db, running, [mary]);
    await release(mary);

    const answer = await createImported(db, running, { separateFrom: [mary] });

    expect(answer).toMatchObject({ data: { outcome: "added" } });
    expect(answer).not.toHaveProperty("data.leftOut");
    await expect(peopleOf(db, world.A)).resolves.toContainEqual([
      "Ana1 Reyes",
      MAIL,
    ]);
    await expect(sharedOf(db, world.A)).resolves.toEqual([]);
  });

  it.each(["agrees", "is restricted"])(
    "does not exempt an unseen survivor who %s",
    async (why) => {
      expect.hasAssertions();

      const mary = await known("Mary");
      await decide(db, running, [mary]);
      const last = await known(why === "agrees" ? "Ana1 Reyes" : "Anna", null);

      if (why === "is restricted") {
        await protect(last);
      }

      await mergeInto(db, world.A, mary, last);
      await addsNobody("changed_since_check", [mary]);
    },
  );

  it("is added beside the person who took over the record of the decision", async () => {
    const mary = await known("Mary");
    await decide(db, running, [mary]);
    await mergeInto(db, world.A, mary, await known("Anna", null));

    await expect(
      createImported(db, running, { separateFrom: [mary] }),
    ).resolves.toMatchObject({ data: { leftOut: ["email"] } });
  });

  it.each([
    ["with another first name", "Mary", "email_taken"],
    ["with the same first name", "Ana1 Reyes", "changed_since_check"],
  ])(
    "is not added when somebody else %s holds the address",
    async (_, name, code) => {
      expect.hasAssertions();
      await known(name);
      await addsNobody(code);

      const other = await known("Other", "other@example.org");
      await decide(db, running, [other]);
      await addsNobody(code, [other]);
    },
  );

  it("stops for an unreviewed sharer even when the name differs", async () => {
    expect.hasAssertions();

    const mary = await known("Mary");
    await decide(db, running, [mary]);

    await markSharer(await known("John", null));
    await addsNobody("changed_since_check", [mary]);
  });

  it("knows a holder whose stored address has a hidden sign", async () => {
    const typed = "ana1\u200B@example.org";
    const mary = await known("Mary", "m@example.org");
    await db.query(`update ${DONORS} set email = $2 where party_id = $1`, [
      mary,
      typed,
    ]);

    const values = [
      ...valuesOf({ first_name: "Ana1", last_name: "Reyes", email: typed }),
    ];

    await changeStored(
      db,
      `update ${STAGED} set reason_code = 'first_name_differs', decision = 'add_as_new', fitted_record_ids = $3,
              content = jsonb_set(content, '{effects}', $4)
        where import_id = $1 and row_number = $2`,
      [running.id, running.rows[0]?.row, [mary], JSON.stringify(values)],
    );

    sharerIn(
      await createImported(db, running, { separateFrom: [mary], values }),
    );
    await expect(sharedOf(db, world.A)).resolves.toMatchObject([
      [expect.any(String), MAIL, expect.any(String)],
    ]);
  });

  it("says to staff that the address is taken, whatever the name is", async () => {
    await known("Mary");

    const answers = await Promise.all(
      ["Mary", "John"].map(
        async (first) =>
          await createAsStaff(
            db,
            staff(),
            valuesOf({ first_name: first, email: MAIL }),
          ),
      ),
    );

    expect(answers).toEqual([refused("email_taken"), refused("email_taken")]);
  });

  it("gives staff the free address of somebody who only shared it", async () => {
    const mary = await known("Mary");
    await decide(db, running, [mary]);
    sharerIn(await createImported(db, running, { separateFrom: [mary] }));
    await release(mary);

    await expect(known("Ana1")).resolves.toEqual(expect.any(String));
  });

  it("is not added a second time by another row with the same decision", async () => {
    const mary = await known("Mary");
    await decide(db, running, [mary]);
    sharerIn(await createImported(db, running, { separateFrom: [mary] }));

    const [first, second] = running.rows;

    if (first === undefined || second === undefined) {
      throw new Error("Two rows are needed");
    }

    await changeStored(
      db,
      `update ${STAGED} set reason_code = 'first_name_differs', decision = 'add_as_new', fitted_record_ids = $3,
              content = jsonb_set(content, '{effects}', $4)
        where import_id = $1 and row_number = $2`,
      [running.id, second.row, [mary], JSON.stringify(first.values)],
    );

    await expect(
      createImported(db, running, {
        row: second.row,
        values: first.values,
        separateFrom: [mary],
      }),
    ).resolves.toEqual(refused("changed_since_check"));
  });

  describe("the list of the decision", () => {
    it("has to be the one of the confirmed row", async () => {
      expect.hasAssertions();

      const mary = await known("Mary");
      const karl = await known("Karl", "karl@example.org");
      await db.query("select set_config('app.current_tenant_id', '', true)");

      const foreign = await addPerson(db, world.B, {
        name: "Mary",
        email: MAIL,
      });

      await decide(db, running, [mary, karl]);

      for (const list of [
        [],
        null,
        [mary],
        [mary, foreign],
        [mary, karl, foreign],
        [mary, karl, randomUUID()],
      ]) {
        await addsNobody("value_not_accepted", list);
      }

      const first = sharerIn(
        await createImported(db, running, { separateFrom: [karl, mary] }),
      );

      await release(mary);

      for (const list of [
        [],
        null,
        [mary],
        [mary, foreign],
        [mary, karl, foreign],
      ]) {
        await addsNobody("value_not_accepted", list);
      }

      await expect(
        createImported(db, running, { separateFrom: [mary, karl] }),
      ).resolves.toEqual({ data: { ...first, repeated: true } });
    });

    it("keeps the original list proof when staging expires", async () => {
      const mary = await known("Mary");
      const anna = await known("Anna", null);
      await decide(db, running, [mary, anna]);

      const first = sharerIn(
        await createImported(db, running, { separateFrom: [mary, anna] }),
      );

      await changeStored(
        db,
        `delete from ${STAGED} where import_id = $1 and row_number = $2`,
        [running.id, running.rows[0]?.row],
      );
      await expect(
        createImported(db, running, { separateFrom: [anna, mary] }),
      ).resolves.toEqual({ data: { ...first, repeated: true } });
      await addsNobody("value_not_accepted", [mary]);
    });

    it("clears the separate decision proof on erasure", async () => {
      const mary = await known("Mary");
      await decide(db, running, [mary]);

      const { personId } = sharerIn(
        await createImported(db, running, { separateFrom: [mary] }),
      );

      const result = await db.query(
        `update ${RECEIPTS} set erased_at = now(), party_id = null, values_digest = null
          where party_id = $1 and separation_digest is not null returning separation_digest`,
        [personId],
      );

      expect(result.rows).toEqual([{ separation_digest: null }]);
      await addsNobody("changed_since_check", [mary]);
    });

    it("has to be empty for a row that nobody decided", async () => {
      expect.hasAssertions();

      const mary = await known("Mary");
      await addsNobody("value_not_accepted", [mary]);
    });

    it("may be empty for a decided row that fitted nobody", async () => {
      await decide(db, running, []);

      await expect(createImported(db, running)).resolves.toMatchObject({
        data: { outcome: "added" },
      });
    });
  });

  it.each([
    [SHARED, "email_normalized = 'x'"],
    [AUDIT_VALUES, "after_snapshot is null"],
  ])(
    "rolls back a failed %s insert and then adds the sharer once",
    async (table, check) => {
      const mary = await known("Mary");
      await decide(db, running, [mary]);
      const before = await rowsNow();
      await db.query("savepoint broken");
      await db.query(
        `alter table ${table} add constraint broken check (${check}) not valid`,
      );
      await expect(
        createImported(db, running, { separateFrom: [mary] }),
      ).resolves.toMatchObject({ code: "23514" });
      await db.query("rollback to savepoint broken");
      await expect(rowsNow()).resolves.toEqual(before);
      const asked = { separateFrom: [mary] };
      const answer = sharerIn(await createImported(db, running, asked));
      await release(mary);
      await expect(createImported(db, running, asked)).resolves.toEqual({
        data: { ...answer, repeated: true },
      });
      const after = await rowsNow();

      for (const name of [
        "crm_audit_events",
        AUDIT_VALUES,
        "crm_person_receipts",
        "crm_shared_mailboxes",
      ]) {
        expect(after.get(name), name).toBe((before.get(name) ?? 0) + 1);
      }
    },
  );

  it("is closed to every client role, and the guard may only read and add", async () => {
    await expect(
      valueOf(
        db,
        `select coalesce(jsonb_agg(role || ' ' || privilege order by role, privilege), '[]') as value
           from unnest(array['anon', 'authenticated', 'service_role', 'tenant_guard']) role,
                unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege
          where has_table_privilege(role, '${SHARED}', privilege)`,
      ),
    ).resolves.toEqual(["tenant_guard INSERT", "tenant_guard SELECT"]);
  });

  it("counts joiners toward the name limit with or without mailbox evidence", async () => {
    const owner = ownerWithin(db, world);

    const values = personRow({
      first_name: "a\u200C".repeat(60),
      last_name: "Reyes",
    });

    await expect(
      owner.validate({
        ...asking(),
        people: [
          { row: 2, values },
          { row: 3, values, separateFrom: [] },
        ],
      }),
    ).resolves.toEqual([
      { outcome: "refused", fields: ["first_name"] },
      { outcome: "refused", fields: ["first_name"] },
    ]);
  });

  it("offers the exact name with joiners for a source ID match", async () => {
    const id = await addPerson(db, world.A, { name: null });
    const first = "علی\u200Cرضا";
    const last = "क्\u200Dष";

    const owner = ownerWithin(db, world);

    const person = {
      row: 2,
      record: await asItIsNow(owner, world.A, id),
      values: personRow({ first_name: first, last_name: last }),
    };

    await expect(
      owner.validate({ ...asking(), people: [person] }),
    ).resolves.toEqual([
      {
        outcome: "accepted",
        changes: [
          { field: "first_name", kept: false, result: first },
          { field: "last_name", kept: false, result: last },
        ],
      },
    ]);
  });

  describe("validation with mailbox evidence and the person command", () => {
    const lists: readonly (readonly [string, Json])[] = [
      ["a plain person", valuesOf({ first_name: "Ana", last_name: "Reyes" })],
      ["a bare domain", valuesOf({ first_name: "A", email: "a@home" })],
      ["two emails", valuesOf({ first_name: "A", email: "a@b.org, c@d.org" })],
      ["a long name", valuesOf({ first_name: "M".repeat(101) })],
      ["a long phone", valuesOf({ last_name: "S", phone: "1".repeat(51) })],
      [
        "a long address",
        valuesOf({ last_name: "S", address_city: "c".repeat(201) }),
      ],
      ["an unknown field", valuesOf({ last_name: "S", pet: "Rex" })],
      ["an underscore", valuesOf({ last_name: "S", email: "a@b_c.org" })],
      ["an empty part", valuesOf({ last_name: "S", email: "a@b..org" })],
      ["other letters", valuesOf({ last_name: "S", email: "a@exämple.org" })],
      ["a wide at sign", valuesOf({ last_name: "S", email: "a＠b.org" })],
      [
        "a country",
        [
          ...valuesOf({ last_name: "S" }),
          { field: "phone", value: "1", country: "US" },
        ],
      ],
      [
        "a country of an address",
        [
          ...valuesOf({ last_name: "S" }),
          { field: "address_zip", value: "1", country: "US" },
        ],
      ],
      [
        "a field twice",
        [
          ...valuesOf({ last_name: "S", phone: "1" }),
          { field: "phone", value: "2" },
        ],
      ],
      [
        "a number",
        [...valuesOf({ last_name: "S" }), { field: "phone", value: 5 }],
      ],
      ["joiners", valuesOf({ first_name: "علی\u200Cرضا" })],
      ["joiners at the limit", valuesOf({ first_name: "a\u200C".repeat(60) })],
    ];

    it.each(lists)(
      "takes %s in the check as in the command",
      async (_, given) => {
        await db.query("select set_config('app.current_tenant_id', $1, true)", [
          world.A,
        ]);

        const cleaned = await valueOf(
          db,
          "select coalesce(tenant_guard.person_values($1), 'null') as value",
          [JSON.stringify(given)],
        );

        const checked = await valueOf(
          db,
          "select private.check_crm_people($1, $2) -> 0 -> 'refused' as value",
          [
            world.A,
            JSON.stringify([{ row_number: 0, given, separate_from: [] }]),
          ],
        );

        expect(cleaned === null).toBe(
          z.array(z.string()).parse(checked).length > 0,
        );
      },
    );
  });
});

describe.skipIf(!ADMIN_URL)("#620 a shared mailbox and two connections", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const other = new pg.Client({ connectionString: ADMIN_URL });
  const tenant = randomUUID();
  let mail = "";
  let actor = "";

  beforeAll(async () => {
    await Promise.all([db.connect(), other.connect()]);
    await db.query(
      "insert into public.tenants (id, name, slug) values ($1, 'acc620s', $2)",
      [tenant, `acc620s-${tenant}`],
    );
    actor = (await addMember(db, tenant, { admin: true, dataTools: false }))
      .user;
  });

  beforeEach(() => {
    mail = `race-${randomUUID()}@example.org`;
  });

  afterEach(async () => {
    await db.query("rollback");
    await other.query("rollback");
  });

  afterAll(async () => {
    await db.query("begin");

    const { rows } = await db.query(
      `select tgrelid::regclass::text as name, tgname as trigger from pg_trigger
        where tgrelid = any ($1::regclass[]) and tgenabled = 'A' and not tgisinternal`,
      [[AUDIT, AUDIT_VALUES, RECEIPTS, SHARED]],
    );

    const kept = z
      .array(z.object({ name: z.string(), trigger: z.string() }))
      .parse(rows);

    for (const { name, trigger } of kept) {
      await db.query(`alter table ${name} disable trigger ${trigger}`);
    }

    await db.query("set local session_replication_role = replica");

    for (const name of (await rowsPerTable(db, tenant)).keys()) {
      await db.query(`delete from ${name} where tenant_id = $1`, [tenant]);
    }

    await db.query("set local session_replication_role = origin");
    await db.query("delete from auth.users where id = $1", [actor]);
    await db.query("delete from public.tenants where id = $1", [tenant]);

    for (const { name, trigger } of kept) {
      await db.query(`alter table ${name} enable always trigger ${trigger}`);
    }

    await db.query("commit");
    await Promise.all([db.end(), other.end()]);
  });

  const create = async (
    client: pg.Client,
    first: string,
    email: string | undefined,
    beside: readonly string[] | null,
    identity = `test/${randomUUID()}`,
  ) => {
    await client.query("select set_config('app.current_tenant_id', $1, true)", [
      tenant,
    ]);

    return await valueOf(
      client,
      `select tenant_guard.create_person($1, $2, $3, 'api', jsonb_strip_nulls($4::jsonb) || jsonb_build_object('typed_email', $4::jsonb -> 'typed_email'), $5) as value`,
      [
        tenant,
        identity,
        actor,
        JSON.stringify({
          first_name: first,
          email: email ?? null,
          typed_email: email ?? null,
        }),
        beside,
      ],
    );
  };

  const idIn = (answer: unknown) =>
    z.object({ personId: z.uuid() }).parse(answer).personId;

  const made = async (first: string, email?: string) => {
    await db.query("begin");
    const id = idIn(await create(db, first, email, null));
    await db.query("commit");

    return id;
  };

  const waiting = async (client: pg.Client) => {
    const { rows } = await client.query("select pg_backend_pid() as pid");
    const { pid } = z.object({ pid: z.number() }).parse(rows[0]);

    return async () => {
      await expect
        .poll(
          async () =>
            await valueOf(
              db,
              "select to_jsonb(cardinality(pg_blocking_pids($1)) > 0) as value",
              [pid],
            ),
          { timeout: 10_000 },
        )
        .toBe(true);
    };
  };

  it("adds one of two people with the same name and decision", async () => {
    const mary = await made("Mary", mail);
    const waits = await waiting(other);
    await db.query("begin");
    await other.query("begin");

    await expect(create(db, "John", mail, [mary])).resolves.toMatchObject({
      outcome: "added",
      leftOut: ["email"],
    });
    const second = create(other, "John", mail, [mary]);
    await waits();
    await db.query("commit");

    await expect(second).resolves.toEqual({
      outcome: "refused",
      code: "changed_since_check",
    });
  });

  it("follows a merge that ends while the address is locked", async () => {
    const mary = await made("Mary", mail);
    const anna = await made("Anna");
    const waits = await waiting(other);
    await db.query("begin");
    await other.query("begin");
    await db.query(
      "select pg_advisory_xact_lock(hashtext('donor_email_writer'), hashtext($1))",
      [`${tenant}:${mail}`],
    );
    await mergeInto(db, tenant, mary, anna);
    const john = create(other, "John", mail, [mary]);
    await waits();
    await db.query("commit");

    await expect(john).resolves.toMatchObject({ leftOut: ["email"] });
  });

  it("gives the address that became free while the call waited", async () => {
    const mary = await made("Mary", mail);
    const waits = await waiting(other);
    await db.query("begin");
    await other.query("begin");
    await db.query(
      "select pg_advisory_xact_lock(hashtext('donor_email_writer'), hashtext($1))",
      [`${tenant}:${mail}`],
    );
    await db.query(`update ${DONORS} set email = null where party_id = $1`, [
      mary,
    ]);
    const john = create(other, "John", mail, [mary]);
    await waits();
    await db.query("commit");

    const answer = await john;
    expect(answer).toMatchObject({ outcome: "added" });
    expect(answer).not.toHaveProperty("leftOut");
    await expect(peopleOf(other, tenant)).resolves.toContainEqual([
      "John",
      mail,
    ]);
  });
});
