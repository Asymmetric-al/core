import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StoredFile } from "../../../../packages/api/src/admin/imports-migration/import-file-records";
import { createImportFileJob } from "../../../../packages/api/src/admin/imports-migration/import-file-job";
import {
  openCleanFile,
  readFacts,
} from "../../../../packages/api/src/admin/imports-migration/import-files";
import type { CustodyVerdict } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { leaseKeeper } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import {
  listSheets,
  readSheet,
} from "../../../../packages/api/src/admin/imports-migration/import-workbook";
import {
  checkImportFile,
  importProfiles,
} from "../../../../packages/lib/import/profiles";
import type * as Reader from "../../../../packages/lib/import/xlsx";
import { recordedTelemetry } from "../issue-2545/harness";
import { membersOf, workbook } from "../issue-2087/harness";
import {
  readSentFile,
  sendFile,
  stage,
  start,
  target,
  turnOn,
} from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { partsOf } from "../issue-2558/memory-custody";
import { REGISTRY } from "../issue-2552/harness";
import { NAMES, ONE_SHEET, people, rowsOf } from "./harness";

const opened = vi.hoisted(() => ({
  calls: [] as { name: string; target: unknown }[],
  wait: 0,
  isGivingRows: false,
  closed: false,
  limits: {},
  bounds: {},
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2564: the only seam is one dynamic import, so the test wraps the real reader to see when it is opened and with which limits. The reader still does the work.
vi.mock("@asym/lib/import/xlsx", async (importOriginal) => {
  const reader = await importOriginal<typeof Reader>();

  return {
    ...reader,
    readWorkbookSheets: async (
      ...given: Parameters<typeof reader.readWorkbookSheets>
    ) => {
      opened.calls.push({ name: "sheets", target: given[1] });

      if (opened.wait > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, opened.wait);
        });
      }

      const [source, profile] = given;
      const { workbook: limits } = profile;

      return await reader.readWorkbookSheets(
        source,
        limits === undefined
          ? profile
          : { ...profile, workbook: { ...limits, ...opened.limits } },
      );
    },
    readWorkbookInParts: async function* readWorkbookInParts(
      ...given: Parameters<typeof reader.readWorkbookInParts>
    ) {
      opened.calls.push({ name: "rows", target: given[2] });

      const [source, options, profile] = given;
      const { workbook: limits } = profile;

      const scoped = {
        ...profile,
        bounds: { ...profile.bounds, ...opened.bounds },
        ...(limits !== undefined && {
          workbook: { ...limits, ...opened.limits },
        }),
      };

      try {
        for await (const group of reader.readWorkbookInParts(
          source,
          options,
          scoped,
        )) {
          opened.isGivingRows = group.ok && group.value.kind === "rows";
          yield group;
        }
      } finally {
        opened.closed = true;
      }
    },
  };
});

const BYTES = workbook(ONE_SHEET);

const sealed = {
  sizeBytes: BYTES.length,
  digest: createHash("sha256").update(BYTES).digest("hex"),
  generation: "1",
};

const STORED: StoredFile = {
  tenantId: "tenant-1",
  id: "file-1",
  state: "clean",
  type: "xlsx",
  receivedBytes: BYTES.length,
  profile: { id: "staff-import", version: "3" },
  readRevision: 1,
  importRevision: 1,
  readFor: "person-1",
  stopped: undefined,
  separator: undefined,
  encoding: undefined,
  encodingConfirmed: false,
  rowCount: undefined,
  columnEnds: undefined,
  samples: undefined,
  sheets: undefined,
  sheet: undefined,
  formulaCells: undefined,
  ...sealed,
};

const reads = vi.fn<(bytes: number) => void>();

const readStored = async ({
  bytes = BYTES,
  state = "clean",
  stored = STORED,
  file: whole = sealed,
  keep,
}: {
  bytes?: Uint8Array;
  state?: CustodyVerdict["state"];
  stored?: StoredFile;
  file?: typeof sealed;
  keep?: () => Promise<void>;
} = {}) => {
  const file = await openCleanFile(
    {
      custody: {
        take: async () => await Promise.resolve({ receivedBytes: 0 }),
        place: async () => await Promise.resolve({ state: "closed" }),
        finish: async () => await Promise.resolve(sealed),
        verdict: async () =>
          await Promise.resolve(
            state === "clean" ? { state, ...whole } : { state },
          ),
        read: async function* read() {
          for await (const part of partsOf(bytes)) {
            reads(part.length);
            yield part;
          }
        },
      },
    },
    stored,
    [],
    keep,
  );

  return "outcome" in file ? file : await readFacts(file);
};

