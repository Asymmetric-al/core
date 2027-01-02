import { createHash, randomUUID } from "node:crypto";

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

import { CRM_PEOPLE_RULES } from "../../../../packages/api/src/admin/crm/import-people";
import type { PersonFound } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { readColumn } from "../../../fixtures/pg-results";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { drain } from "../issue-2547/harness";
import {
  readImport,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { recoverImport } from "../issue-2557/job-scenarios";
import { codeOf, realWorld } from "../issue-2557/real-world";
import {
  ANA,
  ARCHIVED,
  BEN,
  importsAgain,
} from "../issue-2598/importing-again";
import { household, setKind } from "../issue-570/harness";
import {
  addPerson,
  countOf,
  liveWorld,
  mergeInto,
  ownerWithin,
  row,
} from "./live-people";
import type { LiveWorld, NewPerson } from "./live-people";
import {
  asItIsNow,
  describeMatchOwnerContract,
  idsIn,
} from "./match-owner-contract";
import { boundSources } from "./people";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const CANDIDATES = "public.donor_merge_candidates";
const FILINGS = "private.crm_duplicate_filings";

const DECOMPOSED = "Jose\u0301";

const HIDDEN_SIGNS = [
  ["a zero-width space", "a\u200B@example.org"],
  ["a soft hyphen", "a\u00AD@example.org"],
] as const;

type Values = Readonly<Record<string, string | undefined>>;

const verdict = (found: PersonFound | undefined) => {
  if (found?.found !== "one_person") {
    return found?.found;
  }

  return found.record.firstName;
};

const revisionIn = (found: PersonFound | undefined) =>
  found?.found === "one_person" ? found.record.revision : undefined;

const many = <Made>(count: number, make: (index: number) => Made) =>
  Array.from({ length: count }, (_, index) => make(index));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2569 live: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2569 live matching on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  const donorOf = async (person: string) => {
    const { rows } = await db.query(
      "select id from public.donors where party_id = $1",
      [person],
    );

    return z.object({ id: z.guid() }).parse(rows[0]).id;
  };

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  it("changes the policy revision when a live matching rule changes, including in-place replacements", async () => {
    const rules = [
      "public.normalize_email",
      "private.normalize_safety_text",
      "private.crm_folded_text",
      "private.crm_present_name",
      "private.crm_first_name_agrees",
      "private.crm_match_kind",
      "private.donor_organization_evidence",
      "private.import_donor_type",
      "private.crm_person_revision",
      "private.crm_surviving_donor",
      "private.crm_people_by_email",
      "private.crm_people_at_email",
      "private.crm_surviving_people",
      "private.crm_name_text",
      "private.crm_phone_text",
      "private.crm_email_key",
      "private.crm_person_values",
      "private.crm_typed_email",
      "private.find_crm_people",
      "private.check_crm_people",
    ];

    const { rows } = await db.query<{ name: string; body: string }>(
      `select r.name, coalesce(pg_get_function_sqlbody(p.oid), p.prosrc) as body
         from unnest($1::text[]) with ordinality as r(name, i)
         join pg_namespace n on n.nspname = split_part(r.name, '.', 1)
         join pg_proc p on p.pronamespace = n.oid and p.proname = split_part(r.name, '.', 2)
        order by r.i`,
      [rules],
    );

    expect(rows.map((rule) => rule.name)).toEqual(rules);

    const digest = createHash("sha256")
      .update(JSON.stringify(rows))
      .digest("hex")
      .slice(0, 16);

    expect({ [CRM_PEOPLE_RULES]: digest }).toEqual({
      "crm-people-rules-7": "e6ceea8963c64f50",
    });
  });

  describeMatchOwnerContract(
    "the shared contract of the matching owner",
    async () => await liveWorld(db),
  );

  describe("the rules of the CRM", () => {
    let live: LiveWorld;

    beforeEach(async () => {
      live = await liveWorld(db);
    });

    afterEach(async () => {
      await live.end();
    });

    const add = async (person: NewPerson, tenant = live.tenant) =>
      await addPerson(db, tenant, person);

    const find = async (rows: readonly Values[]) =>
      await live.owner.findPeople({
        actingPerson: live.acting,
        importId: live.importId,
        people: rows.map((values, index) => ({
          row: index + 2,
          values: row(values),
        })),
      });

    const check = async (
      values: Values,
      recordId?: string,
      separateFrom?: readonly string[],
      restores?: true,
    ) => {
      const [answer] = await live.owner.validate({
        actingPerson: live.acting,
        importId: live.importId,
        people: [
          {
            row: 2,
            values: row(values),
            record:
              recordId === undefined
                ? undefined
                : await asItIsNow(live.owner, live.tenant, recordId),
            restores,
            separateFrom,
          },
        ],
      });

      return answer;
    };

    const share = async (person: string, email: string) => {
      await db.query(
        `insert into public.crm_shared_mailboxes (tenant_id, party_id, email_normalized, identity)
         values ($1, $2, $3, 'test')`,
        [live.tenant, person, email],
      );
    };

    const revision = async (id: string) => {
      const [answer] = await live.owner.revisionsOf({
        tenantId: live.tenant,
        recordIds: [id],
      });

      return answer;
    };

    const fileOne = async (
      personId: string,
      matchedId: string | undefined,
      identity = `import/${live.importId}/row/2/duplicate`,
    ) => {
      const [answer] = await live.owner.fileDuplicates({
        actingPerson: live.acting,
        importId: live.importId,
        people: [
          {
            identity,
            row: 2,
            personId,
            matchedId,
            reason: "first_name_differs",
          },
        ],
      });

      return answer;
    };

    const refusal = async <Done>(act: () => Promise<Done>) => {
      await db.query("savepoint refused");

      try {
        await act();

        return "accepted";
      } catch (error) {
        return codeOf(error);
      } finally {
        await db.query("rollback to savepoint refused");
      }
    };

    it("answers a file of 1,000 rows as the figures on paper say, twice the same", async () => {
      const { tenant, other } = live;

      const mail = (group: string, index: number, domain = "example.org") =>
        `${group}.${index}@${domain}`;

      const people = async (
        group: string,
        count: number,
        make: (index: number) => NewPerson,
        where = tenant,
      ) => {
        const ids: string[] = [];

        for (let index = 0; index < count; index += 1) {
          ids.push(
            await add({ email: mail(group, index), ...make(index) }, where),
          );
        }

        return ids;
      };

      const same = await people("same", 200, () => ({ name: "Mary Smith" }));
      const typed = await people("typed", 50, () => ({ name: "Mary Smith" }));
      const accents = await people("accent", 20, () => ({ name: "José Diaz" }));
      await people("other-accent", 20, () => ({ name: "José Diaz" }));
      await people("spouse", 100, () => ({ name: "John Smith" }));
      await people("named", 40, () => ({ name: "Mary Smith" }));
      await people("no-first", 30, () => ({ name: "Mary Smith" }));
      await people("nameless", 20, () => ({ name: null }));
      await people("church", 20, () => ({
        name: "Mary Smith",
        type: "organization",
      }));
      const twice = await people("twice", 20, () => ({ name: "Mary Smith" }));
      await people("elsewhere", 30, () => ({ name: "Mary Smith" }), other);
      const merged = await people("merged", 20, () => ({ name: "M. Smith" }));

      const survivors = await people("survivor", 20, () => ({
        name: "Mary Smith",
      }));

      const hidden = await people("hidden", 10, () => ({ name: "Mary Smith" }));

      for (const [index, id] of merged.entries()) {
        await mergeInto(db, tenant, id, survivors[index] ?? "");
      }

      for (const id of hidden) {
        await live.protect(id);
      }

      const mary = (email?: string) =>
        ({ first_name: "Mary", last_name: "Smith", email }) satisfies Values;

      const groups: readonly (readonly [readonly Values[], string])[] = [
        [many(400, (index) => mary(mail("new", index))), "nobody"],
        [many(200, (index) => mary(mail("same", index))), "agrees"],
        [
          many(50, (index) => ({
            first_name: "  mARY ",
            last_name: "SMITH\u00A0",
            email: ` ${mail("Typed", index, "EXAMPLE.org")} `,
          })),
          "agrees",
        ],
        [
          many(20, (index) => ({
            first_name: DECOMPOSED,
            last_name: "Diaz",
            email: mail("accent", index),
          })),
          "agrees",
        ],
        [
          many(20, (index) => ({
            first_name: "Jose",
            last_name: "Diaz",
            email: mail("other-accent", index),
          })),
          "differs",
        ],
        [many(100, (index) => mary(mail("spouse", index))), "differs"],
        [many(40, () => mary()), "nobody"],
        [
          many(30, (index) => ({
            last_name: "Smith",
            email: mail("no-first", index),
          })),
          "differs",
        ],
        [many(20, (index) => mary(mail("nameless", index))), "differs"],
        [many(20, (index) => mary(mail("church", index))), "differs"],
        [many(40, (index) => mary(mail("twice", index % 20))), "agrees"],
        [many(30, (index) => mary(mail("elsewhere", index))), "nobody"],
        [many(20, (index) => mary(mail("merged", index))), "agrees"],
        [many(10, (index) => mary(mail("hidden", index))), "agrees"],
      ];

      const rows = groups.flatMap(([values]) => values);
      const found = await find(rows);

      expect(rows).toHaveLength(1000);
      expect(found.map(verdict)).toEqual(
        groups.flatMap(([values, answer]) => values.map(() => answer)),
      );

      const tally = (answer: string) =>
        found.filter((each) => verdict(each) === answer).length;

      expect(["nobody", "agrees", "differs"].map(tally)).toEqual([
        470, 340, 190,
      ]);

      const agreeing = found
        .filter((each) => verdict(each) === "agrees")
        .flatMap(idsIn);

      expect(agreeing).toEqual([
        ...same,
        ...typed,
        ...accents,
        ...twice,
        ...twice,
        ...survivors,
        ...hidden,
      ]);
      expect(new Set(agreeing).size).toBe(320);
      await expect(find(rows)).resolves.toEqual(found);
    });

    it.each([
      ["Mary Smith", "Mary", "Smith", "agrees"],
      ["mary  SMITH", "Mary", "Smith", "agrees"],
      ["Mary Jones", "Mary", "Smith", "agrees"],
      ["Mary van der Berg", "Mary", "van der Berg", "agrees"],
      ["Mary Ann Smith", "Mary Ann", "Smith", "agrees"],
      ["Mary Smith", "Ｍary", "Smith", "agrees"],
      ["علی\u200Cرضا رضایی", "علیرضا", "رضایی", "agrees"],
      ["علیرضا رضایی", "علی\u200Cرضا", "رضایی", "agrees"],
      ["ශ්\u200Dරීමා Silva", "ශ්රීමා", "Silva", "agrees"],
      ["Mary Smith", "Mary", undefined, "agrees"],
      ["Mary", "Mary", undefined, "agrees"],
      ["Mary", "Mary", "Smith", "differs"],
      ["Mary A. Smith", "Mary", "Smith", "differs"],
      ["Mary and John Smith", "Mary", "Smith", "differs"],
      ["Smith, Mary", "Mary", "Smith", "differs"],
      ["Maryanne Smith", "Mary", "Smith", "differs"],
      ["Molly Smith", "Mary", "Smith", "differs"],
      ["Mary Smith", "M", "Smith", "differs"],
      ["Mary Smith", " \u200B ", "Smith", "differs"],
      ["", "Mary", "Smith", "differs"],
    ])(
      "compares the CRM's %j with %j and %j: %s",
      async (name, first, last, expected) => {
        await add({ name, email: "a@example.org" });

        const [found] = await find([
          { first_name: first, last_name: last, email: "a@example.org" },
        ]);

        expect(verdict(found)).toBe(expected);
      },
    );

    it("compares a person without a type like an individual", async () => {
      await add({ name: "Mary Smith", email: "a@example.org", type: null });

      const [found] = await find([
        { first_name: "Mary", last_name: "Smith", email: "a@example.org" },
      ]);

      expect(verdict(found)).toBe("agrees");
    });

    it.each([null, "", " \u200B "])(
      "takes the organization's name for a record whose name is %j",
      async (name) => {
        const id = await add({
          name,
          email: "a@example.org",
          organization: "Mary Smith",
        });

        const mary = { first_name: "Mary", last_name: "Smith" };
        const [found] = await find([{ ...mary, email: "a@example.org" }]);

        expect(verdict(found)).toBe("agrees");
        await expect(check(mary, id)).resolves.toEqual({
          outcome: "accepted",
          changes: [],
        });
        await expect(
          check({ first_name: "Ann", last_name: "Jones" }, id),
        ).resolves.toEqual({
          outcome: "accepted",
          changes: [
            { field: "first_name", kept: true },
            { field: "last_name", kept: true },
          ],
        });
        await db.query(
          "update public.donors set organization = 'Grace Church' where party_id = $1",
          [id],
        );
        await expect(revision(id)).resolves.not.toBe(revisionIn(found));
      },
    );

    it.each(HIDDEN_SIGNS)(
      "finds a person whose stored email has %s, and adds nobody twice",
      async (_, email) => {
        const id = await add({ name: "Mary Smith", email });
        const mary = { first_name: "Mary", last_name: "Smith", email };
        const [found] = await find([mary]);

        expect(verdict(found)).toBe("agrees");
        await expect(agreesNow(mary)).resolves.toBe(true);
        await expect(check(mary, id)).resolves.toEqual({
          outcome: "accepted",
          changes: [],
        });
        await expect(check({ ...mary, first_name: "John" })).resolves.toEqual({
          outcome: "refused",
          fields: ["email"],
        });
      },
    );

    it.each(HIDDEN_SIGNS)(
      "asks a person when an email with %s and the clean one are two people",
      async (_, email) => {
        const ids = [
          await add({ name: "Mary Smith", email }),
          await add({ name: "John Smith", email: "a@example.org" }),
        ];

        const mary = { first_name: "Mary", last_name: "Smith", email };
        const [found] = await find([mary]);

        expect(found?.found).toBe("several_people");
        expect((found === undefined ? [] : idsIn(found)).toSorted()).toEqual(
          ids.toSorted(),
        );

        await expect(check(mary, undefined, [])).rejects.toThrow(
          "crm_people_moved",
        );

        for (const chosen of [undefined, ids.slice(0, 1)]) {
          await expect(check(mary, undefined, chosen)).resolves.toEqual({
            outcome: "refused",
            fields: ["email"],
          });
        }

        await expect(check(mary, undefined, ids)).resolves.toEqual({
          outcome: "accepted",
          changes: [],
          leftOut: ["email"],
        });

        await mergeInto(db, live.tenant, ids[1] ?? "", ids[0] ?? "");

        const [one] = await find([mary]);

        expect(one).toMatchObject({
          found: "one_person",
          record: { id: ids[0], firstName: "agrees" },
        });
      },
    );

    it("finds an archived person, whom the CRM still shows", async () => {
      const id = await add({
        name: "Mary Smith",
        email: "a@example.org",
        status: "archived",
      });

      await db.query(
        "update public.parties set import_archived_at = now() where id = $1",
        [id],
      );

      const [found] = await find([
        { first_name: "Mary", last_name: "Smith", email: "a@example.org" },
      ]);

      expect(verdict(found)).toBe("agrees");
      expect(revisionIn(found)).toBe(await revision(id));
    });

    it("refuses a new circle and stops instead of guessing on a pre-existing circle", async () => {
      const [first, second] = [
        await add({ name: "Mary Smith", email: "a@example.org" }),
        await add({ name: "Mary Smith", email: "b@example.org" }),
      ];

      await mergeInto(db, live.tenant, first, second);
      await expect(
        refusal(() => mergeInto(db, live.tenant, second, first)),
      ).resolves.toBe("23514");

      await db.query(
        "alter table public.donor_merge_redirects disable trigger donor_merge_redirects_guard_kind",
      );
      await mergeInto(db, live.tenant, second, first);
      await db.query(
        "alter table public.donor_merge_redirects enable trigger donor_merge_redirects_guard_kind",
      );

      await expect(
        find([{ first_name: "Mary", email: "a@example.org" }]),
      ).rejects.toThrow("crm_people_failed");
    });

    it("lets no second person have an email, so several people can't be found", async () => {
      await add({ name: "Mary Smith", email: "a@example.org" });

      await expect(
        refusal(
          async () =>
            await add({ name: "John Smith", email: "A@Example.org " }),
        ),
      ).resolves.toBe("23505");
    });

    it("changes a revision with each field of the catalog and with nothing else", async () => {
      const id = await add({
        name: "Mary Smith",
        email: "a@example.org",
        phone: "1",
        address: { street: "Main 1" },
      });

      const seen = [await revision(id)];

      const change = async (set: string) => {
        await db.query(
          `update public.donors set ${set} where tenant_id = $1 and party_id = $2`,
          [live.tenant, id],
        );

        return await revision(id);
      };

      for (const other of [
        "updated_at = now() + interval '1 day'",
        "gift_count = 5, total_given = 900, last_gift_amount = 900, last_gift_date = now()",
        "notes = 'n', tags = '{a}', score = 9, status = 'lapsed', do_not_email = true",
        `address = '{"street":"Main 1","seen":"yes"}'`,
      ]) {
        await expect(change(other), other).resolves.toBe(seen[0]);
      }

      for (const own of [
        "phone = '2'",
        "email = 'b@example.org'",
        "name = 'Mary Jones'",
        ...["street", "street2", "city", "state", "zip", "country"].map(
          (part) => `address = jsonb_set(address, '{${part}}', '"changed"')`,
        ),
      ]) {
        seen.push(await change(own));
      }

      expect(new Set(seen).size).toBe(10);
    });

    it("gives two people with the same fields two revisions", async () => {
      const mary = { name: "Mary Smith", phone: "1" };
      const ids = [await add(mary), await add(mary)];

      await expect(revision(ids[0] ?? "")).resolves.not.toBe(
        await revision(ids[1] ?? ""),
      );
    });

    it("keeps every revision when a gift comes in between, and changes one with a phone", async () => {
      const ids = [
        await add({ name: "Mary Smith", email: "a@example.org" }),
        await add({ name: "John Smith", email: "b@example.org" }),
      ];

      const read = async () =>
        await live.owner.revisionsOf({
          tenantId: live.tenant,
          recordIds: ids,
        });

      const before = await read();

      await db.query(
        `insert into public.donor_activities (tenant_id, donor_id, type, title, date)
         select tenant_id, id, 'gift', 'Gift', now() from public.donors where party_id = $1`,
        [ids[0]],
      );
      await db.query(
        `update public.donors set gift_count = gift_count + 1, total_given = 5000, last_gift_date = now(), updated_at = now()
          where party_id = $1`,
        [ids[0]],
      );

      await expect(read()).resolves.toEqual(before);

      await db.query(
        "update public.donors set phone = '555' where party_id = $1",
        [ids[0]],
      );

      const after = await read();

      expect(after[0]).not.toBe(before[0]);
      expect(after[1]).toBe(before[1]);
    });

    it("answers for the records that are there when the first ones are gone or foreign", async () => {
      const foreign = await add({ name: "Mary Smith" }, live.other);
      const own = await add({ name: "Mary Smith" });

      await expect(
        live.owner.revisionsOf({
          tenantId: live.tenant,
          recordIds: [randomUUID(), foreign, own, foreign],
        }),
      ).resolves.toEqual([null, null, expect.any(String), null]);
    });

    it("knows no import of another organization", async () => {
      await expect(
        live.owner.findPeople({
          actingPerson: live.acting,
          importId: live.otherImportId,
          people: [{ row: 2, values: row({ email: "a@example.org" }) }],
        }),
      ).rejects.toThrow("crm_import_not_known");
      await expect(
        live.owner.validate({
          actingPerson: live.otherActing,
          importId: live.importId,
          people: [{ row: 2, values: row({ email: "a@example.org" }) }],
        }),
      ).rejects.toThrow("crm_import_not_known");
      await expect(
        live.owner.fileDuplicates({
          actingPerson: live.stranger,
          importId: live.importId,
          people: [
            {
              identity: `import/${live.importId}/row/2/duplicate`,
              row: 2,
              personId: randomUUID(),
              matchedId: randomUUID(),
              reason: "uncertain_match",
            },
          ],
        }),
      ).rejects.toThrow("crm_people_refused");
    });

    it.each([
      ["a plain person", { first_name: "Mary", last_name: "Smith" }, []],
      [
        "an email without a domain",
        { first_name: "Mary", email: "mary@home" },
        ["email"],
      ],
      [
        "two emails",
        { first_name: "Mary", email: "a@b.org, c@d.org" },
        ["email"],
      ],
      [
        "a name that is too long",
        { first_name: "M".repeat(101) },
        ["first_name"],
      ],
      [
        "a last name that is too long",
        { last_name: "S".repeat(101), phone: "1" },
        ["last_name"],
      ],
      [
        "a phone that is too long",
        { last_name: "S", phone: "1".repeat(51) },
        ["phone"],
      ],
      [
        "an address part that is too long",
        { last_name: "S", address_city: "c".repeat(201) },
        ["address_city"],
      ],
      [
        "a field the CRM has no place for",
        { last_name: "S", pet: "Rex" },
        ["pet"],
      ],
      [
        "nobody's name",
        { email: "a@example.org" },
        ["first_name", "last_name"],
      ],
      [
        "only invisible signs as a name",
        { first_name: "\u200B " },
        ["first_name", "last_name"],
      ],
    ] as const)("checks a new person with %s", async (_, values, refused) => {
      const theFields: unknown = expect.arrayContaining([...refused]);

      await expect(check(values)).resolves.toEqual(
        refused.length === 0
          ? { outcome: "accepted", changes: [] }
          : { outcome: "refused", fields: theFields },
      );
    });

    it("refuses at the check the email that the import could not give to a second person", async () => {
      await add({ name: "John Smith", email: "a@example.org" });

      await expect(
        check({
          first_name: "Mary",
          last_name: "Smith",
          email: "A@example.org",
        }),
      ).resolves.toEqual({ outcome: "refused", fields: ["email"] });
    });

    describe("an email that several people use", () => {
      const email = "home@example.org";
      const mary = { first_name: "Mary", last_name: "Smith", email };
      const john = { ...mary, first_name: "John" };
      let holder: string;
      let sharer: string;

      beforeEach(async () => {
        holder = await add({ name: "Mary Smith", email });
        sharer = await add({ name: "John Smith" });
        await share(sharer, email);
      });

      it("leads to its holder and to whoever shares it, and says who shares it", async () => {
        const [found, holders, nobody] = await find([
          john,
          mary,
          { ...john, first_name: "Luis" },
        ]);

        expect(found).toMatchObject({
          found: "shared_mailbox",
          records: [
            { id: holder, firstName: "differs" },
            { id: sharer, firstName: "agrees" },
          ],
        });
        expect(holders).toMatchObject({
          found: "shared_mailbox",
          records: [{ id: holder }, { id: sharer }],
        });
        expect(nobody).toMatchObject({
          found: "shared_mailbox",
          records: [{ firstName: "differs" }, { firstName: "differs" }],
        });
      });

      it("keeps a marker without a donor in review", async () => {
        await db.query("delete from public.donors where party_id = $1", [
          sharer,
        ]);
        await db.query(
          "update public.donors set email = null where party_id = $1",
          [holder],
        );
        await expect(find([john])).resolves.toEqual([
          { found: "shared_mailbox", records: [] },
        ]);
      });

      it("is found by whoever shares it when nobody holds it any more", async () => {
        await db.query(
          "update public.donors set email = null where party_id = $1",
          [holder],
        );

        const [found] = await find([john]);

        expect(found).toMatchObject({
          found: "shared_mailbox",
          records: [{ id: sharer, firstName: "agrees" }],
        });
      });

      it("leads to the person who took over the record of a sharer, and once only", async () => {
        const last = await add({ name: "John Smith" });
        await share(last, email);
        await mergeInto(db, live.tenant, sharer, last);

        const [found] = await find([john]);

        expect(found === undefined ? [] : idsIn(found)).toEqual([holder, last]);

        await mergeInto(db, live.tenant, last, holder);

        await expect(find([mary])).resolves.toMatchObject([
          { found: "shared_mailbox", records: [{ id: holder }] },
        ]);
      });

      it("still requires review when the sole sharer takes over the address", async () => {
        await db.query(
          "update public.donors set email = null where party_id = $1",
          [holder],
        );
        await db.query(
          "update public.donors set email = $2 where party_id = $1",
          [sharer, email],
        );
        await expect(find([john])).resolves.toMatchObject([
          { found: "shared_mailbox", records: [{ id: sharer }] },
        ]);
      });

      it("never fills the holder from a different Mary on a marked mailbox", async () => {
        const s = await ready();
        const id = await begin(s, [`Mary,Jones,${email},555 0100`]);
        await run(s);
        await expect(planned(id)).resolves.toMatchObject([
          {
            planned: "needs_decision",
            record_id: holder,
            reason_code: "shared_mailbox",
          },
        ]);
        expect(
          (
            await db.query(
              "select phone from public.donors where party_id = $1",
              [holder],
            )
          ).rows,
        ).toEqual([{ phone: null }]);
      });

      it("holds the agreeing holder and audits a hidden sharer once", async () => {
        const s = await ready();
        s.answers.sight = (id) =>
          id === sharer
            ? { sight: "hidden" }
            : { sight: "seen", label: "Mary", now: [] };
        const audited: string[] = [];
        s.answers.audit = (matches) => {
          audited.push(...matches.map(({ recordId }) => recordId));
        };

        const id = await begin(s, [`Mary,Jones,${email},555 0100`]);
        await run(s);
        await expect(planned(id)).resolves.toMatchObject([
          { planned: "held", record_id: null },
        ]);
        expect(audited).toEqual([sharer]);
      });

      it.each(["holder", "sharer", "released", "legacy spelling"] as const)(
        "files the label proved by the pair at first filing with a %s",
        async (kind) => {
          const other =
            kind === "sharer" ? await add({ name: "Jane" }) : holder;

          if (kind === "sharer") {
            await share(other, email);
          }

          const release = async () =>
            await db.query(
              "update public.donors set email = null where party_id = $1",
              [holder],
            );

          if (kind === "released") {
            await release();
          }

          if (kind === "legacy spelling") {
            await db.query(
              "update public.donors set email = $2 where party_id = $1",
              [holder, "home\u200B@example.org"],
            );
          }

          const first = await fileOne(sharer, other);
          expect(first).toMatchObject({
            outcome: "filed",
            kind: kind === "released" ? "possible_duplicate" : "likely_spouses",
            otherId: other,
          });
          await release();
          await expect(fileOne(sharer, other)).resolves.toEqual(first);
        },
      );

      it("is offered to a person who shares it only while nobody holds it", async () => {
        await expect(check(john, sharer)).resolves.toEqual({
          outcome: "accepted",
          changes: [],
        });

        await db.query(
          "update public.donors set email = 'own@example.org' where party_id = $1",
          [sharer],
        );
        await expect(check(john, sharer)).resolves.toEqual({
          outcome: "accepted",
          changes: [],
        });

        await db.query(
          "update public.donors set email = null where party_id = any($1::uuid[])",
          [[holder, sharer]],
        );
        await expect(check(john, sharer)).resolves.toMatchObject({
          outcome: "accepted",
          changes: [{ field: "email", kept: false, result: email }],
        });
      });

      it("sends the job back only for somebody who agrees and whom the search did not name", async () => {
        await expect(check(john, undefined, [holder])).rejects.toThrow(
          "crm_people_moved",
        );
        await expect(check(john, undefined, [holder, sharer])).resolves.toEqual(
          { outcome: "accepted", changes: [], leftOut: ["email"] },
        );
        await expect(
          check({ ...john, first_name: "Luis" }, undefined, [sharer]),
        ).resolves.toEqual({ outcome: "refused", fields: ["email"] });
      });

      it("is not told to another organization", async () => {
        const foreign = await live.owner.findPeople({
          actingPerson: live.otherActing,
          importId: live.otherImportId,
          people: [{ row: 2, values: row(john) }],
        });

        expect(foreign).toEqual([{ found: "nobody" }]);
      });

      it("ends in a decision on the first run of the check, also when its holder agrees by name with a second one", async () => {
        const second = await add({ name: "Mary Smith" });
        await share(second, email);
        const s = await ready();

        const id = await begin(s, [
          `Mary,Smith,${email},`,
          `John,Smith,${email},`,
        ]);

        await run(s);

        await expect(planned(id)).resolves.toMatchObject([
          { planned: "needs_decision", left_out_fields: ["email"] },
          {
            planned: "needs_decision",
            record_id: sharer,
            left_out_fields: ["email"],
          },
        ]);
      });
    });

    it("refuses to fill in the email of somebody else", async () => {
      const id = await add({ name: "Mary Smith" });
      await add({ name: "John Smith", email: "a@example.org" });

      await expect(
        check({ first_name: "Mary", email: "A@example.org" }, id),
      ).resolves.toMatchObject({ outcome: "refused", fields: ["email"] });
    });

    it.each([
      [{ field: "phone", value: "(555) 123-4567", country: "US" }, []],
      [{ field: "phone", value: "(555) 123-4567", country: "us" }, ["phone"]],
      [{ field: "phone", value: "(555) 123-4567", country: "" }, ["phone"]],
      [{ field: "phone", value: "1", date: "2026-12-26" }, ["phone"]],
      [{ field: "address_zip", value: "1", country: "US" }, ["address_zip"]],
    ])("takes a country with a phone only: %j", async (value, fields) => {
      const [answer] = await live.owner.validate({
        actingPerson: live.acting,
        importId: live.importId,
        people: [{ row: 2, values: [...row({ last_name: "S" }), value] }],
      });

      expect(answer).toEqual(
        fields.length === 0
          ? { outcome: "accepted", changes: [] }
          : { outcome: "refused", fields },
      );
    });

    it.each([
      ["mary@exämple.org", "accepted"],
      ["mary@mail.example.org", "accepted"],
      ["mary＠example.org", "accepted"],
      ["mary@mail..example.org", "refused"],
      ["mary@.example.org", "refused"],
      ["mary@example.org.", "refused"],
      ["mary@example/x.org", "refused"],
      ["mary@example.org/x", "refused"],
    ])("checks the domain of %s: %s", async (email, outcome) => {
      await expect(check({ last_name: "S", email })).resolves.toMatchObject({
        outcome,
      });
    });

    it("fills in an email in the form in which mail can reach it", async () => {
      const id = await add({ name: "Mary Smith" });

      await expect(check({ email: "Mary＠Example.org" }, id)).resolves.toEqual({
        outcome: "accepted",
        changes: [{ field: "email", kept: false, result: "Mary@Example.org" }],
      });
    });

    it("refuses a value that is no text", async () => {
      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        live.tenant,
      ]);

      for (const given of [
        { field: "phone", value: 5 },
        { field: "phone", value: null },
        { field: "phone", value: ["1"] },
        { field: "phone" },
      ]) {
        const { rows } = await db.query(
          "select private.check_crm_people($1, $2) as answer",
          [
            live.tenant,
            JSON.stringify([
              {
                row_number: 0,
                given: [{ field: "last_name", value: "Smith" }, given],
              },
            ]),
          ],
        );

        expect(readColumn(rows[0], "answer"), JSON.stringify(given)).toEqual([
          { row_number: 0, refused: ["phone"], changes: [] },
        ]);
      }
    });

    it("refuses a field that a row names twice", async () => {
      const [answer] = await live.owner.validate({
        actingPerson: live.acting,
        importId: live.importId,
        people: [
          {
            row: 2,
            values: [
              ...row({ last_name: "Smith", phone: "1" }),
              ...row({ phone: "2" }),
            ],
          },
        ],
      });

      expect(answer).toEqual({ outcome: "refused", fields: ["phone"] });
    });

    it("keeps the name when another first name was matched by a person", async () => {
      const id = await add({ name: "John Smith", email: "a@example.org" });

      await expect(
        check({ first_name: "Mary", last_name: "Smith" }, id),
      ).resolves.toEqual({
        outcome: "accepted",
        changes: [{ field: "first_name", kept: true }],
      });
    });

    it.each([
      ["Mary", "individual", ["last_name"]],
      ["Mary Smith", "organization", []],
      ["Mary A. Smith", "individual", []],
      ["Maryanne Smith", "individual", ["first_name"]],
      ["Smith, Mary", "individual", ["first_name", "last_name"]],
    ])(
      "names of %j (%s) as kept only what differs from Mary Smith",
      async (name, type, kept) => {
        const id = await add({ name, type });

        await expect(
          check({ first_name: "Mary", last_name: "Smith" }, id),
        ).resolves.toEqual({
          outcome: "accepted",
          changes: kept.map((field) => ({ field, kept: true })),
        });
      },
    );

    it.each([
      ["in the CRM", "archived", false],
      ["by an import", "active", true],
    ])(
      "fills in nothing for a person who was archived %s, unless the row restores them",
      async (_, status, byImport) => {
        const id = await add({ name: "Mary Smith", status });
        await add({ name: "John Smith", email: "b@example.org" });

        if (byImport) {
          await live.archive(id);
        }

        const given = (email: string) => ({
          first_name: "Mary",
          last_name: "Jones",
          email,
          phone: "1",
          address_street: "Main 1",
        });

        for (const email of ["a@example.org", "b@example.org"]) {
          await expect(check(given(email), id)).resolves.toEqual({
            outcome: "accepted",
            changes: [{ field: "last_name", kept: true }],
          });
        }

        await expect(
          check(given("a@example.org"), id, undefined, true),
        ).resolves.toEqual({
          outcome: "accepted",
          changes: [
            { field: "last_name", kept: true },
            { field: "email", kept: false, result: "a@example.org" },
            { field: "phone", kept: false, result: "1" },
            { field: "address_street", kept: false, result: "Main 1" },
          ],
        });
        await expect(
          check(given("b@example.org"), id, undefined, true),
        ).resolves.toEqual({ outcome: "refused", fields: ["email"] });
      },
    );

    it.each([undefined, "b@example.org"])(
      "says nothing of an email that the person's own merged record holds, beside %j",
      async (email) => {
        const id = await add({ name: "Mary Smith", email });

        await mergeInto(
          db,
          live.tenant,
          await add({ name: "M. Smith", email: "a@example.org" }),
          id,
        );

        await expect(
          check({ first_name: "Mary", email: "a@example.org" }, id),
        ).resolves.toEqual({ outcome: "accepted", changes: [] });
      },
    );

    it("fills what is empty, in the form in which it is stored", async () => {
      const id = await add({ name: "Mary Smith", email: "a@example.org" });

      await expect(
        check(
          {
            first_name: "Mary",
            last_name: "Smith",
            email: "A@example.org",
            phone: " 555  1234 ",
            address_street: "Main  1",
            address_zip: "00-950",
          },
          id,
        ),
      ).resolves.toEqual({
        outcome: "accepted",
        changes: [
          { field: "phone", kept: false, result: "555 1234" },
          { field: "address_street", kept: false, result: "Main 1" },
          { field: "address_zip", kept: false, result: "00-950" },
        ],
      });
    });

    it("keeps what is there, and names no field that is the same", async () => {
      const id = await add({
        name: "Mary Smith",
        email: "a@example.org",
        phone: "555 1234",
        address: { street: "Main 1", city: "Warsaw" },
      });

      await expect(
        check(
          {
            first_name: "Mary",
            last_name: "Jones",
            email: "b@example.org",
            phone: "555 9999",
            address_street: "Main 1",
            address_city: "Cracow",
          },
          id,
        ),
      ).resolves.toEqual({
        outcome: "accepted",
        changes: [
          "last_name",
          "email",
          "phone",
          "address_street",
          "address_city",
        ].map((field) => ({ field, kept: true })),
      });
      await expect(
        check(
          {
            first_name: "MARY",
            last_name: "smith",
            email: "A@example.org",
            phone: "555  1234",
            address_street: "main 1",
            address_city: "Warsaw",
          },
          id,
        ),
      ).resolves.toEqual({ outcome: "accepted", changes: [] });
    });

    it("counts an address as the same only when all its parts agree", async () => {
      const id = await add({
        name: "Mary Smith",
        address: { street: "Main 1", city: "Warsaw" },
      });

      await expect(check({ address_street: "Main 1" }, id)).resolves.toEqual({
        outcome: "accepted",
        changes: [{ field: "address_street", kept: true }],
      });
    });

    it("stops when a person moved after the search, instead of blaming the row", async () => {
      const merged = await add({ name: "Mary Smith" });
      await mergeInto(
        db,
        live.tenant,
        merged,
        await add({ name: "Mary Smith" }),
      );

      for (const id of [merged, randomUUID()]) {
        await expect(check({ phone: "1" }, id)).rejects.toThrow(
          "crm_people_moved",
        );
      }

      await add({ name: "Mary Smith", email: "a@example.org" });

      const mary = { first_name: "Mary", email: "a@example.org" };

      await expect(check(mary)).rejects.toThrow("crm_people_moved");
      await expect(
        check({ ...mary, last_name: "S".repeat(101) }),
      ).resolves.toMatchObject({ outcome: "refused" });
    });

    const agreesNow = async (
      values: Values,
      leftOut: readonly string[] = [],
    ) => {
      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        live.tenant,
      ]);

      const { rows } = await db.query(
        "select private.crm_somebody_agrees_now($1, $2, $3, $4, $5) as answer",
        [
          live.tenant,
          values.email,
          values.first_name,
          values.last_name,
          leftOut,
        ],
      );

      await db.query("select set_config('app.current_tenant_id', '', true)");

      return readColumn(rows[0], "answer");
    };

    it("says under the lock whether somebody agrees now, without the people left out", async () => {
      const id = await add({ name: "Mary Smith", email: "a@example.org" });

      const mary = {
        first_name: "MARY",
        last_name: "Smith",
        email: "A@example.org",
      };

      await expect(agreesNow(mary)).resolves.toBe(true);
      await expect(agreesNow(mary, [randomUUID()])).resolves.toBe(true);
      await expect(agreesNow(mary, [randomUUID(), id])).resolves.toBe(false);
      await expect(agreesNow({ ...mary, first_name: "Ann" })).resolves.toBe(
        false,
      );
      await expect(agreesNow({ ...mary, email: undefined })).resolves.toBe(
        false,
      );
      await expect(
        agreesNow({ ...mary, email: "b@example.org" }),
      ).resolves.toBe(false);
    });

    it("answers no question of the database for an organization that was not entered", async () => {
      const { tenant, other } = live;

      for (const call of [
        "private.find_crm_people($1, '[]')",
        "private.crm_person_revisions($1, '{}')",
        "private.crm_somebody_agrees_now($1, 'a@example.org', 'A', 'B', '{}')",
        "private.check_crm_people($1, '[]')",
        "private.crm_address_now($1, 'a@example.org', 'A', 'B', '{}')",
        "private.crm_address_now($1, 'a@example.org', 'A', 'B', null)",
        "private.file_crm_duplicate($1, $1, 'i', $1, $1, 'r')",
        "private.crm_duplicate_donors($1, $1, '{}')",
      ]) {
        for (const entered of [other, ""]) {
          await expect(
            refusal(async () => {
              await db.query(
                "select set_config('app.current_tenant_id', $1, true)",
                [entered],
              );
              await db.query(`select ${call}`, [tenant]);
            }),
            `${call} in ${entered}`,
          ).resolves.toBe("42501");
        }
      }
    });

    const questions = [
      ["find", async () => await find([{ email: "a@example.org" }])],
      ["check", async () => await check({ last_name: "Smith" })],
      ["file", async () => await fileOne(randomUUID(), randomUUID())],
    ] as const;

    it.each(questions)(
      "answers no %s for an import of another environment",
      async (_, question) => {
        await db.query(
          "alter table public.imports_migration_imports disable trigger user",
        );
        await db.query(
          "update public.imports_migration_imports set environment = 'production' where id = $1",
          [live.importId],
        );

        await expect(question()).rejects.toThrow("crm_people_refused");
      },
    );

    it.each(questions)(
      "answers no %s for a request that is neither a check nor an import",
      async (_, question) => {
        await db.query(
          "update public.workflow_dispatch_requests set subject_type = 'export' where subject_id = $1",
          [live.importId],
        );

        await expect(question()).rejects.toThrow("crm_import_not_known");
      },
    );

    const statusOf = async () => {
      const { rows } = await db.query<{ readonly status: string }>(
        `select status, existing_donor_id, incoming_donor_id, confidence, signals, resolved_at from ${CANDIDATES} where tenant_id = $1`,
        [live.tenant],
      );

      return rows;
    };

    it("files with the import's ID, keeps the first answer and leaves a decided pair alone", async () => {
      const mary = await add({ name: "Mary Smith", email: "a@example.org" });
      const john = await add({ name: "John Smith" });
      const first = await fileOne(john, mary);

      expect(first).toMatchObject({ outcome: "filed", otherId: mary });

      const { rows } = await db.query(
        `select import_id from ${FILINGS} where tenant_id = $1`,
        [live.tenant],
      );

      expect(rows).toEqual([{ import_id: live.importId }]);
      await expect(statusOf()).resolves.toEqual([
        {
          status: "open",
          existing_donor_id: await donorOf(mary),
          incoming_donor_id: await donorOf(john),
          confidence: "possible",
          signals: ["people_import", "first_name_differs"],
          resolved_at: null,
        },
      ]);
      await db.query(
        `update ${CANDIDATES} set status = 'resolved_rejected', resolved_at = now() where tenant_id = $1`,
        [live.tenant],
      );
      const decided = await statusOf();

      await expect(fileOne(john, mary)).resolves.toEqual(first);
      await expect(
        fileOne(mary, john, `import/${live.importId}/row/3/duplicate`),
      ).resolves.toEqual({ outcome: "nothing_to_file" });
      await expect(statusOf()).resolves.toEqual(decided);
      expect(decided).toHaveLength(1);
    });

    it("leaves a decided pair alone when an open one stands beside it", async () => {
      const mary = await add({ name: "Mary Smith" });
      const john = await add({ name: "John Smith" });
      const pair = [await donorOf(mary), await donorOf(john)];

      for (const [status, sides] of [
        ["resolved_rejected", pair],
        ["open", pair.toReversed()],
      ] as const) {
        await db.query(
          `insert into ${CANDIDATES} (tenant_id, existing_donor_id, incoming_donor_id, confidence, status)
           values ($1, $2, $3, 'possible', $4)`,
          [live.tenant, ...sides, status],
        );
      }

      await expect(fileOne(john, mary)).resolves.toEqual({
        outcome: "nothing_to_file",
      });
    });

    it("looks a pair up by an index of its own", async () => {
      const { rows } = await db.query(
        "select indexdef from pg_indexes where indexname = 'donor_merge_candidates_pair_idx'",
      );

      expect(rows).toHaveLength(1);
      expect(readColumn(rows[0], "indexdef")).toContain(
        "(tenant_id, existing_donor_id, incoming_donor_id)",
      );
    });

    it("joins a pair that is open already, whichever of the two came first", async () => {
      const mary = await add({ name: "Mary Smith" });
      const john = await add({ name: "John Smith" });
      const first = await fileOne(john, mary);

      const second = await fileOne(
        mary,
        john,
        `import/${live.importId}/row/3/duplicate`,
      );

      expect(second).toEqual({ ...first, otherId: john });
      await expect(countOf(db, CANDIDATES, [live.tenant])).resolves.toBe(1);
    });

    it("has nothing to file for the same person, a merged pair, an unknown or a foreign person", async () => {
      const mary = await add({ name: "Mary Smith" });
      const john = await add({ name: "John Smith" });
      const foreign = await add({ name: "Mary Smith" }, live.other);
      await mergeInto(db, live.tenant, john, mary);

      for (const [index, id] of [mary, john, foreign, randomUUID()].entries()) {
        await expect(
          fileOne(mary, id, `import/${live.importId}/row/${index}/duplicate`),
        ).resolves.toEqual({ outcome: "nothing_to_file" });
      }

      await expect(
        fileOne(john, mary, `import/${live.importId}/row/9/duplicate`),
      ).resolves.toEqual({ outcome: "nothing_to_file" });
      await expect(
        countOf(db, CANDIDATES, [live.tenant, live.other]),
      ).resolves.toBe(0);
    });

    it("takes only an identity of this import", async () => {
      const mary = await add({ name: "Mary Smith" });

      await expect(
        fileOne(mary, mary, `import/${randomUUID()}/row/2/duplicate`),
      ).rejects.toThrow("crm_people_refused");
    });

    it("files nothing for an import that nobody confirmed", async () => {
      const mary = await add({ name: "Mary Smith" });
      const john = await add({ name: "John Smith" });
      await db.query(
        "update public.workflow_dispatch_requests set subject_type = 'import_plan' where subject_id = $1",
        [live.importId],
      );

      await expect(find([{ email: "a@example.org" }])).resolves.toEqual([
        { found: "nobody" },
      ]);
      await expect(fileOne(john, mary)).rejects.toThrow("crm_import_not_known");
    });

    it("AL-570 adds households and members, but sharing a household never files a pair as likely spouses", async () => {
      const { rows } = await db.query(
        `select table_schema, table_name from information_schema.tables
          where table_schema in ('public', 'private') and table_name ~ 'household'
          order by table_name collate "C"`,
      );

      expect(rows).toEqual([
        { table_schema: "public", table_name: "household_members" },
        { table_schema: "public", table_name: "households" },
      ]);
      const mary = await add({ name: "Mary Smith" });
      const john = await add({ name: "John Smith" });
      const home = await household(db, live.tenant);
      await db.query(setKind, [mary, "person"]);
      await db.query(setKind, [john, "person"]);
      await db.query(
        `insert into public.household_members(tenant_id, household_id, member_party_id)
         values ($1, $2, $3), ($1, $2, $4)`,
        [live.tenant, home, mary, john],
      );
      await expect(fileOne(john, mary)).resolves.toMatchObject({
        outcome: "filed",
        kind: "possible_duplicate",
      });
      expect(
        (
          await db.query(
            `select duplicate_kind from ${FILINGS} where tenant_id = $1 and import_id = $2`,
            [live.tenant, live.importId],
          )
        ).rows,
      ).toEqual([{ duplicate_kind: "possible_duplicate" }]);
    });

    it("leads to the page of the one who came later, and hides a pair with a protected person", async () => {
      const mary = await add({ name: "Mary Smith" });
      const john = await add({ name: "John Smith" });
      const filed = await fileOne(john, mary);

      const donor = await donorOf(john);
      const id = filed?.outcome === "filed" ? filed.duplicateId : "";

      const links = async (viewer = live.acting) =>
        await live.owner.duplicateLinks(viewer, [randomUUID(), id]);

      await expect(links()).resolves.toEqual([
        { sight: "hidden" },
        { sight: "seen", path: `/crm?donor=${donor}` },
      ]);

      const hidden = [{ sight: "hidden" }, { sight: "hidden" }];

      await expect(links(live.otherActing)).resolves.toEqual(hidden);
      await expect(
        links({ ...live.otherActing, tenantId: live.acting.tenantId }),
      ).resolves.toEqual(hidden);

      for (const person of [mary, john]) {
        await db.query("savepoint protected");
        await live.protect(person);
        await expect(links()).resolves.toEqual(hidden);
        await db.query("rollback to savepoint protected");
      }

      const anna = await add({ name: "Anna Smith" });
      await db.query("savepoint same");
      await mergeInto(db, live.tenant, mary, john);
      await mergeInto(db, live.tenant, john, anna);
      await expect(links()).resolves.toEqual(hidden);
      await db.query("rollback to savepoint same");

      await mergeInto(db, live.tenant, john, anna);
      await expect(links()).resolves.toEqual([
        { sight: "hidden" },
        { sight: "seen", path: `/crm?donor=${await donorOf(anna)}` },
      ]);

      const open = await add({ name: "Open Person" });
      await db.query("savepoint merged");
      await mergeInto(db, live.tenant, mary, open);
      await expect(links()).resolves.toMatchObject([{}, { sight: "seen" }]);

      for (const person of [mary, john]) {
        await db.query("savepoint protected");
        await live.protect(person);
        await expect(links()).resolves.toEqual(hidden);
        await db.query("rollback to savepoint protected");
      }

      await db.query("rollback to savepoint merged");

      await db.query("savepoint same");
      await mergeInto(db, live.tenant, anna, mary);
      await expect(links()).resolves.toEqual(hidden);
      await db.query("rollback to savepoint same");

      for (const [person, set] of [
        [
          "a closed pair",
          `update ${CANDIDATES} set status = 'resolved_rejected', resolved_at = now()`,
        ],
        [
          "a suspended organization",
          "update public.tenants set status = 'suspended'",
        ],
      ] as const) {
        await db.query("savepoint changed");
        await db.query(
          `${set} where ${person === "a closed pair" ? "tenant_id" : "id"} = $1`,
          [live.tenant],
        );
        await expect(links(), person).resolves.toEqual(hidden);
        await db.query("rollback to savepoint changed");
      }

      for (const person of [mary, anna]) {
        const guarded = await add({ name: "Guarded Person" });

        await db.query("savepoint guarded");
        await live.protect(guarded);
        await mergeInto(db, live.tenant, person, guarded);
        await expect(links()).resolves.toEqual(hidden);
        await db.query("rollback to savepoint guarded");
      }

      await live.world.endAssignment(live.tenant);
      await expect(links()).resolves.toEqual(hidden);
    });

    it("has no link for a pair that names one person only", async () => {
      const mary = await add({ name: "Mary Smith" });

      const { rows } = await db.query(
        `insert into ${CANDIDATES} (tenant_id, existing_donor_id, confidence)
         values ($1, $2, 'possible') returning id`,
        [live.tenant, await donorOf(mary)],
      );

      await expect(
        live.owner.duplicateLinks(live.acting, [
          z.object({ id: z.guid() }).parse(rows[0]).id,
        ]),
      ).resolves.toEqual([{ sight: "hidden" }]);
    });

    const ready = async () => {
      await turnOn(live.world);

      const s = stage(live.world, undefined, boundSources());

      Object.assign(s.owners, live.owner);
      s.answers.sight = () => ({ sight: "seen", label: "Person", now: [] });

      return s;
    };

    const COLUMN_FIELDS = ["first_name", "last_name", "email", "phone"];

    const columnsOf = (fields: readonly string[]) =>
      fields.map((field, index) => ({
        column: index + 1,
        field,
        ...(field === "phone" && { rules: { country: "US" } }),
      }));

    const begin = async (s: Stage, lines: readonly string[]) => {
      const mapped = await toColumns(
        s,
        ["First name,Last name,Email,Phone", ...lines].join("\n"),
        1,
      );

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: columnsOf(COLUMN_FIELDS),
        }),
      );

      const { id } = await startCheck(s, target(confirmed));

      return id;
    };

    const planned = async (importId: string) => {
      const { rows } = await db.query<{
        readonly planned: string;
        readonly record_id: string | null;
        readonly changes: unknown;
        readonly left_out_fields: unknown;
      }>(
        `select planned, record_id, reason_code, changes, left_out_fields
           from public.imports_migration_staged_rows
          where tenant_id = $1 and import_id = $2 order by row_number`,
        [live.tenant, importId],
      );

      return rows;
    };

    const run = async (s: Stage) =>
      await drain(live.world.work, s.planJob, s.planBox);

    it("lets the check of an import take a row without a last name", async () => {
      await add({ name: "Cher", email: "cher@example.org" });
      const s = await ready();

      const id = await begin(s, [
        "Cher,,cher@example.org,",
        "Teo,,teo@example.org,",
        ",Smith,smith@example.org,",
      ]);

      await run(s);

      await expect(planned(id)).resolves.toMatchObject([
        { planned: "no_change" },
        { planned: "new" },
        { planned: "needs_fixing" },
      ]);
    });

    it("fills in nothing for an archived person in the check of an import", async () => {
      const mary = await add({ name: "Mary Smith", email: "a@example.org" });
      await live.archive(mary);
      const s = await ready();
      const id = await begin(s, ["Mary,Smith,a@example.org,5"]);
      await run(s);

      await expect(planned(id)).resolves.toMatchObject([
        { planned: "no_change", record_id: mary, changes: [] },
      ]);
    });

    it("asks about an archived person found by their source ID, though nobody searched for the new address", async () => {
      const world = await realWorld(db);
      const owner = ownerWithin(db, world);
      const { s, file } = await importsAgain(world);
      await file.importedBefore([BEN]);
      const ana = await add({ name: "Ana" }, world.A);
      await live.archive(ana);

      await file.alsoBind({
        sourceId: ANA.donor,
        target: { kind: "person", id: ana },
      });

      const { peopleFields } = s.owners;

      Object.assign(s.owners, owner, {
        peopleFields,
        restorableAmong: async ({ people }: { people: readonly string[] }) =>
          await owner.revisionsOf({ tenantId: world.A, recordIds: people }),
        validate: async (question: Parameters<typeof owner.validate>[0]) =>
          await owner.validate({
            ...question,
            people: question.people.map((person) => ({
              ...person,
              values: person.values.filter(({ field }) => field !== "donor"),
            })),
          }),
      });

      const { id } = await file.plan([
        { first_name: "Ana", donor: ANA.donor, email: "new@example.org" },
      ]);

      expect((await file.rowsIn(id, "needs_decision")).rows).toMatchObject([
        {
          row: 2,
          reason: { code: ARCHIVED },
          changes: [{ label: "Email", result: "new@example.org" }],
        },
      ]);
    });

    it.each(HIDDEN_SIGNS)(
      "finds a stored email with %s in the check of an import",
      async (_, email) => {
        const mary = await add({ name: "Mary Smith", email });
        const s = await ready();
        const id = await begin(s, [`Mary,Smith,${email},`]);
        await run(s);

        await expect(planned(id)).resolves.toMatchObject([
          { planned: "no_change", record_id: mary },
        ]);
      },
    );

    it.each(["sharer", "marker on holder", "transfer", "new holder"] as const)(
      "rechecks the email candidates after a %s appears between search and validation",
      async (change) => {
        const email = "move@example.org";

        const mary =
          change === "new holder"
            ? undefined
            : await add({ name: "Mary Smith", email });

        const s = await ready();
        let moved = false;
        Object.assign(s.owners, {
          findPeople: async (
            question: Parameters<typeof live.owner.findPeople>[0],
          ) => {
            const found = await live.owner.findPeople(question);

            if (!moved) {
              moved = true;

              if (change === "transfer" || change === "new holder") {
                await db.query(
                  "update public.donors set email = null where party_id = $1",
                  [mary],
                );
                await add({ name: "John Smith", email });
              } else {
                await share(
                  change === "sharer"
                    ? await add({ name: "John Smith" })
                    : (mary ?? ""),
                  email,
                );
              }
            }

            return found;
          },
        });
        const id = await begin(s, [`Mary,Smith,${email},555 0100`]);
        await expect(run(s)).rejects.toThrow("unexpected_failure");
        await recoverImport(live.world, s.planBox);
        await run(s);
        await expect(planned(id)).resolves.toMatchObject([
          { planned: "needs_decision" },
        ]);
      },
    );

    it.each(["was merged away", "was added"])(
      "searches again when a person %s between the search and the check",
      async (what) => {
        const before =
          what === "was added"
            ? undefined
            : await add({ name: "Mary Smith", email: "a@example.org" });

        const moves = [
          async () => {
            const id = await add({
              name: "Mary Smith",
              email: before === undefined ? "a@example.org" : "b@example.org",
            });

            if (before !== undefined) {
              await mergeInto(db, live.tenant, before, id);
            }

            return id;
          },
        ];

        const after: string[] = [];
        const refused: string[] = [];
        const s = await ready();

        Object.assign(s.owners, {
          findPeople: async (
            question: Parameters<typeof live.owner.findPeople>[0],
          ) => {
            const found = await live.owner.findPeople(question);
            const move = moves.pop();

            if (move !== undefined) {
              after.push(await move());
            }

            return found;
          },
          validate: async (
            question: Parameters<typeof live.owner.validate>[0],
          ) =>
            await live.owner.validate(question).catch((error: unknown) => {
              refused.push(String(error));

              throw error;
            }),
        });

        const id = await begin(s, ["Mary,Smith,a@example.org,"]);

        await expect(run(s)).rejects.toThrow("unexpected_failure");
        await recoverImport(live.world, s.planBox);
        await run(s);

        expect(after).toHaveLength(1);
        expect(refused).toEqual(["Error: crm_people_moved"]);
        await expect(planned(id)).resolves.toMatchObject([
          { planned: "no_change", record_id: after[0] },
        ]);
      },
    );

    it("gives the check of an import its groups, and the same ones for the same file again", async () => {
      const people: readonly NewPerson[] = [
        { name: "Same Person", email: "same@example.org", phone: "1" },
        { name: "Empty Person", email: "empty@example.org" },
        { name: "Kept Person", email: "kept@example.org", phone: "1" },
        { name: "John Person", email: "spouse@example.org" },
        { name: "Hidden Person", email: "hidden@example.org" },
      ];

      const ids: string[] = [];

      for (const person of people) {
        ids.push(await add(person));
      }

      const hidden = ids.at(-1) ?? "";
      await live.protect(hidden);
      await turnOn(live.world);

      const s = stage(live.world, undefined, boundSources());
      Object.assign(s.owners, live.owner);
      s.answers.sight = (id) =>
        id === hidden
          ? { sight: "hidden" }
          : { sight: "seen", label: "Person", now: [] };

      const file = [
        "First name,Last name,Email,Phone",
        "New,Person,new@example.org,1",
        "Same,Person,SAME@example.org,1",
        "Empty,Person,empty@example.org,2",
        "Kept,Person,kept@example.org,3",
        "Mary,Person,spouse@example.org,4",
        "Hidden,Person,hidden@example.org,5",
        "Same,Person,,",
      ].join("\n");

      const columns = ["first_name", "last_name", "email", "phone"].map(
        (field, index) => ({
          column: index + 1,
          field,
          ...(field === "phone" && { rules: { country: "US" } }),
        }),
      );

      const groupsOf = async () => {
        const { id } = await toReview(s, file, 1, columns);
        const { plan } = await readImport(s, id);

        return { new: plan?.new, ...plan?.groups };
      };

      const groups = await groupsOf();

      expect(groups).toMatchObject({
        new: 2,
        no_change: 1,
        fill_in: 1,
        kept: 1,
        needs_decision: 1,
        held: 1,
      });
      await expect(groupsOf()).resolves.toEqual(groups);
    });

    it("reads 1,000 rows among 100,000 people by the index alone", async () => {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `with made as (
           insert into public.parties (tenant_id, display_name)
           select $1, 'Mary Smith' from generate_series(1, 100000)
           returning id
         )
         insert into public.donors (tenant_id, party_id, name, email)
         select $1, id, 'Mary Smith', 'p' || row_number() over () || '@example.org' from made`,
        [live.tenant],
      );
      await db.query("set local session_replication_role = origin");
      await db.query("analyze public.donors");

      const scans = async () => {
        const { rows } = await db.query(
          "select pg_stat_get_xact_numscans('public.donors'::regclass)::int as full, pg_stat_get_xact_numscans('public.donors_tenant_email_normalized_uidx'::regclass)::int as indexed",
        );

        return z
          .object({ full: z.number(), indexed: z.number() })
          .parse(rows[0]);
      };

      const before = await scans();
      const started = performance.now();

      const found = await find(
        many(1000, (index) => ({
          first_name: "Mary",
          last_name: "Smith",
          email: `p${index * 100 + 1}@example.org`,
        })),
      );

      const took = performance.now() - started;
      const after = await scans();

      expect(found.filter((each) => verdict(each) === "agrees")).toHaveLength(
        1000,
      );
      expect(after.full).toBe(before.full);
      expect(after.indexed - before.indexed).toBeGreaterThanOrEqual(1000);
      expect(took).toBeLessThan(5000);
    }, 60_000);
  });

  describe("two connections at the same time", () => {
    const second = new pg.Client({ connectionString: ADMIN_URL });
    const watch = new pg.Client({ connectionString: ADMIN_URL });
    const tenant = randomUUID();
    const importId = randomUUID();

    beforeAll(async () => {
      await second.connect();
      await watch.connect();
      await db.query(
        "insert into public.tenants (id, name, slug, default_timezone) values ($1, 'al2569', $2, 'Asia/Bangkok')",
        [tenant, `al2569-${tenant}`],
      );
    });

    afterEach(async () => {
      await db.query("rollback");
      await second.query("rollback");

      for (const table of [
        FILINGS,
        CANDIDATES,
        "public.donors",
        "public.parties",
      ]) {
        await db.query(`delete from ${table} where tenant_id = $1`, [tenant]);
      }
    });

    afterAll(async () => {
      await db.query("delete from public.tenants where id = $1", [tenant]);
      await second.end();
      await watch.end();
    });

    const enter = async (client: pg.Client) => {
      await client.query("begin");
      await client.query(
        "select set_config('app.current_tenant_id', $1, true)",
        [tenant],
      );
    };

    const ask = async (client: pg.Client, email = "a@example.org") => {
      const { rows } = await client.query(
        "select private.crm_somebody_agrees_now($1, $2, 'Mary', 'Smith', '{}') as answer",
        [tenant, email],
      );

      return readColumn(rows[0], "answer");
    };

    const waits = async () => {
      await expect
        .poll(async () => {
          const { rows } = await watch.query(
            "select count(*)::int as count from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())",
          );

          return readColumn(rows[0], "count");
        })
        .toBe(1);
    };

    const file = async (
      client: pg.Client,
      identity: string,
      pair: readonly string[],
    ) => {
      const { rows } = await client.query(
        "select private.file_crm_duplicate($1, $2, $3, $4, $5, 'uncertain_match') as answer",
        [tenant, importId, identity, ...pair],
      );

      return z
        .object({ duplicate_id: z.guid() })
        .parse(readColumn(rows[0], "answer")).duplicate_id;
    };

    it("waits for a settlement that writes the same email", async () => {
      await enter(db);
      await enter(second);
      await db.query(
        "select pg_advisory_xact_lock(hashtext('donor_email_writer'), hashtext($1 || ':a@example.org'))",
        [tenant],
      );

      const answer = ask(second);

      await waits();
      await db.query("commit");
      await expect(answer).resolves.toBe(false);
    });

    it.each([
      ["the same email", "a@example.org"],
      ["another spelling of the email", " A\u200B@Example.org "],
    ])(
      "lets the second command see the person whom the first one added under %s",
      async (_, spelling) => {
        await enter(db);
        await enter(second);

        await expect(ask(db)).resolves.toBe(false);

        const answer = ask(second, spelling);
        await waits();
        await addPerson(db, tenant, {
          name: "Mary Smith",
          email: "a@example.org",
        });
        await db.query("commit");

        await expect(answer).resolves.toBe(true);
      },
    );

    it("joins the pair that a refused claim of a login files at the same time", async () => {
      const mary = await addPerson(db, tenant, { name: "Mary Smith" });
      const john = await addPerson(db, tenant, { name: "John Smith" });
      const claimed = await donorOf(john);

      await enter(db);
      await enter(second);
      await db.query(
        "select private.record_claim_merge_candidate($1, $2, $3)",
        [tenant, claimed, mary],
      );

      const next = file(second, "one", [john, mary]);

      await waits();
      await db.query("commit");
      await next;
      await second.query("commit");
      await expect(countOf(db, CANDIDATES, [tenant])).resolves.toBe(1);
    });

    it.each(["the same identity", "two identities"])(
      "files one pair once under %s",
      async (which) => {
        const pair = [
          await addPerson(db, tenant, { name: "Mary Smith" }),
          await addPerson(db, tenant, { name: "John Smith" }),
        ];

        await enter(db);
        await enter(second);

        const first = await file(db, "one", pair);

        const next = file(
          second,
          which === "the same identity" ? "one" : "two",
          pair.toReversed(),
        );

        await waits();
        await db.query("commit");

        await expect(next).resolves.toBe(first);
        await second.query("commit");
        await expect(countOf(db, CANDIDATES, [tenant])).resolves.toBe(1);
      },
    );
  });
});
