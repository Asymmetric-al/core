import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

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

import type { ReviewCaller } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { reversalItemsAnswer } from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import { FAMILY_REASONS } from "../../../../packages/api/src/admin/imports-migration/reversal-families";
import {
  RECORD_FAMILIES,
  REVERSAL_BUCKETS,
} from "../../../../packages/api/src/admin/imports-migration/reversal-groups";
import { createReversalQueries } from "../../../../packages/api/src/admin/imports-migration/reversal-queries";
import type { ItemsPage } from "../../../../packages/api/src/admin/imports-migration/reversal-queries";
import { REVERSAL_ACTIONS } from "../../../../packages/api/src/admin/imports-migration/reversal-words";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { openImportReversal } from "../../../../packages/api/src/identity/tenant-guard";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { giveImportRights } from "../issue-2543/import-rights";
import { clientOf } from "../issue-2547/harness";
import {
  addMember,
  assignmentOf,
  committedRows,
  realWorld,
  removeWorld,
  withoutTriggers,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { prepareStage, REVERSE } from "../issue-2586/prepare-stage";
import type { PrepareStage } from "../issue-2586/prepare-stage";
import {
  IMPORTS,
  ITEMS,
  personAt,
  REVERSAL_TABLES,
  seedEffects,
  wrote,
} from "../issue-2586/stored-reversals";
import { WORKING_OWNERS, WORKING_ROUTES } from "./owners";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const seen = (label: string) => ({ sight: "seen", label, now: [] }) as const;

const HIDDEN = { sight: "hidden" } as const;

const ruleSchema = z.array(z.object({ name: z.string(), rule: z.string() }));

const placeSchema = z.array(
  z.object({
    family: z.string(),
    bucket: z.string(),
    reason: z.string(),
    actions: z.array(z.string()),
  }),
);

const pageSchema = z.object({
  items: reversalItemsAnswer.shape.rows,
  next: z.string().nullable(),
});

const inOrder = (words: readonly string[]) =>
  words.toSorted((one, other) => one.localeCompare(other));

const wordsIn = (rule: string) => [
  ...new Set(
    [...rule.matchAll(/'([a-z_]+)'::text/g)].map(([, word = ""]) => word),
  ),
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2589: the migrate job supplies the admin database URL for the prepared page",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2589 reading a prepared page on a real database",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const worlds: RealWorld[] = [];
    const counted: Record<string, number>[] = [];
    let world: RealWorld;
    let r: PrepareStage;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      counted.push(await committedRows(db));
      world = await realWorld(db, { commits: true });
      worlds.push(world);
      r = await prepareStage(world);
      r.s.answers.sight = (id) => seen(`Person ${id.slice(0, 8)}`);
    });

    afterEach(async () => {
      for (const each of worlds.splice(0)) {
        await removeWorld(db, each);
      }

      const left = await committedRows(db);

      if (!isDeepStrictEqual(left, counted.at(-1))) {
        throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
      }
    });

    afterAll(async () => {
      await db.end();
    });

    const queries = () =>
      createReversalQueries({
        people: {
          ...WORKING_OWNERS.people,
          inspect: async () =>
            await Promise.reject(new Error("A read asked about the changes")),
        },
        owners: r.s.owners,
        routes: WORKING_ROUTES,
        access: r.s.ports.access,
        openReversal: (person) =>
          openImportReversal(person, clientOf(world.work)),
      });

    const summary = async (id: string, caller: ReviewCaller = r.s.caller()) => {
      const answer = await queries().summary(caller, id, { hidden: false });

      return answer.outcome === "refused" ? answer.code : answer.shown;
    };

    const items = async (
      id: string,
      query: Readonly<Record<string, string>> = {},
      { caller = r.s.caller(), hidden = false } = {},
    ) => {
      const [attempt] = await r.attempts(id);

      const page = await queries().items(
        caller,
        {
          importId: id,
          reversalId: attempt?.reversal_id ?? "",
          version: attempt?.version ?? 1,
          ...query,
        },
        { hidden },
      );

      return page.outcome === "refused" ? page.code : page;
    };

    const everyItem = async (id: string) => {
      const found: ItemsPage["items"][number][] = [];
      let after: string | null = "";

      while (after !== null) {
        const page: Awaited<ReturnType<typeof items>> = await items(
          id,
          after === "" ? {} : { after },
        );

        const { items: shown, next } = pageSchema.parse(page);
        found.push(...shown);
        after = next;
      }

      return found;
    };

    const withEverything = async () => {
      r.people.know("Ben", { employer: "Southside", tag: "Choir" });

      const id = await r.imported([
        {
          first_name: "Ana",
          household: "H1",
          second: "Dee",
          no_mail: "yes",
          opted_in: "2026-01-05",
        },
        { first_name: "Ben", employer: "Northside", phone: "555-0100" },
      ]);

      return id;
    };

    const alone = async (
      ...rights: Parameters<typeof giveImportRights>[3] & object
    ): Promise<ReviewCaller> => {
      const member = await addMember(db, world.A);
      await giveImportRights(db, member.user, world.A, rights);

      const { rows } = await db.query(
        "select id from public.profiles where user_id = $1",
        [member.user],
      );

      const [profile] = z.array(z.object({ id: z.string() })).parse(rows);
      const personId = identifier(profile?.id ?? randomUUID());

      for (const right of rights) {
        r.s.permissions.grant(personId, right, { tenantId: world.A });
      }

      return {
        ...r.s.caller(),
        subject: { tenantId: identifier(world.A), personId },
        assignment: assignmentOf(member),
      };
    };

    it("takes families, groups, reasons and actions exactly as the database stores them", async () => {
      const { rows } = await db.query(
        `select conname as name, pg_get_expr(conbin, conrelid) as rule
           from pg_constraint where conrelid = $1::regclass and contype = 'c'`,
        [ITEMS],
      );

      const rules = new Map(
        ruleSchema
          .parse(rows)
          .map(({ name, rule }) => [
            name.replace("imports_migration_reversal_items_", ""),
            rule,
          ]),
      );

      const fits = rules.get("fitting_reason_check") ?? "false";
      const words = wordsIn(fits);
      const buckets = wordsIn(rules.get("bucket_check") ?? "");
      const actions = wordsIn(rules.get("action_check") ?? "");

      const { rows: allowed } = await db.query(
        `select family, bucket, reason,
                coalesce(array_agg(action order by action) filter (where action is not null), '{}') as actions
           from unnest($1::text[]) as f (family)
          cross join unnest($2::text[]) as b (bucket)
          cross join unnest($1::text[]) as r (reason)
          cross join unnest($3::text[] || null::text) as a (action)
          where (bucket = 'now') = (action is not null) and ${fits}
          group by family, bucket, reason`,
        [words, buckets, actions],
      );

      const placed = placeSchema
        .parse(allowed)
        .map(({ family, bucket, reason }) => `${family} ${bucket} ${reason}`);

      expect(inOrder(buckets)).toEqual(inOrder(REVERSAL_BUCKETS));
      expect(inOrder(actions)).toEqual(inOrder(REVERSAL_ACTIONS));
      expect(placed.length).toBeGreaterThan(30);
      expect(inOrder(placed)).toEqual(
        inOrder(
          RECORD_FAMILIES.flatMap((family) =>
            REVERSAL_BUCKETS.flatMap((bucket) =>
              FAMILY_REASONS[family][bucket].map(
                (reason) => `${family} ${bucket} ${reason}`,
              ),
            ),
          ),
        ),
      );
    });

    it("shows everything the import changed once, in groups that add up to its counts", async () => {
      const id = await withEverything();
      r.state.check = (unit) =>
        unit.target === "contact"
          ? { answer: "stays", code: "sent" }
          : { answer: "passes" };
      await r.prepare(id);

      const stored = await r.items(id);
      const before = await committedRows(db);
      const shown = await summary(id);
      const found = await everyItem(id);

      expect(shown).toMatchObject({
        state: "prepared",
        label: { code: "prepared", label: "Reversal prepared" },
        counts: { total: stored.length },
      });
      expect(found).toHaveLength(stored.length);

      for (const bucket of REVERSAL_BUCKETS) {
        const count = stored.filter((item) => item.bucket === bucket).length;

        expect(found.filter((item) => item.bucket === bucket)).toHaveLength(
          count,
        );
        expect(shown).toMatchObject({
          counts: {
            groups: expect.arrayContaining([
              expect.objectContaining({ bucket, count }),
            ]) as unknown,
          },
        });
      }

      expect(found.map(({ reason }) => reason)).toEqual(
        expect.arrayContaining([
          "We never remove restrictions or opt-outs.",
          "We keep the proof of this opt-in.",
          "A receipt or message went there.",
        ]),
      );
      await expect(committedRows(db)).resolves.toEqual(before);
    });

    it("counts the same for a person who sees no record, and shows that person no item", async () => {
      const id = await withEverything();
      await r.prepare(id);
      const all = await summary(id);
      r.s.answers.sight = () => HIDDEN;

      await expect(summary(id)).resolves.toEqual(all);
      await expect(items(id)).resolves.toMatchObject({ items: [], next: null });
    });

    it("gives a person with Reverse alone the page and nothing else of the import", async () => {
      const id = await withEverything();
      await r.prepare(id);
      const caller = await alone(REVERSE);

      await expect(summary(id, caller)).resolves.toMatchObject({
        state: "prepared",
        revision: expect.any(Number) as unknown,
        offers: { items: true, confirm: true },
      });
      await expect(items(id, {}, { caller })).resolves.toMatchObject({
        outcome: "found",
      });
    });

    it("gives a person who follows along the counts, and refuses the items", async () => {
      const id = await withEverything();
      await r.prepare(id);
      const caller = await alone("imports.view");

      const readsImport = {
        ...caller,
        client: r.s.caller().client,
      };

      await expect(summary(id, readsImport)).resolves.toMatchObject({
        counts: { total: expect.any(Number) as unknown },
        offers: { prepare: false, items: false },
      });
      await expect(items(id, {}, { caller })).resolves.toBe("access_refused");
    });

    it("answers an unknown import, one of another ministry and one of the other environment the same", async () => {
      const id = await withEverything();
      await r.prepare(id);
      const other = r.s.caller(world.B);
      r.s.permissions.grant(world.personOf(world.B), REVERSE, {
        tenantId: world.B,
      });

      const answers = async (importId: string, caller = r.s.caller()) => [
        await summary(importId, caller),
        await items(id, { importId }, { caller }),
        await items(id, { importId }, { caller, hidden: true }),
      ];

      const nothing = Array.from({ length: 3 }, () => "import_not_found");

      await expect(answers(randomUUID())).resolves.toEqual(nothing);
      await expect(answers(id, other)).resolves.toEqual(nothing);

      const switchEnvironment = async () => {
        await db.query("begin");
        await withoutTriggers(db, [IMPORTS], async () => {
          await db.query("set local session_replication_role = replica");
          await db.query(
            `update ${IMPORTS} set environment = case environment when 'preview' then 'production' else 'preview' end
              where id = $1`,
            [id],
          );
          await db.query("set local session_replication_role = origin");
        });
        await db.query("commit");
      };

      await switchEnvironment();

      try {
        await expect(summary(id)).resolves.toBe("import_not_found");
      } finally {
        await switchEnvironment();
      }
    });

    it("reaches the visible items behind more than 1,000 hidden ones, and stores nothing", async () => {
      const id = await withEverything();

      const people = Array.from({ length: 1101 }, (_, index) =>
        personAt(index + 1),
      );

      await db.query("begin");
      await seedEffects(
        db,
        id,
        people.map((person, index) => ({
          row: index + 2,
          effects: [wrote(person, "city")],
        })),
      );
      await db.query("commit");
      await r.prepare(id);
      const visible = new Set(people.slice(-60));
      r.s.answers.sight = (person) =>
        visible.has(person) ? seen(person) : HIDDEN;

      const stored = async () => {
        const counts: string[] = [];

        for (const table of REVERSAL_TABLES) {
          const { rows } = await db.query(
            `select count(*)::int as count from ${table}`,
          );

          counts.push(JSON.stringify(rows));
        }

        return counts;
      };

      const before = await stored();
      const found = await everyItem(id);

      expect(found.map(({ record }) => record)).toEqual([...visible]);
      await expect(stored()).resolves.toEqual(before);
    });

    it("filters in the database and starts again after a new page was prepared", async () => {
      const id = await withEverything();
      await r.prepare(id);
      const [first] = await r.attempts(id);

      await expect(
        items(id, { family: "protections", bucket: "stays" }),
      ).resolves.toMatchObject({
        items: [
          { reason: "We keep the proof of this opt-in." },
          { reason: "We never remove restrictions or opt-outs." },
        ],
      });

      await expect(
        items(id, { version: String((first?.version ?? 1) + 1) }),
      ).resolves.toBe("changed_elsewhere");
    });

    it("marks prepared imports of a whole list with one reading", async () => {
      const id = await withEverything();
      const other = await r.imported([{ first_name: "Cleo" }]);
      await r.prepare(id);

      await expect(
        queries().labels(r.s.caller(), [id, other, randomUUID()]),
      ).resolves.toEqual(
        new Map([[id, { code: "prepared", label: "Reversal prepared" }]]),
      );
    });
  },
);
