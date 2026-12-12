import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ALLOWLIST_PATH,
  CEILING,
} from "../../../../scripts/verify/service-role-client-gate.mjs";

const ADMIN_APP = "apps/admin/app";
const OFFLINE_PATH = "/api/admin/contributions/offline";
const OFFLINE_HANDLER = "packages/api/src/admin/contributions/offline-route.ts";

const Allowlist = z.object({
  entries: z.array(z.object({ file: z.string() })),
});
const ApiManifest = z.object({ exports: z.record(z.string(), z.unknown()) });

function appRouterPathPattern(file: string): RegExp | null {
  const segments = file.split("/").slice(0, -1);
  let pattern = "";
  for (const segment of segments) {
    if (segment.startsWith("_")) return null;
    if (/^\(.*\)$/.test(segment) || segment.startsWith("@")) continue;
    if (/^\[\[\.\.\..+\]\]$/.test(segment)) pattern += "(?:/[^/]+)*";
    else if (/^\[\.\.\..+\]$/.test(segment)) pattern += "(?:/[^/]+)+";
    else if (/^\[.+\]$/.test(segment)) pattern += "/[^/]+";
    else pattern += `/${segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
  }
  return new RegExp(`^${pattern || "/"}$`);
}

function adminRoutesAnswering(path: string): string[] {
  return globSync("**/route.{ts,tsx,js,jsx,mjs}", { cwd: ADMIN_APP })
    .map((file) => file.replace(/\\/g, "/"))
    .filter((file) => appRouterPathPattern(file)?.test(path))
    .sort();
}

describe("AL-2681: the staff offline gift entry, whose every save answered 501, is deleted", () => {
  it("no admin route file answers /api/admin/contributions/offline, so the path is not found", () => {
    expect(adminRoutesAnswering("/api/admin/contributions")).toEqual([
      "api/admin/contributions/route.ts",
    ]);
    expect(
      adminRoutesAnswering("/api/admin/contributions/x/receipt-file"),
    ).toEqual([
      "api/admin/contributions/[contributionId]/receipt-file/route.ts",
    ]);
    expect(adminRoutesAnswering(OFFLINE_PATH)).toEqual([]);
  });

  it("packages/api exports no offline entry module", () => {
    const { exports } = ApiManifest.parse(
      JSON.parse(readFileSync("packages/api/package.json", "utf8")),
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
      JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8")),
    );
    expect(entries.filter((entry) => entry.file === OFFLINE_HANDLER)).toEqual(
      [],
    );
  });
});
