import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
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

import { turnOn } from "../issue-2557/harness";
import { realWorld, withoutTriggers } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import {
  EARLIER,
  ITEMS,
  personAt,
  recordOf,
  RESULTS,
  REVERSALS,
} from "../issue-2586/stored-reversals";
import { importedBy } from "./correction-world";
import type { Imported } from "./correction-world";
import {
  askAgain,
  connectOwner,
  peopleOf,
  tagSet,
  tell,
  text,
} from "./people-owner";
import type { People } from "./people-owner";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const [ANA, BEN, CEM] = [personAt(1), personAt(2), personAt(3)];
const DELIVERY = personAt(77);

const STEP = [
  "correct_people_record",
  "correct_reversal_item",
  "correct_reversal_page",
  "earlier_value",
  "household_is_emptied",
  "lock_people_corrections",
  "reversal_changes",
  "waiting_households",
];

const LOOKED_UP_IN_ORDER = new Set([
  "household_is_emptied",
  "reversal_changes",
  "waiting_households",
]);

const UNFIT = {
  code: "22023",
  message: "imports: the answer of the owner does not fit the correction",
};

const GONE = {
  code: "55000",
  message: "imports: an earlier value is no longer stored",
};

const changesSchema = z.array(
  z.object({
    complete: z.boolean(),
    change: z.looseObject({ target: z.string() }),
  }),
);

