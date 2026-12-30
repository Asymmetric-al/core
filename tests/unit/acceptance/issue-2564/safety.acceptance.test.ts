import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type * as Zlib from "node:zlib";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createImportFileJob } from "../../../../packages/api/src/admin/imports-migration/import-file-job";
import { leaseKeeper } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import {
  listSheets,
  readSheet,
} from "../../../../packages/api/src/admin/imports-migration/import-workbook";
import {
  checkImportFile,
  importProfiles,
} from "../../../../packages/lib/import/profiles";
import { recordedTelemetry } from "../issue-2545/harness";
import { membersOf, workbook } from "../issue-2087/harness";
import type { Fixture } from "../issue-2087/harness";
import {
  readSentFile,
  sendFile,
  stage,
  start,
  target,
  turnOn,
} from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { REGISTRY } from "../issue-2552/harness";
import { NAMES, ONE_SHEET, people, rowsOf } from "./harness";
import { openStored, readStored, withLimits } from "./stored-workbook";
import type { Limits } from "./stored-workbook";

const unpacking = vi.hoisted(() => ({
  parts: [] as Zlib.InflateRaw[],
  firstPartAfterMs: 0,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2564: Node's unpacker is the one outside resource that the Excel reader holds, and no caller can pass it in. The real one still does the work. The test sees each part it opens and can make the first one slow.
vi.mock("node:zlib", async (importOriginal) => {
  const zlib = await importOriginal<typeof Zlib>();

  return {
    ...zlib,
    createInflateRaw: (options?: Zlib.ZlibOptions) => {
      const part = zlib.createInflateRaw(options);
      const chunks = part[Symbol.asyncIterator].bind(part);

      if (unpacking.parts.push(part) > 1) {
        return part;
      }

      return Object.assign(part, {
        [Symbol.asyncIterator]: async function* slowed() {
          await sleep(unpacking.firstPartAfterMs);
          yield* chunks();
        },
      });
    },
  };
});

const openParts = () =>
  unpacking.parts.filter(({ destroyed }) => !destroyed).length;

const sourceOf = (bytes: Uint8Array) => ({
  bytes,
  sourceRef: "file",
  sourceDigest: createHash("sha256").update(bytes).digest("hex"),
});

const acceptedAt = (sizeBytes: number) => {
  const accepted = checkImportFile(
    importProfiles.current("staff-import"),
    { type: "xlsx", sizeBytes },
    [],
  );

  if (!accepted.ok) {
    throw new Error(accepted.code);
  }

  return accepted;
};

const BYTES = workbook(ONE_SHEET);

const MANY_ROWS = workbook({
  sheets: [{ rows: rowsOf([NAMES, ...people(24_000)]) }],
});

beforeEach(() => {
  unpacking.parts = [];
  unpacking.firstPartAfterMs = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#2564 the profile an Excel file was accepted under", () => {
  const { workbook: limits, bounds } = importProfiles.exact(
    "staff-import",
    "3",
  );

  it("gives the file every limit it is read with", async () => {
    await expect(openStored(BYTES)).resolves.toMatchObject({
      accepted: {
        target: {
          version: "3",
          bounds,
          workbook: { ...limits, maxFileBytes: 50_000_000 },
        },
      },
    });
    await expect(readStored(BYTES)).resolves.toMatchObject({
      rowCount: 251,
      sheet: 1,
    });

    expect(limits).toMatchObject({
      maxExpandedBytes: 1_000_000_000,
      maxExpansionRatio: 100,
      maxMembers: 4096,
    });
  });

  it.each([
    ...Object.keys(bounds).map((limit) => ["bounds", limit]),
    ...Object.keys({ ...limits, maxFileBytes: 0 }).map((limit) => [
      "workbook",
      limit,
    ]),
  ])(
    "takes %s.%s along to the list of sheets and to the rows",
    async (group = "", limit = "") => {
      const accepted = withLimits(acceptedAt(BYTES.length), {
        [group]: { [limit]: 0 },
      });

      const source = sourceOf(BYTES);
      const refused = "Every import limit must be a positive whole number";

      await expect(listSheets(accepted, source)).rejects.toThrow(refused);
      await expect(
        readSheet(accepted, source, { sheet: 1, headerRow: 1 }).next(),
      ).rejects.toThrow(refused);
    },
  );
});

const TWO_SHEETS: Fixture = {
  sheets: [
    {
      name: "Big",
      rows: rowsOf([
        NAMES,
        ["Ana", "Reyes", "a".repeat(200)],
        ["Bo", "Okoro", "b".repeat(200)],
      ]),
    },
    {
      name: "Small",
      rows: rowsOf([NAMES, ["Cy", "Park", "cy@example.org"]]),
    },
  ],
};

const unpackedSize = (fixture: Fixture) =>
  membersOf(fixture).reduce(
    (total, { content }) => total + Buffer.byteLength(content),
    0,
  );

const partCount = (fixture: Fixture) => membersOf(fixture).length;

describe("#2564 the limits inside an Excel file", () => {
  it.each([
    [
      "unpacked size",
      "maxExpandedBytes",
      unpackedSize,
      "excel_file_unpacks_too_large",
    ],
    [
      "number of parts",
      "maxMembers",
      partCount,
      "excel_file_has_too_many_parts",
    ],
  ] as const)(
    "take a file of exactly the largest %s and refuse one more, before a sheet is listed",
    async (_, limit, sizeOf, code) => {
      const read = async (fixture: Fixture, most: number) =>
        await readStored(workbook(fixture), {
          limits: { workbook: { [limit]: most } },
        });

      await expect(read(ONE_SHEET, sizeOf(ONE_SHEET))).resolves.toMatchObject({
        rowCount: 251,
      });
      await expect(read(TWO_SHEETS, sizeOf(TWO_SHEETS))).resolves.toMatchObject(
        {
          code: "sheet_needed",
          sheets: [{ name: "Big" }, { name: "Small" }],
        },
      );

      for (const fixture of [ONE_SHEET, TWO_SHEETS]) {
        await expect(read(fixture, sizeOf(fixture) - 1)).resolves.toEqual({
          outcome: "refused",
          code,
        });
      }
    },
  );

  it("keeps sheets only when another sheet can fit", async () => {
    const twoSheets = workbook(TWO_SHEETS);

    const read = async (sheet: number, limits: Limits) =>
      await readStored(twoSheets, { stored: { sheet }, limits });

    await expect(
      read(1, { workbook: { maxTextBytes: 250 } }),
    ).resolves.toMatchObject({
      outcome: "refused",
      code: "file_over_limits",
      sheets: [
        { ordinal: 1, name: "Big" },
        { ordinal: 2, name: "Small" },
      ],
    });
    await expect(
      read(2, { workbook: { maxTextBytes: 250 } }),
    ).resolves.toMatchObject({
      sheet: 2,
      rowCount: 2,
    });

    await expect(read(1, { bounds: { maxCellBytes: 100 } })).resolves.toEqual({
      outcome: "refused",
      code: "file_over_limits",
    });
    await expect(read(1, { workbook: { maxRowBytes: 100 } })).resolves.toEqual({
      outcome: "refused",
      code: "file_over_limits",
    });
    await expect(read(1, { bounds: { maxColumns: 2 } })).resolves.toEqual({
      outcome: "refused",
      code: "file_over_limits",
    });
  });
});

describe("#2564 the lease of a long read", () => {
  it("is checked while the reader works between groups", async () => {
    unpacking.firstPartAfterMs = 3500;
    const partsAtCheck: number[] = [];

    await expect(
      readStored(BYTES, {
        keep: async () => {
          await Promise.resolve();
          partsAtCheck.push(unpacking.parts.length);
        },
      }),
    ).resolves.toMatchObject({ rowCount: 251 });

    expect(
      partsAtCheck.filter((parts) => parts === 1).length,
    ).toBeGreaterThanOrEqual(2);
    expect(partsAtCheck.at(-1)).toBeGreaterThan(1);
  });

  it("is checked with every group of rows, however quick each one is", async () => {
    let keptWhileRowsCame = 0;

    await readStored(MANY_ROWS, {
      keep: async () => {
        await Promise.resolve();
        keptWhileRowsCame += openParts();
      },
    });

    expect(keptWhileRowsCame).toBeGreaterThanOrEqual(3);
  });

  it("renews after each half lease and propagates a failed renewal", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const renew = vi.fn<() => Promise<string>>().mockResolvedValue("extended");

    try {
      const { leaseSeconds } = importProfiles.current("staff-import");

      const keep = leaseKeeper({
        tenantId: "tenant",
        subject: { type: "file", id: "upload" },
        dispatchRequestId: "request",
        planRevision: 0,
        chunk: 1,
        chunkSize: 100,
        offset: 0,
        fencingToken: 1,
        leaseSeconds,
        renew,
      });

      for (let period = 1; period <= 4; period += 1) {
        clock.mockReturnValue(period * 60_000 - 1);
        await keep();
        expect(renew).toHaveBeenCalledTimes(period - 1);
        clock.mockReturnValue(period * 60_000);
        await keep();
        expect(renew).toHaveBeenCalledTimes(period);
      }

      clock.mockReturnValue(300_000);
      renew.mockRejectedValueOnce(new Error("The lease is lost"));
      await expect(keep()).rejects.toThrow("The lease is lost");
      expect(renew).toHaveBeenCalledTimes(5);
    } finally {
      clock.mockRestore();
    }
  });

  it("ends the read when it is lost", async () => {
    unpacking.firstPartAfterMs = 2500;

    await expect(
      readStored(BYTES, {
        keep: async () => {
          await Promise.resolve();

          if (unpacking.parts.length > 0) {
            throw new Error("The lease is lost");
          }
        },
      }),
    ).rejects.toThrow("The lease is lost");
    expect(unpacking.parts).toHaveLength(1);
    expect(openParts()).toBe(0);
  });
});

describe("#2564 stopping an open workbook", () => {
  const bytes = workbook({
    sheets: [
      { rows: rowsOf([NAMES, ...people(1)]) },
      { rows: rowsOf([NAMES, ...people(1200)]) },
    ],
  });

  const source = sourceOf(bytes);
  const accepted = acceptedAt(bytes.length);

  const pause = (duringListing: boolean) => {
    const resume = Promise.withResolvers<undefined>();
    let blocks = 0;
    let pausedAt = 0;
    let ready = duringListing;

    const checkpoint = async () => {
      blocks += 1;

      if (ready && openParts() > 0 && pausedAt === 0) {
        pausedAt = blocks;
        await resume.promise;
      }
    };

    const keep = async () => {
      await Promise.resolve();

      if (pausedAt > 0) {
        setImmediate(() => resume.resolve(undefined));
        throw new Error("The lease is lost");
      }
    };

    const file = { ...source, checkpoint };

    return {
      file,
      keep,
      arm() {
        ready = true;
      },
      async expectStopped() {
        await resume.promise;
        expect(pausedAt).toBeGreaterThan(2);
        expect(blocks).toBe(pausedAt);
        expect(openParts()).toBe(0);
      },
    };
  };

  it("stops at the next archive block if the lease is lost during listing", async () => {
    const held = pause(true);

    await expect(listSheets(accepted, held.file, held.keep)).rejects.toThrow(
      "The lease is lost",
    );
    await held.expectStopped();
  });

  it("stops during the final iterator step while checking the other sheet", async () => {
    const held = pause(false);

    const rows = readSheet(
      accepted,
      held.file,
      { sheet: 1, headerRow: 1 },
      held.keep,
    );

    await expect(rows.next()).resolves.toMatchObject({
      value: { ok: true, value: { kind: "rows" } },
    });
    held.arm();
    await expect(rows.next()).rejects.toThrow("The lease is lost");
    await held.expectStopped();
  });

  it("closes the real iterator when the consumer stops after a group", async () => {
    const rows = readSheet(acceptedAt(MANY_ROWS.length), sourceOf(MANY_ROWS), {
      sheet: 1,
      headerRow: 1,
    });

    await expect(rows.next()).resolves.toMatchObject({ done: false });
    expect(openParts()).toBe(1);
    await rows.return();
    expect(openParts()).toBe(0);
  });
});

const SHEET = "Marker-Sheet Müller";
const CELL = "Marker-Cell 😀";

describe("#2564 the words of an Excel file", () => {
  it.each([
    ["one sheet", {}, 1],
    ["several sheets", {}, 2],
    ["a limit it is over", { after: " ".repeat(500_000) }, 1],
    ["damaged XML", { after: `<${CELL}>` }, 1],
  ])(
    "are in no payload, log, trace or error, with %s",
    async (_, more, count) => {
      const telemetry = recordedTelemetry();
      const world = memoryWorld();
      await turnOn(world);
      const plain = stage(world);

      const s = {
        ...plain,
        fileJob: createImportFileJob({
          owners: plain.owners,
          access: plain.ports.access,
          registry: REGISTRY,
          telemetry: telemetry.ports,
        }),
      };

      const sent = await sendFile(
        s,
        {
          ...target(await start(s)),
          fileName: "Marker-File.xlsx",
          fileType: "xlsx",
        },
        workbook({
          sheets: Array.from({ length: count }, (_value, index) => ({
            name: `${SHEET} ${index}`,
            rows: rowsOf([[...NAMES, CELL], ...people(2)]),
            ...more,
          })),
        }),
      );

      const requests = await world.work.requests();
      await readSentFile(s, sent);

      const said = [
        telemetry.written(),
        JSON.stringify(requests),
        JSON.stringify(await world.work.requests()),
      ].join("\n");

      expect(requests).not.toEqual([]);
      expect(telemetry.written()).toMatch(/\S/u);
      expect(said).not.toContain("Marker");
    },
  );
});
