import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { frontNotFound } from "@asym/auth/front";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ALLOWLIST_PATH,
  CEILING,
} from "../../../../scripts/verify/service-role-client-gate.mjs";

const Allowlist = z.object({
  entries: z.array(z.object({ file: z.string() })),
});

const readJson = <T>(file: string, schema: z.ZodType<T>): T =>
  schema.parse(JSON.parse(readFileSync(file, "utf-8")));

const HANDLER = "packages/graphql/handler.ts";
const NAMES_ROUTE = /(?<!web-studio)\/api\/graphql\b/;

function tracked(...specs: string[]): string[] {
  const result = spawnSync("git", ["ls-files", "-z", "--", ...specs], {
    encoding: "utf-8",
    maxBuffer: 256 * 1024 * 1024,
  });

  expect(result.status, result.stderr).toBe(0);

  return result.stdout.split("\0").filter(Boolean);
}

function routePath(file: string): string | null {
  const match = /^apps\/[^/]+\/(?:src\/)?app\/(.+)\/route\.[cm]?[jt]sx?$/.exec(
    file,
  );

  if (!match) {
    return null;
  }

  const segments = z.string().parse(match[1]).split("/");

  if (segments.some((segment) => segment.startsWith("_"))) {
    return null;
  }

  return segments
    .filter((segment) => !/^\(.*\)$/.test(segment) && !segment.startsWith("@"))
    .join("/");
}

const AT_OR_UNDER_GRAPHQL = /^api\/graphql(?:\/|$)/i;

const PAGES_API_AT_OR_UNDER_GRAPHQL =
  /^apps\/[^/]+\/(?:src\/)?pages\/api\/graphql(?:\/.+)?\.[cm]?[jt]sx?$/i;

function answersGraphql(file: string): boolean {
  const route = routePath(file);

  return route === null
    ? PAGES_API_AT_OR_UNDER_GRAPHQL.test(file)
    : AT_OR_UNDER_GRAPHQL.test(route);
}

describe("AL-2677 WP4b PR 9: the donor GraphQL endpoint is retired on D-07's default (plan 954, 964)", () => {
  it("no app has a route file or a pages API file that answers /api/graphql or a path under it: the exact path, a static or dynamic segment below it, or a catch-all or optional catch-all at or below it (a catch-all above it, as the donor app's /api one, has its own case)", () => {
    expect(tracked("apps").filter(answersGraphql)).toEqual([]);
  });

  it("reads a file's route as the App and Pages Routers do: a route group adds no segment, a private folder routes nothing, and an optional catch-all answers its parent path", () => {
    const answering = [
      "apps/donor/app/api/graphql/route.ts",
      "apps/donor/app/api/graphql/[[...path]]/route.ts",
      "apps/donor/app/api/graphql/[...path]/route.ts",
      "apps/donor/app/api/graphql/[id]/route.ts",
      "apps/donor/app/api/graphql/v2/route.ts",
      "apps/admin/app/(dashboard)/api/graphql/route.ts",
      "apps/missionary/src/app/api/GraphQL/route.js",
      "apps/donor/pages/api/graphql.ts",
      "apps/donor/pages/api/graphql/index.ts",
      "apps/donor/pages/api/graphql/[[...x]].ts",
      "apps/donor/pages/api/graphql/[...x].ts",
      "apps/donor/src/pages/api/graphql/v2/index.mjs",
    ];

    const elsewhere = [
      "apps/donor/app/api/[...slug]/route.ts",
      "apps/admin/app/api/web-studio/graphql/route.ts",
      "apps/donor/app/api/graphql-schema/route.ts",
      "apps/donor/app/api/graphql/_lib/route.ts",
      "apps/donor/app/api/graphql/schema.ts",
      "apps/donor/pages/api/graphql-schema.ts",
    ];

    expect(answering.filter((file) => !answersGraphql(file))).toEqual([]);
    expect(elsewhere.filter(answersGraphql)).toEqual([]);
  });

  it("the donor app's /api catch-all, where /api/graphql now falls, answers not found for every method", async () => {
    const route =
      await import("../../../../apps/donor/app/api/[...slug]/route");

    expect(Object.keys(route).sort()).toEqual(
      ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"].sort(),
    );

    for (const [method, handler] of Object.entries(route)) {
      expect(handler, method).toBe(frontNotFound);
    }
  });

  it("no proxy, Next configuration or deployment file rewrites a request to /api/graphql", () => {
    const configs = tracked(
      "vercel.json",
      "apps/*/vercel.json",
      "apps/*/next.config.*",
      "apps/*/proxy.ts",
      "apps/*/middleware.ts",
    );

    expect(configs.length).toBeGreaterThan(2);

    for (const file of configs) {
      expect(readFileSync(file, "utf-8"), file).not.toMatch(NAMES_ROUTE);
    }
  });

  it("the service-role ceiling is at or below 51 entries and 70 sites, with no row or allowlist entry for the GraphQL handler", () => {
    const sites = [...CEILING.values()].reduce((sum, count) => sum + count, 0);
    expect(
      CEILING.size <= 51 && sites <= 70,
      `${CEILING.size} entries / ${sites} sites`,
    ).toBe(true);
    expect(
      [...CEILING.keys()].filter((key) => key.startsWith(HANDLER)),
    ).toEqual([]);
    const allowlist = readJson(ALLOWLIST_PATH, Allowlist);
    expect(allowlist.entries.filter((entry) => entry.file === HANDLER)).toEqual(
      [],
    );
  });
});
