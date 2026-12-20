import { spawn } from "node:child_process";

import { afterEach, beforeEach, expect, test } from "vitest";
import { z } from "zod";

import { loadFixture } from "./load-fixture";

let local: Awaited<ReturnType<typeof loadFixture>>;

beforeEach(async () => {
  local = await loadFixture();
});

afterEach(async () => {
  await local.close();
});

async function command(database: string, extra: string[] = []) {
  const child = spawn(
    "bun",
    [
      "--preload",
      "./tests/unit/perf/fake-pg.mjs",
      "tests/perf/public-release-load.ts",
      "--origin",
      local.options.origin,
      "--visitors",
      "1",
      "--duration-seconds",
      "0.001",
      ...extra,
    ],
    {
      env: {
        ...process.env,
        TP3_FAKE_COUNTER_ORIGIN: local.options.origin,
        PUBLIC_RELEASE_E2E_DB_URL: database,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let stdout = "";
  let stderr = "";

  child.stdout.on("data", (data) => {
    stdout += String(data);
  });
  child.stderr.on("data", (data) => {
    stderr += String(data);
  });

  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });

  const report = z
    .looseObject({
      breaches: z.array(z.string()).optional(),
      thumbnails: z.number().optional(),
    })
    .parse(JSON.parse(stdout));

  return { code, stdout, stderr, report };
}

test("refuses a shared remote counter before requesting the origin and redacts the target", async () => {
  local.fixture.marker = "shared";
  const r = await command("postgres://counter.invalid/test");
  expect(r.code).toBe(1);
  expect(r.report).toEqual({
    passed: false,
    error: "Counter database must be loopback or marked disposable.",
  });
  expect(r.stderr + r.stdout).not.toContain("counter.invalid");
  expect(local.fixture.pages).toBe(0);
}, 120_000);

test("accepts a marked disposable remote counter or a loopback counter", async () => {
  expect((await command("postgres://counter.invalid/test")).code).toBe(0);
  local.fixture.marker = "shared";
  local.fixture.pages = 0;
  expect((await command("postgres://127.0.0.1/test")).code).toBe(0);
}, 120_000);

test("exits nonzero on a measured latency breach", async () => {
  const r = await command("postgres://127.0.0.1/test", [
    "--page-ms",
    "0.000001",
  ]);

  expect(r.report.breaches).toContain("page TTFB");
  expect(r.code).toBe(1);
}, 120_000);

test("uses the requested thumbnail ceiling", async () => {
  local.fixture.thumbnails = 25;
  const low = await command("postgres://127.0.0.1/test");
  expect(low.report.breaches).toContain("thumbnail limit");
  expect(low.code).toBe(1);
  local.fixture.pages = 0;

  const raised = await command("postgres://127.0.0.1/test", [
    "--max-thumbnails",
    "25",
  ]);

  expect(raised.report.thumbnails).toBe(25);
  expect(raised.code).toBe(0);
}, 120_000);
