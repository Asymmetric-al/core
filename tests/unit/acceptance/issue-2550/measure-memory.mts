import { performance } from "node:perf_hooks";

import { writeWorkbook } from "./load-writer.mts";

const rows = Number(process.argv[2] ?? "10000");

async function* people() {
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
const started = performance.now();
let bytes = 0;
let peakMemory = 0;
let mostHeld = 0;
let parts = 0;

for await (const part of writeWorkbook([
  {
    name: "People",
    columns: headers.map((header) => ({ header })),
    rows: people(),
  },
])) {
  bytes += part.length;
  parts += 1;

  if (parts % 50 === 0) {
    globalThis.gc?.();

    const { heapUsed, external } = process.memoryUsage();

    mostHeld = Math.max(mostHeld, heapUsed + external);
  }

  peakMemory = Math.max(peakMemory, process.memoryUsage.rss());
}

console.log(
  JSON.stringify({
    rows,
    bytes,
    peakMemory,
    mostHeld,
    seconds: Math.round(performance.now() - started) / 1000,
  }),
);
