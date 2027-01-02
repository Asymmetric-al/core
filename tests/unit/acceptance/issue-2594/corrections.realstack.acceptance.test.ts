import { randomUUID } from "node:crypto";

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

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { turnOn } from "../issue-2557/harness";
import { besideFewLargerImports, realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import {
  EFFECTS,
  ITEMS,
  personAt,
  recordOf,
  RESULTS,
  REVERSALS,
  withReads,
} from "../issue-2586/stored-reversals";
import { importedBy, preparedThen, undone } from "./correction-world";
import type { Imported } from "./correction-world";
import { connectOwner, peopleOf, tagSet, tell, text } from "./people-owner";
import type { People } from "./people-owner";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2594: the migrate job supplies the admin database URL for correcting people",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2594 people are corrected", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  let world: RealWorld;
  let people: People;
  let older: Imported;
  let newer: Imported;

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    world = await realWorld(db);
    await turnOn(world);
    await connectOwner(db);
    people = peopleOf(db, world.A);
    older = await importedBy(db, world, people);
    newer = await importedBy(db, world, people);
  }, 120_000);

  beforeEach(async () => {
    await db.query("savepoint test");
  });

  afterEach(async () => {
    await db.query("rollback to savepoint test");
  });

  afterAll(async () => {
    await db.query("rollback");
    await db.end();
  });

  describe("a value", () => {
    it("goes back with its type and with the write it came from", async () => {
      const ana = await people.record("person");
      await people.write(ana, "city", text("Kyiv"));
      await people.write(ana, "region", {
        state: "value",
        type: "option",
        value: "north",
      });
      const before = await people.snapshot();

      await newer.wrote(
        await newer.writes.field(ana, "city", text("Berlin")),
        await newer.writes.field(ana, "region", { state: "null" }),
      );
      const done = await undone(newer);

      await expect(done.planned(ana)).resolves.toEqual({
        "f/city": "now last_write",
        "f/region": "now last_write",
      });
      await expect(done.outcomes(ana)).resolves.toEqual({
        "f/city": "restored",
        "f/region": "restored",
      });
      await expect(people.snapshot()).resolves.toEqual(before);
    });

    it("becomes empty again as it was, and the page counts these apart", async () => {
      const ana = await people.record("person");
      await people.write(ana, "blank", { state: "null" });
      await people.write(ana, "empty", { state: "empty" });
      await people.write(ana, "filled", text("Kyiv"));
      const before = await people.snapshot();

      const fields = ["never", "blank", "empty", "filled"];
      const effects: JsonObject[] = [];

      for (const field of fields) {
        effects.push(await newer.writes.field(ana, field, text("Berlin")));
      }

      await newer.wrote(...effects);
      const reversalId = await newer.prepared(newer.revision);

      await expect(
        recordOf(db, REVERSALS, "reversal_id = $1", [reversalId]),
      ).resolves.toMatchObject([{ ready: 4, restores: 4, empties: 3 }]);
      await newer.confirm(reversalId);
      await newer.all(reversalId);
      await expect(people.snapshot()).resolves.toEqual(before);
      await expect(people.field(ana, "never")).resolves.toEqual({
        state: "absent",
      });
    });

    it("goes back to what stood before this import wrote it more than once", async () => {
      const ana = await people.record("person");
      await people.write(ana, "city", text("Kyiv"));
      const before = await people.snapshot();

      await newer.wrote(
        await newer.writes.field(ana, "city", text("Berlin")),
        await newer.writes.field(ana, "city", text("Bonn")),
      );
      const done = await undone(newer);

      await expect(done.outcomes(ana)).resolves.toEqual({
        "f/city": "restored",
      });
      await expect(people.snapshot()).resolves.toEqual(before);
    });

    it("goes back only as far as staff wrote in between", async () => {
      const ana = await people.record("person");
      const first = await newer.writes.field(ana, "city", text("Berlin"));
      await people.write(ana, "city", text("Kyiv"));
      const before = await people.field(ana, "city");

      await newer.wrote(
        first,
        await newer.writes.field(ana, "city", text("Bonn")),
      );
      await undone(newer);

      await expect(people.field(ana, "city")).resolves.toEqual(before);
    });

    it.each([
      ["another value", text("Hamburg")],
      ["the same value", text("Berlin")],
      ["nothing", { state: "null" } as const],
    ])(
      "stays when staff wrote %s since, before and after the page",
      async (_, after) => {
        const ana = await people.record("person");
        await newer.wrote(
          await newer.writes.field(ana, "city", text("Berlin")),
        );

        const late = await preparedThen(people, newer, async () => {
          await people.write(ana, "city", after);
        });

        await expect(late.planned(ana)).resolves.toEqual({
          "f/city": "now last_write",
        });
        await expect(late.outcomes(ana)).resolves.toEqual({
          "f/city": "edited",
        });
        await expect(people.snapshot()).resolves.toEqual(late.now);

        await db.query("rollback to savepoint test");
        const ben = await people.record("person");
        await newer.wrote(
          await newer.writes.field(ben, "city", text("Berlin")),
        );
        await people.write(ben, "city", after);
        const now = await people.snapshot();
        const early = await undone(newer);

        await expect(early.planned(ben)).resolves.toEqual({
          "f/city": "stays edited",
        });
        expect(early.pages).toEqual([]);
        await expect(people.snapshot()).resolves.toEqual(now);
      },
    );
  });

  describe("two imports that wrote the same field", () => {
    const both = async () => {
      const ana = await people.record("person");
      await people.write(ana, "city", text("Kyiv"));
      const original = await people.snapshot();

      await older.wrote(await older.writes.field(ana, "city", text("Berlin")));
      const afterOlder = await people.snapshot();
      await newer.wrote(await newer.writes.field(ana, "city", text("Bonn")));

      return { ana, original, afterOlder, now: await people.snapshot() };
    };

    it("leave it alone when the older one is taken back first", async () => {
      const { ana, now } = await both();
      const done = await undone(older);

      await expect(done.planned(ana)).resolves.toEqual({
        "f/city": "stays later_import",
      });
      await expect(people.snapshot()).resolves.toEqual(now);
    });

    it("go back one after the other when the newer one is taken back first", async () => {
      const { ana, original, afterOlder } = await both();

      await undone(newer);
      await expect(people.snapshot()).resolves.toEqual(afterOlder);

      const done = await undone(older);
      await expect(done.outcomes(ana)).resolves.toEqual({
        "f/city": "restored",
      });
      await expect(people.snapshot()).resolves.toEqual(original);
    });

    it("say so as well when the newer one came after the page", async () => {
      const ana = await people.record("person");
      await older.wrote(await older.writes.field(ana, "city", text("Berlin")));

      const late = await preparedThen(people, older, async () => {
        await newer.writes.field(ana, "city", text("Berlin"));
      });

      await expect(late.outcomes(ana)).resolves.toEqual({
        "f/city": "later_import",
      });
      await expect(people.snapshot()).resolves.toEqual(late.now);
    });
  });

  describe("tags", () => {
    const [CAMP, CHOIR, GUEST] = ["camp", "choir", "guest"];

    it("go back together", async () => {
      const ana = await people.record("person");
      await people.write(ana, "tag", tagSet(CAMP));
      const before = await people.snapshot();

      await newer.wrote(
        await newer.writes.tags(ana, CAMP, CHOIR),
        await newer.writes.tags(ana, CAMP, CHOIR, GUEST),
      );
      const done = await undone(newer);

      await expect(done.outcomes(ana)).resolves.toEqual({ tags: "restored" });
      await expect(people.snapshot()).resolves.toEqual(before);
    });

    it("all stay after any later change, also one that was undone", async () => {
      const ana = await people.record("person");
      await newer.wrote(await newer.writes.tags(ana, CAMP));

      const late = await preparedThen(people, newer, async () => {
        await people.write(ana, "tag", tagSet(CAMP, GUEST));
        await people.write(ana, "tag", tagSet(CAMP));
      });

      await expect(late.outcomes(ana)).resolves.toEqual({
        tags: "tags_changed",
      });
      await expect(people.snapshot()).resolves.toEqual(late.now);
    });

    it("all stay when staff changed them between two rows of the import", async () => {
      const ana = await people.record("person");
      const first = await newer.writes.tags(ana, CAMP);
      await people.write(ana, "tag", tagSet(CAMP, GUEST));
      await newer.wrote(first, await newer.writes.tags(ana, CAMP, CHOIR));
      const now = await people.snapshot();
      const done = await undone(newer);

      await expect(done.planned(ana)).resolves.toEqual({
        tags: "stays tags_changed",
      });
      await expect(people.snapshot()).resolves.toEqual(now);
    });
  });

  describe("a contact detail", () => {
    it.each(["phone", "email"])(
      "is marked as entered in error, and the earlier main %s returns with it",
      async (key) => {
        const ana = await people.record("person");
        const own = await people.add(ana, "contact", { field: key });
        await people.write(ana, `main/${key}`, {
          state: "value",
          type: "detail",
          value: own.id,
        });
        const before = await people.snapshot();

        const { id, effects } = await newer.writes.mainContact(ana, key);
        await newer.wrote(...effects);
        const done = await undone(newer);

        await expect(done.outcomes(ana)).resolves.toEqual({
          [`c/${id}`]: "removed",
        });
        await expect(people.snapshot()).resolves.toEqual(before);
        await expect(people.detail(id)).resolves.toEqual({
          is_wrong: true,
          ended_on: null,
        });
      },
    );

    it("leaves no main one behind when there was none", async () => {
      const ana = await people.record("person");
      const { effects } = await newer.writes.mainContact(ana, "phone");
      await newer.wrote(...effects);
      await undone(newer);

      await expect(people.field(ana, "main/phone")).resolves.toEqual({
        state: "absent",
      });
    });

    it.each([
      [
        "a receipt or message went there",
        "sent",
        async (ana: string, id: string) => {
          await people.happened(ana, "sent", { detail: id });
        },
      ],
      [
        "staff ended it",
        "detail_changed",
        async (ana: string, id: string) => {
          await people.end(ana, id, "2026-12-30");
        },
      ],
      [
        "staff ended it and took that back",
        "detail_changed",
        async (ana: string, id: string) => {
          await people.end(ana, id, "2026-12-30");
          await people.end(ana, id, null);
        },
      ],
      [
        "staff chose another main one",
        "detail_changed",
        async (ana: string) => {
          const { id } = await people.add(ana, "contact", { field: "phone" });
          await people.write(ana, "main/phone", {
            state: "value",
            type: "detail",
            value: id,
          });
        },
      ],
    ])(
      "stays whole when %s",
      async (_, code, change: (ana: string, id: string) => Promise<void>) => {
        const ana = await people.record("person");
        const { id, effects } = await newer.writes.mainContact(ana, "phone");
        await newer.wrote(...effects);

        const late = await preparedThen(people, newer, async () => {
          await change(ana, id);
        });

        await expect(late.planned(ana)).resolves.toEqual({
          [`c/${id}`]: "now unused",
        });
        await expect(late.outcomes(ana)).resolves.toEqual({
          [`c/${id}`]: code,
        });
        await expect(people.snapshot()).resolves.toEqual(late.now);

        await db.query("rollback to savepoint test");
        const ben = await people.record("person");
        const early = await newer.writes.mainContact(ben, "phone");
        await newer.wrote(...early.effects);
        await change(ben, early.id);

        await expect((await undone(newer)).planned(ben)).resolves.toEqual({
          [`c/${early.id}`]: `stays ${code}`,
        });
      },
    );

    it("stays when staff made it the main one since", async () => {
      const ana = await people.record("person");
      const { id, effects } = await newer.writes.contact(ana, "phone");
      await newer.wrote(...effects);

      const late = await preparedThen(people, newer, async () => {
        await people.write(ana, "main/phone", {
          state: "value",
          type: "detail",
          value: id,
        });
      });

      await expect(late.outcomes(ana)).resolves.toEqual({
        [`c/${id}`]: "detail_changed",
      });
    });

    it("is removed as well when it is an address for mail that several people share", async () => {
      const ana = await people.record("person");
      const before = await people.snapshot();
      const { id, effects } = await newer.writes.mailbox(ana);
      await newer.wrote(...effects);

      await expect((await undone(newer)).outcomes(ana)).resolves.toEqual({
        "m/email": "removed",
      });
      await expect(people.snapshot()).resolves.toEqual(before);
      await expect(people.detail(id)).resolves.toMatchObject({
        is_wrong: true,
      });
    });

    it("is removed although an earlier one of the same field was removed before", async () => {
      const ana = await people.record("person");

      for (const imported of [older, newer]) {
        const { id, effects } = await imported.writes.mailbox(ana);
        await imported.wrote(...effects);

        await expect((await undone(imported)).outcomes(ana)).resolves.toEqual({
          "m/email": "removed",
        });
        await expect(people.detail(id)).resolves.toMatchObject({
          is_wrong: true,
        });
      }
    });

    it("is removed without the one that staff added to the same field", async () => {
      const ana = await people.record("person");
      const { id, effects } = await newer.writes.mailbox(ana);
      await newer.wrote(...effects);
      const added: string[] = [];

      const late = await preparedThen(people, newer, async () => {
        const own = await people.add(ana, "mailbox", { field: "email" });
        await people.happened(ana, "sent", { detail: own.id });
        added.push(own.id);
      });

      await expect(late.outcomes(ana)).resolves.toEqual({
        "m/email": "removed",
      });
      await expect(people.detail(id)).resolves.toMatchObject({
        is_wrong: true,
      });
      await expect(people.detail(added[0] ?? "")).resolves.toMatchObject({
        is_wrong: false,
      });
    });
  });

  describe("an address", () => {
    const moved = async () => {
      const ana = await people.record("person");

      const [home, summer, old] = [
        await people.add(ana, "address", { field: "address" }),
        await people.add(ana, "address", { field: "address" }),
        await people.add(ana, "address", { field: "address" }),
      ];

      await people.end(ana, old.id, "2020-01-31");
      await people.end(ana, summer.id, "2025-08-31");
      await people.end(ana, summer.id, null);
      const before = await people.snapshot();

      const { id, effects } = await newer.writes.address(
        ana,
        home.id,
        summer.id,
        old.id,
      );

      await newer.wrote(...effects);

      return { ana, id, before, home: home.id };
    };

    it("goes together with the ends that the import set for it", async () => {
      const { ana, id, before } = await moved();
      const done = await undone(newer);

      await expect(done.planned(ana)).resolves.toEqual({
        [`a/${id}`]: "now unused",
      });
      await expect(people.snapshot()).resolves.toEqual(before);
      await expect(people.detail(id)).resolves.toEqual({
        is_wrong: true,
        ended_on: null,
      });
    });

    it.each([
      [
        "a letter went to the new one",
        "sent",
        async (ana: string, added: string) => {
          await people.happened(ana, "sent", { detail: added });
        },
      ],
      [
        "staff changed the end of the earlier one",
        "detail_changed",
        async (ana: string, _: string, ended: string) => {
          await people.end(ana, ended, "2026-11-30");
        },
      ],
      [
        "staff reopened the earlier one",
        "detail_changed",
        async (ana: string, _: string, ended: string) => {
          await people.end(ana, ended, null);
        },
      ],
    ])(
      "stays when %s, and so do the ends",
      async (
        _,
        code,
        change: (ana: string, added: string, ended: string) => Promise<void>,
      ) => {
        const { ana, id, home } = await moved();

        const late = await preparedThen(people, newer, async () => {
          await change(ana, id, home);
        });

        await expect(late.outcomes(ana)).resolves.toEqual({
          [`a/${id}`]: code,
        });
        await expect(people.snapshot()).resolves.toEqual(late.now);
      },
    );
  });

  describe("a list membership", () => {
    it("is marked as entered in error and records nothing else", async () => {
      const ana = await people.record("person");
      const before = await people.snapshot();
      const { id, effects } = await newer.writes.list(ana);
      await newer.wrote(...effects);

      await expect((await undone(newer)).outcomes(ana)).resolves.toEqual({
        [`list_joined/${id}`]: "removed",
      });
      await expect(people.snapshot()).resolves.toEqual(before);
      expect((await people.history(ana)).map(({ what }) => what)).toEqual([
        "existed",
        "edit",
        "removed",
      ]);
    });

    it.each([
      ["the person confirmed it", "confirmed"],
      ["something was sent to it", "sent"],
    ])("stays when %s since", async (_, what) => {
      const ana = await people.record("person");
      const { id, effects } = await newer.writes.list(ana);
      await newer.wrote(...effects);

      const late = await preparedThen(people, newer, async () => {
        await people.happened(ana, what, { detail: id });
      });

      await expect(late.outcomes(ana)).resolves.toEqual({
        [`list_joined/${id}`]: what,
      });
      await expect(people.snapshot()).resolves.toEqual(late.now);
    });
  });

  describe("a household", () => {
    const family = async (...members: readonly string[]) => {
      const effects: JsonObject[] = [];
      const links: string[] = [];

      for (const member of members) {
        const { effects: own } = await newer.writes.person(member);
        effects.push(...own);
      }

      const { id, effects: own } = await newer.writes.household(
        members[0] ?? "",
      );

      effects.push(...own);

      for (const member of members) {
        const link = await newer.writes.link(member, id);
        effects.push(...link.effects);
        links.push(link.id);
      }

      return { id, links, effects };
    };

    const familyOf = async (...members: readonly string[]) => {
      const one = await family(...members);
      await newer.wrote(...one.effects);

      return one;
    };

    const [ANA, BEN, CEM, DAN] = [
      personAt(1),
      personAt(2),
      personAt(3),
      personAt(4),
    ];

    it("that was there before loses only the link", async () => {
      const ana = await people.record("person");
      const household = await people.record("household");
      const before = await people.snapshot();
      const { id, effects } = await newer.writes.link(ana, household);
      await newer.wrote(...effects);

      await expect((await undone(newer)).outcomes(ana)).resolves.toEqual({
        [`household_linked/${id}`]: "removed",
      });
      await expect(people.snapshot()).resolves.toEqual(before);
      await expect(people.life(household)).resolves.toMatchObject({
        is_archived: false,
      });
    });

    it("keeps the link after something was sent to the household", async () => {
      const ana = await people.record("person");
      const household = await people.record("household");
      const { id, effects } = await newer.writes.link(ana, household);
      await newer.wrote(...effects);

      const late = await preparedThen(people, newer, async () => {
        await people.happened(household, "sent");
      });

      await expect(late.outcomes(ana)).resolves.toEqual({
        [`household_linked/${id}`]: "sent",
      });
      await expect(people.snapshot()).resolves.toEqual(late.now);
    });

    it.each([1, 2, 3, 1000])(
      "is archived with its last member, %i corrections at a time",
      async (size) => {
        const { id, links } = await familyOf(ANA, BEN, CEM);
        const reversalId = await newer.prepared(newer.revision);
        await newer.confirm(reversalId);
        await newer.all(reversalId, size);

        await expect(newer.outcomes(reversalId, ANA)).resolves.toEqual({
          person: "person_archived",
          [`household_created/${id}`]: "household_archived",
          [`household_linked/${links[0]}`]: "removed",
        });

        for (const record of [ANA, BEN, CEM, id]) {
          await expect(people.life(record)).resolves.toEqual({
            is_archived: true,
            donor_status: "archived",
            lifecycle: "active",
          });
        }

        const archived = await recordOf(
          db,
          RESULTS,
          "reversal_id = $1 and code in ('person_archived', 'household_archived') order by t.happened_at desc",
          [reversalId],
        );

        expect(archived.map(({ code }) => code)).toEqual([
          "household_archived",
          "person_archived",
          "person_archived",
          "person_archived",
        ]);
        expect(archived[0]?.chunk).toBe(archived[1]?.chunk);
      },
    );

    it.each([2, 3, 8])(
      "counts like its members to the %i corrections of one page",
      async (size) => {
        const couples = [await family(ANA, BEN), await family(CEM, DAN)];
        await newer.wrote(...couples.flatMap(({ effects }) => effects));
        const reversalId = await newer.prepared(newer.revision);
        await newer.confirm(reversalId);
        const pages = await newer.all(reversalId, size);
        const counts = pages.map(({ examined }) => examined ?? 0);

        expect(Math.max(...counts)).toBeLessThanOrEqual(size);
        expect(counts.reduce((sum, count) => sum + count, 0)).toBe(10);

        for (const { id } of couples) {
          await expect(people.life(id)).resolves.toMatchObject({
            is_archived: true,
          });
        }
      },
    );

    it("is read and held only with its last members, however many it has", async () => {
      const members = Array.from({ length: 40 }, (_, index) =>
        personAt(index + 1),
      );

      const { id } = await familyOf(...members);
      const reversalId = await newer.prepared(newer.revision);
      await newer.confirm(reversalId);
      await newer.page(reversalId, members.length);

      const [held, reads] = await withReads(db, EFFECTS, async () => {
        const after: boolean[] = [];

        while ((await newer.left(reversalId)) > 0) {
          await newer.page(reversalId, 4);
          after.push(await people.isHeld(id));
        }

        return after;
      });

      expect(held).toEqual([...Array.from({ length: 10 }, () => false), true]);
      expect(reads).toBeLessThan(members.length * 30);
      await expect(people.life(id)).resolves.toMatchObject({
        is_archived: true,
      });
    });

    it("stays while one of its members stays", async () => {
      const { id } = await familyOf(ANA, BEN);

      const late = await preparedThen(people, newer, async () => {
        await people.happened(BEN, "gift");
      });

      await expect(late.outcomes(ANA)).resolves.toMatchObject({
        person: "person_archived",
        [`household_created/${id}`]: "member_remains",
      });
      await expect(late.outcomes(BEN)).resolves.toMatchObject({
        person: "gift",
      });
      await expect(people.life(id)).resolves.toMatchObject({
        is_archived: false,
      });

      await db.query("rollback to savepoint test");
      const again = await familyOf(ANA, BEN);
      await people.happened(BEN, "gift");

      await expect((await undone(newer)).planned(ANA)).resolves.toMatchObject({
        [`household_created/${again.id}`]: "stays member_remains",
      });
    });

    it("stays while one of its members stays, even if the owner would archive it", async () => {
      const { id } = await familyOf(ANA, BEN);

      const late = await preparedThen(people, newer, async () => {
        await people.happened(BEN, "gift");

        const { rows } = await db.query(
          `select item_no::int as item from ${ITEMS} where import_id = $1 and action = 'archive_household'`,
          [newer.id],
        );

        await tell(db, z.object({ item: z.number() }).parse(rows[0]).item, {
          answer: "applied",
          action: "household_archived",
          receipt_id: randomUUID(),
        });
      });

      await expect(late.outcomes(ANA)).resolves.toMatchObject({
        person: "person_archived",
        [`household_created/${id}`]: "member_remains",
      });
    });

    it.each([
      [
        "somebody joined it later",
        "member_remains",
        async (id: string) => {
          const dan = await people.record("person");
          await people.add(dan, "link", { parent: id });
        },
      ],
      [
        "somebody wrote a note about it",
        "household_used",
        async (id: string) => {
          await people.happened(id, "note");
        },
      ],
    ])(
      "stays when %s, while its members are archived",
      async (_, code, change: (id: string) => Promise<void>) => {
        const { id } = await familyOf(ANA, BEN);

        const late = await preparedThen(people, newer, async () => {
          await change(id);
        });

        await expect(late.outcomes(ANA)).resolves.toMatchObject({
          person: "person_archived",
          [`household_created/${id}`]: code,
        });
        await expect(people.life(id)).resolves.toMatchObject({
          is_archived: false,
        });
      },
    );

    it("stays when the import put somebody into it who was there before", async () => {
      const ana = await people.record("person");
      const household = await newer.writes.household(ana);
      const link = await newer.writes.link(ana, household.id);
      await newer.wrote(...household.effects, ...link.effects);

      await expect((await undone(newer)).planned(ana)).resolves.toEqual({
        [`household_created/${household.id}`]: "stays member_remains",
        [`household_linked/${link.id}`]: "now unused",
      });
    });

    it("stays when nothing says who of the import belongs to it", async () => {
      const ana = await newer.writes.person();
      const household = await newer.writes.household(ana.id);
      await newer.wrote(...ana.effects, ...household.effects);
      const done = await undone(newer);

      await expect(done.planned(ana.id)).resolves.toEqual({
        person: "now untouched",
        [`household_created/${household.id}`]: "stays member_remains",
      });
      await expect(people.life(household.id)).resolves.toMatchObject({
        is_archived: false,
      });

      const { rows } = await db.query(
        `select tenant_guard.household_is_emptied(a, $2, '{}') as emptied from ${REVERSALS} a where a.import_id = $1`,
        [newer.id, household.id],
      );

      expect(rows).toEqual([{ emptied: false }]);
    });
  });

  describe("a page of corrections", () => {
    it.each(["generic", "custom"])(
      "finds each of them by its own row while only other organizations are known, with %s plans",
      async (plans) => {
        await besideFewLargerImports(db, EFFECTS);
        await older.wrote();
        await newer.wrote();
        await db.query(`analyze ${EFFECTS}`);

        const members = Array.from({ length: 100 }, (_, index) =>
          personAt(index + 1),
        );

        const effects: JsonObject[] = [];

        for (const member of members) {
          const { effects: own } = await newer.writes.person(member);
          effects.push(...own);
        }

        await newer.wrote(...effects);
        const reversalId = await newer.prepared(newer.revision);
        await newer.confirm(reversalId);
        await db.query(`set local plan_cache_mode = 'force_${plans}_plan'`);

        const [page, reads] = await withReads(
          db,
          EFFECTS,
          async () => await newer.page(reversalId, members.length),
        );

        expect(page.examined).toBe(members.length);
        expect(reads).toBeLessThan(members.length * 10);
      },
    );
  });

  describe("a person whom the import created", () => {
    it("is archived and keeps everything else", async () => {
      const { id: ana, effects } = await newer.writes.person();
      await newer.wrote(...effects);

      for (const what of ["viewed", "searched", "exported", "open_duplicate"]) {
        await people.happened(ana, what);
      }

      const done = await undone(newer);

      await expect(done.outcomes(ana)).resolves.toEqual({
        person: "person_archived",
      });
      await expect(people.life(ana)).resolves.toEqual({
        is_archived: true,
        donor_status: "archived",
        lifecycle: "active",
      });
    });

    it.each([
      ["edit", "edited"],
      ["gift", "gift"],
      ["draft_gift", "draft_gift"],
      ["pledge", "pledge"],
      ["recurring_gift", "recurring_gift"],
      ["note", "note"],
      ["task", "task"],
      ["file", "file"],
      ["relationship", "relationship"],
      ["consent", "consent"],
      ["restriction_event", "restriction_event"],
      ["merge_source", "merged"],
      ["merge_target", "merged"],
      ["sent", "sent"],
      ["portal_account", "portal_account"],
      ["staff_assignment", "staff_assignment"],
      ["decided_duplicate", "decided_duplicate"],
    ])("stays after this happened since: %s", async (what, code) => {
      const early = await newer.writes.person();
      await newer.wrote(...early.effects);
      await people.happened(early.id, what);
      const now = await people.snapshot();

      await expect((await undone(newer)).planned(early.id)).resolves.toEqual({
        person: `stays ${code}`,
      });
      await expect(people.snapshot()).resolves.toEqual(now);

      await db.query("rollback to savepoint test");
      const { id: ana, effects } = await newer.writes.person();
      await newer.wrote(...effects);

      const late = await preparedThen(people, newer, async () => {
        await people.happened(ana, what);
      });

      await expect(late.planned(ana)).resolves.toEqual({
        person: "now untouched",
      });
      await expect(late.outcomes(ana)).resolves.toEqual({ person: code });
      await expect(people.snapshot()).resolves.toEqual(late.now);
    });

    it("stays after another import updated them, and after a merge that was undone", async () => {
      const ana = await older.writes.person();
      await older.wrote(...ana.effects);
      await newer.writes.field(ana.id, "city", text("Berlin"));

      await expect((await undone(older)).planned(ana.id)).resolves.toEqual({
        person: "stays later_import",
      });

      await db.query("rollback to savepoint test");
      const ben = await newer.writes.person();
      await newer.wrote(...ben.effects);
      await people.happened(ben.id, "edit");
      await people.happened(ben.id, "merge_source");
      await people.happened(ben.id, "unmerged");

      await expect((await undone(newer)).planned(ben.id)).resolves.toEqual({
        person: "stays merged",
      });
    });

    it("keeps the values that a later row gave them, whether they are archived or stay", async () => {
      const { id: ana, effects } = await newer.writes.person(personAt(1));
      const phone = await newer.writes.mainContact(ana, "phone");

      await newer.wrote(
        ...effects,
        await newer.writes.field(ana, "city", text("Berlin")),
        await newer.writes.tags(ana, "camp"),
        ...phone.effects,
      );
      const now = await people.snapshot();
      await db.query("savepoint imported");
      const done = await undone(newer);

      await expect(done.planned(ana)).resolves.toEqual({
        person: "now untouched",
      });
      await expect(people.field(ana, "city")).resolves.toMatchObject({
        value: "Berlin",
      });
      await expect(people.detail(phone.id)).resolves.toMatchObject({
        is_wrong: false,
      });

      await db.query("rollback to savepoint imported");
      await people.happened(ana, "gift");

      await expect((await undone(newer)).planned(ana)).resolves.toEqual({
        person: "stays gift",
      });
      await expect(people.snapshot()).resolves.toEqual(now);
    });

    it.each([
      ["are archived", "viewed", "person_archived"],
      ["stay because of a gift", "gift", "gift"],
    ])(
      "come off a list that the import put them on, also when they %s",
      async (_, since, answer) => {
        const { id: ana, effects } = await newer.writes.person();
        const list = await newer.writes.list(ana);
        const city = await newer.writes.field(ana, "city", text("Berlin"));
        await newer.wrote(...effects, ...list.effects, city);

        const done = await preparedThen(people, newer, async () => {
          await people.happened(ana, since);
        });

        await expect(done.planned(ana)).resolves.toEqual({
          [`list_joined/${list.id}`]: "now unused",
          person: "now untouched",
        });
        await expect(done.outcomes(ana)).resolves.toEqual({
          [`list_joined/${list.id}`]: "removed",
          person: answer,
        });
        await expect(people.detail(list.id)).resolves.toEqual({
          is_wrong: true,
          ended_on: null,
        });
        await expect(people.field(ana, "city")).resolves.toMatchObject({
          value: "Berlin",
        });
      },
    );

    it.each([
      ["they confirmed", "confirmed", "consent"],
      ["something was sent to", "sent", "sent"],
    ])("stay on a list that %s since", async (_, what, answer) => {
      const { id: ana, effects } = await newer.writes.person();
      const list = await newer.writes.list(ana);
      await newer.wrote(...effects, ...list.effects);

      const done = await preparedThen(people, newer, async () => {
        await people.happened(ana, what, { detail: list.id });
      });

      await expect(done.outcomes(ana)).resolves.toEqual({
        [`list_joined/${list.id}`]: what,
        person: answer,
      });
      await expect(people.snapshot()).resolves.toEqual(done.now);
    });
  });

  describe("a person whom the import restored", () => {
    const archivedAna = async () => {
      const ana = await older.writes.person();
      await older.wrote(...ana.effects);
      await people.write(ana.id, "city", text("Bonn"), older.id);
      await people.happened(ana.id, "note");
      await people.archive(ana.id);

      return ana.id;
    };

    const restoredWith = async (ana: string) => {
      const back = await newer.writes.restored(ana);
      const phone = await newer.writes.contact(ana, "phone");

      await newer.wrote(
        back,
        await newer.writes.field(ana, "city", text("Berlin")),
        ...phone.effects,
      );

      return phone.id;
    };

    it("gets their earlier values back, and is archived again", async () => {
      const ana = await archivedAna();
      const phone = await restoredWith(ana);
      const done = await undone(newer);

      await expect(done.planned(ana)).resolves.toEqual({
        "f/city": "now last_write",
        [`c/${phone}`]: "now unused",
        person: "now untouched",
      });
      await expect(done.outcomes(ana)).resolves.toEqual({
        "f/city": "restored",
        [`c/${phone}`]: "removed",
        person: "person_archived",
      });
      await expect(people.field(ana, "city")).resolves.toMatchObject({
        value: "Bonn",
      });
      await expect(people.life(ana)).resolves.toMatchObject({
        is_archived: true,
      });
      expect((await people.history(ana)).at(-1)).toMatchObject({
        what: "person_archived",
        origin: "import_reversal",
      });
    });

    it("isn't archived again after somebody worked on them, and loses only what the import wrote", async () => {
      const ana = await archivedAna();
      await restoredWith(ana);

      const done = await preparedThen(people, newer, async () => {
        await people.happened(ana, "gift");
      });

      await expect(done.planned(ana)).resolves.toMatchObject({
        person: "now untouched",
      });
      await expect(done.outcomes(ana)).resolves.toMatchObject({
        "f/city": "restored",
        person: "gift",
      });
      await expect(people.field(ana, "city")).resolves.toMatchObject({
        value: "Bonn",
      });
      await expect(people.life(ana)).resolves.toMatchObject({
        is_archived: false,
      });
    });

    it("isn't archived again after they confirmed a list that the import put them on", async () => {
      const ana = await archivedAna();
      const back = await newer.writes.restored(ana);
      const list = await newer.writes.list(ana);
      await newer.wrote(back, ...list.effects);

      const done = await preparedThen(people, newer, async () => {
        await people.happened(ana, "confirmed", { detail: list.id });
      });

      await expect(done.planned(ana)).resolves.toEqual({
        [`list_joined/${list.id}`]: "now unused",
        person: "now untouched",
      });
      await expect(done.outcomes(ana)).resolves.toEqual({
        [`list_joined/${list.id}`]: "confirmed",
        person: "consent",
      });
      await expect(people.snapshot()).resolves.toEqual(done.now);
    });

    it("takes the household of the import along only when they go themselves", async () => {
      const ana = await archivedAna();
      const back = await newer.writes.restored(ana);
      const household = await newer.writes.household(ana);
      const link = await newer.writes.link(ana, household.id);
      await newer.wrote(back, ...household.effects, ...link.effects);
      await db.query("savepoint imported");

      await expect((await undone(newer)).outcomes(ana)).resolves.toEqual({
        [`household_linked/${link.id}`]: "removed",
        person: "person_archived",
        [`household_created/${household.id}`]: "household_archived",
      });

      await db.query("rollback to savepoint imported");
      await people.happened(ana, "gift");

      await expect((await undone(newer)).planned(ana)).resolves.toEqual({
        [`household_linked/${link.id}`]: "now unused",
        person: "stays gift",
        [`household_created/${household.id}`]: "stays member_remains",
      });
    });
  });

  describe("what protects a person", () => {
    it("stays, also on somebody who is archived", async () => {
      const { id: ana, effects } = await newer.writes.person();
      const ben = await people.record("person");
      const own: JsonObject[] = [];
      const kept: string[] = [];

      for (const person of [ana, ben]) {
        const restriction = await newer.writes.restriction(person);
        const evidence = await newer.writes.evidence(person);
        own.push(...restriction.effects, ...evidence.effects);
        kept.push(restriction.id, evidence.id);
      }

      await newer.wrote(...effects, ...own);
      const done = await undone(newer);

      await expect(done.planned(ana)).resolves.toEqual({
        person: "now untouched",
        [`restriction_added/${kept[0]}`]: "stays never_removed",
        [`evidence_kept/${kept[1]}`]: "stays evidence_kept",
      });
      await expect(done.planned(ben)).resolves.toEqual({
        [`restriction_added/${kept[2]}`]: "stays never_removed",
        [`evidence_kept/${kept[3]}`]: "stays evidence_kept",
      });
      await expect(people.life(ana)).resolves.toMatchObject({
        is_archived: true,
      });

      for (const id of kept) {
        await expect(people.detail(id)).resolves.toEqual({
          is_wrong: false,
          ended_on: null,
        });
      }
    });
  });

  it("nobody corrects anything on a person who was erased since", async () => {
    const ana = await people.record("person");
    const { id: ben, effects } = await newer.writes.person();
    const phone = await newer.writes.contact(ana, "phone");

    await newer.wrote(
      await newer.writes.field(ana, "city", text("Berlin")),
      ...phone.effects,
      ...effects,
    );

    const late = await preparedThen(people, newer, async () => {
      await people.erase(ana);
      await people.erase(ben);
    });

    await expect(late.outcomes(ana)).resolves.toEqual({
      "f/city": "erased",
      [`c/${phone.id}`]: "erased",
    });
    await expect(late.outcomes(ben)).resolves.toEqual({ person: "erased" });
    await expect(people.snapshot()).resolves.toEqual(late.now);
  });
});
