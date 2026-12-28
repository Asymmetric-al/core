import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { inspect } from "../issue-2550/harness";
import { stage, target, toReview, turnOn } from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { HEADER } from "../issue-2561/people";
import type { SafeFacts } from "../../../../packages/api/src/admin/imports-migration/telemetry";

export function downloadScenarios(open: () => Promise<World>) {
  test("Prepare streams only file cells and reasons, audits once and refuses strangers and View", async () => {
    const world = await open();
    await turnOn(world);
    await turnOn(world, world.B);
    const s = stage(world, ["imports.prepare", "imports.view"]);

    const record = await toReview(
      s,
      [
        HEADER,
        "Ana,,a@b@org,=SUM(A1:A2)",
        "Bea,,b@b@org,00001234",
        "Cal,Reyes,c@file,private",
      ].join("\n"),
      1,
    );

    const left = await s.commands.editRows(s.caller(), {
      ...target(record),
      planRevision: 1,
      action: "exclude",
      row: 3,
    });

    expect(left).toMatchObject({ outcome: "recorded" });
    const audit: SafeFacts[] = [];

    const download = async (importId = record.id, tenant = world.A) =>
      await s.commands.downloadRows(
        s.caller(tenant),
        { importId, planRevision: 1 },
        {
          record: async (entry) => {
            expect(entry).toMatchObject({
              action: "import_rows_downloaded",
              resource: "import",
              resourceId: record.id,
            });
            audit.push(entry.facts);
            await Promise.resolve();
          },
        },
      );

    await expect(download(randomUUID())).resolves.toMatchObject({
      code: "import_not_found",
    });
    await expect(download(record.id, world.B)).resolves.toMatchObject({
      code: "import_not_found",
    });
    expect(audit).toHaveLength(0);
    const result = await download();

    if (result.outcome === "refused") {
      throw new Error(result.code);
    }

    expect(result.stream).toBeInstanceOf(ReadableStream);

    const cells = inspect(
      Buffer.from(await new Response(result.stream).arrayBuffer()),
    ).cells();

    expect(cells.get("D2")).toMatchObject({
      value: "=SUM(A1:A2)",
      type: "inlineStr",
      quotePrefix: true,
    });
    expect(cells.get("D3")?.value).toBe("00001234");
    expect(cells.get("E2")?.value).toBe("Needs fixing");
    expect(cells.get("E3")?.value).toBe("Left out");
    expect(cells.has("A4")).toBe(false);
    expect(audit).toEqual([{ rowCount: 2, heldCount: 0, planRevision: 1 }]);
    s.take("imports.prepare");
    await expect(download()).resolves.toMatchObject({ code: "access_refused" });
    expect(audit).toHaveLength(1);
  });
}
