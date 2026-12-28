import { describe, expect, it, vi } from "vitest";

import {
  readSentFile,
  sendFile,
  stage,
  start,
  target,
  turnOn,
} from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { describeFileStep } from "../issue-2558/file-scenarios";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2564: the text path must work while the Excel module itself cannot be loaded. An injected reader cannot stand for a module that fails on import.
vi.mock("@asym/lib/import/xlsx", () => {
  throw new Error("The Excel reader is broken");
});

describe("#2564 with a broken Excel reader", () => {
  it("can't read an Excel file", async () => {
    const world = memoryWorld();
    await turnOn(world);
    const s = stage(world);

    const sent = await sendFile(
      s,
      {
        ...target(await start(s)),
        fileName: "people.xlsx",
        fileType: "xlsx",
      },
      new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    );

    await expect(readSentFile(s, sent)).rejects.toThrow(/./u);
  });

  describeFileStep("reads every text file as before", () => memoryWorld());
});
