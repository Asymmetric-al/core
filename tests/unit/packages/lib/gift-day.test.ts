import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { formatGiftDay } from "../../../../packages/lib/hooks/use-locale-format";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));

const moduleUrl = new URL(
  "../../../../packages/lib/hooks/use-locale-format.ts",
  import.meta.url,
).href;

const sameDay = [
  "2026-07-01",
  "2026-07-01T00:00:00.000Z",
  "2026-07-01T00:00:00+00:00",
];

describe("formatGiftDay", () => {
  it.each([
    "Pacific/Pago_Pago",
    "America/Los_Angeles",
    "UTC",
    "Asia/Tokyo",
    "Pacific/Kiritimati",
  ])("shows the day the gift was given on to a reader in %s", (timeZone) => {
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        `import { formatGiftDay } from ${JSON.stringify(moduleUrl)};
process.stdout.write(JSON.stringify([
  Intl.DateTimeFormat().resolvedOptions().timeZone,
  ...${JSON.stringify(sameDay)}.map(formatGiftDay),
]));`,
      ],
      {
        cwd: repoRoot,
        encoding: "utf-8",
        env: { ...process.env, TZ: timeZone },
      },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      timeZone,
      ...sameDay.map(() => "Jul 1, 2026"),
    ]);
  });

  it.each([null, undefined, "", "not a day"])(
    "has no day to show for %j",
    (value) => {
      expect(formatGiftDay(value)).toBeNull();
    },
  );
});
