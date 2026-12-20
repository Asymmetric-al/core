import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { describe, expect, it } from "vitest";

const probeTexts = z.looseObject({
  dateOnly: z.string(),
  hydrated: z.string(),
  instantDate: z.string(),
  instantDateTime: z.string(),
  timeAgo: z.string(),
  timeAgoDateOnly: z.string(),
});

const workerPath = fileURLToPath(
  new URL("locale-format-cross-tz-worker.ts", import.meta.url),
);

const UTC_SSR_TEXTS: z.infer<typeof probeTexts> = {
  dateOnly: "1/5/2026",
  hydrated: "false",
  instantDate: "1/6/2026",
  instantDateTime: "1/6/2026, 5:00:00 AM",
  timeAgo: "Jan 6",
  timeAgoDateOnly: "Jan 5",
};

const LA_AFTER_HYDRATE: z.infer<typeof probeTexts> = {
  dateOnly: "1/5/2026",
  hydrated: "true",
  instantDate: "1/5/2026",
  instantDateTime: "1/5/2026, 9:00:00 PM",
  timeAgo: "Jan 5",
  timeAgoDateOnly: "Jan 5",
};

const ssrReport = z.object({
  html: z.string(),
  resolvedTimeZone: z.string(),
  texts: probeTexts,
  tz: z.string(),
});

const hydrateReport = z.object({
  afterTexts: probeTexts,
  initialTexts: probeTexts,
  recoverableErrors: z.array(z.string()),
  resolvedTimeZone: z.string(),
  tz: z.string(),
});

function parseJsonLine<T>(
  schema: z.ZodType<T>,
  stdout: string,
  stderr: string,
  label: string,
): T {
  const line = stdout
    .trim()
    .split("\n")
    .findLast((entry) => entry.startsWith("{"));

  if (!line) {
    throw new Error(
      `${label} produced no JSON\nstdout:\n${stdout}\nstderr:\n${stderr}`,
    );
  }

  return schema.parse(JSON.parse(line));
}

const repoRoot = path.join(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../../..",
);

function runWorker(
  tz: string,
  args: string[],
  extraEnv: Partial<NodeJS.ProcessEnv> = {},
) {
  const result = spawnSync("bun", [workerPath, ...args], {
    cwd: repoRoot,
    encoding: "utf-8",
    env: {
      ...process.env,
      ...extraEnv,
      NODE_PATH: path.join(repoRoot, "node_modules"),
      TZ: tz,
    },
  });

  if (result.status !== 0) {
    throw new Error(
      `worker ${args.join(" ")} TZ=${tz} exited ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }

  return result;
}

const visitorReport = z.object({
  dateOnly: z.string(),
  dateOnlyExplicitLa: z.string(),
  instantDate: z.string(),
  instantDateTime: z.string(),
  instantTime: z.string(),
  resolvedTimeZone: z.string(),
});

describe("date-only and visitor-instant formatters", () => {
  it("keeps YYYY-MM-DD on the calendar day while instants follow America/Los_Angeles", () => {
    const result = runWorker("UTC", ["--mode=visitor"]);

    const report = parseJsonLine(
      visitorReport,
      result.stdout,
      result.stderr,
      "visitor formatters",
    );

    expect(report.dateOnly).toBe("1/5/2026");
    expect(report.instantDate).toBe("1/5/2026");
    expect(report.instantDateTime).toBe("1/5/2026, 9:00:00 PM");
    expect(report.instantTime).toBe("9:00:00 PM");
    expect(report.dateOnlyExplicitLa).toBe("1/4/2026");
  });
});

describe("UTC SSR / America/Los_Angeles hydrate", () => {
  it("renders a UTC-stable snapshot even when the SSR host is Pacific", () => {
    const result = runWorker("America/Los_Angeles", ["--mode=ssr"]);

    const report = parseJsonLine(
      ssrReport,
      result.stdout,
      result.stderr,
      "LA SSR",
    );

    expect(report.resolvedTimeZone).toBe("America/Los_Angeles");
    expect(report.texts).toEqual(UTC_SSR_TEXTS);
  });

  it("hydrates UTC markup in America/Los_Angeles without mismatch, then uses visitor instants", () => {
    const ssrResult = runWorker("UTC", ["--mode=ssr"]);

    const ssr = parseJsonLine(
      ssrReport,
      ssrResult.stdout,
      ssrResult.stderr,
      "UTC SSR",
    );

    expect(ssr.resolvedTimeZone).toBe("UTC");
    expect(ssr.texts).toEqual(UTC_SSR_TEXTS);

    const hydrateResult = runWorker("America/Los_Angeles", ["--mode=hydrate"], {
      LOCALE_FORMAT_SSR_HTML: ssr.html,
    });

    const hydrate = parseJsonLine(
      hydrateReport,
      hydrateResult.stdout,
      hydrateResult.stderr,
      "LA hydrate",
    );

    expect(hydrate.resolvedTimeZone).toBe("America/Los_Angeles");
    expect(hydrate.initialTexts).toEqual(UTC_SSR_TEXTS);
    expect(hydrate.recoverableErrors).toEqual([]);
    expect(hydrate.afterTexts).toEqual(LA_AFTER_HYDRATE);
  });
});
