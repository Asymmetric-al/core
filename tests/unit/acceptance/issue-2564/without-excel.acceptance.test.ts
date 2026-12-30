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
import { readStored } from "./stored-workbook";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2564: the XML library is installed for the Excel reader alone, so without it that one module cannot be loaded and the rest must still work. An injected reader cannot stand for a module that fails on import.
vi.mock("../../../../packages/lib/node_modules/saxes", () => {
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

const BYTES = Uint8Array.from({ length: 100_000 }, (_value, at) => at % 251);

const reads = vi.fn<(bytes: number) => void>();

describe("#2564 before an Excel file is opened", () => {
  it("fails if a stored file does get as far as the reader", async () => {
    await expect(readStored(BYTES)).rejects.toThrow(/./u);
  });

  it.each([
    ["is being checked", "checking", "waiting", "file_being_checked"],
    ["was refused", "refused", "refused", "file_not_safe"],
    ["is infected", "infected", "infected", "file_infected"],
  ] as const)("opens no file that %s", async (_, verdict, state, code) => {
    await expect(
      readStored(BYTES, { verdict, onRead: reads }),
    ).resolves.toEqual({ outcome: "refused", code });
    await expect(
      readStored(BYTES, { stored: { state }, onRead: reads }),
    ).resolves.toEqual({ outcome: "refused", code });
    expect(reads).not.toHaveBeenCalled();
  });

  const changed = Uint8Array.from(BYTES);
  changed[BYTES.length - 1] = 255;

  it.each([
    ["another byte", changed],
    ["a byte more", Uint8Array.from([...BYTES, 0])],
    ["a byte less", BYTES.subarray(0, -1)],
    ["no byte", new Uint8Array()],
  ])("gives the reader nothing of a file with %s", async (_, given) => {
    await expect(readStored(BYTES, { given })).resolves.toEqual({
      outcome: "refused",
      code: "file_not_safe",
    });
  });

  it("stops at the recorded size, however much custody would give", async () => {
    await expect(
      readStored(BYTES, {
        given: Buffer.concat([BYTES, new Uint8Array(1_000_000)]),
        onRead: reads,
      }),
    ).resolves.toEqual({ outcome: "refused", code: "file_not_safe" });

    expect(reads.mock.calls.length).toBeLessThanOrEqual(
      Math.ceil(BYTES.length / 65_536) + 1,
    );
  });
});
