import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { getHeapStatistics } from "node:v8";

registerHooks({
  resolve: (specifier, context, next) => {
    if (!/^\.{1,2}\//u.test(specifier) || /\.\w+$/u.test(specifier)) {
      return next(specifier, context);
    }

    const file = new URL(`${specifier}.ts`, context.parentURL);

    return next(
      existsSync(fileURLToPath(file)) ? file.href : `${specifier}/index.ts`,
      context,
    );
  },
});

const { openCleanFile, readFacts } =
  await import("../../../../packages/api/src/admin/imports-migration/import-files.ts");

const LINES_IN_A_PART = 100;
const PARTS = 3500;

const note = "Gave at the spring dinner, and asked for a letter.\r\n".repeat(
  17,
);

const header = new TextEncoder().encode("Name,Email,Note,Postal,Date\r\n");

const part = new TextEncoder().encode(
  `Ada Lovelace,ada@example.org,"${note}",94105,2024-01-31\r\n`.repeat(
    LINES_IN_A_PART,
  ),
);

let peakMemory = 0;

async function* fileInParts() {
  yield await Promise.resolve(header);

  for (let sent = 0; sent < PARTS; sent += 1) {
    peakMemory = Math.max(peakMemory, process.memoryUsage.rss());

    yield new Uint8Array(part);
  }
}

const hash = createHash("sha256").update(header);

for (let sent = 0; sent < PARTS; sent += 1) {
  hash.update(part);
}

const sealed = {
  sizeBytes: header.length + PARTS * part.length,
  digest: hash.digest("hex"),
  generation: "1",
};

const file = await openCleanFile(
  {
    custody: {
      take: async () => await Promise.resolve({ receivedBytes: 0 }),
      place: async () => await Promise.resolve({ state: "closed" }),
      finish: async () => await Promise.resolve(sealed),
      discard: async () => {
        await Promise.resolve();
      },
      verdict: async () => await Promise.resolve({ state: "clean", ...sealed }),
      read: fileInParts,
    },
  },
  {
    tenantId: "tenant-1",
    id: "file-1",
    state: "clean",
    type: "csv",
    receivedBytes: sealed.sizeBytes,
    profile: { id: "staff-import", version: "2" },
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
);

if ("outcome" in file) {
  throw new Error(file.code);
}

const started = performance.now();
const facts = await readFacts(file);
const seconds = (performance.now() - started) / 1000;

console.log(
  JSON.stringify({
    sizeBytes: sealed.sizeBytes,
    heapLimit: getHeapStatistics().heap_size_limit,
    peakMemory,
    seconds,
    facts,
  }),
);
