import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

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

const Manifest = z.object({
  name: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
});

const ApiManifest = z.object({ exports: z.record(z.string(), z.unknown()) });

const readJson = <T>(file: string, schema: z.ZodType<T>): T =>
  schema.parse(JSON.parse(readFileSync(file, "utf-8")));

const PACKAGE_DIR = "packages/graphql";
const PACKAGE_NAME = "@asym/graphql";
const HANDLER = "packages/graphql/handler.ts";
const NAMES_PACKAGE = /packages\/graphql\b|@asym\/graphql\b/;
const NAMES_ROUTE = /(?<!web-studio)\/api\/graphql\b/;

const SAYS_RETIRED =
  /\b(?:retired|retires|retire|deleted|deletes|removed|removes)\b/i;

const DATED_RECORDS = [
  /^docs\/adr\//,
  /^packages\/[^/]+\/docs\/adr\//,
  /^tests\/docs\/adr\//,
  /^docs\/audits\//,
  /^docs\/features\//,
  /^docs\/prds\//,
  /^docs\/ai\/working-set\.md$/,
  /^docs\/ai\/repo-groundtruth\.md$/,
  /^docs\/ai\/audits\//,
  /^docs\/maintenance\/modernization\//,
  /^docs\/ops\/deployment-reports\//,
  /^docs\/guides\/features\/[^/]+\/proofs\//,
  /^docs\/security\/function-execute-grants\//,
  /^openspec\/changes\/archive\//,
  /^openspec\/changes\/[^/]+\/records\//,
  /^\.claude\//,
  /^\.cursor\//,
  /^\.next-docs\//,
  /^tests\/fixtures\//,
];

function tracked(...specs: string[]): string[] {
  const result = spawnSync("git", ["ls-files", "-z", "--", ...specs], {
    encoding: "utf-8",
    maxBuffer: 256 * 1024 * 1024,
  });

  expect(result.status, result.stderr).toBe(0);

  return result.stdout.split("\0").filter(Boolean);
}

const NAMES_EITHER = String.raw`packages/graphql\b|@asym/graphql\b|(?<!web-studio)/api/graphql\b`;

