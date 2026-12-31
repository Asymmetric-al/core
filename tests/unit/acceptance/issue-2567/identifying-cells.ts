import { expect, test } from "vitest";

import {
  checkRows,
  saved,
  stage,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { fileOf, knownPeople } from "../issue-2561/people";

export const identifyingCells = (openWorld: () => Promise<World>) =>
  test.each(["Bare", "Refused"] as const)(
    "keeps permitted %s row details searchable through exclusion, recheck and restore",
    async (kind) => {
      const world = await openWorld();
      await turnOn(world);
      const s = stage(world);
      knownPeople(s);
      const record = await toReview(s, fileOf([kind, "Fresh"]), 1);

      const values =
        kind === "Bare"
          ? ["Bare2x", "Chen"]
          : ["Refused2x", "Reyes", "refused2x@file.example.org"];

      const search = kind === "Bare" ? "CHEN" : "REFUSED2X@";

      const read = async (group: string, planRevision: number, term?: string) =>
        await s.queries.readRows(s.caller(), {
          importId: record.id,
          planRevision,
          group,
          afterRow: 0,
          ...(term && { search: term }),
        });

      const verify = async (group: string, planRevision: number) => {
        for (const term of [undefined, search]) {
          await expect(read(group, planRevision, term)).resolves.toMatchObject({
            rows: [{ row: 2, cells: values.map((value) => ({ value })) }],
          });
        }
      };

      if (kind === "Bare") {
        await expect(read("needs_fixing", 1, search)).resolves.toMatchObject({
          rows: [],
        });
      }

      const fixed =
        kind === "Bare"
          ? saved(
              await s.commands.editRows(s.caller(), {
                ...target(record),
                planRevision: 1,
                action: "fix",
                row: 2,
                column: 2,
                seen: "",
                value: "Chen",
              }),
            )
          : record;

      await verify("needs_fixing", 1);

      const left = saved(
        await s.commands.editRows(s.caller(), {
          ...target(fixed),
          planRevision: 1,
          action: "exclude",
          row: 2,
        }),
      );

      await verify("left_out", 1);
      const checked = await checkRows(s, target(left));
      await verify("left_out", 2);

      const back = saved(
        await s.commands.editRows(s.caller(), {
          ...target(checked),
          planRevision: 2,
          action: "restore",
          row: 2,
        }),
      );

      await verify("needs_fixing", 2);
      await checkRows(s, target(back));
      await expect(
        read(kind === "Bare" ? "new" : "needs_fixing", 3, search),
      ).resolves.toMatchObject({
        rows: [{ row: 2, cells: values.map((value) => ({ value })) }],
      });
      s.take("imports.prepare");
      await expect(
        read(kind === "Bare" ? "new" : "needs_fixing", 3, search),
      ).resolves.toMatchObject({ code: "access_refused" });
    },
  );
