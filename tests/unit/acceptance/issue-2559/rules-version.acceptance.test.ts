import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { contentKey } from "../../../../packages/api/src/admin/imports-migration/content-key";

import {
  checkRows,
  readImport,
  saved,
  target,
  pressConfirm,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import {
  cellWorld,
  checkedWith,
  confirmWith,
  matchedWith,
  READY,
  stagedImport,
} from "./harness";
import type { Rules } from "./harness";

const DATED = "Name,Birthday\nAna Reyes,03/04/2019";
const PHONED = "Name,Phone\nAna Reyes,555 010 0199";

const confirm = async (world: Stage, importId: string, planRevision = 1) =>
  await pressConfirm(world, importId, { planRevision });

const answerSchema = z.object({ data: z.json() });

describe("a plan and the version of the rules", () => {
  const confirmedWith = async (version: string) => {
    const cells = cellWorld();

    const world = await stagedImport({
      ...cells,
      backend: async (caller, name, args) => {
        const answer = await cells.backend(caller, name, args);

        return name === "read_data_import_plan"
          ? answerSchema.parse(
              JSON.parse(
                JSON.stringify(answer).replace(
                  /\\"rulesVersion\\":\\"[^"]*\\",/u,
                  version,
                ),
              ),
            )
          : answer;
      },
    });

    const { id } = await checkedWith(world);

    return await confirm(world, id);
  };

  it.each([
    ["another version", String.raw`\"rulesVersion\":\"0\",`],
    ["no version", ""],
  ])("is out of date when it was stored with %s", async (_, version) => {
    await expect(confirmedWith(version)).resolves.toMatchObject({
      outcome: "recorded",
      started: false,
      import: { confirmed: false, check: { revision: 2 } },
    });
  });
});

describe("the content of a row", () => {
  const name = { field: "name", column: 1, value: "Ana" };
  const born = { field: "born", column: 2, value: "3/4/2019" };

  const underBoth = (effect: { readonly date?: string }) =>
    ["1", "2"].map((version) =>
      contentKey(
        { effects: [name, { ...born, ...effect }] },
        { fromAddressService: false, fields: [] },
        version,
      ),
    );

  it("changes with the rules only where they read a cell", () => {
    expect(new Set(underBoth({ date: "2019-04-03" })).size).toBe(2);
    expect(new Set(underBoth({})).size).toBe(1);
  });
});

describe("a decision about a row", () => {
  const decided = async (
    content: string,
    field: string,
    first: Rules,
    again: Rules,
  ) => {
    const world = await stagedImport();

    world.answers.match = () => ({
      match: "uncertain",
      reason: "uncertain_match",
    });

    const columns = (own: Rules) => matchedWith({ 2: own }, ["name", field]);
    const { id } = await checkedWith(world, content, columns(first));

    saved(
      await world.commands.decideRow(world.caller(), {
        operationId: randomUUID(),
        importId: id,
        planRevision: 1,
        row: 2,
        choice: "add_as_new",
        seenDecision: null,
      }),
    );

    const changed = saved(
      await confirmWith(world, await readImport(world, id), columns(again)),
    );

    const { plan } = await checkRows(world, target(changed));

    return plan?.groups.needs_decision === 0 ? "kept" : "asked again";
  };

  const day = { dateFormat: "day_first" };
  const month = { dateFormat: "month_first" };

  it.each([
    ["the date is read the same way", DATED, "born", day, day, "kept"],
    ["the date is read another way", DATED, "born", day, month, "asked again"],
    [
      "the number has the same country",
      PHONED,
      "phone",
      READY[4],
      READY[4],
      "kept",
    ],
    [
      "the number has another country",
      PHONED,
      "phone",
      READY[4],
      { country: "CA" },
      "asked again",
    ],
  ])("when %s", async (_, content, field, first, again, expected) => {
    await expect(decided(content, field, first, again)).resolves.toBe(expected);
  });
});
