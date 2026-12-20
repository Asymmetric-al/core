import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ALLOWLIST_PATH,
  CEILING,
} from "../../../../scripts/verify/service-role-client-gate.mjs";

const ADMIN_ROOT = "apps/admin";
const OFFLINE_PATH = "/api/admin/contributions/offline";
const OFFLINE_HANDLER = "packages/api/src/admin/contributions/offline-route.ts";

const Allowlist = z.object({
  entries: z.array(z.object({ file: z.string() })),
});

const ApiManifest = z.object({ exports: z.record(z.string(), z.unknown()) });

function routePattern(file: string): RegExp | null {
  const isApp = file.startsWith("app/");

  const segments = isApp
    ? file.split("/").slice(1, -1)
    : file
        .replace(/^(?:src\/)?pages\//, "")
        .replace(/\.[^.]+$/, "")
        .split("/");

  if (!isApp && segments.at(-1) === "index") {
    segments.pop();
  }

  let pattern = "";

  for (const segment of segments) {
    if (isApp && segment.startsWith("_")) {
      return null;
    }

    if (isApp && (/^\(.*\)$/.test(segment) || segment.startsWith("@"))) {
      continue;
    }

    if (/^\[\[\.\.\..+\]\]$/.test(segment)) {
      pattern += "(?:/[^/]+)*";
    } else if (/^\[\.\.\..+\]$/.test(segment)) {
      pattern += "(?:/[^/]+)+";
    } else if (/^\[.+\]$/.test(segment)) {
      pattern += "/[^/]+";
    } else {
      pattern += `/${segment.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
    }
  }

  return new RegExp(`^${pattern || "/"}$`);
}

function adminRoutesAnswering(
  path: string,
  files = globSync(
    [
      "app/**/route.{ts,tsx,js,jsx,mjs}",
      "{pages,src/pages}/api/**/*.{ts,tsx,js,jsx}",
    ],
    { cwd: ADMIN_ROOT },
  ),
): string[] {
  return files
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => routePattern(file)?.test(path))
    .sort();
}

describe("AL-2681: the staff offline gift entry, whose every save answered 501, is deleted", () => {
  it("no admin route file answers /api/admin/contributions/offline, so the path is not found", () => {
    expect(adminRoutesAnswering("/api/admin/contributions")).toEqual([
      "app/api/admin/contributions/route.ts",
    ]);
    expect(
      adminRoutesAnswering("/api/admin/contributions/x/receipt-file"),
    ).toEqual([
      "app/api/admin/contributions/[contributionId]/receipt-file/route.ts",
    ]);
    expect(adminRoutesAnswering(OFFLINE_PATH)).toEqual([]);
  });

  it("recognizes direct, index and dynamic Pages API handlers for the retired URL", () => {
    const matches = [
      "pages/api/admin/contributions/[id].ts",
      "pages/api/admin/contributions/offline.ts",
      "pages/api/admin/contributions/offline/index.js",
      "src/pages/api/admin/[...parts].tsx",
    ];

    expect(
      adminRoutesAnswering(OFFLINE_PATH, [
        ...matches,
        "pages/api/admin/contributions/index.ts",
        "pages/api/admin/contributions/offline/[id].js",
      ]),
    ).toEqual(matches);
  });

  it("packages/api exports no offline entry module", () => {
    const { exports } = ApiManifest.parse(
      JSON.parse(readFileSync("packages/api/package.json", "utf-8")),
    );

    expect(Object.keys(exports).filter((key) => /offline/i.test(key))).toEqual(
      [],
    );
  });

  it("the service-role allowlist and its ceiling hold no entry or row for the offline route", () => {
    expect(
      [...CEILING.keys()].filter((key) =>
        key.startsWith(`${OFFLINE_HANDLER} `),
      ),
    ).toEqual([]);

    const { entries } = Allowlist.parse(
      JSON.parse(readFileSync(ALLOWLIST_PATH, "utf-8")),
    );

    expect(entries.filter((entry) => entry.file === OFFLINE_HANDLER)).toEqual(
      [],
    );
  });
});
