import { describe, expect, it } from "vitest";

import { runCli } from "../../../scripts/ops/outside-journal.mts";

const env = {
  DATABASE: "postgresql://postgres:postgres@127.0.0.1:1/none",
  KEY_ID: "id",
  KEY: "secret",
};

const store = [
  "--store-endpoint",
  "http://127.0.0.1:1",
  "--store-bucket",
  "journal",
  "--store-key-id-env",
  "KEY_ID",
  "--store-key-env",
  "KEY",
];

const database = ["--database-url-env", "DATABASE"];

const run = (args: string[], more: Record<string, string> = {}) =>
  runCli(args, { env: { ...env, ...more }, log: () => undefined });

describe("AL-2683: the command line of the outside journal", () => {
  it.each([
    [[], "Usage:"],
    [["stop"], "Usage:"],
    [["write", ...store], "--database-url-env is missing"],
    [["resume-original", ...store], "--database-url-env is missing"],
    [["resume-original", ...database, ...store, "--apply"], "--apply"],
    [["resume-original", ...database, ...store, "--take-over"], "--take-over"],
    [
      ["resume-original", ...database, ...store, "--older-backup"],
      "--older-backup",
    ],
    [
      ["resume-original", ...database, ...store, "--leave-out", "1"],
      "--leave-out",
    ],
    [
      ["resume-original", ...database, ...store, "--keep-days", "1"],
      "--keep-days",
    ],
    [["replay", ...database, ...store.slice(2)], "--store-endpoint is missing"],
    [["expect-restore", ...store, ...database], "--database-url-env"],
    [["replay", ...database, ...store, "--keep-days", "30"], "--keep-days"],
    [["write", ...database, ...store, "--apply"], "--apply"],
    [["write", ...database, ...store, "--older-backup"], "--older-backup"],
    [["replay", ...database, ...store, "--take-over"], "--take-over"],
    [["write", ...database, ...store, "--leave-out", "7"], "--leave-out"],
    [["replay", ...database, ...store, "--leave-out", "7,"], "such as 7"],
    [
      ["replay", ...database, ...store, "--leave-out", "7", "--leave-out=12"],
      "--leave-out is given more than once",
    ],
    [
      ["write", ...database, ...store, ...database],
      "--database-url-env is given more than once",
    ],
    [["replay", ...database, ...store, "--apply"], "--receipt is missing"],
    [
      ["replay", ...database, ...store, "--receipt", "12"],
      "--receipt must be a receipt",
    ],
    [["write", ...database, ...store, "--receipt", "1:ab"], "--receipt"],
    [["write", ...database, ...store, "--keep-days", "0"], "at least 1"],
    [["write", ...database, ...store, "--keep-days", "a month"], "at least 1"],
    [["write", "--database-url-env", "NOWHERE", ...store], "is not set"],
  ])("refuses %j", async (args, message) => {
    await expect(run(args)).rejects.toThrow(message);
  });

  it("refuses a store, a database and a proxy that are not on this machine", async () => {
    await expect(
      run([
        "expect-restore",
        "--store-endpoint",
        "https://journal.example.test",
        ...store.slice(2),
      ]),
    ).rejects.toThrow("--store-endpoint must be an address on this machine");
    await expect(
      run(["write", ...database, ...store], {
        DATABASE: "postgresql://postgres@db.example.test/postgres",
      }),
    ).rejects.toThrow("The database must be on this machine.");
    await expect(
      run(["expect-restore", ...store], {
        HTTPS_PROXY: "http://proxy.example.test",
      }),
    ).rejects.toThrow("HTTPS_PROXY");
  });
});
