import { randomUUID } from "node:crypto";

import { assert, beforeEach, describe, expect, it } from "vitest";

import { createHeldReview } from "../../../../packages/api/src/admin/imports-migration/held-review";
import { createHeldReviewJob } from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import { createImportRecords } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { deliver, drain, outbox } from "../issue-2547/harness";
import { change, REGISTRY } from "../issue-2552/harness";
import { pressConfirm, stage, toReview, turnOn } from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { confirmedImport, nextEvent } from "../issue-2557/job-scenarios";
import type { Confirmed } from "../issue-2557/job-scenarios";
import { fileOf, knownPeople } from "../issue-2561/people";
import type { KindName } from "../issue-2561/people";
import {
  csv,
  knownPeople as peopleWithDetails,
} from "../issue-2568/known-people";
import { boundSources } from "../issue-2569/people";
import {
  finishedWithHeld,
  listedOf,
  resumeRemaining,
  viewOf,
} from "../issue-2579/expiry-scenarios";
import { giveLevel, listHeld } from "../issue-2579/held-review";
import { guardReview, reviewOwner } from "../issue-2579/review-owner";

const HOUR = 3_600_000;
const LAST_ATTEMPT = 4;

export const WINDOW = 720 * HOUR;
export const FINISHED = new Date("2027-05-01T09:00:00.000Z");

export const TWO_BATCHES: readonly KindName[] = Array.from(
  { length: 102 },
  () => "Fresh",
);

export const storedOf = async (
  { caller, world }: Pick<Stage, "caller" | "world">,
  importId: string,
) => {
  const found = await createImportRecords(caller().client, world.A).read(
    importId,
  );

  assert(found.outcome === "found");
  const { status, endedAt } = found.import;

  return {
    status,
    finished: endedAt === undefined ? null : Date.parse(endedAt),
    deadline:
      found.reversal_deadline === null
        ? null
        : Date.parse(found.reversal_deadline),
  };
};

const datedFromItsEnd = async (s: Stage, importId: string) => {
  const { finished, deadline } = await storedOf(s, importId);
  assert(finished !== null);
  expect(deadline).toBe(finished + WINDOW);

  return deadline;
};

export const startedImport = async (
  world: World,
  kinds: readonly KindName[],
) => {
  const s = await confirmedImport(world, fileOf(kinds), 1, (prepared) => {
    knownPeople(prepared);
  });

  await s.start();

  return s;
};

export const refuseEveryone = (s: Stage) => {
  s.answers.next = () => ({ outcome: "refused", code: "owner_refused" });
};

const endBy = (wish: "cancel" | "stop") => async (s: Confirmed) => {
  const answer = await s.commands.end(s.caller(), {
    operationId: randomUUID(),
    importId: s.id,
    wish,
  });

  expect(answer.outcome).toBe("recorded");
};

const loseTheRight = async (s: Confirmed) => {
  s.take("imports.run");
  await Promise.resolve();
};

const switchOff = async ({ world }: Confirmed) => {
  await change(world, world.A, "people_import", false);
};

const giveUp = async (s: Confirmed) => {
  const { work } = s.world;

  const unreadable = {
    ...work,
    rpc: async (name: string, args: Parameters<typeof work.rpc>[1]) => {
      if (name === "read_import_chunk") {
        throw new Error("The worker died");
      }

      return await work.rpc(name, args);
    },
  };

  await expect(
    deliver(unreadable, s.job, s.box, nextEvent(s), LAST_ATTEMPT),
  ).rejects.toThrow();
};

const EARLY_ENDS = [
  ["a person stopped it", endBy("stop"), "stopped"],
  ["the right to run it ended", loseTheRight, "needs_attention"],
  ["its kind was switched off", switchOff, "needs_attention"],
  ["it was given up", giveUp, "failed"],
] as const;

