import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const ROOT = path.resolve(import.meta.dirname, "../../..");

const LOOPBACK_LITERAL = String.raw`(?:127(?:\.\d{1,3}){3}|\[::1\]|::1|0:0:0:0:0:0:0:1)`;

const BOUND_BY_A_FLAG = new RegExp(
  String.raw`(?:--hostname|(?<![\w-])-H)(?:[ =]+|["'],\s*)["']?${LOOPBACK_LITERAL}(?![\w.:])`,
  "g",
);

const LITERAL_START_SOURCES = [
  ".github/workflows/*.yml",
  "package.json",
  "apps/admin/package.json",
  "apps/donor/package.json",
  "apps/missionary/package.json",
  "scripts/**/*.sh",
  "scripts/**/*.mjs",
  "scripts/**/*.mts",
  "scripts/**/*.ts",
  "playwright*.ts",
  "tests/e2e/**/*.ts",
  "tests/e2e/**/*.mjs",
  ".oss-scanner/*.sh",
  "instant-nav.rig.md",
  "docs/ci.md",
];

const BOUND_SO_ON_PURPOSE = new Map([
  [
    "tests/e2e/helpers/tenant-address.ts",
    "withServerBoundToLoopbackLiteral proves that the proxy answers 500 there",
  ],
  [
    "scripts/verify/local-fonts-offline.mjs",
    "a scratch app the check builds, with no proxy",
  ],
]);

function literalStartSources(): string[] {
  return execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      ...LITERAL_START_SOURCES.map((spec) => `:(glob)${spec}`),
    ],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .split("\0")
    .filter(Boolean);
}

function loopbackBinds(text: string): string[] {
  return [...text.matchAll(BOUND_BY_A_FLAG)].map((match) => {
    const line = text.slice(0, match.index).split("\n").length;

    return `${line}: ${match[0].replaceAll(/\s+/g, " ")}`;
  });
}

const PLAYWRIGHT_CONFIGS = readdirSync(ROOT)
  .filter((file) => /^playwright(?:\..+)?\.config\.ts$/.test(file))
  .sort();

type Start = { where: string; command: string };

async function resolvedPlaywrightStarts(): Promise<Start[]> {
  const starts: Start[] = [];

  async function readStarts(file: string) {
    const serverConfig = z.object({ command: z.string() });

    const { default: config } = z
      .object({
        default: z.object({
          webServer: z.union([serverConfig, z.array(serverConfig)]).optional(),
        }),
      })
      .parse(await import(path.join(ROOT, file)));

    const webServer = config.webServer ?? [];
    const servers = Array.isArray(webServer) ? webServer : [webServer];

    for (const server of servers) {
      starts.push({ where: file, command: server.command });
    }
  }

  for (const file of PLAYWRIGHT_CONFIGS) {
    await readStarts(file);
  }

  vi.stubEnv("CMS_LOCAL_STRICT", "1");
  vi.stubEnv("PLAYWRIGHT_BASE_URL", "http://localhost:3005");
  vi.stubEnv("PLAYWRIGHT_MISSIONARY_BASE_URL", "http://localhost:4000");
  vi.stubEnv("GIVING_STRIPE_TEST_PROOF", "1");
  vi.resetModules();
  await readStarts("playwright.config.ts");
  await readStarts("playwright.guest-giving.config.ts");
  const shared = await import("../../e2e/playwright-shared");

  for (const surface of [
    shared.ADMIN_SURFACE,
    shared.DONOR_SURFACE,
    shared.MISSIONARY_SURFACE,
  ]) {
    const configured =
      shared.defineBoneyardConfig(surface, process.env).webServer ?? [];

    for (const server of Array.isArray(configured)
      ? configured
      : [configured]) {
      starts.push({
        where: `tests/e2e/playwright-shared.ts (${surface.app})`,
        command: server.command,
      });
    }
  }

  return starts;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("no start command binds a product app to a loopback IP literal, where Next sends the proxy's own-origin rewrite out of the server and the request answers 500 (record D-19)", () => {
  it("reads the workflows, the apps' package scripts, the scripts, the end-to-end helpers, the OSS scanner, the instant-navigation rig and the CI guide", () => {
    expect(literalStartSources()).toEqual(
      expect.arrayContaining([
        ".github/workflows/ci-integration.yml",
        "apps/donor/package.json",
        "scripts/github/e2e-dev-server.sh",
        "scripts/e2e/run-n2-on-proof.mts",
        "tests/e2e/playwright-shared.ts",
        ".oss-scanner/start-services.sh",
        "instant-nav.rig.md",
        "docs/ci.md",
      ]),
    );
  });

  it("finds no literal start bound so, outside the servers bound so on purpose", () => {
    const found = literalStartSources()
      .filter((file) => !BOUND_SO_ON_PURPOSE.has(file))
      .flatMap((file) =>
        loopbackBinds(readFileSync(path.join(ROOT, file), "utf-8")).map(
          (bind) => `${file}:${bind}`,
        ),
      );

    expect(found).toEqual([]);
  });

  it.each([...BOUND_SO_ON_PURPOSE])(
    "lets %s bind one only while it still does (%s)",
    (file) => {
      expect(literalStartSources()).toContain(file);
      expect(
        loopbackBinds(readFileSync(path.join(ROOT, file), "utf-8")),
      ).not.toEqual([]);
    },
  );

  it("reads every Playwright config at the root (guard)", () => {
    expect(PLAYWRIGHT_CONFIGS).toEqual(
      expect.arrayContaining([
        "playwright.config.ts",
        "playwright.auth-mail.config.ts",
        "playwright.guest-giving.config.ts",
        "playwright.public-release.config.ts",
      ]),
    );
  });

  it.each([
    ["a developer's machine", {}],
    ["CI", { CI: "1" }],
  ] as const)(
    "on %s, no server a Playwright config starts resolves to a loopback IP literal",
    async (_label, env) => {
      for (const [key, value] of Object.entries(env)) {
        vi.stubEnv(key, value);
      }

      const starts = await resolvedPlaywrightStarts();

      const missionaryCommand: unknown =
        expect.stringContaining("apps/missionary");

      const adminCommand: unknown = expect.stringContaining("apps/admin");

      expect(starts).toEqual(
        expect.arrayContaining([
          { where: "playwright.config.ts", command: missionaryCommand },
          { where: "playwright.guest-giving.config.ts", command: adminCommand },
        ]),
      );
      expect(
        starts.flatMap(({ where, command }) =>
          loopbackBinds(command).map((bind) => `${where}: ${bind}`),
        ),
      ).toEqual([]);
    },
  );

  it.each([
    "bun run --cwd apps/donor start -- --port 3006 --hostname 127.0.0.1",
    'spawn("next", ["start", "-p", "3000", "-H", "127.0.0.1"])',
    'spawn("bun", ["start", "--hostname",\n  "127.0.0.2"])',
    "next dev --hostname=::1",
    "next start -H [::1] -p 3000",
  ])("sees the loopback literal in %j (guard)", (text) => {
    expect(loopbackBinds(text)).toHaveLength(1);
  });

  it.each([
    "bun run --cwd apps/donor start -- --port 3006",
    "next start --hostname localhost --port 3006",
    "next dev --hostname 0.0.0.0",
    "next dev --hostname 127.0.0.1.example.test",
    "-H 'X-GitHub-Api-Version: 2026-03-10'",
    "curl -sf http://127.0.0.1:3006/api/playwright-ready",
  ])("leaves %j alone (guard)", (text) => {
    expect(loopbackBinds(text)).toEqual([]);
  });
});
