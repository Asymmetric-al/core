import { z } from "zod";

import { designSystemConfig } from "../../../../tooling/eslint-config/design-system.mjs";

const severity = z.enum(["off", "warn", "error"]);
const rule = z.union([severity, z.tuple([severity], z.unknown())]);
const rules = z.record(z.string(), rule);

export function fixtureConfig(rootDir = process.cwd()) {
  return designSystemConfig({ rootDir }).map((entry) => ({
    ...entry,
    rules: rules.parse(entry.rules),
  }));
}
