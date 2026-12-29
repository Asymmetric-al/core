import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { compileNativeOverlay } from "../../../setup/native-compiler";
import type { NativeDiagnostic } from "../../../setup/native-compiler";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const PROBE = path.join(ROOT, "packages/lib/import/profiles/type-probe.ts");

const HEAD = `import type { ImportArchiveEntryFacts, ImportFileFacts, ImportLimitOperator, ImportProfileChange, QueuedImportProfile, SelfImportProfile, SwitchRunningTotals } from "./types";
declare const queued: QueuedImportProfile;
declare const self: SelfImportProfile;
declare const change: ImportProfileChange;
const { maxRows, ...withoutRows } = change.valueReasons;
const { holdReviewDays, ...withoutHold } = self;
export const used = [queued, maxRows, holdReviewDays, withoutRows, withoutHold];
`;

const ACCEPTED = [
  "export const a: ImportProfileChange = { ...change, valueReasons: { ...withoutRows, maxRows } };",
  "export const b: SelfImportProfile = { ...withoutHold, holdReviewDays };",
  'export const c: ImportLimitOperator = "phase_30_product_owner";',
  'export const c2: ImportFileFacts = { type: "zip", sizeBytes: 10 };',
  'export const c3: ImportArchiveEntryFacts = { type: "csv", compressedBytes: 1, uncompressedBytes: 10 };',
  "export const c4: SwitchRunningTotals = { totalBytes: 10, totalRows: 5 };",
];

const REFUSED = [
  [
    "a value without its reason",
    "export const d: ImportProfileChange = { ...change, valueReasons: withoutRows };",
  ],
  [
    "a refused second job without the self-import settings",
    "export const e: SelfImportProfile = withoutHold;",
  ],
  [
    "a queueing profile that refuses a second job",
    'export const f: QueuedImportProfile = { ...queued, secondHeavyJob: "refused" };',
  ],
  [
    "a person's handle as operator",
    'export const g: ImportLimitOperator = "cobmojo";',
  ],
  [
    "a setting that skips the File safety check",
    "export const h: QueuedImportProfile = { ...queued, skipFileSafetyCheck: true };",
  ],
  [
    "Switch totals on a self-import profile",
    "export const i: SelfImportProfile = { ...self, switchTotals: { maxTotalBytes: 10, maxTotalRows: 10 } };",
  ],
  [
    "a file name on a file check",
    'export const j: ImportFileFacts = { type: "csv", sizeBytes: 10, fileName: "people.csv" };',
  ],
  [
    "a file name on a ZIP entry check",
    'export const k: ImportArchiveEntryFacts = { type: "csv", compressedBytes: 1, uncompressedBytes: 10, fileName: "people.csv" };',
  ],
  [
    "a file name on a Switch totals check",
    'export const l: SwitchRunningTotals = { totalBytes: 10, totalRows: 5, fileName: "people.csv" };',
  ],
] as const;

describe("#2551 types", () => {
  let diagnostics: NativeDiagnostic[];
  const first = HEAD.split("\n").length;

  beforeAll(() => {
    const text = `${HEAD}${[...ACCEPTED, ...REFUSED.map(([, line]) => line)].join("\n")}\n`;

    ({ diagnostics } = compileNativeOverlay({
      config: path.join(ROOT, "packages/lib/tsconfig.json"),
      compilerOptions: { noEmit: true, incremental: false, rootDir: ROOT },
      roots: [PROBE],
      files: new Map([[PROBE, text]]),
    }));
  });

  it("accepts complete profiles", () => {
    expect(
      diagnostics.filter(({ line }) => line < first + ACCEPTED.length),
    ).toEqual([]);
  });

  it.each(REFUSED.map(([name], index) => [name, index] as const))(
    "refuses %s",
    (_name, index) => {
      expect(
        diagnostics.filter(
          ({ line }) => line === first + ACCEPTED.length + index,
        ),
      ).toHaveLength(1);
    },
  );
});