beforeEach(() => {
  opened.calls = [];
  opened.wait = 0;
  opened.isGivingRows = false;
  opened.closed = false;
  opened.limits = {};
  opened.bounds = {};
  reads.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#2564 before an Excel file is opened", () => {
  it.each([
    ["is being checked", "checking", "waiting", "file_being_checked"],
    ["was refused", "refused", "refused", "file_not_safe"],
    ["is infected", "infected", "infected", "file_infected"],
  ] as const)("opens no file that %s", async (_, verdict, state, code) => {
    await expect(readStored({ state: verdict })).resolves.toEqual({
      outcome: "refused",
      code,
    });
    await expect(readStored({ stored: { ...STORED, state } })).resolves.toEqual(
      {
        outcome: "refused",
        code,
      },
    );
    expect(reads).not.toHaveBeenCalled();
    expect(opened.calls).toEqual([]);
  });

  const changed = Uint8Array.from(BYTES);
  changed[BYTES.length - 1] = 1;

  it.each([
    ["another byte", changed],
    ["a byte more", Uint8Array.from([...BYTES, 0])],
    ["a byte less", BYTES.subarray(0, -1)],
    ["no byte", new Uint8Array()],
  ])("gives the reader nothing of a file with %s", async (_, bytes) => {
    await expect(readStored({ bytes })).resolves.toEqual({
      outcome: "refused",
      code: "file_not_safe",
    });
    expect(opened.calls).toEqual([]);
  });

  it("stops at the recorded size, however much custody would give", async () => {
    await readStored({
      bytes: Buffer.concat([BYTES, new Uint8Array(1_000_000)]),
    });

    expect(reads.mock.calls.length).toBeLessThanOrEqual(
      Math.ceil(BYTES.length / 65_536) + 1,
    );
    expect(opened.calls).toEqual([]);
  });

  it("opens the file with every limit of the profile it was accepted under", async () => {
    await expect(readStored()).resolves.toMatchObject({
      rowCount: 251,
      sheet: 1,
    });

    const { workbook: limits, bounds } = importProfiles.exact(
      "staff-import",
      "3",
    );

    expect(opened.calls.map(({ name }) => name)).toEqual(["sheets", "rows"]);

    for (const { target: given } of opened.calls) {
      expect(given).toMatchObject({
        version: "3",
        bounds,
        workbook: { ...limits, maxFileBytes: 50_000_000 },
      });
    }

    expect(limits).toMatchObject({
      maxExpandedBytes: 1_000_000_000,
      maxExpansionRatio: 100,
      maxMembers: 4096,
    });
  });
});

const UNPACKED = membersOf(ONE_SHEET).reduce(
  (total, { content }) => total + Buffer.byteLength(content),
  0,
);

