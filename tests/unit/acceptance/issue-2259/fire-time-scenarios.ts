import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { PersonAnswer } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import {
  claimArgs,
  dataOf,
  deliver,
  drain,
  LEASE_LOST,
} from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import {
  bodyOf,
  checkRows,
  MATCHES,
  readImport,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import {
  confirmedImport,
  nextEvent,
  peopleFile,
  recordArgs,
} from "../issue-2557/job-scenarios";
import type { Confirmed } from "../issue-2557/job-scenarios";

const CHUNK_ROWS = 100;

const CONFIRM_PAUSED =
  "The person who confirmed or resumed this no longer has permission. Ask someone with permission to resume the import.";

const CHECK_PAUSED = {
  state: "stopped",
  happened: "The person who started this check no longer has permission.",
  nextStep: "Check the rows again.",
};

const before = (
  work: WorkflowWorld,
  name: string,
  first: () => Promise<void>,
): WorkflowWorld => ({
  ...work,
  rpc: async (called: string, args: JsonObject) => {
    if (called === name) {
      await first();
    }

    return await work.rpc(called, args);
  },
});

export function describeFireTime(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
    });

    const stopped = () => [
      {
        outcome: "stopped",
        reason: "authority_lost",
        actorId: world.personOf(world.A),
      },
    ];

    const mapped = async (rows: number) => {
      const s = stage(world);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(await toColumns(s, peopleFile(rows), 1)),
          columns: MATCHES,
        }),
      );

      return { s, confirmed, id: confirmed.id };
    };

    const checked = async (rows: number) => {
      const found = await mapped(rows);
      await startCheck(found.s, target(found.confirmed));
      const event = found.s.planBox.events.shift();

      if (event === undefined) {
        throw new Error("No event was sent");
      }

      await deliver(world.work, found.s.planJob, found.s.planBox, event);

      return found;
    };

    it("pauses an import between two parts, keeps what was added and says what to do", async () => {
      const s = await confirmedImport(world, peopleFile(CHUNK_ROWS + 1), 1);
      await s.start();
      await s.run(nextEvent(s));
      await expect(s.view()).resolves.toMatchObject({
        notice: "You can leave this page.",
      });

      const expected = stopped();
      await world.endAssignment(world.A);

      await expect(s.drain()).resolves.toEqual(expected);
      expect(s.asked).toHaveLength(CHUNK_ROWS);
      await expect(world.outcomes(s.id)).resolves.toHaveLength(CHUNK_ROWS);

      await s.handToColleague();
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "importing" },
        outcomes: { written: CHUNK_ROWS, notWritten: 0 },
        notice: CONFIRM_PAUSED,
      });
    });

    const requestOf = async (importId: string) => {
      const requests = await world.work.requests();

      return z
        .object({ id: z.string() })
        .parse(
          requests.find(
            ({ subject_id: subject, subject_type: type }) =>
              type === "import" && subject === importId,
          ),
        ).id;
    };

    const endedBeforeRecording = () =>
      before(world.work, "record_import_outcomes", async () => {
        await world.endAssignment(world.A);
      });

    const rowsOf = async (importId: string) =>
      (await world.outcomes(importId)).map(({ row_number: row, outcome }) => [
        row,
        outcome,
      ]);

    const askedRows = ({ asked }: Confirmed) =>
      asked.map(({ origin }) => origin.row);

    const REFUSED: PersonAnswer = { outcome: "refused", code: "person_exists" };
    const GONE: PersonAnswer = { outcome: "authority_lost" };

    it("records exactly the people who were added when the assignment ends during a part, then pauses", async () => {
      const s = await confirmedImport(world, peopleFile(CHUNK_ROWS + 1), 1);
      await s.start();
      const expected = stopped();

      await expect(s.drain(endedBeforeRecording())).resolves.toEqual(expected);

      expect(s.asked).toHaveLength(CHUNK_ROWS);
      const outcomes = await world.outcomes(s.id);
      expect(outcomes.map(({ added_record_id: person }) => person)).toEqual(
        s.asked.map(({ identity }) => s.people.get(`${world.A}/${identity}`)),
      );

      await s.recover();
      await s.drain();
      expect(s.asked).toHaveLength(CHUNK_ROWS);

      await s.handToColleague();
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "importing" },
        outcomes: { written: CHUNK_ROWS, notWritten: 0 },
        notice: CONFIRM_PAUSED,
      });
    });

    it("leaves a refused row undecided when the assignment ends during a part", async () => {
      const s = await confirmedImport(world, peopleFile(3), 1);
      s.answers.next = ({ origin }) => (origin.row === 3 ? REFUSED : undefined);
      await s.start();
      const expected = stopped();

      await expect(s.drain(endedBeforeRecording())).resolves.toEqual(expected);

      expect(askedRows(s)).toEqual([2, 3, 4]);
      await expect(rowsOf(s.id)).resolves.toEqual([
        [2, "added"],
        [4, "added"],
      ]);

      await s.handToColleague();
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "importing" },
        outcomes: { written: 2, notWritten: 0 },
        notice: CONFIRM_PAUSED,
      });
    });

    it("stores no row, and pauses, when a part has only refused rows and the assignment ends", async () => {
      const s = await confirmedImport(world, peopleFile(3), 1);
      s.answers.next = () => REFUSED;
      await s.start();
      const expected = stopped();

      await expect(s.drain(endedBeforeRecording())).resolves.toEqual(expected);
      await expect(rowsOf(s.id)).resolves.toEqual([]);

      await s.handToColleague();
      await expect(s.view()).resolves.toMatchObject({
        outcomes: { written: 0, notWritten: 0 },
        notice: CONFIRM_PAUSED,
      });
    });

    it("finishes an import whose last people were added before the assignment ended", async () => {
      const s = await confirmedImport(world, peopleFile(3), 1);
      await s.start();

      await expect(s.drain(endedBeforeRecording())).resolves.toMatchObject([
        { outcome: "completed", next: "none" },
      ]);

      await s.handToColleague();
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "done" },
        outcomes: { written: 3, notWritten: 0 },
        notice: undefined,
      });
    });

    it("finishes with the rows left that nobody adds, and sends no further part, when the assignment ended", async () => {
      const last = CHUNK_ROWS + 2;

      const s = await confirmedImport(
        world,
        peopleFile(CHUNK_ROWS + 1),
        1,
        ({ answers }) => {
          answers.match = ({ row }) =>
            row === last
              ? {
                  match: "matched",
                  by: "source_id",
                  record: { id: randomUUID(), revision: "r1" },
                }
              : { match: "none" };
        },
      );

      await s.start();
      await expect(s.drain(endedBeforeRecording())).resolves.toMatchObject([
        { outcome: "completed", next: "none" },
      ]);

      await s.handToColleague();
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "needs_attention" },
        outcomes: { written: CHUNK_ROWS, notWritten: 0 },
        notice: undefined,
      });
    });

    it("stores nothing for a lease that another worker took, also when the assignment ended", async () => {
      const s = await confirmedImport(world, peopleFile(3), 1);
      const request = await requestOf(s.id);

      const claim = async () =>
        z.object({ fencing_token: z.number() }).parse(
          dataOf(
            await world.work.rpc("claim_workflow_chunk", {
              ...claimArgs(world.A, request),
              p_chunk_size: CHUNK_ROWS,
            }),
          ),
        ).fencing_token;

      const stolen = await claim();
      await world.work.expireLeases();
      await claim();
      await world.endAssignment(world.A);

      await expect(
        world.work.rpc(
          "record_import_outcomes",
          recordArgs(request, stolen, [
            {
              row_number: 2,
              outcome: "added",
              reason_code: null,
              added_record_id: randomUUID(),
            },
          ]),
        ),
      ).resolves.toMatchObject(LEASE_LOST);
      await expect(rowsOf(s.id)).resolves.toEqual([]);

      await s.handToColleague();
      await expect(s.view()).resolves.toMatchObject({
        notice: "You can leave this page.",
      });
    });

    it.each([
      [
        "after two people",
        4,
        [
          [2, "added"],
          [3, "added"],
        ],
      ],
      ["before the first person", 2, []],
    ])(
      "asks for no further person when the owner says that the right is gone, %s",
      async (_when, goneAt, kept) => {
        const s = await confirmedImport(world, peopleFile(5), 1);
        s.answers.next = ({ origin }) =>
          origin.row === goneAt ? GONE : undefined;
        await s.start();
        const expected = stopped();

        await expect(s.drain(endedBeforeRecording())).resolves.toEqual(
          expected,
        );

        expect(askedRows(s).at(-1)).toBe(goneAt);
        await expect(rowsOf(s.id)).resolves.toEqual(kept);

        await s.handToColleague();
        await expect(s.view()).resolves.toMatchObject({
          outcomes: { written: kept.length, notWritten: 0 },
          notice: CONFIRM_PAUSED,
        });
      },
    );

    it("stops at the owner's word also while the assignment still holds, and leaves the row undecided", async () => {
      const s = await confirmedImport(world, peopleFile(5), 1);
      s.answers.next = ({ origin }) => (origin.row === 3 ? GONE : undefined);
      await s.start();

      await expect(s.drain()).resolves.toEqual(stopped());
      expect(askedRows(s)).toEqual([2, 3]);
      await expect(rowsOf(s.id)).resolves.toEqual([[2, "added"]]);
    });

    it("pauses a check between two parts, and asks nobody about a match", async () => {
      const { s, id } = await checked(2);
      await world.endAssignment(world.A);

      await expect(
        drain(world.work, s.planJob, s.planBox),
      ).resolves.toMatchObject([
        { outcome: "stopped", reason: "authority_lost" },
      ]);
      expect(s.matched).toEqual([]);
      expect(s.validated).toEqual([]);

      await s.handToColleague();
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        { check: CHECK_PAUSED, plan: undefined },
      );
    });

    it.each([
      ["before the first part reads its file", "read_import_plan_chunk", 0],
      ["before the plan is opened", "open_import_plan", 0],
      ["while the file is staged", "stage_import_plan_rows", 0],
      ["before a part reads its rows", "read_import_plan_chunk", 1],
      ["while the rows are being matched", "record_import_plan_rows", 1],
      ["before the check is finished", "finish_import_plan", 1],
    ] as const)(
      "stops a check and says why when the assignment ends %s",
      async (_when, command, partsBefore) => {
        const { s, confirmed, id } =
          partsBefore === 0 ? await mapped(2) : await checked(2);

        if (partsBefore === 0) {
          await startCheck(s, target(confirmed));
        }

        const expected = stopped();

        await expect(
          drain(
            before(world.work, command, async () => {
              await world.endAssignment(world.A);
            }),
            s.planJob,
            s.planBox,
          ),
        ).resolves.toEqual(expected);

        await s.handToColleague();
        const { check, plan } = await readImport(s, id);
        expect(plan).toBeUndefined();
        expect(check).toMatchObject({ stopped: "authority_lost" });
      },
    );

    it("says that the assignment ended, not what was wrong with the file, when both are true", async () => {
      const { s, confirmed, id } = await mapped(2);
      await startCheck(s, target(confirmed));
      s.say("refused");
      const expected = stopped();

      await expect(
        drain(
          before(world.work, "stop_import_plan", async () => {
            await world.endAssignment(world.A);
          }),
          s.planJob,
          s.planBox,
        ),
      ).resolves.toEqual(expected);

      await s.handToColleague();
      await expect(readImport(s, id)).resolves.toMatchObject({
        check: { stopped: "authority_lost" },
      });
    });

    it("completes a part of a check that a newer one replaced, and says nothing about permission", async () => {
      const { s, id } = await checked(2);
      const replaced = target(await readImport(s, id));

      await expect(
        drain(
          before(world.work, "record_import_plan_rows", async () => {
            await s.commands.recordUpload(
              s.caller(),
              {
                ...replaced,
                fileName: "another.csv",
                fileType: "csv",
                sizeBytes: Buffer.byteLength(peopleFile(1)),
              },
              bodyOf(peopleFile(1)),
            );
          }),
          s.planJob,
          s.planBox,
        ),
      ).resolves.toMatchObject([{ outcome: "completed", next: "none" }]);
    });

    it("stores no reason to pause on an import that is already finished", async () => {
      const s = await confirmedImport(world, peopleFile(2), 1);
      await s.start();
      await s.drain();
      const request = await requestOf(s.id);
      await world.endAssignment(world.A);
      const finished = await world.recorded();

      await expect(
        world.work.rpc("read_import_job", { p_dispatch_request_id: request }),
      ).resolves.toMatchObject({ data: { outcome: "authority_lost" } });
      await expect(world.recorded()).resolves.toEqual(finished);
    });

    it("lets a colleague check the rows again under their own assignment", async () => {
      const { s, id } = await checked(2);
      await world.endAssignment(world.A);
      await drain(world.work, s.planJob, s.planBox);
      await s.handToColleague();

      await expect(
        checkRows(s, target(await readImport(s, id))),
      ).resolves.toMatchObject({
        status: "ready_to_review",
        check: undefined,
        plan: { rows: 2 },
      });
    });
  });
}
