import { registerHooks } from "node:module";
import { getHeapStatistics } from "node:v8";

const fileOf = (specifier: string) =>
  specifier === "../cells"
    ? "../cells/index.ts"
    : specifier.replace(/^\.\/[a-z-]+$/u, "$&.ts");

registerHooks({
  resolve: (specifier, context, next) => next(fileOf(specifier), context),
});

const { readTextInParts } =
  await import("../../../../packages/lib/import/text/index.ts");

const LINES_IN_A_PART = 100;
const PARTS = 6000;

const note = "Gave at the spring dinner, and asked for a letter.\r\n".repeat(
  17,
);

const line = `Ada Lovelace,ada@example.org,"${note}",94105,2024-01-31\r\n`;

const header = "Name,Email,Note,Postal,Date\r\n";
const part = new TextEncoder().encode(line.repeat(LINES_IN_A_PART));
const characters = header.length + PARTS * part.length;

async function* fileInParts() {
  yield new TextEncoder().encode(header);

  for (let sent = 0; sent < PARTS; sent += 1) {
    yield new Uint8Array(part);
  }
}

let rows = 0;
let lastOrdinal = 0;
let rowCount = 0;
let peakMemory = 0;

for await (const result of readTextInParts(
  { sourceRef: "ref-1", sourceDigest: "digest-1", parts: fileInParts() },
  { separator: ",", headerRow: 1 },
  {
    id: "fixture-large",
    version: "1",
    purpose: "fixture-large",
    fields: [],
    bounds: {
      maxRows: LINES_IN_A_PART * PARTS,
      maxSlots: 5 * (LINES_IN_A_PART * PARTS + 1),
      maxCellBytes: 1000,
      maxColumns: 5,
    },
  },
)) {
  peakMemory = Math.max(peakMemory, process.memoryUsage.rss());

  if (!result.ok) {
    throw new Error(result.code);
  }

  if (result.value.kind === "rows") {
    rows += result.value.rows.length;
    lastOrdinal = result.value.rows.at(-1)?.ordinal ?? 0;
  } else {
    ({ rowCount } = result.value.text);
  }
}

console.log(
  JSON.stringify({
    characters,
    heapLimit: getHeapStatistics().heap_size_limit,
    peakMemory,
    rows,
    lastOrdinal,
    rowCount,
  }),
);
