import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

test.each([
  [],
  ["--apply"],
  ["--tenant-id", "not-an-id"],
  ["--tenant-id", "00000000-0000-0000-0000-000000000001", "--all"],
])(
  "refuses ambiguous runs and never repeats arguments or credentials",
  (...args) => {
    const run = spawnSync(
      "bun",
      ["--no-env-file", "scripts/db/move-donor-accounts.mjs", ...args],
      {
        encoding: "utf-8",
        env: { PATH: process.env.PATH, BACKFILL_DATABASE_URL: "private-value" },
      },
    );

    expect(run.status).toBe(1);
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe('{"stopped":1}\n');
    expect(run.stdout).not.toMatch(/private-value|not-an-id|00000000/u);
  },
);

test.each([
  [],
  ["--back"],
  ["--actor", "operator"],
  ["--reason", "meeting"],
  ["--actor", "   ", "--reason", "meeting"],
  ["--actor", "operator", "--reason", " "],
  ["--actor", "op\nerator", "--reason", "meeting"],
  ["--actor", "operator", "--reason", "test\u007Freason"],
  ["--actor", "x".repeat(501), "--reason", "meeting"],
  ["--actor", "operator", "--reason", "x".repeat(501)],
  ["--actor", "operator", "--reason", "meeting", "--reason", "other", "--back"],
  ["--back", "--actor", "operator"],
  ["--back", "--reason", "meeting"],
])("rejects invalid attribution before database admission", (...args) => {
  const run = spawnSync(
    "bun",
    [
      "--no-env-file",
      "scripts/db/move-donor-accounts.mjs",
      "--tenant-id",
      "00000000-0000-0000-0000-000000000001",
      "--address",
      "give.example.test",
      "--apply",
      ...args,
    ],
    {
      encoding: "utf-8",
      env: { PATH: process.env.PATH, BACKFILL_DATABASE_URL: "invalid" },
    },
  );

  expect(run.status).toBe(1);
  expect(run.stderr).toBe("");
  expect(run.stdout).toBe('{"stopped":1}\n');
});