function grepLines(...specs: string[]): { file: string; line: string }[] {
  const result = spawnSync(
    "git",
    ["grep", "-n", "-I", "-P", "-e", NAMES_EITHER, "--", ...specs],
    { encoding: "utf-8", maxBuffer: 256 * 1024 * 1024 },
  );

  expect([0, 1], result.stderr).toContain(result.status);

  return result.stdout
    .split("\n")
    .filter(Boolean)
    .map((row) => {
      const [file, number, ...rest] = row.split(":");

      return { file: `${file}:${number}`, line: rest.join(":") };
    });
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

  it("the workspace package is gone and no workspace manifest, nor the lockfile, names it", () => {
    expect(tracked(PACKAGE_DIR)).toEqual([]);

    const manifests = tracked(
      "package.json",
      "apps/*/package.json",
      "packages/*/package.json",
      "tooling/*/package.json",
    );

    expect(manifests.length).toBeGreaterThan(10);

    for (const file of manifests) {
      const manifest = readJson(file, Manifest);
      expect(manifest.name, file).not.toBe(PACKAGE_NAME);

      for (const field of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ] as const) {
        expect(
          Object.keys(manifest[field] ?? {}),
          `${file} ${field}`,
        ).not.toContain(PACKAGE_NAME);
      }
    }

    const lock = readFileSync("bun.lock", "utf-8");
    expect(lock).not.toContain(`"${PACKAGE_NAME}"`);
    expect(lock).not.toContain(`"${PACKAGE_DIR}"`);
  });

  it("no source, configuration, workflow or gate data outside the tests names the package or the route", () => {
    expect(
      tracked("apps", "packages", "scripts", "tooling", ".github").length,
    ).toBeGreaterThan(1000);

    const naming = grepLines(
      "apps",
      "packages",
      "scripts",
      "tooling",
      ".github",
      "supabase",
      "docs/security/service-role-client-allowlist.json",
      "package.json",
      "turbo.json",
      "tsconfig.json",
      "tsconfig.*.json",
      "oxlint.config.mts",
      "oxfmt.config.mts",
      "vitest.config.*",
      ":!*.md",
      ":!*.mdx",
      ":!**/README*",
      ":!supabase/migrations/**",
    ).map(({ file }) => file);

    expect(naming).toEqual([]);
  });

  it("no doc, skill or spec outside dated records and ADR history names the route or the package except to say it is retired", () => {
    const docs = tracked("*.md", "*.mdx").filter(
      (file) => !DATED_RECORDS.some((pattern) => pattern.test(file)),
    );

    expect(docs.length).toBeGreaterThan(500);

    const live = grepLines("*.md", "*.mdx")
      .filter(
        ({ file }) =>
          !DATED_RECORDS.some((pattern) =>
            pattern.test(file.replace(/:.*/, "")),
          ),
      )
      .filter(
        ({ line }) =>
          (NAMES_PACKAGE.test(line) || NAMES_ROUTE.test(line)) &&
          !SAYS_RETIRED.test(line),
      )
      .map(({ file }) => file);

    expect(live).toEqual([]);
  });

  it("ADR-0120 stays Accepted as history and carries the retirement amendment", () => {
    const adr = readFileSync(
      "docs/adr/0120-graphql-gift-engagement-command-adapters.md",
      "utf-8",
    );

    expect(adr).toContain("**Status:** Accepted");
    expect(adr).toMatch(/## Amendment[^\n]*\n[\s\S]*retired[\s\S]*D-07/i);
    expect(adr).toMatch(/AL-2677/);
  });

  it("the engagement command modules and the two donation selects only the handler used are deleted with their exports and tests, and ADR-0120's amendment says so (coordinator ruling on the uncalled code)", () => {
    for (const file of [
      "packages/api/src/posts/ministry-update-reaction.ts",
      "packages/api/src/posts/ministry-update-comment.ts",
      "packages/api/tests/unit/ministry-update-reaction.test.ts",
      "packages/api/tests/unit/ministry-update-comment.test.ts",
    ]) {
      expect(existsSync(file), file).toBe(false);
    }

    const { exports } = readJson("packages/api/package.json", ApiManifest);
    expect(
      Object.keys(exports).filter((key) =>
        /ministry-update-(?:reaction|comment)/.test(key),
      ),
    ).toEqual([]);

    const grep = (pattern: string, ...specs: string[]) => {
      const result = spawnSync(
        "git",
        ["grep", "-n", "-I", "-P", "-e", pattern, "--", ...specs],
        { encoding: "utf-8", maxBuffer: 256 * 1024 * 1024 },
      );

      expect([0, 1], result.stderr).toContain(result.status);

      return result.stdout.split("\n").filter(Boolean);
    };

    expect(
      grep(
        String.raw`\b(?:applyMinistryUpdateReaction|addMinistryUpdateComment|DONATION_WITH_PARTIES_SELECT|SUPPORTER_DONATION_SELECT)\b|posts/ministry-update-(?:reaction|comment)\b`,
        "apps",
        "packages",
        "scripts",
      ),
    ).toEqual([]);
    expect(
      grep(
        String.raw`^import\b.*(?:\b(?:DONATION_WITH_PARTIES_SELECT|SUPPORTER_DONATION_SELECT)\b|posts/ministry-update-(?:reaction|comment)\b)`,
        "tests",
      ),
    ).toEqual([]);

    const adr = readFileSync(
      "docs/adr/0120-graphql-gift-engagement-command-adapters.md",
      "utf-8",
    );

    const amendment = adr.slice(adr.indexOf("## Amendments"));
    expect(amendment).toMatch(/engagement command modules are deleted/i);
    expect(amendment).not.toMatch(/stay, uncalled|left to a follow-up/i);
  });
});
