import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";

import { deliver, drain } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import {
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
} from "../issue-2557/job-scenarios";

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

    it("stores no result of a part when the assignment ends after the part was read", async () => {
      const s = await confirmedImport(world, peopleFile(3), 1);
      await s.start();
      const expected = stopped();

      await expect(
        s.drain(
          before(world.work, "record_import_outcomes", async () => {
            await world.endAssignment(world.A);
          }),
        ),
      ).resolves.toEqual(expected);
      await expect(world.outcomes(s.id)).resolves.toEqual([]);

      await s.recover();
      expect(s.box.events).toEqual([]);

      await s.handToColleague();
      await expect(s.view()).resolves.toMatchObject({
        outcomes: { written: 0, notWritten: 0 },
        notice: CONFIRM_PAUSED,
      });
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

    it("stores no match when the assignment ends while the rows are being matched", async () => {
      const { s, id } = await checked(2);

      await drain(
        before(world.work, "record_import_plan_rows", async () => {
          await world.endAssignment(world.A);
        }),
        s.planJob,
        s.planBox,
      );

      await s.handToColleague();
      const { check, plan } = await readImport(s, id);
      expect(plan).toBeUndefined();
      expect(check).toMatchObject({ stopped: "authority_lost" });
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