describe("#2564 the limits inside an Excel file", () => {
  it.each([
    [
      "unpacked size",
      "maxExpandedBytes",
      UNPACKED,
      "excel_file_unpacks_too_large",
    ],
    [
      "number of parts",
      "maxMembers",
      membersOf(ONE_SHEET).length,
      "excel_file_has_too_many_parts",
    ],
  ] as const)(
    "take a file of exactly the largest %s and refuse one more, before a sheet is listed",
    async (_, limit, most, code) => {
      opened.limits = { [limit]: most };
      await expect(readStored()).resolves.toMatchObject({ rowCount: 251 });

      opened.limits = { [limit]: most - 1 };
      opened.calls = [];
      await expect(readStored()).resolves.toEqual({ outcome: "refused", code });
      expect(opened.calls.map(({ name }) => name)).toEqual(["sheets"]);
    },
  );

  it("keeps sheets only when another sheet can fit", async () => {
    const twoSheets = workbook({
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
    });

    const meta = {
      sizeBytes: twoSheets.length,
      digest: createHash("sha256").update(twoSheets).digest("hex"),
      generation: "1",
    };

    const readSheet1 = async (
      limits: Record<string, number>,
      bounds: Record<string, number> = {},
    ) => {
      opened.limits = limits;
      opened.bounds = bounds;

      return await readStored({
        bytes: twoSheets,
        file: meta,
        stored: { ...STORED, ...meta, sheet: 1 },
      });
    };

    const readSheet2 = async (
      limits: Record<string, number>,
      bounds: Record<string, number> = {},
    ) => {
      opened.limits = limits;
      opened.bounds = bounds;

      return await readStored({
        bytes: twoSheets,
        file: meta,
        stored: { ...STORED, ...meta, sheet: 2 },
      });
    };

    await expect(readSheet1({ maxTextBytes: 250 })).resolves.toMatchObject({
      outcome: "refused",
      code: "file_over_limits",
      sheets: [
        { ordinal: 1, name: "Big" },
        { ordinal: 2, name: "Small" },
      ],
    });
    await expect(readSheet2({ maxTextBytes: 250 })).resolves.toMatchObject({
      sheet: 2,
      rowCount: 2,
    });

    await expect(readSheet1({}, { maxCellBytes: 100 })).resolves.toEqual({
      outcome: "refused",
      code: "file_over_limits",
    });
    await expect(readSheet1({ maxRowBytes: 100 })).resolves.toEqual({
      outcome: "refused",
      code: "file_over_limits",
    });
    await expect(readSheet1({}, { maxColumns: 2 })).resolves.toEqual({
      outcome: "refused",
      code: "file_over_limits",
    });
  });
});

describe("#2564 the lease of a long read", () => {
  it("is checked while the reader works between groups", async () => {
    opened.wait = 3500;
    let kept = 0;
    let keptWhileListed = 0;

    await expect(
      readStored({
        keep: async () => {
          await Promise.resolve();
          kept += 1;
          keptWhileListed += opened.calls.length === 1 ? 1 : 0;
        },
      }),
    ).resolves.toMatchObject({ rowCount: 251 });

    expect(keptWhileListed).toBeGreaterThanOrEqual(2);
    expect(kept).toBeGreaterThan(keptWhileListed);
  });

  it("is checked with every group of rows, however quick each one is", async () => {
    let keptWhileRowsCame = 0;

    const bytes = workbook({
      sheets: [{ rows: rowsOf([NAMES, ...people(24_000)]) }],
    });

    const file = {
      sizeBytes: bytes.length,
      digest: createHash("sha256").update(bytes).digest("hex"),
      generation: "1",
    };

    await readStored({
      bytes,
      file,
      stored: { ...STORED, ...file },
      keep: async () => {
        await Promise.resolve();
        keptWhileRowsCame += opened.isGivingRows ? 1 : 0;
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
    opened.wait = 2500;

    await expect(
      readStored({
        keep: async () => {
          await Promise.resolve();

          if (opened.calls.length > 0) {
            throw new Error("The lease is lost");
          }
        },
      }),
    ).rejects.toThrow("The lease is lost");
    expect(opened.calls.map(({ name }) => name)).toEqual(["sheets"]);
  });
});

describe("#2564 stopping an open workbook", () => {
  const bytes = workbook({
    sheets: [
      { rows: rowsOf([NAMES, ...people(1)]) },
      { rows: rowsOf([NAMES, ...people(1200)]) },
    ],
  });

  const source = {
    bytes,
    sourceRef: "file",
    sourceDigest: createHash("sha256").update(bytes).digest("hex"),
  };

  const accepted = checkImportFile(
    importProfiles.current("staff-import"),
    { type: "xlsx", sizeBytes: bytes.length },
    [],
  );

  if (!accepted.ok) {
    throw new Error(accepted.code);
  }

  const pause = (duringListing: boolean) => {
    const resume = Promise.withResolvers<undefined>();
    let blocks = 0;
    let pausedAt = 0;
    let ready = duringListing;

    const checkpoint = async () => {
      blocks += 1;

      if (ready && blocks > 2 && pausedAt === 0) {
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
    expect(opened.closed).toBe(true);
    await held.expectStopped();
  });

  it("closes the real iterator when the consumer stops after a group", async () => {
    const rows = readSheet(accepted, source, { sheet: 1, headerRow: 1 });

    await expect(rows.next()).resolves.toMatchObject({ done: false });
    await rows.return();
    expect(opened.closed).toBe(true);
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