describe.skipIf(!ADMIN_URL)("#2594 the owner of people decides", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  let disconnect: () => Promise<void>;
  let world: RealWorld;
  let people: People;
  let imported: Imported;

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    world = await realWorld(db);
    await turnOn(world);
    ({ disconnect } = await connectOwner(db));
    people = peopleOf(db, world.A);
    imported = await importedBy(db, world, people);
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

  const running = async () => {
    const reversalId = await imported.prepared(imported.revision);
    await imported.confirm(reversalId);

    return reversalId;
  };

  const threeValues = async () => {
    await people.record("person", null, ANA);
    await imported.wrote(
      await imported.writes.field(ANA, "city", text("Berlin")),
      await imported.writes.field(ANA, "employer", text("North")),
      await imported.writes.field(ANA, "job", text("Guide")),
    );

    return await running();
  };

  const stored = async (reversalId: string) => ({
    attempt: await recordOf(db, REVERSALS, "reversal_id = $1", [reversalId]),
    outcomes: await recordOf(
      db,
      RESULTS,
      "reversal_id = $1 order by t.item_no",
      [reversalId],
    ),
    people: await people.snapshot(),
    history: await people.history(ANA),
  });

  const forget = async (key: string) => {
    await withoutTriggers(db, [EARLIER], async () => {
      await db.query(
        `delete from ${EARLIER} p using public.imports_migration_import_effects e
          where p.import_id = $1 and e.import_id = p.import_id and e.row_number = p.row_number
            and e.ordinal = p.ordinal and e.kind = $2`,
        [imported.id, key],
      );
    });
  };

  it("nobody corrects anything while no owner is connected", async () => {
    const reversalId = await threeValues();
    const now = await stored(reversalId);
    await disconnect();

    await expect(imported.page(reversalId)).resolves.toMatchObject({
      interrupted: "paused",
      examined: null,
    });
    await expect(stored(reversalId)).resolves.toEqual(now);
  });

  it("gets each change with who confirmed it, who acts and what stood before", async () => {
    await people.record("person", null, ANA);
    const kyiv = await people.write(ANA, "city", text("Kyiv"));
    const camp = await people.write(ANA, "tag", tagSet("camp"));
    const home = await people.add(ANA, "address", { field: "address" });
    await people.end(ANA, home.id, "2026-10-31");
    const reopened = await people.end(ANA, home.id, null);
    const phone = await imported.writes.mainContact(ANA, "phone");
    const address = await imported.writes.address(ANA, home.id);
    await imported.wrote(
      await imported.writes.field(ANA, "city", text("Berlin")),
      await imported.writes.tags(ANA, "camp", "choir"),
      ...phone.effects,
      ...address.effects,
    );
    const reversalId = await running();

    const { rows } = await db.query(
      `select c.complete, c.change from ${REVERSALS} a
        cross join lateral tenant_guard.reversal_changes(a, array(
          select i from ${ITEMS} i where i.reversal_id = a.reversal_id and i.bucket = 'now' order by i.item_no), $2, 7) c
        where a.reversal_id = $1`,
      [reversalId, DELIVERY],
    );

    const changes = new Map(
      changesSchema
        .parse(rows)
        .map(({ complete, change }) => [change.target, { complete, change }]),
    );

    const [attempt] = await recordOf(db, REVERSALS, "reversal_id = $1", [
      reversalId,
    ]);

    const who = {
      origin: "import_reversal",
      import_id: imported.id,
      reversal_id: reversalId,
      record_id: ANA,
      confirmed_by: attempt?.confirmed_by,
      acting_user: attempt?.acting_user,
      acting_profile: attempt?.acting_profile,
      acting_assignment: attempt?.acting_assignment,
      dispatch_id: DELIVERY,
      generation: 2,
      token: 7,
    };

    expect([...changes.keys()].toSorted()).toEqual([
      "address",
      "contact",
      "field",
      "tags",
    ]);
    expect(changes.get("field")).toMatchObject({
      complete: true,
      change: {
        ...who,
        field_key: "city",
        before: {
          state: "value",
          type: "text",
          value: "Kyiv",
          write_id: kyiv.write_id,
        },
      },
    });
    expect(changes.get("tags")).toMatchObject({
      complete: true,
      change: {
        ...who,
        before: {
          state: "value",
          type: "tag_set",
          value: '["camp"]',
          write_id: camp.write_id,
        },
      },
    });
    expect(changes.get("contact")).toMatchObject({
      complete: true,
      change: {
        ...who,
        item_id: phone.id,
        main: {
          write_id: phone.effects[1]?.write_id,
          before: { state: "absent" },
        },
      },
    });
    expect(changes.get("address")).toMatchObject({
      complete: true,
      change: {
        ...who,
        item_id: address.id,
        ended: [
          {
            item_id: home.id,
            write_id: address.effects[1]?.write_id,
            before: { state: "null", write_id: reopened.write_id },
          },
        ],
      },
    });
  });

  it("names who confirmed and who acts in the history of the person", async () => {
    const reversalId = await threeValues();
    await imported.all(reversalId);
    const { user } = world.staffOf(world.A);

    expect((await people.history(ANA)).slice(-3)).toEqual(
      Array.from({ length: 3 }, () => ({
        what: "restored",
        origin: "import_reversal",
        actor_id: user,
        confirmed_by: user,
      })),
    );
  });

  describe("an owner who can't go on", () => {
    it.each(["paused", "authority_lost"])(
      "leaves everything as it was, before the first change: %s",
      async (answer) => {
        const reversalId = await threeValues();
        const now = await stored(reversalId);
        await tell(db, "lock", answer);

        await expect(imported.page(reversalId)).resolves.toMatchObject({
          interrupted: answer,
        });
        await expect(stored(reversalId)).resolves.toEqual(now);

        await askAgain(db);
        await imported.all(reversalId);
        await expect(imported.outcomes(reversalId, ANA)).resolves.toEqual({
          "f/city": "restored",
          "f/employer": "restored",
          "f/job": "restored",
        });
      },
    );

    it.each(["paused", "authority_lost"])(
      "takes the whole page back, after two changes: %s",
      async (answer) => {
        const reversalId = await threeValues();
        const now = await stored(reversalId);
        await tell(db, 3, { answer });

        await expect(imported.page(reversalId)).resolves.toMatchObject({
          interrupted: answer,
        });
        await expect(stored(reversalId)).resolves.toEqual(now);

        const [first] = [await imported.page(reversalId, 2)];
        expect(first).toMatchObject({ interrupted: null, applied: 2 });
        await askAgain(db);
        await imported.all(reversalId);
        await expect(imported.left(reversalId)).resolves.toBe(0);
      },
    );
  });

  it.each<[string, Json]>([
    ["nothing", null],
    ["no answer", {}],
    ["a list", []],
    ["a word", "paused"],
    ["a pause with more in it", { answer: "paused", until: "tomorrow" }],
    ["no receipt", { answer: "applied", action: "restored" }],
    [
      "a receipt without an ID",
      { answer: "applied", action: "restored", receipt_id: "one" },
    ],
    [
      "another action",
      { answer: "applied", action: "removed", receipt_id: randomUUID() },
    ],
    [
      "something nobody asked for",
      {
        answer: "applied",
        action: "restored",
        receipt_id: randomUUID(),
        also: "archived",
      },
    ],
    ["no reason", { answer: "stays" }],
    ["a reason that lets it pass", { answer: "stays", code: "last_write" }],
    ["a reason for something else", { answer: "stays", code: "sent" }],
    ["an unknown reason", { answer: "stays", code: "busy" }],
    ["a reason with more in it", { answer: "stays", code: "edited", by: ANA }],
  ])("an owner who answers %s stops the page", async (_, answer) => {
    const reversalId = await threeValues();
    const now = await stored(reversalId);
    await tell(db, 2, answer);

    await expect(imported.page(reversalId)).rejects.toMatchObject(UNFIT);
    await expect(stored(reversalId)).resolves.toEqual(now);
  });

  it("an owner who does not say whether it holds the locks stops the page", async () => {
    const reversalId = await threeValues();
    const now = await stored(reversalId);
    await tell(db, "lock", "busy");

    await expect(imported.page(reversalId)).rejects.toMatchObject({
      code: "22023",
      message:
        "imports: the owner does not say whether it holds the corrections",
    });
    await expect(stored(reversalId)).resolves.toEqual(now);
  });

  it("one receipt never stands for two corrections", async () => {
    const reversalId = await threeValues();
    await imported.page(reversalId, 1);
    const now = await stored(reversalId);

    await tell(db, 2, {
      answer: "applied",
      action: "restored",
      receipt_id: now.outcomes[0]?.receipt_id ?? null,
    });

    await expect(imported.page(reversalId)).rejects.toMatchObject({
      code: "23505",
      constraint: "imports_migration_reversal_outcomes_receipt_idx",
    });
    await expect(stored(reversalId)).resolves.toEqual(now);
  });

  describe("an earlier value that is no longer stored", () => {
    it.each([
      [
        "field_filled",
        "restored",
        async () => [await imported.writes.field(ANA, "city", text("Berlin"))],
      ],
      [
        "tags_changed",
        "restored",
        async () => [await imported.writes.tags(ANA, "camp")],
      ],
      [
        "contact_made_main",
        "removed",
        async () => (await imported.writes.mainContact(ANA, "phone")).effects,
      ],
      [
        "address_ended",
        "removed",
        async () => {
          const { id } = await people.add(ANA, "address", { field: "address" });

          return (await imported.writes.address(ANA, id)).effects;
        },
      ],
    ])(
      "stops the page even if the owner says it was put back: %s",
      async (kind, action, write: () => Promise<readonly JsonObject[]>) => {
        await people.record("person", null, ANA);
        await imported.wrote(...(await write()));
        const reversalId = await running();
        await forget(kind);
        const now = await stored(reversalId);
        await expect(imported.page(reversalId)).rejects.toThrow(
          "people_owner: nobody says what stood before",
        );

        await tell(db, 1, {
          answer: "applied",
          action,
          receipt_id: randomUUID(),
        });

        await expect(imported.page(reversalId)).rejects.toMatchObject(GONE);
        await expect(stored(reversalId)).resolves.toEqual(now);
      },
    );

    it("is no fault when the person was erased", async () => {
      const reversalId = await threeValues();
      await people.erase(ANA);
      await forget("field_filled");
      await imported.all(reversalId);

      await expect(imported.outcomes(reversalId, ANA)).resolves.toEqual({
        "f/city": "erased",
        "f/employer": "erased",
        "f/job": "erased",
      });
    });
  });

  describe("a page", () => {
    const family = async () => {
      const ana = await imported.writes.person(ANA);
      const ben = await imported.writes.person(BEN);
      const household = await imported.writes.household(ANA);

      const links = [
        await imported.writes.link(ANA, household.id),
        await imported.writes.link(BEN, household.id),
      ];

      await people.record("person", null, CEM);
      await imported.wrote(
        ...ana.effects,
        ...ben.effects,
        ...household.effects,
        ...links.flatMap(({ effects }) => effects),
        await imported.writes.field(CEM, "city", text("Berlin")),
      );

      return await running();
    };

    it("takes values, details and links first, then people, then households", async () => {
      const reversalId = await family();
      await people.write(CEM, "city", text("Kyiv"));
      const pages = await imported.all(reversalId, 2);

      expect(
        pages.map(({ last_rank: rank, examined, applied }) => [
          rank,
          examined,
          applied,
        ]),
      ).toEqual([
        [1, 2, 2],
        [2, 2, 1],
        [3, 2, 2],
      ]);
      await expect(
        recordOf(db, REVERSALS, "reversal_id = $1", [reversalId]),
      ).resolves.toMatchObject([{ examined: 6, applied: 5, skipped: 1 }]);
    });

    it("stops when nothing is left", async () => {
      const reversalId = await threeValues();
      await imported.all(reversalId);

      await expect(imported.page(reversalId)).rejects.toMatchObject({
        code: "55000",
        message: "imports: no correction of this attempt is left",
      });
    });

    it("waits when a correction belongs to an owner who corrects nothing yet", async () => {
      const reversalId = await threeValues();

      await withoutTriggers(db, [ITEMS, REVERSALS], async () => {
        await db.query(
          `insert into ${ITEMS} (tenant_id, environment, import_id, reversal_id, item_no, page_key, family, bucket,
             reason, action, empties, work_rank, covered, external_id, retention_class)
           select tenant_id, environment, import_id, reversal_id, 4, gen_random_uuid(), 'website', 'now', 'trash',
                  'trash', false, 1, 1, gen_random_uuid(), 'run_evidence' from ${REVERSALS} where reversal_id = $1`,
          [reversalId],
        );
        await db.query(
          `update ${REVERSALS} set total = total + 1, effects = effects + 1, ready = ready + 1, trashes = trashes + 1
            where reversal_id = $1`,
          [reversalId],
        );
      });

      const now = await stored(reversalId);

      await expect(imported.page(reversalId)).resolves.toMatchObject({
        interrupted: "paused",
      });
      await expect(stored(reversalId)).resolves.toEqual(now);
      await expect(imported.page(reversalId, 3)).resolves.toMatchObject({
        interrupted: null,
        applied: 3,
      });
    });

    it.each([1, 2, 1000])(
      "is prepared alike in steps of %i, also with later values on a new person",
      async (size) => {
        const { effects } = await imported.writes.person(BEN);
        const phone = await imported.writes.mainContact(BEN, "phone");
        await people.record("person", null, ANA);
        await people.record("person", null, CEM);

        await imported.wrote(
          await imported.writes.field(ANA, "city", text("Berlin")),
          ...effects,
          ...phone.effects,
          await imported.writes.field(BEN, "city", text("Berlin")),
          await imported.writes.tags(BEN, "camp"),
          await imported.writes.field(CEM, "city", text("Berlin")),
        );
        const reversalId = await imported.prepared(imported.revision, size);

        await expect(
          recordOf(db, ITEMS, "reversal_id = $1 order by t.item_no", [
            reversalId,
          ]),
        ).resolves.toMatchObject([
          { row_number: 2, ordinal: 1, covered: 1, action: "restore" },
          { row_number: 2, ordinal: 2, covered: 5, action: "archive_person" },
          { row_number: 2, ordinal: 7, covered: 1, action: "restore" },
        ]);
        await expect(
          recordOf(db, REVERSALS, "reversal_id = $1", [reversalId]),
        ).resolves.toMatchObject([{ state: "prepared", total: 3, effects: 7 }]);
      },
    );
  });

  it("only the guarded role may call the step, and nobody through a definer", async () => {
    const { rows } = await db.query(
      `select p.proname as name, p.prosecdef as definer, p.proowner::regrole::text as owner, p.proconfig as config,
              (select jsonb_agg(a.grantee::regrole::text order by 1) from aclexplode(p.proacl) a
                where a.grantee <> p.proowner) as open_to
         from pg_proc p where p.pronamespace = 'tenant_guard'::regnamespace and p.proname = any ($1) order by 1`,
      [STEP],
    );

    expect(rows).toEqual(
      STEP.map((name) => ({
        name,
        definer: false,
        owner: "postgres",
        config: [
          'search_path=""',
          ...(LOOKED_UP_IN_ORDER.has(name)
            ? ["enable_sort=off", "jit=off"]
            : []),
        ],
        open_to: ["tenant_guard"],
      })),
    );
  });
});
