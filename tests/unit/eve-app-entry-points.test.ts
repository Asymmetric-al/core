import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { admittedEveRouteExamples } from "../../packages/api/tests/fixtures/eve-operator-route-examples";
import { eveEntryPoints } from "./helpers/eve-entry-points";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const EVE_ROUTES = "apps/admin/app/api/admin/eve/";

const REFUSED_IN = {
  "apps/admin/app/(app)/settings/eve/loading.tsx":
    "tests/unit/apps/admin/eve-operations-host-proxy.test.ts",
  "apps/admin/app/(app)/settings/eve/page.tsx":
    "tests/unit/apps/admin/app/eve-page.test.ts",
  "apps/admin/app/(operator)/operator/page.tsx":
    "tests/unit/apps/admin/operator-gate.test.tsx",
  "apps/admin/app/api/operator/history/route.ts":
    "tests/unit/packages/api/operator-mfa-routes.test.ts",
};

const modulePath = (entry: string) => entry.replace(/\.tsx?$/u, "");

const servedAt = (entry: string) =>
  path.posix
    .dirname(entry)
    .replace(/^apps\/[^/]+\/app/u, "")
    .replaceAll(/\/\([^)]+\)/gu, "");

const { doors, entries, scanned } = eveEntryPoints();

describe("ADR-0241 / AL-2910: every way into Eve from an app, read from the import graph", () => {
  it("scans the entry points of every app", () => {
    for (const app of ["admin", "donor", "missionary", "factory-console"]) {
      expect(
        scanned.filter((entry) => entry.startsWith(`apps/${app}/`)).length,
        app,
      ).toBeGreaterThan(0);
    }
  });

  it("imports Eve only from the entry points listed with a test file that names them: a new one needs its own", () => {
    expect(entries.filter((entry) => !entry.startsWith(EVE_ROUTES))).toEqual(
      Object.keys(REFUSED_IN),
    );

    for (const [entry, test] of Object.entries(REFUSED_IN)) {
      const source = readFileSync(path.join(ROOT, test), "utf-8");

      expect(
        [`/${modulePath(entry)}"`, `"${servedAt(entry)}"`].filter((name) =>
          source.includes(name),
        ),
        `${test} names ${entry} by its module or its address`,
      ).not.toEqual([]);
    }
  });

  it("holds each route file under /api/admin/eve in the list the lockdown suite and the oracle drive", () => {
    const driven = new Set(
      Object.keys(admittedEveRouteExamples).map((name) =>
        name.replace(/^[A-Z]+ \/api\/admin\/eve\//u, ""),
      ),
    );

    expect(
      entries
        .filter((entry) => entry.startsWith(EVE_ROUTES))
        .map((entry) =>
          entry.slice(EVE_ROUTES.length).replace(/\/route\.ts$/u, ""),
        )
        .sort(),
    ).toEqual([...driven].sort());
  });

  it("opens Eve to the rest of Core through these exports alone", () => {
    expect(doors).toEqual({
      "apps/admin/next.config.ts": ["export default", "on import"],
      "packages/api/src/storage/media-store.ts": [
        "createEveReplayArtifactSignedUrl",
        "removeEveReplayArtifactObject",
        "removeExpiredEveReplayArtifactObject",
        "uploadEveReplayArtifactObject",
      ],
      "packages/auth/operator-mfa.ts": ["readPlatformHistory"],
    });
  });
});
