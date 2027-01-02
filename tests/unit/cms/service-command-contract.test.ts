import { expect, test } from "vitest";
import { z } from "zod";

import { loadWithLimits } from "../../fixtures/cms-capacity";

test("registers each runtime function with bounded work, expected state and recovery rules", async () => {
  const port = await import("../../../apps/admin/src/cms/ports/service-port");

  const commands = z
    .record(
      z.string(),
      z.object({
        purpose: z.string().min(1),
        collection: z.string().min(1),
        scope: z.string().min(1),
        effect: z.enum(["read", "write"]),
        input: z.string().min(10),
        expectedState: z.string().min(10),
        repeat: z.string().min(1),
        retry: z.string().min(10),
        expiry: z.string().min(10),
        callers: z.array(z.string().min(1)).min(1),
      }),
    )
    .parse(port.SERVICE_COMMANDS);

  const names = Object.keys(port).filter((name) => name !== "SERVICE_COMMANDS");

  expect(names.sort()).toEqual(Object.keys(commands).sort());

  for (const name of [
    "serviceCreate",
    "serviceUpdate",
    "serviceDelete",
    "serviceFind",
  ]) {
    expect(port).not.toHaveProperty(name);
  }
});

test("refuses oversized metadata and protection lists before using a store", async () => {
  const { BasePayload } =
    await import("../../../apps/admin/node_modules/payload/dist/index.js");

  const { registerMediaRecord, pageNeedsPruning, prunePageVersions } =
    await import("../../../apps/admin/src/cms/ports/service-port");

  const payload = new BasePayload();
  const tenantId = crypto.randomUUID();

  const page = {
    tenantId,
    siteId: crypto.randomUUID(),
    pageId: crypto.randomUUID(),
  };

  const versions = new Set(
    Array.from({ length: 100_001 }, (_, i) => String(i)),
  );

  for (const field of ["alt", "credit", "folder"]) {
    await expect(
      registerMediaRecord(payload, {
        id: crypto.randomUUID(),
        tenantId,
        alt: "A tree",
        [field]: "x".repeat(501),
      }),
    ).rejects.toBeInstanceOf(z.ZodError);
  }

  await expect(
    pageNeedsPruning(payload, page, versions),
  ).rejects.toBeInstanceOf(z.ZodError);
  await expect(
    prunePageVersions(payload, page, versions, tenantId),
  ).rejects.toBeInstanceOf(z.ZodError);
});

test("registers both history windows and the protection limit from the profile", async () => {
  const { SERVICE_COMMANDS: commands } = await loadWithLimits(
    [
      ["history.pageRows", 13],
      ["history.protectedVersions", 27],
    ],
    () => import("../../../apps/admin/src/cms/ports/service-commands"),
  );

  expect(commands.readPageHistoryKeys.input).toContain("13 entries");
  expect(commands.readPageHistoryKeys.input).toContain("28 candidates");
  expect(commands.readMenuHistory.input).toContain("13 entries");
  expect(commands.readPageHistory.input).toContain("13 entries");
  expect(commands.readPageHistory.input).toContain("27 publication times");
  expect(commands.pruneMenuVersions.input).toContain("27 protected dates");
  expect(commands.prunePageVersions.input).toContain("27 protected IDs");
});

test("describes the active limits on folder moves and page history cleanup", async () => {
  const { SERVICE_COMMANDS: commands } = await loadWithLimits(
    [
      ["folder.moveItems", 3],
      ["history.pruneAbove", 17],
      ["history.keepVersions", 13],
      ["history.batchRows", 7],
    ],
    () => import("../../../apps/admin/src/cms/ports/service-commands"),
  );

  expect.soft(commands.placePages.input).toContain("1 to 3 page IDs");
  expect
    .soft(commands.pageNeedsPruning.expectedState)
    .toContain("17 ordinary versions");
  expect
    .soft(commands.prunePageVersions.expectedState)
    .toContain("17 ordinary versions");
  expect
    .soft(commands.prunePageVersions.repeat)
    .toContain("newest 13 ordinary versions");
  expect(commands.prunePageVersions.input).toContain("at most 7 deletions");
});
