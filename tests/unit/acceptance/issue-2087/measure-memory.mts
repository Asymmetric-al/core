import { createReadStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

import {
  readWorkbookInParts,
  workbook,
  writeWorkbook,
} from "./load-reader.mts";

const rows = Number(process.argv[2] ?? "10000");
const asShared = process.argv[3] === "shared";
const folder = await mkdtemp(path.join(tmpdir(), "al-2087-"));
const file = path.join(folder, "people.xlsx");

function* people() {
  for (let row = 0; row < rows; row += 1) {
    yield [
      String(row).padStart(8, "0"),
      `Synthetic Person ${row}`,
      `person${row}@example.org`,
      "2027-03-01",
      "-25.00",
      "02134",
    ];
  }
}

const headers = ["ID", "Name", "Email", "Date", "Amount", "Postal code"];

function sharedWorkbook() {
  const lines = [headers, ...people()];

  return workbook({
    sheets: [
      {
        rows: lines
          .map(
            (values, line) =>
              `<row>${values.map((_value, column) => `<c t="s"><v>${line * headers.length + column}</v></c>`).join("")}</row>`,
          )
          .join(""),
      },
    ],
    strings: lines
      .flatMap((values) => values.map((value) => `<si><t>${value}</t></si>`))
      .join(""),
  });
}

const streamedWorkbook = () =>
  writeWorkbook([
    {
      name: "People",
      columns: headers.map((header) => ({ header })),
      rows: people(),
    },
  ]);

try {
  const written = await open(file, "w");

  for await (const part of asShared ? [sharedWorkbook()] : streamedWorkbook()) {
    await written.write(part);
  }

  const { size: fileBytes } = await written.stat();

  await written.close();
  globalThis.gc?.();

  const started = performance.now();
  const processorStarted = process.cpuUsage();
  let groups = 0;
  let mostHeld = 0;
  let peakMemory = 0;
  let rowCount = 0;

  for await (const group of readWorkbookInParts(
    {
      sourceRef: "ref",
      sourceDigest: "digest",
      parts: createReadStream(file),
    },
    { sheet: 1, headerRow: 1 },
    {
      id: "fixture-large",
      version: "1",
      purpose: "fixture-large",
      fields: [],
      bounds: {
        maxRows: 2_000_000,
        maxSlots: 20_000_000,
        maxCellBytes: 98_301,
        maxColumns: 16_384,
      },
      workbook: {
        maxFileBytes: 50_000_000,
        maxMembers: 4096,
        maxExpandedBytes: 1_000_000_000,
        maxExpansionRatio: 100,
        maxHeldBytes: 256_000_000,
        maxRowBytes: 1_048_576,
        maxXmlDepth: 64,
        maxXmlAttributes: 256,
        maxXmlPrefixes: 256,
        maxNameLength: 1024,
        maxFormatLength: 1024,
        maxMergedAreas: 10_000,
        maxFormulaAreas: 10_000,
        maxFilledSlots: 20_000_000,
        maxTextBytes: 1_000_000_000,
      },
    },
  )) {
    if (!group.ok) {
      throw new Error(group.code);
    }

    if (group.value.kind === "end") {
      ({ rowCount } = group.value.text);
    }

    groups += 1;

    if (groups % 5 === 0) {
      globalThis.gc?.();

      const { heapUsed, external } = process.memoryUsage();

      mostHeld = Math.max(mostHeld, heapUsed + external);
    }

    peakMemory = Math.max(peakMemory, process.memoryUsage.rss());
  }

  const { user, system } = process.cpuUsage(processorStarted);

  console.log(
    JSON.stringify({
      rows: rowCount,
      strings: asShared ? "shared" : "inline",
      fileBytes,
      peakMemory,
      mostHeld,
      seconds: Math.round(performance.now() - started) / 1000,
      processorSeconds: Math.round((user + system) / 1000) / 1000,
    }),
  );
} finally {
  await rm(folder, { recursive: true });
}
