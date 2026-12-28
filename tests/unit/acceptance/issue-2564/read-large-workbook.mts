import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";

import { workbook, writeWorkbook } from "../issue-2087/load-reader.mts";

const [step, file = "", kind, sheetBytes] = process.argv.slice(2);
const COLUMNS = 20;
const UNPACKED = Number(sheetBytes ?? "995000000");

const valueOf = (row: number, column: number) =>
  column === 0 ? `Person ${row}` : `Value ${column} of row ${row}`;

const valuesOf = (row: number) =>
  Array.from({ length: COLUMNS }, (_value, column) => valueOf(row, column));

function* manyRows() {
  for (let row = 1; row <= 100_000; row += 1) {
    yield valuesOf(row);
  }
}

function manyBytes(): Uint8Array {
  const start =
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';

  const end = "</sheetData></worksheet>";
  const sheet = Buffer.alloc(UNPACKED, " ");
  const note = "Gave at the spring dinner, and asked for a letter. ".repeat(3);
  let at = sheet.write(start);
  let row = 1;

  while (at < UNPACKED - 10_000) {
    const cells = valuesOf(row).map(
      (value) => `<c t="inlineStr"><is><t>${value} ${note}</t></is></c>`,
    );

    at += sheet.write(`<row r="${row}">${cells.join("")}</row>`, at);
    row += 1;
  }

  sheet.write(end, UNPACKED - end.length);

  return sheet;
}

async function write() {
  if (kind === "unpacked") {
    await writeFile(file, workbook({ sheets: [{ xml: manyBytes() }] }));

    return;
  }

  await writeFile(
    file,
    writeWorkbook([
      {
        name: "People",
        columns: valuesOf(0).map((header) => ({ header })),
        rows: manyRows(),
      },
    ]),
  );
}

async function read() {
  const { openCleanFile, readFacts } =
    await import("../../../../packages/api/src/admin/imports-migration/import-files.ts");

  const { size: sizeBytes } = await stat(file);

  const sealed = {
    sizeBytes,
    digest: createHash("sha256")
      .update(await readFile(file))
      .digest("hex"),
    generation: "1",
  };

  let renewed = performance.now();
  let longestWithoutLease = 0;
  let peakMemory = 0;
  const waited = monitorEventLoopDelay();

  const clean = await openCleanFile(
    {
      custody: {
        take: async () => await Promise.resolve({ receivedBytes: 0 }),
        place: async () => await Promise.resolve({ state: "closed" }),
        finish: async () => await Promise.resolve(sealed),
        discard: async () => {
          await Promise.resolve();
        },
        verdict: async () =>
          await Promise.resolve({ state: "clean", ...sealed }),
        read: () => createReadStream(file),
      },
    },
    {
      tenantId: "tenant-1",
      id: "file-1",
      state: "clean",
      type: "xlsx",
      receivedBytes: sizeBytes,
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
    },
    [],
    async () => {
      await Promise.resolve();
      const now = performance.now();
      longestWithoutLease = Math.max(longestWithoutLease, now - renewed);
      renewed = now;
      peakMemory = Math.max(peakMemory, process.memoryUsage.rss());
    },
  );

  if ("outcome" in clean) {
    throw new Error(clean.code);
  }

  const started = performance.now();
  const processorStarted = process.cpuUsage();
  renewed = started;
  waited.enable();
  const facts = await readFacts(clean);
  waited.disable();
  const { user, system } = process.cpuUsage(processorStarted);

  console.log(
    JSON.stringify({
      sizeBytes,
      seconds: Math.round(performance.now() - started) / 1000,
      processorSeconds: Math.round((user + system) / 1000) / 1000,
      peakMemory,
      longestWithoutLeaseMs: Math.round(longestWithoutLease),
      longestBlockMs: Math.round(waited.max / 1_000_000),
      result:
        "outcome" in facts
          ? facts.code
          : { rowCount: facts.rowCount, sheet: facts.sheet },
    }),
  );
}

await (step === "write" ? write() : read());
