import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";

import { endOfDay } from "../../../../../apps/admin/app/(app)/settings/agents/agent-text";

test("ends rights at the next local midnight even when the chosen day began at 1 am", () => {
  const moduleUrl = new URL(
    "../../../../../apps/admin/app/(app)/settings/agents/agent-text.ts",
    import.meta.url,
  ).href;

  const result = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { endOfDay } from ${JSON.stringify(moduleUrl)};
       console.log(endOfDay("2027-09-05"));`,
    ],
    {
      encoding: "utf-8",
      env: { ...process.env, TZ: "America/Santiago" },
    },
  );

  expect(result.trim()).toBe("2027-09-06T03:00:00.000Z");
});

test("uses the first local instant of the next day when midnight is skipped", () => {
  expect(endOfDay("2027-09-04")).toBe(new Date(2027, 8, 5).toISOString());
});

test("keeps the last day optional and counts leap days", () => {
  expect(endOfDay("")).toBeNull();
  expect(endOfDay("2028-02-29")).toBe(new Date(2028, 2, 1).toISOString());
});
