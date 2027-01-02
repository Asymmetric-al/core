import { expect, test } from "vitest";

import { readImport } from "../issue-2557/harness";
import { boundSources } from "../issue-2569/people";
import { preparing } from "../issue-2586/stored-reversals";
import { correcting } from "../issue-2594/people-owner";
import { ANA, FILE, importingAgain } from "./importing-again";
import { describeRun, runStage } from "./run-world";
import type { RunSuite } from "./run-world";

const journey = async ({ db, world }: RunSuite) => {
  const bindings = boundSources();
  const r = await runStage(db, world, bindings);
  const { s, people } = r;
  const file = importingAgain(world, s, bindings);

  const { id: first } = await file.plan(FILE);
  await file.run(first);
  const everybody = FILE.map((_, index) => file.personIn(first, index + 2));

  for (const person of everybody) {
    await people.record("person", first, person);
  }

  const archived = async () => {
    const lives = await Promise.all(
      everybody.map(async (person) => await people.life(person)),
    );

    return lives.map(({ is_archived: isArchived }) => isArchived);
  };

  const takeBack = async (importId: string) => {
    const { revision } = await readImport(s, importId);

    const reversal = correcting(
      db,
      world.A,
      importId,
      preparing(world, importId),
    );

    const reversalId = await reversal.prepared(revision);
    const { confirm } = await r.page(importId);
    await r.press("confirm", importId);
    await r.work();

    const outcomes = await Promise.all(
      everybody.map(
        async (person) => await reversal.outcomes(reversalId, person),
      ),
    );

    for (const [index, isArchived] of (await archived()).entries()) {
      const person = everybody[index] ?? "";

      if (isArchived && !file.isArchived(person)) {
        s.crm.archive(person, "import_reversal");
      }
    }

    return {
      counts: confirm?.counts,
      outcomes,
      header: await r.header(reversalId),
    };
  };

  const restore = async (importId: string) => {
    await file.decide(importId, "use_match");
    await file.run(importId);

    for (const person of everybody) {
      if (!file.isArchived(person)) {
        await people.unarchive(person, importId);
      }
    }
  };

  return { s, people, file, first, everybody, archived, takeBack, restore };
};

describeRun(
  "#2598 the same file after its import was taken back, on a real database",
  (suite) => {
    test("archives, restores and archives the same people, and adds nobody twice", async () => {
      const all = await journey(suite);
      const { s, file, archived, takeBack, restore } = all;
      const known = s.people.size;

      const whole = {
        counts: { people: 3 },
        outcomes: all.everybody.map(() => ({ person: "person_archived" })),
        header: { state: "finished", applied: 3, skipped: 0 },
      };

      await expect(takeBack(all.first)).resolves.toMatchObject(whole);
      await expect(archived()).resolves.toEqual([true, true, true]);

      for (const round of [1, 2]) {
        const { id } = await file.plan(FILE);

        await expect(
          file.groupsOf(id),
          `round ${round}`,
        ).resolves.toMatchObject({ needs_decision: 3, new: 0 });
        await restore(id);
        await expect(archived()).resolves.toEqual([false, false, false]);
        await expect(takeBack(id)).resolves.toMatchObject(whole);
        await expect(archived()).resolves.toEqual([true, true, true]);
      }

      expect(s.people.size).toBe(known);
    });

    test("leaves a restored person whom somebody worked on after it", async () => {
      const all = await journey(suite);
      const { people, file, everybody, archived, takeBack, restore } = all;
      const [ana = ""] = everybody;
      await takeBack(all.first);
      const { id } = await file.plan(FILE);
      await restore(id);
      await people.happened(ana, "note");

      await expect(takeBack(id)).resolves.toMatchObject({
        counts: { people: 2, stays: 1 },
        header: { state: "finished_left", applied: 2 },
      });
      await expect(archived()).resolves.toEqual([false, true, true]);
      const { id: third } = await file.plan(FILE);

      await expect(file.groupsOf(third)).resolves.toMatchObject({
        needs_decision: 2,
        no_change: 1,
        new: 0,
      });
    });

    test("takes back only what a restoring import wrote", async () => {
      const all = await journey(suite);
      await all.takeBack(all.first);

      const { id } = await all.file.plan([ANA]);
      await all.restore(id);
      await expect(all.archived()).resolves.toEqual([false, true, true]);

      await expect(all.takeBack(id)).resolves.toMatchObject({
        counts: { people: 1, total: 1 },
        header: { applied: 1 },
      });
      await expect(all.archived()).resolves.toEqual([true, true, true]);
    });
  },
);
