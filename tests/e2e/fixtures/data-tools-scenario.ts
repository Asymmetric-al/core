import { z } from "zod";

import { importAnswer } from "../../../packages/api/src/admin/imports-migration/import-answers";
import { DATA_TOOLS_KEYS } from "../../../packages/api/src/admin/imports-migration/data-tools-levels";

export const SCENARIO_COOKIE = "asym_e2e_data_tools";

const levels = z.enum(["view", "manage", "admin"]);

export const scenarioSchema = z.strictObject({
  id: z.guid(),
  module: z.enum(["present", "absent", "unavailable"]),
  level: levels.nullable(),
  permissions: z.array(
    z.enum([
      ...DATA_TOOLS_KEYS,
      "clearance",
      "record_contributions",
      "correct_giving_history",
      "create_fields",
    ]),
  ),
  switches: z.json(),
  clearedManageHolder: z.boolean().nullable(),
  failImportRead: z.boolean(),
  startedImport: z.strictObject({ id: z.guid(), name: z.string() }).nullable(),
  streamedStatus: z
    .strictObject({
      status: importAnswer.shape.status,
      progress: z.string(),
    })
    .nullable(),
});

export type Scenario = z.output<typeof scenarioSchema>;

export const IMPORTS = {
  own: {
    id: "33333333-3333-4333-8333-333333333333",
    tenantId: "00000000-0000-0000-0000-000000000001",
    name: "Spring supporters",
  },
  foreign: {
    id: "44444444-4444-4444-8444-444444444444",
    tenantId: "00000000-0000-0000-0000-000000000002",
    name: "Harbor Light supporters",
  },
} as const;

export const UNKNOWN_IMPORT = "55555555-5555-4555-8555-555555555555";

export const VALUES_TAB = {
  label: "Fixture values",
  href: "/data-tools/fixture-values",
} as const;

export const SECRET_VALUES = {
  first: "ada@example.test",
  second: "grace@example.test",
} as const;

export const encodeScenario = (scenario: Scenario): string =>
  Buffer.from(JSON.stringify(scenario)).toString("base64url");

export function decodeScenario(value: string): Scenario | undefined {
  try {
    return scenarioSchema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf-8")),
    );
  } catch {
    return undefined;
  }
}
