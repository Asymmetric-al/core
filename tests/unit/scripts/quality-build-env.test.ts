import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import policy, { reasons } from "../../../oxlint.config.mts";
import {
  BUILD_DATE_ENV,
  BUILD_REF_ENV,
} from "../../../packages/lib/build-info";
import {
  lintSamples,
  policyFixture,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const rule = "turbo(no-undeclared-env-vars)";
const apps = ["admin", "donor", "missionary"];
const everyApp = [...apps, "factory-console"];

const taskGraph = z.object({
  globalEnv: z.array(z.string()).default([]),
  tasks: z.record(
    z.string(),
    z.looseObject({ env: z.array(z.string()).default([]) }),
  ),
});

const graph = (file: string) =>
  taskGraph.parse(JSON.parse(readFileSync(path.join(root, file), "utf-8")));

const base = graph("turbo.json");

const buildEnv = (app: string) => [
  ...base.globalEnv,
  ...(base.tasks.build?.env ?? []),
  ...(graph(`apps/${app}/turbo.json`).tasks.build?.env ?? []),
];

const covers = (declared: string, name: string) =>
  declared.endsWith("*")
    ? name.startsWith(declared.slice(0, -1))
    : declared === name;

const isDeclared = (app: string, name: string) =>
  buildEnv(app).some((declared) => covers(declared, name));

const allowed = reasons.runtimeEnv.flatMap((group) => group.names);

const read = (name: string) => `export const value = process.env.${name};\n`;

const samples = {
  "apps/donor/lib/undeclared.ts": read("UNDECLARED_BUILD_PROBE"),
  "apps/donor/lib/declared.ts": read("GOOGLE_SITE_VERIFICATION"),
  "apps/donor/app/undeclared.tsx": read("UNDECLARED_BUILD_PROBE"),
  "packages/auth/undeclared.ts": read("UNDECLARED_BUILD_PROBE"),
  "apps/donor/lib/runtime.ts": read("FRONT_STAMP_KEY"),
  "packages/api/src/undeclared.ts": read("UNDECLARED_BUILD_PROBE"),
  "packages/api/src/family.ts": read("PDF_STUDIO_RENDER_BASE_URL"),
  "packages/api/src/longer-start.ts": read("MY_PDF_STUDIO_RENDER_BASE_URL"),
  "packages/api/src/longer-end.ts": read("CRON_SECRET_OTHER"),
  "packages/api/tests/unit/undeclared.test.ts": read("UNDECLARED_BUILD_PROBE"),
  "scripts/undeclared.mjs": read("UNDECLARED_BUILD_PROBE"),
  ...Object.fromEntries(
    everyApp.map((app) => [
      `apps/${app}/next.config.ts`,
      read("FRONT_STAMP_KEY"),
    ]),
  ),
};

let directory: string;
let reported: string[];

beforeAll(() => {
  directory = policyFixture();

  for (const file of [
    "package.json",
    "turbo.json",
    ...everyApp.flatMap((app) => [
      `apps/${app}/package.json`,
      `apps/${app}/turbo.json`,
    ]),
    "packages/api/package.json",
    "packages/auth/package.json",
    "tooling/eslint-config/package.json",
    "tooling/eslint-config/turbo.json",
  ]) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(directory, file));
  }

  reported = lintSamples(directory, new Map(Object.entries(samples)), 1)
    .filter((finding) => finding.code === rule)
    .map((finding) => finding.filename);
}, timeout);

afterAll(() => {
  removeFixture(tmpdir(), directory);
});

describe("environment variables that Turborepo must know about", () => {
  it("enforces every rule in Ultracite's Turborepo preset", () => {
    const load = createRequire(path.join(root, "package.json"));

    const preset = z
      .object({
        default: z.array(
          z.object({ rules: z.record(z.string(), z.unknown()) }),
        ),
      })
      .parse(load("ultracite/eslint/turborepo"));

    const nextConfigs = policy.overrides.find((override) =>
      override.files.some((file) => file.startsWith("apps/*/next.config.")),
    );

    expect(nextConfigs?.rules).toEqual(
      Object.assign({}, ...preset.default.map((block) => block.rules)),
    );
  });

  it("reports an undeclared variable in app and package source", () => {
    expect(reported).toContain("apps/donor/lib/undeclared.ts");
    expect(reported).toContain("apps/donor/app/undeclared.tsx");
    expect(reported).toContain("packages/auth/undeclared.ts");
    expect(reported).toContain("packages/api/src/undeclared.ts");
  });

  it("accepts a declared build input and a recorded run-time variable", () => {
    expect(reported).not.toContain("apps/donor/lib/declared.ts");
    expect(reported).not.toContain("apps/donor/lib/runtime.ts");
    expect(reported).not.toContain("packages/api/src/family.ts");
  });

  it("matches a recorded name in full", () => {
    expect(reported).toContain("packages/api/src/longer-start.ts");
    expect(reported).toContain("packages/api/src/longer-end.ts");
  });

  it.each(everyApp)(
    "holds the %s Next config to declared inputs, because it only runs in a build",
    (app) => {
      expect(reported).toContain(`apps/${app}/next.config.ts`);
    },
  );

  it.each(everyApp)(
    "lists what the %s Next config reads in that app's own build task",
    (app) => {
      const source = readFileSync(
        path.join(root, `apps/${app}/next.config.ts`),
        "utf-8",
      );

      const names = [...source.matchAll(/process\.env\.(\w+)/gu)].map(
        ([, name = ""]) => name,
      );

      expect(names.filter((name) => !isDeclared(app, name))).toEqual([]);
    },
  );

  it("leaves tests and repository scripts alone", () => {
    expect(reported).not.toContain(
      "packages/api/tests/unit/undeclared.test.ts",
    );
    expect(reported).not.toContain("scripts/undeclared.mjs");
  });
});

describe("the record of run-time variables", () => {
  it("gives each group its own reason and each name one group", () => {
    const stated = reasons.runtimeEnv.map((group) => group.reason);

    expect(new Set(stated).size).toBe(stated.length);
    expect(stated.filter((reason) => !/^AL-\d+: .+\.$/u.test(reason))).toEqual(
      [],
    );
    expect(new Set(allowed).size).toBe(allowed.length);
  });

  it("never also declares a name in the shared build task", () => {
    const shared = [...base.globalEnv, ...(base.tasks.build?.env ?? [])];

    expect(
      allowed.filter((name) =>
        shared.some((declared) =>
          name.endsWith("*")
            ? declared.startsWith(name.slice(0, -1))
            : covers(declared, name),
        ),
      ),
    ).toEqual([]);
  });

  it("holds no name that app and package source stopped reading", () => {
    const unread = allowed.filter((name) => {
      const word = name.endsWith("*")
        ? `\\b${name.slice(0, -1)}`
        : `\\b${name}\\b`;

      const search = spawnSync(
        "git",
        ["grep", "-qE", word, "--", "apps/*.ts", "apps/*.tsx", "packages/*.ts"],
        { cwd: root },
      );

      return search.status !== 0;
    });

    expect(unread).toEqual([]);
  });
});

describe("the About page's build details", () => {
  it.each(apps)("are inputs of the %s build that prerenders them", (app) => {
    expect(
      [...BUILD_REF_ENV, ...BUILD_DATE_ENV].filter(
        (name) => !isDeclared(app, name),
      ),
    ).toEqual([]);
  });
});
