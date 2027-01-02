import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runCli } from "../../../scripts/ops/organization-recovery.mts";

const env = {
  COPY: "postgresql://postgres:postgres@127.0.0.1:1/copy",
  LIVE: "postgresql://postgres:postgres@127.0.0.1:1/live",
};

const databases = ["--copy-url-env", "COPY", "--live-url-env", "LIVE"];

const organization = ["--organization", "00000000-0000-4000-8000-000000000001"];

const verify = [
  "verify-files",
  ...organization,
  "--copy-url-env",
  "COPY",
  "--files-endpoint",
  "http://127.0.0.1:1/s3",
  "--files-key-id-env",
  "KEY_ID",
  "--files-key-env",
  "KEY",
  "--files-bucket",
  "second-copy",
  "--confirm-offline-copy",
];

const keys = { KEY_ID: "id", KEY: "secret" };

const without = (option: string) => {
  const at = verify.indexOf(option);

  return [...verify.slice(0, at), ...verify.slice(at + 2)];
};

const run = (args: string[], more: Record<string, string> = {}) =>
  runCli(args, { env: { ...env, ...more }, log: () => undefined });

describe("AL-2914: the command line of the recovery of one organization", () => {
  let folder = "";

  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), "organization-recovery-"));
  });

  afterAll(() => rm(folder, { recursive: true, force: true }));

  it.each([
    [[], "Usage:"],
    [["restore"], "Usage:"],
    [["compare", ...organization, ...databases], "--plan is missing"],
    [["compare", "--plan", "p", ...databases], "--organization is missing"],
    [
      ["compare", "--plan", "p", "--organization", "all", ...databases],
      "--organization must be the id",
    ],
    [
      ["compare", "--plan", "p", ...organization, ...databases, "--apply"],
      "--apply",
    ],
    [["put-back", "--plan", "p", ...organization, ...databases], "'--organ"],
    [["put-back", "--plan", "p", ...databases.slice(2)], "--copy-url-env"],
    [
      ["put-back", "--plan", "p", ...databases, "--plan", "q"],
      "--plan is given more than once",
    ],
    [
      ["put-back", "--plan", "p", ...databases.slice(0, 3), "NOWHERE"],
      "NOWHERE, which is not set",
    ],
  ])("refuses %j", async (args, message) => {
    await expect(run(args)).rejects.toThrow(message);
  });

  it("refuses a database that is not on this machine", async () => {
    const compare = ["compare", "--plan", "p", ...organization, ...databases];

    for (const name of ["COPY", "LIVE"]) {
      await expect(
        run(compare, { [name]: "postgresql://postgres@db.example.test/x" }),
      ).rejects.toThrow("Both databases must be on this machine.");
    }
  });

  it("refuses a file that is not a plan", async () => {
    const file = path.join(folder, "plan.json");
    await writeFile(file, '{"organization":"all","updates":[]}');
    await expect(
      run(["put-back", "--plan", file, ...databases]),
    ).rejects.toThrow("is not a plan that compare wrote");
  });

  it.each([
    "--organization",
    "--copy-url-env",
    "--files-endpoint",
    "--files-key-id-env",
    "--files-key-env",
    "--files-bucket",
  ])("verify-files needs %s", async (option) => {
    await expect(run(without(option), keys)).rejects.toThrow(
      `${option} is missing`,
    );
  });

  it("verify-files needs the operator to say that the copy is offline", async () => {
    await expect(run(verify.slice(0, -1), keys)).rejects.toThrow(
      "--confirm-offline-copy is missing",
    );
  });

  it.each([["--apply"], ["--live-url-env", "LIVE"], ["--plan", "p"]])(
    "verify-files takes no %s",
    async (...extra) => {
      await expect(run([...verify, ...extra], keys)).rejects.toThrow(extra[0]);
    },
  );

  it("verify-files refuses a database, a store or a proxy on another machine, and Core's own buckets", async () => {
    await expect(
      run(verify, {
        ...keys,
        COPY: "postgresql://postgres@db.example.test/x",
      }),
    ).rejects.toThrow("The copy must be on this machine.");
    await expect(
      run(
        verify.map((value) =>
          value.startsWith("http") ? "https://s3.example.test" : value,
        ),
        keys,
      ),
    ).rejects.toThrow("--files-endpoint must be an address on this machine");
    await expect(
      run(verify, { ...keys, HTTPS_PROXY: "http://proxy.example.test" }),
    ).rejects.toThrow("HTTPS_PROXY would send the files");
    await expect(
      run(
        verify.map((value) => (value === "second-copy" ? "gift-files" : value)),
        keys,
      ),
    ).rejects.toThrow("--files-bucket must not be Core's own bucket");
  });
});