export function describeWindow(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
    });

    const started = async (kinds: readonly KindName[]) =>
      await startedImport(world, kinds);

    const goOn = async (s: Confirmed) => {
      await resumeRemaining(s);
      await s.drain();
    };

    const review = async (s: Confirmed, ...rows: readonly number[]) => {
      await s.seat("Ada Moss");
      giveLevel(s);
      const bindings = boundSources();

      const { owners } = reviewOwner(s, {
        bindings: bindings.owners,
        guard: async (batch) => await guardReview(s, batch),
        committed: async () => await Promise.resolve(true),
      });

      const page = await listHeld(s, s.id);
      assert(page.outcome === "found");

      const items = rows.map((row) => {
        const shown = page.rows.find((held) => held.row === row);
        assert.isDefined(shown?.previewId);

        return { row, previewId: shown.previewId };
      });

      const answer = await createHeldReview(s.ports).bringIn(
        s.caller(),
        {
          importId: s.id,
          operationId: randomUUID(),
          planRevision: 1,
          choice: "bring_in",
          items,
        },
        {},
      );

      assert(answer.outcome === "recorded" && answer.job !== undefined);
      const box = outbox();
      await sendJob(answer.job, box.dispatcher);
      await drain(
        world.work,
        createHeldReviewJob({
          owners,
          sources: bindings.sources,
          access: s.permissions.ports,
          registry: REGISTRY,
          telemetry: recordedTelemetry().ports,
        }),
        box,
      );

      const saved = await world.heldReviews(s.id);

      return saved.map(({ row_number: row, reviewed_at: at }) => ({
        row,
        at: Date.parse(at),
      }));
    };

    it("stores one date 720 hours after the end, and shows it the same on the page and in the list", async () => {
      const s = await started(["Fresh", "Fresh"]);
      await s.drain();
      await expect(storedOf(s, s.id)).resolves.toMatchObject({
        status: "done",
      });
      await datedFromItsEnd(s, s.id);
      await world.finishAt(s.id, FINISHED);
      await expect(datedFromItsEnd(s, s.id)).resolves.toBe(
        Date.parse("2027-05-31T09:00:00.000Z"),
      );

      const shown = {
        reversalDeadline: "31 May 2027, 4:00 PM Indochina Time",
        reversalHint: "in 30 days",
      };

      await expect(viewOf(s, s.id)).resolves.toMatchObject(shown);
      await expect(listedOf(s, s.id)).resolves.toMatchObject(shown);
    });

    it("has no date while it is prepared, waits or runs for the first time", async () => {
      const none = { reversalDeadline: null, reversalHint: null };
      const s = await started(TWO_BATCHES);
      await s.run(nextEvent(s));
      await expect(storedOf(s, s.id)).resolves.toMatchObject({
        status: "importing",
        deadline: null,
      });

      const waiting = await confirmedImport(world);
      await expect(storedOf(waiting, waiting.id)).resolves.toMatchObject({
        status: "waiting_to_start",
        deadline: null,
      });
      await expect(viewOf(waiting, waiting.id)).resolves.toMatchObject(none);
      await expect(listedOf(waiting, waiting.id)).resolves.toMatchObject(none);

      const draft = await toReview(waiting);
      await expect(storedOf(waiting, draft.id)).resolves.toMatchObject({
        status: "ready_to_review",
        deadline: null,
      });
    });

    describe("an import that saved nothing", () => {
      it("has no date when every row was refused", async () => {
        const s = await started(["Fresh", "Fresh"]);
        refuseEveryone(s);
        await s.drain();
        const stored = await storedOf(s, s.id);
        expect(stored).toMatchObject({
          status: "needs_attention",
          deadline: null,
        });
        expect(stored.finished).not.toBeNull();
        await expect(viewOf(s, s.id)).resolves.toMatchObject({
          reversalDeadline: null,
          reversalHint: null,
        });
      });

      it.each([
        ["a person canceled it", endBy("cancel"), "stopped"] as const,
        ...EARLY_ENDS,
      ])(
        "has no date when %s before a row was saved",
        async (_, end, status) => {
          const s = await started(["Fresh", "Fresh"]);
          await end(s);
          await s.drain();
          const stored = await storedOf(s, s.id);
          expect(stored).toMatchObject({ status, deadline: null });
          expect(stored.finished).not.toBeNull();
        },
      );
    });

    it.each(EARLY_ENDS)(
      "has a date from its end when %s after a batch was saved",
      async (_, end) => {
        const s = await started(TWO_BATCHES);
        await s.run(nextEvent(s));
        await end(s);
        await s.drain();
        await expect(storedOf(s, s.id)).resolves.toMatchObject({
          status: "needs_attention",
        });
        await datedFromItsEnd(s, s.id);
      },
    );

    it.each([
      ["kept every row", false],
      ["only linked source IDs", true],
    ])("has a date when it is Done and %s", async (_, links) => {
      const bindings = boundSources();
      const s = stage(world, undefined, links ? bindings : undefined);
      const people = peopleWithDetails(s);
      const ana = people.know("Ana");
      const revision = () => `r${s.crm.personOf(ana).version}`;
      s.answers.revision = revision;
      s.answers.find = () => ({
        found: "one_person",
        record: { id: ana, revision: revision(), firstName: "agrees" },
      });

      const { file, columns } = csv([
        {
          first_name: "Ana",
          employer: "North",
          ...(links && { donor: "D-1" }),
        },
      ]);

      const { id } = await toReview(s, file, 1, columns, {
        name: "Sitestacker",
      });

      s.crm.edit(ana, "employer", "Staff entry");
      const confirmed = await pressConfirm(s, id);
      assert(confirmed.outcome === "recorded" && confirmed.job !== undefined);
      await sendJob(confirmed.job, s.planBox.dispatcher);
      await drain(
        world.work,
        createPeopleImportJob({
          owners: s.owners,
          access: s.ports.access,
          registry: REGISTRY,
          ...(links && { sources: bindings.sources }),
        }),
        s.planBox,
      );
      await expect(world.outcomes(id)).resolves.toMatchObject([
        { row_number: 2, outcome: "kept", changed_record_id: null },
      ]);
      expect(bindings.saved()).toHaveLength(links ? 1 : 0);
      await expect(storedOf(s, id)).resolves.toMatchObject({ status: "done" });
      await datedFromItsEnd(s, id);
    });

    it("keeps its first date while a resume runs and after the second end", async () => {
      const s = await started(TWO_BATCHES);
      await s.run(nextEvent(s));
      await endBy("stop")(s);
      nextEvent(s);
      await world.finishAt(s.id, FINISHED);
      const deadline = await datedFromItsEnd(s, s.id);
      const before = await viewOf(s, s.id);
      await resumeRemaining(s);
      await expect(storedOf(s, s.id)).resolves.toEqual({
        status: "importing",
        finished: null,
        deadline,
      });

      const { reversalDeadline, reversalHint } = before;
      expect(reversalHint).toBe("in 30 days");
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        reversalDeadline,
        reversalHint,
      });
      await expect(listedOf(s, s.id)).resolves.toMatchObject({
        reversalDeadline,
        reversalHint,
      });
      await s.drain();
      const after = await storedOf(s, s.id);
      expect(after).toMatchObject({ status: "done", deadline });
      expect(after.finished).not.toBe(FINISHED.getTime());
    });

    it("counts from the second end when nothing was saved before the first", async () => {
      const s = await started(["Fresh", "Fresh"]);
      await loseTheRight(s);
      await s.drain();
      await world.finishAt(s.id, FINISHED);
      await expect(storedOf(s, s.id)).resolves.toEqual({
        status: "needs_attention",
        finished: FINISHED.getTime(),
        deadline: null,
      });
      await s.handToColleague();
      await goOn(s);
      await expect(storedOf(s, s.id)).resolves.toMatchObject({
        status: "done",
      });
      await expect(datedFromItsEnd(s, s.id)).resolves.not.toBe(
        FINISHED.getTime() + WINDOW,
      );
    });

    describe("a held row that a reviewer brings in later", () => {
      it("dates an import that saved nothing from the moment that row was saved", async () => {
        const s = await started(["Held", "Fresh"]);
        refuseEveryone(s);
        await s.drain();
        await expect(storedOf(s, s.id)).resolves.toMatchObject({
          deadline: null,
        });
        const [line] = await review(s, 2);
        assert.isDefined(line);
        await expect(storedOf(s, s.id)).resolves.toMatchObject({
          status: "needs_attention",
          deadline: line.at + WINDOW,
        });
      });

      it("gives no date to an import that saved nothing when the review changes nothing", async () => {
        const s = await started(["Held", "Fresh"]);
        refuseEveryone(s);
        await s.drain();
        s.answers.validate = () => ({ outcome: "accepted", changes: [] });
        await expect(review(s, 2)).resolves.toHaveLength(1);
        await expect(world.heldReviews(s.id)).resolves.toMatchObject([
          { row_number: 2, outcome: "no_change" },
        ]);
        await expect(storedOf(s, s.id)).resolves.toMatchObject({
          deadline: null,
        });
      });

      it("moves no date that is there already", async () => {
        const s = await finishedWithHeld(world);
        const finished = new Date(Date.now() - 24 * HOUR);
        await world.finishAt(s.id, finished);
        const deadline = await datedFromItsEnd(s, s.id);
        await expect(review(s, 3, 5)).resolves.toHaveLength(2);
        await expect(storedOf(s, s.id)).resolves.toMatchObject({ deadline });
      });

      it("keeps the date of its first save through a resume and a later end", async () => {
        const s = await started(["Held", "Fresh", "Fresh"]);
        await loseTheRight(s);
        await s.drain();
        await world.finishAt(s.id, new Date(Date.now() - 24 * HOUR));
        const [line] = await review(s, 2);
        assert.isDefined(line);
        const deadline = line.at + WINDOW;
        await expect(storedOf(s, s.id)).resolves.toMatchObject({ deadline });
        await resumeRemaining(s);
        await expect(storedOf(s, s.id)).resolves.toMatchObject({
          status: "importing",
          deadline,
        });
        await s.drain();
        const after = await storedOf(s, s.id);
        expect(after).toMatchObject({ status: "needs_attention", deadline });
        expect(after.finished).not.toBeNull();
        await expect(viewOf(s, s.id)).resolves.toMatchObject({
          summary: [
            { code: "added", count: 2 },
            { code: "not_added", count: 0 },
            { code: "filled_in", count: 1 },
          ],
        });
      });
    });
  });
}
