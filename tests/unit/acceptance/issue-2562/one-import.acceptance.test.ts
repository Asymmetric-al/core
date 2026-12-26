import { describe, expect, it } from "vitest";

import { confirmedImport } from "../issue-2557/job-scenarios";
import { stage, turnOn } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";

describe("#2562 who may open one import", () => {
  const readAll = async (key: DataToolsKey) => {
    const world = memoryWorld();
    await turnOn(world);
    const started = await confirmedImport(world);
    await started.start();
    await started.drain();

    const { queries, caller } = stage(world, [key]);
    const importId = started.id;

    return [
      await queries.readImport(caller(), importId),
      await queries.readRows(caller(), {
        importId,
        planRevision: 1,
        group: "new",
      }),
      await queries.readOutcomes(caller(), { importId, outcome: "added" }),
    ];
  };

  it.each(["imports.view", "imports.prepare"] as const)(
    "opens the import, its rows and its results for %s alone",
    async (key) => {
      const [view, rows, results] = await readAll(key);

      expect(view).toMatchObject({
        outcome: "found",
        confirm: undefined,
        status: { code: "done" },
      });
      expect(rows).toMatchObject({ outcome: "found" });
      expect(JSON.stringify(rows).includes("Reyes")).toBe(
        key === "imports.prepare",
      );
      expect(results).toMatchObject({
        outcome: "found",
        rows: [{ happened: "Added" }, {}, {}],
      });
    },
  );

  it.each(["imports.run", "imports.switch"] as const)(
    "opens nothing for %s alone",
    async (key) => {
      const refused = { outcome: "refused", code: "access_refused" };

      await expect(readAll(key)).resolves.toEqual([refused, refused, refused]);
    },
  );
});
