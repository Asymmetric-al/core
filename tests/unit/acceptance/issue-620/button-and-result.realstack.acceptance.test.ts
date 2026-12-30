import { randomUUID } from "node:crypto";
import * as pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { startWords } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { stage, toReview, turnOn } from "../issue-2557/harness";
import { realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { addPerson } from "../issue-2569/live-people";
import {
  boundSources,
  COLUMNS as NAMED,
  directory,
  FIELDS,
  fileOf,
  SOURCE_FIELD,
} from "../issue-2569/people";
import { DONORS, OUTCOMES, STAGED, valueOf } from "./harness";
import { liveImport, mayDecide, runImport } from "./live-import";
import type { LiveImport } from "./live-import";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const SOURCE = { name: "Old system" };
const SEEDS = 50;
const BATCHES = [1, 2, 3, 4, 5];
const LONG = 180_000;
const NO_NUMBER = "Add or update people you can access";

const NAMES = ["Ana", "Zo\u00E9", "Zoe\u0301", "Luis"];
const HOME = ["home@example.org", "Home@Example.org"];
const OFFICE = ["caf\u00E9@example.org", "cafe\u0301@example.org"];
const EMAILS = [...HOME, ...OFFICE, ""];
const SOURCE_IDS = ["", "D-1", "\u00C9-2", "E\u0301-2"];
const PHONES = ["", "555 0101", "555 0102"];
const HEADER = "First name,Last name,Email,Phone";
const CHOICES = ["add_as_new", "use_match", "leave_out"];

const COLUMNS = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, field: "email" },
  { column: 4, field: "phone", rules: { country: "US" } },
];

const WITH_SOURCE = [...COLUMNS, { column: 5, field: SOURCE_FIELD }];

const luck = (seed: number) => {
  let state = seed;

  const below = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647;

    return state % limit;
  };

  return {
    below,
    oneOf: (from: readonly string[]) => from[below(from.length)] ?? "",
  };
};

type Luck = ReturnType<typeof luck>;

const plannedRows = z.array(
  z.object({
    row: z.number(),
    planned: z.string(),
    people: z.array(z.string()).nullable(),
  }),
);

const count = z.object({
  added: z.number(),
  updated: z.number(),
});

