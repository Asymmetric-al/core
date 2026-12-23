import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { compileNativeOverlay } from "../../../setup/native-compiler";
import type { NativeDiagnostic } from "../../../setup/native-compiler";
import { ROOT } from "./harness";

const PROBE = path.join(
  ROOT,
  "packages/api/src/admin/imports-migration/type-probe.ts",
);

const HEAD = `import { createTelemetry, identifier, jobPayload } from "./telemetry";
import { OUTCOMES, refusal } from "./outcome-codes";
import type { Outcome } from "./outcome-codes";
declare const fileName: string;
const telemetry = createTelemetry();
const importId = identifier("7b1a4c5e-3f0d-4e55-9a51-0d4c5b7e2f10");
const threshold = { comparison: "above", limit: 0, observed: 1 } as const;
export const used = [fileName, telemetry, importId, threshold, jobPayload, OUTCOMES, refusal];
`;

const ACCEPTED = [
  `telemetry.log("stage_changed", { importId, stage: "importing", rowCount: 3, share: 0.5, startedAt: new Date(), outcome: "import_not_found" });`,
  `telemetry.raiseSignal({ monitorId: "M-Q19-3", owner: "engineering_on_call", threshold, facts: { importId } });`,
  `telemetry.recordMeasure({ measureId: "M-Q12-4", facts: { rowCount: 3 } });`,
  `jobPayload({ workflowName: "imports-migration/import.requested", tenantId: importId, subject: { type: "import", id: importId }, facts: {} });`,
];

const REFUSED = [
  [
    "a file name as an identifier",
    `telemetry.log("stage_changed", { importId: fileName });`,
  ],
  [
    "an import name under its own key",
    `telemetry.log("stage_changed", { importName: fileName });`,
  ],
  [
    "a header as a stage",
    `telemetry.log("stage_changed", { stage: fileName });`,
  ],
  [
    "a cell value as a count",
    `telemetry.log("stage_changed", { rowCount: fileName });`,
  ],
  [
    "a cell value as a date",
    `telemetry.log("stage_changed", { startedAt: fileName });`,
  ],
  [
    "free text as a safe code",
    `telemetry.log("stage_changed", { outcome: fileName });`,
  ],
  ["free text as an event", `telemetry.log(fileName, {});`],
  [
    "a file name in a job payload",
    `jobPayload({ workflowName: "imports-migration/import.requested", tenantId: importId, subject: { type: "import", id: fileName }, facts: {} });`,
  ],
  [
    "a signal without a monitor ID",
    `telemetry.raiseSignal({ owner: "engineering_on_call", threshold, facts: {} });`,
  ],
  [
    "a signal without an owner",
    `telemetry.raiseSignal({ monitorId: "M-Q19-3", threshold, facts: {} });`,
  ],
  [
    "a signal without a threshold",
    `telemetry.raiseSignal({ monitorId: "M-Q19-3", owner: "engineering_on_call", facts: {} });`,
  ],
  [
    "a learning measure raised as a signal",
    `telemetry.raiseSignal({ monitorId: "M-Q12-4", owner: "engineering_on_call", threshold, facts: {} });`,
  ],
  [
    "another learning measure raised as a signal",
    `telemetry.raiseSignal({ monitorId: "M-Q11-1", owner: "engineering_on_call", threshold, facts: {} });`,
  ],
  [
    "a learning measure with an owner",
    `telemetry.recordMeasure({ measureId: "M-Q12-4", owner: "engineering_on_call", facts: {} });`,
  ],
  ["a code outside the catalogue", `refusal(fileName);`],
  [
    "a catalogue entry without a next step",
    `export const entry: Outcome = { status: 404, reason: "Gone." };`,
  ],
] as const;

describe("#2545 types", () => {
  let diagnostics: NativeDiagnostic[];
  const first = HEAD.split("\n").length;

  beforeAll(() => {
    const text = `${HEAD}${[...ACCEPTED, ...REFUSED.map(([, line]) => line)].join("\n")}\n`;

    ({ diagnostics } = compileNativeOverlay({
      config: path.join(ROOT, "packages/api/tsconfig.json"),
      compilerOptions: { noEmit: true, incremental: false, rootDir: ROOT },
      roots: [PROBE],
      files: new Map([[PROBE, text]]),
    }));
  });

  const errorsAt = (line: number) =>
    diagnostics.filter((diagnostic) => diagnostic.line === line);

  it("accepts safe values", () => {
    expect(
      diagnostics.filter(
        (diagnostic) => diagnostic.line < first + ACCEPTED.length,
      ),
    ).toEqual([]);
  });

  it.each(REFUSED.map(([name], index) => [name, index] as const))(
    "refuses %s",
    (_name, index) => {
      expect(errorsAt(first + ACCEPTED.length + index)).not.toEqual([]);
    },
  );
});
