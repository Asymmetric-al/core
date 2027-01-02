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

import {
  excludedUnit,
  PASS_CODES,
  STAY_CODES,
} from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import type {
  ReversalCheck,
  ReversalUnit,
} from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import { REVERSAL_STATES } from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import { abandonCode } from "../../../../packages/api/src/admin/imports-migration/reversal-job-records";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { change } from "../issue-2552/harness";
import { readImport } from "../issue-2557/harness";
import { failingOnce } from "../issue-2557/job-scenarios";
import {
  committedRows,
  realWorld,
  removeWorld,
  withoutTriggers,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { idOf } from "../issue-2568/known-people";
import { prepareStage } from "./prepare-stage";
import type { PrepareStage } from "./prepare-stage";
import {
  EARLIER,
  personAt,
  REVERSALS,
  seedEffects,
  wrote,
} from "./stored-reversals";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const passes: ReversalCheck = { answer: "passes" };

const placeOf = (unit: ReversalUnit) =>
  `${unit.target} ${"field_key" in unit ? unit.field_key : ""}`.trim();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2586: the migrate job supplies the admin database URL for the press and its job",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2586 Prepare reversal from the press to the stored list, on a real database",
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

    const filledIn = async () => {
      r.people.know("Ana");

      return await r.imported([
        { first_name: "Ana", employer: "Northside", tag: "Choir" },
      ]);
    };

    const NOTHING_ASKED = { asked: [], items: 0 };

    const endedAs = async (id: string) => {
      const [attempt] = await r.attempts(id);

      return {
        asked: r.asked,
        items: attempt?.counts?.total ?? 0,
        state: attempt?.state,
        code: attempt?.abandon_code,
      };
    };

    it("asks People about everything the import changed, once, and keeps each answer", async () => {
      r.people.know("Ben", {
        employer: "Southside",
        phone: "555-0100",
        street: "Old Road 9",
        tag: "Choir",
      });

      const { id } = await r.plan(
        [
          {
            first_name: "Ana",
            household: "H1",
            second: "Dee",
            no_mail: "yes",
            opted_in: "2026-01-05",
          },
          {
            first_name: "Ben",
            employer: "Northside",
            phone: "555-0199",
            phone_first: "yes",
            street: "New Street 1",
            current: "yes",
            tag: "Youth",
            list: "News",
          },
        ],
        { addressService: false },
      );

      await r.replacing(id, "employer");
      await r.run(id);
      const { effects } = await r.captured(id);
      const ana = r.added("Ana");

      r.state.check = (unit) => {
        if (unit.target === "person" && unit.record_id === ana) {
          return { answer: "stays", code: "gift" };
        }

        return unit.target === "field"
          ? { answer: "stays", code: "edited" }
          : passes;
      };

      const before = {
        record: await readImport(r.s, id),
        writes: r.s.crm.asked.length,
        people: r.s.asked.length,
      };

      const { reversalId, outcomes } = await r.prepare(id);

      expect(outcomes).toMatchObject([
        { outcome: "completed", replayed: true, next: "none" },
      ]);
      expect(r.questions).toEqual([
        {
          actingPerson: r.s.caller().subject,
          importId: id,
          reversalId,
        },
      ]);

      const [asked = []] = r.asked;

      expect(asked.map(placeOf).toSorted()).toEqual([
        "address address",
        "contact phone",
        "field employer",
        "household",
        "link",
        "link",
        "list list",
        "person",
        "person",
        "tags",
      ]);

      const [attempt] = await r.attempts(id);

      expect(attempt).toMatchObject({
        reversal_id: reversalId,
        state: "prepared",
        closed: null,
        counts: {
          total: 12,
          effects: effects.length,
          ready: 8,
          owner: 0,
          stays: 4,
          restores: 1,
          removals: 5,
          people: 1,
          households: 1,
        },
      });

      const items = await r.items(id);

      const itemsOf = (person: string) =>
        items
          .flatMap(({ target, reason, record_id: record }) =>
            record === person ? [`${target} ${reason}`] : [],
          )
          .toSorted();

      expect(itemsOf(ana)).toEqual([
        "household untouched",
        "kept evidence_kept",
        "kept never_removed",
        "link unused",
        "person gift",
      ]);
      expect(itemsOf(idOf("Ben"))).toEqual([
        "address unused",
        "contact unused",
        "field edited",
        "list unused",
        "tags last_write",
      ]);

      await expect(readImport(r.s, id)).resolves.toEqual(before.record);
      await expect(r.captured(id)).resolves.toMatchObject({ effects });
      expect(r.s.crm.asked).toHaveLength(before.writes);
      expect(r.s.asked).toHaveLength(before.people);
    });

    it("lets no earlier value leave the database", async () => {
      const marker = `m${randomUUID()}`;
      r.people.know("Ana", { employer: `${marker}-before` });

      const { id } = await r.plan([
        { first_name: "Ana", employer: `${marker}-after` },
      ]);

      await r.replacing(id, "employer");
      await r.run(id);
      await r.begin(id);
      const sent = structuredClone(r.box.events);
      const outcomes = await r.work();

      expect(r.asked.flat()).toMatchObject([
        { target: "field", before: { state: "value" } },
      ]);

      const told = JSON.stringify([
        sent,
        outcomes,
        r.asked,
        r.questions,
        r.reports.emitted,
        await world.work.requests(),
        await world.work.leases(),
        await r.attempts(id),
        await r.items(id),
      ]);

      expect(told).toContain(idOf("Ana"));
      expect(told).not.toContain(marker);
    });

    it("prepares an empty list for an import that changed nothing, and asks nobody", async () => {
      r.people.know("Ana");
      const { id } = await r.plan([{ first_name: "Ana", employer: "North" }]);
      r.s.crm.edit(idOf("Ana"), "employer", "South");
      await r.run(id);

      const { outcomes } = await r.prepare(id);

      expect(outcomes).toMatchObject([{ outcome: "completed", next: "none" }]);
      await expect(endedAs(id)).resolves.toEqual({
        ...NOTHING_ASKED,
        state: "prepared",
        code: null,
      });
    });

    it("goes on page by page until everything is asked once", async () => {
      const id = await filledIn();

      const people = Array.from({ length: 2001 }, (_, index) =>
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

      const { outcomes } = await r.prepare(id);

      expect(outcomes).toMatchObject([
        {
          outcome: "completed",
          result: { processed: 1000 },
          next: "dispatched",
        },
        {
          outcome: "completed",
          result: { processed: 1000 },
          next: "dispatched",
        },
        { outcome: "completed", result: { processed: 1 }, next: "none" },
      ]);
      expect(r.asked.map((units) => units.length)).toEqual([1000, 1000, 1]);
      expect(r.asked.flat().map((unit) => unit.record_id)).toEqual(people);
      await expect(r.attempts(id)).resolves.toMatchObject([
        { state: "prepared", counts: { total: 2001, ready: 2001 } },
      ]);
    });

    describe("a press", () => {
      it("starts one attempt and one job, however often it comes", async () => {
        const id = await filledIn();
        const operationId = randomUUID();
        const first = await r.press(id, { operationId });

        expect(first).toMatchObject({ state: "preparing", version: 1 });

        const known = {
          reversalId: "reversalId" in first ? first.reversalId : "",
          version: 1,
          state: "preparing",
          job: undefined,
        };

        await expect(r.press(id, { operationId })).resolves.toEqual(known);
        await expect(r.press(id)).resolves.toEqual(known);
        await expect(r.attempts(id)).resolves.toHaveLength(1);
      });

      it("opens what is prepared already", async () => {
        const id = await filledIn();
        const { reversalId } = await r.prepare(id);

        await expect(r.press(id)).resolves.toMatchObject({
          reversalId,
          state: "prepared",
          job: undefined,
        });
        expect(r.asked).toHaveLength(1);
      });

      it("is refused when the import changed since the page was read", async () => {
        const id = await filledIn();
        const { revision } = await readImport(r.s, id);

        await expect(
          r.press(id, { expectedRevision: revision + 1 }),
        ).resolves.toEqual({ outcome: "refused", code: "changed_elsewhere" });
        await expect(r.attempts(id)).resolves.toEqual([]);
      });

      it("knows no import that is not there, and none of another ministry", async () => {
        const id = await filledIn();
        const { revision: expectedRevision } = await readImport(r.s, id);
        const unknown = { outcome: "refused", code: "import_not_found" };

        r.s.permissions.grant(world.personOf(world.B), "imports.reverse", {
          tenantId: world.B,
        });

        const uses = r.s.permissions.uses.length;

        await expect(
          r.press(randomUUID(), { expectedRevision }),
        ).resolves.toEqual(unknown);
        await expect(
          r.press(id, { expectedRevision, caller: r.s.caller(world.B) }),
        ).resolves.toEqual(unknown);
        expect(r.s.permissions.uses).toHaveLength(uses);
        await expect(r.attempts(id)).resolves.toEqual([]);
      });

      it("is refused while rows are still being written", async () => {
        for (const name of ["Ana", "Ben"]) {
          r.people.know(name);
        }

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside" },
          { first_name: "Ben", employer: "Northside" },
        ]);

        await r.start(id);
        await r.writeOneRow();

        await expect(r.press(id)).resolves.toEqual({
          outcome: "refused",
          code: "reversal_still_writing",
        });
      });

      it("is refused while Import reversal is off for the ministry", async () => {
        const id = await filledIn();
        await change(world, world.A, "import_reversal", false);

        await expect(r.press(id)).resolves.toEqual({
          outcome: "refused",
          code: "import_reversal_off",
        });
      });
    });

    describe("a job", () => {
      it("ends the attempt when the person has lost the right in the meantime", async () => {
        const id = await filledIn();
        await r.begin(id);
        r.right.revoke();

        await expect(r.work()).resolves.toEqual([
          { outcome: "stopped", reason: "authority_lost" },
        ]);
        await expect(endedAs(id)).resolves.toEqual({
          ...NOTHING_ASKED,
          state: "preparing",
          code: "authority_lost",
        });
      });

      it("ends the attempt when Import reversal was switched off in the meantime", async () => {
        const id = await filledIn();
        await r.begin(id);
        await change(world, world.A, "import_reversal", false);

        await expect(r.work()).resolves.toEqual([
          { outcome: "stopped", reason: "import_reversal_off" },
        ]);
        await expect(endedAs(id)).resolves.toEqual({
          ...NOTHING_ASKED,
          state: "preparing",
          code: "import_reversal_off",
        });
      });

      it("stores nothing when the right ends while People is looking", async () => {
        const id = await filledIn();
        r.state.onInspect = async () => {
          r.right.revoke();
          await Promise.resolve();
        };

        const { outcomes } = await r.prepare(id);

        expect(outcomes).toEqual([
          { outcome: "stopped", reason: "authority_lost" },
        ]);
        await expect(r.attempts(id)).resolves.toMatchObject([
          { abandon_code: "authority_lost", counts: null },
        ]);
      });

      it("ends the attempt when the state before a change is gone", async () => {
        const id = await filledIn();
        await r.begin(id);
        await db.query("begin");
        await withoutTriggers(db, [EARLIER], async () => {
          await db.query(`delete from ${EARLIER} where import_id = $1`, [id]);
        });
        await db.query("commit");

        await expect(r.work()).resolves.toEqual([
          { outcome: "stopped", reason: "reversal_evidence_missing" },
        ]);
        await expect(endedAs(id)).resolves.toEqual({
          ...NOTHING_ASKED,
          state: "preparing",
          code: "evidence_unavailable",
        });
      });

      it("ends the attempt when the import went on, and a new press takes everything in", async () => {
        const names = ["Ana", "Ben"];

        for (const name of names) {
          r.people.know(name, { employer: "Southside" });
        }

        const { id } = await r.plan(
          names.map((name) => ({ first_name: name, employer: "Northside" })),
        );

        await r.replacing(id, "employer");
        await r.start(id);
        await r.writeOneRow();
        r.s.take("imports.replace_values");
        await r.writeRowByRow();

        const first = await r.begin(id);
        r.giveReplace();
        await r.goOn(id);
        await r.writeRowByRow();

        await expect(r.work()).resolves.toEqual([
          { outcome: "stopped", reason: "reversal_out_of_date" },
        ]);
        expect(r.asked).toEqual([]);
        await expect(r.attempts(id)).resolves.toMatchObject([
          { reversal_id: first, abandon_code: "superseded" },
        ]);

        const { reversalId } = await r.prepare(id);

        expect(reversalId).not.toBe(first);
        expect(r.asked.flat().map((unit) => unit.record_id)).toEqual(
          names.map(idOf).toSorted(),
        );
        await expect(r.attempts(id)).resolves.toMatchObject([
          {
            reversal_id: reversalId,
            state: "prepared",
            counts: { total: 2 },
          },
        ]);
      });

      it("waits while People is away, and goes on when it is back", async () => {
        const id = await filledIn();
        r.state.check = () => ({ answer: "paused" });

        const { outcomes } = await r.prepare(id);

        expect(outcomes).toEqual([{ outcome: "paused" }]);
        await expect(r.attempts(id)).resolves.toMatchObject([
          { state: "preparing", abandon_code: null },
        ]);

        r.state.check = () => passes;

        await expect(r.takeUpAgain()).resolves.toMatchObject([
          { outcome: "completed", next: "none" },
        ]);
        await expect(r.attempts(id)).resolves.toMatchObject([
          { state: "prepared", counts: { total: 2, ready: 2 } },
        ]);
      });

      it.each(["before", "after"] as const)(
        "stores each answer once when the connection breaks %s they are stored",
        async (when) => {
          const id = await filledIn();
          await r.begin(id);

          await expect(
            r.work(failingOnce(world.work, "record_reversal_page", when)),
          ).rejects.toThrow("unexpected_failure");

          await r.takeUpAgain();

          expect(r.asked).toHaveLength(when === "before" ? 2 : 1);
          await expect(r.attempts(id)).resolves.toMatchObject([
            {
              state: "prepared",
              counts: { total: 2, effects: 2 },
              steps: [{ step: "prepare" }, { step: "prepared" }],
            },
          ]);
        },
      );

      it("does nothing more when its event arrives twice", async () => {
        const id = await filledIn();
        await r.begin(id);
        const twice = structuredClone(r.box.events);
        await r.work();
        const [prepared] = await r.attempts(id);
        r.box.events.push(...twice);
        const [again] = await r.work();

        expect(again).toEqual({
          outcome: "completed",
          replayed: true,
          result: { processed: 2 },
          next: "none",
        });
        expect(r.asked).toHaveLength(1);
        await expect(r.attempts(id)).resolves.toEqual([prepared]);
      });
    });

    describe("both halves know the same words", () => {
      const listed = async (column: string) => {
        const { rows } = await db.query(
          `select pg_get_constraintdef(c.oid) as rule
             from pg_constraint c
             join pg_attribute a on a.attrelid = c.conrelid and c.conkey = array[a.attnum]
            where c.contype = 'c' and c.conrelid = $1::regclass and a.attname = $2`,
          [REVERSALS, column],
        );

        return z
          .array(z.object({ rule: z.string() }))
          .parse(rows)
          .flatMap(({ rule }) =>
            Array.from(
              rule.matchAll(/'([a-z_]+)'::text/g),
              ([, word = ""]) => word,
            ),
          )
          .toSorted();
      };

      it("for the states of an attempt and for the ways it ends early", async () => {
        await expect(listed("state")).resolves.toEqual(
          REVERSAL_STATES.toSorted(),
        );
        await expect(listed("abandon_code")).resolves.toEqual(
          abandonCode.options.toSorted(),
        );
      });

      it("for what may happen to a change", async () => {
        const targets = [...Object.keys(PASS_CODES), "kept"];

        const words = [
          ...new Set([
            ...Object.values(PASS_CODES),
            ...STAY_CODES,
            ...excludedUnit.shape.code.options,
          ]),
        ].toSorted();

        const { rows } = await db.query(
          `select w.word, bool_or(d.bucket is not null) as known
             from unnest($1::text[]) as w (word) cross join unnest($2::text[]) as t (target)
            cross join lateral tenant_guard.reversal_decision(t.target, w.word) as d
            group by w.word order by w.word collate "C"`,
          [words, targets],
        );

        expect(rows).toEqual(words.map((word) => ({ word, known: true })));

        const { rows: source } = await db.query(
          `select pg_get_functiondef('tenant_guard.reversal_decision(text, text)'::regprocedure) as body`,
        );

        const [{ body }] = z
          .tuple([z.object({ body: z.string() })])
          .parse(source);

        const other = new Set([
          ...targets,
          "protections",
          "people",
          "now",
          "stays",
          "restore",
          "remove",
          "archive_person",
          "archive_household",
        ]);

        const told = Array.from(
          body.matchAll(/'([a-z_]+)'/g),
          ([, word = ""]) => word,
        ).filter((word) => !other.has(word));

        expect([...new Set(told)].toSorted()).toEqual(words);
      });
    });
  },
);