describe.skipIf(!ADMIN_URL)(
  "#620 the button says how many people an import adds and updates",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterEach(async () => {
      await db.query("rollback");
    });

    afterAll(async () => {
      await db.end();
    });

    const donors = async ({ A }: RealWorld) =>
      z
        .number()
        .parse(
          await valueOf(
            db,
            `select count(*)::int as value from ${DONORS} where tenant_id = $1`,
            [A],
          ),
        );

    const promised = async ({ s }: LiveImport, importId: string) => {
      const answer = await s.queries.readImport(s.caller(), importId);

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      return answer.confirm;
    };

    const decideSome = async (
      { s }: LiveImport,
      importId: string,
      { oneOf, below }: Luck,
    ) => {
      const rows = plannedRows.parse(
        await valueOf(
          db,
          `select jsonb_agg(jsonb_build_object('row', row_number, 'planned', planned, 'people', case when cardinality(fitted_record_ids) > 1 then fitted_record_ids end) order by row_number) as value
             from ${STAGED} where import_id = $1`,
          [importId],
        ),
      );

      for (const { row, planned, people } of rows) {
        if (planned === "needs_decision") {
          const choice = oneOf(CHOICES);
          const recordId = people?.[below(people.length)];

          await mayDecide(s, importId, {
            row,
            choice,
            ...(choice === "use_match" &&
              recordId !== undefined && { recordId }),
          });
        }
      }
    };

    const came = async (importId: string) =>
      count.parse(
        await valueOf(
          db,
          `select jsonb_build_object(
                    'added', count(*) filter (where o.outcome = 'added'),
                    'updated', count(distinct s.record_id) filter (where o.outcome = 'filled_in' or o.saved_with_kept)) as value
             from ${OUTCOMES} o
             join ${STAGED} s on s.import_id = o.import_id and s.row_number = o.row_number
            where o.import_id = $1`,
          [importId],
        ),
      );

    it(
      "counts new people once with random names, IDs, repeated rows and holder choices",
      async () => {
        for (let seed = 1; seed <= 20; seed += 1) {
          await db.query("begin");
          const world = await realWorld(db);
          await turnOn(world);
          const bound = boundSources();
          const s = stage(world, undefined, bound);
          s.offer(FIELDS);
          directory(s);
          const chance = luck(seed * 7919);

          const people = Array.from({ length: 2 + chance.below(6) }, (_, i) => {
            const name = chance.oneOf(NAMES);
            const sourceId = i < 2 ? `D-${i}` : chance.oneOf(SOURCE_IDS);

            return [name, "Liu", chance.oneOf(HOME), sourceId].join(",");
          });

          const content = fileOf(
            ...people,
            people[chance.below(people.length)] ?? "",
          );

          const { id } = await toReview(s, content, 1, NAMED, SOURCE);

          const page = await s.queries.readRows(s.caller(), {
            importId: id,
            planRevision: 1,
            group: "needs_decision",
          });

          if (page.outcome === "refused") {
            throw new Error(page.code);
          }

          const chosen = page.rows[chance.below(page.rows.length)];

          if (!chosen?.sharedAddress) {
            throw new Error(content);
          }

          await expect(
            s.commands.decideHolder(s.caller(), {
              importId: id,
              planRevision: 1,
              operationId: randomUUID(),
              row: chosen.row,
              keepsAddress: true,
              seenAddress: chosen.sharedAddress.seen,
            }),
          ).resolves.toMatchObject({ outcome: "recorded" });
          const live = { s, bound };
          const said = await promised(live, id);
          await runImport(world, live, id);
          const { added, updated } = await came(id);
          expect(said, content).toBe(startWords(added, updated));
          expect(s.people.size, content).toBe(added);
          expect(s.addedWithout.size, content).toBe(added - 1);
          await db.query("rollback");
        }
      },
      LONG,
    );

    const randomFile = ({ below, oneOf }: Luck, hasSource: boolean) => {
      const rows = Array.from({ length: 2 + below(5) }, () =>
        [
          oneOf(NAMES),
          "Reyes",
          oneOf(EMAILS),
          oneOf(PHONES),
          ...(hasSource ? [oneOf(SOURCE_IDS)] : []),
        ].join(","),
      );

      return [hasSource ? `${HEADER},Donor ID` : HEADER, ...rows].join("\n");
    };

    const someoneKnown = async (world: RealWorld, { below, oneOf }: Luck) => {
      for (const [name, emails] of [
        ["Ana Reyes", HOME],
        ["Zo\u00E9 Reyes", OFFICE],
      ] as const) {
        if (below(2) === 0) {
          await addPerson(db, world.A, {
            name,
            email: oneOf(emails),
            phone: below(3) === 0 ? "555 0109" : null,
          });
        }
      }
    };

    it.each(BATCHES)(
      "brings in as many people as promised, or promises no number in batch %i",
      async (batch) => {
        const files = [];

        for (let seed = batch; seed <= SEEDS; seed += BATCHES.length) {
          await db.query("begin");
          const chance = luck(seed * 7919);
          const world = await realWorld(db);
          await turnOn(world);
          await someoneKnown(world, chance);

          const hasSource = chance.below(3) > 0;
          const live = liveImport(db, world, { hasSource });

          for (const time of ["first", "second"]) {
            const content = randomFile(chance, hasSource);

            const { id } = await toReview(
              live.s,
              content,
              1,
              hasSource ? WITH_SOURCE : COLUMNS,
              hasSource ? SOURCE : undefined,
            );

            await decideSome(live, id, chance);
            const said = await promised(live, id);

            if (said !== undefined) {
              const before = await donors(world);
              await runImport(world, live, id);
              const { added, updated } = await came(id);

              files.push({
                file: `seed ${seed}, ${time} file: ${content}`,
                said,
                came: startWords(added, updated),
                isStored: (await donors(world)) === before + added,
              });
            }
          }

          await db.query("rollback");
        }

        for (let seed = batch; seed <= 10; seed += BATCHES.length) {
          await db.query("begin");
          const world = await realWorld(db);
          const chance = luck(seed * 4327);
          await turnOn(world);
          const email = chance.oneOf(EMAILS.slice(0, 4));
          await addPerson(db, world.A, {
            name: "David Reyes",
            email,
            phone: null,
          });
          const live = liveImport(db, world, { hasSource: true });

          const content = [
            `${HEADER},Donor ID`,
            ...Array.from({ length: 2 + chance.below(2) }, (_, i) =>
              [
                chance.oneOf(NAMES),
                "Reyes",
                email,
                chance.oneOf(PHONES),
                `P-${i}`,
              ].join(","),
            ),
          ].join("\n");

          const { id, plan } = await toReview(
            live.s,
            content,
            1,
            WITH_SOURCE,
            SOURCE,
          );

          for (let row = 2; row < (plan?.rows ?? 0) + 2; row += 1) {
            await expect(
              mayDecide(live.s, id, { row, choice: "add_as_new" }),
            ).resolves.toBe(true);
          }

          const said = await promised(live, id);
          expect(said, content).toBe(NO_NUMBER);
          const before = await donors(world);
          await runImport(world, live, id);
          const { added, updated } = await came(id);
          files.push({
            file: content,
            said,
            came: startWords(added, updated),
            isStored: (await donors(world)) === before + added,
          });
          await db.query("rollback");
        }

        const numbered = files.filter(({ said }) => said !== NO_NUMBER);
        const perBatch = SEEDS / BATCHES.length;

        expect(files.filter(({ isStored }) => !isStored)).toEqual([]);
        expect(numbered.filter(({ said, came: now }) => said !== now)).toEqual(
          [],
        );
        expect(numbered.length).toBeGreaterThan(perBatch);
        expect(files.length - numbered.length).toBeGreaterThan(perBatch / 10);
      },
      LONG,
    );
  },
);
