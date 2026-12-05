import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const LOOPBACK_LITERAL = String.raw`(?:127(?:\.\d{1,3}){3}|\[::1\]|::1|0:0:0:0:0:0:0:1)`;

const BOUND_BY_A_FLAG = new RegExp(
  String.raw`(?:--hostname|(?<![\w-])-H)(?:[ =]+|["'],\s*)["']?${LOOPBACK_LITERAL}(?![\w.:])`,
  "g",
);

const BOUND_BY_A_BUILDER = new RegExp(
  String.raw`(?:ServerCommand\([^)]*?|serverHostname:\s*)["']${LOOPBACK_LITERAL}["']`,
  "g",
);

const START_SOURCES = [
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

function startSources(): string[] {
  return execFileSync(
    "git",
    ["ls-files", "-z", "--", ...START_SOURCES.map((spec) => `:(glob)${spec}`)],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
}

function loopbackBinds(text: string): string[] {
  return [BOUND_BY_A_FLAG, BOUND_BY_A_BUILDER].flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => {
      const line = text.slice(0, match.index).split("\n").length;
      return `${line}: ${match[0].replace(/\s+/g, " ")}`;
    }),
  );
}

describe("no start command binds a product app to a loopback IP literal, where Next sends the proxy's own-origin rewrite out of the server and the proxy answers 500 (record D-19)", () => {
  it("reads the workflows, the apps' package scripts, the scripts, the Playwright configs, the end-to-end helpers, the OSS scanner and the instant-navigation rig", () => {
    expect(startSources()).toEqual(
      expect.arrayContaining([
        ".github/workflows/ci-integration.yml",
        "apps/donor/package.json",
        "scripts/github/e2e-dev-server.sh",
        "scripts/e2e/run-n2-on-proof.mts",
        "playwright.guest-giving.config.ts",
        "playwright.public-release.config.ts",
        "tests/e2e/playwright-shared.ts",
        ".oss-scanner/start-services.sh",
        "instant-nav.rig.md",
      ]),
    );
  });

  it("finds none outside the servers bound so on purpose", () => {
    const found = startSources()
      .filter((file) => !BOUND_SO_ON_PURPOSE.has(file))
      .flatMap((file) =>
        loopbackBinds(readFileSync(file, "utf8")).map(
          (bind) => `${file}:${bind}`,
        ),
      );
    expect(found).toEqual([]);
  });

  it.each([...BOUND_SO_ON_PURPOSE])(
    "lets %s bind one only while it still does (%s)",
    (file) => {
      expect(startSources()).toContain(file);
      expect(loopbackBinds(readFileSync(file, "utf8"))).not.toEqual([]);
    },
  );

  it.each([
    "bun run --cwd apps/donor start -- --port 3006 --hostname 127.0.0.1",
    'spawn("next", ["start", "-p", "3000", "-H", "127.0.0.1"])',
    'spawn("bun", ["start", "--hostname",\n  "127.0.0.2"])',
    "next dev --hostname=::1",
    "next start -H [::1] -p 3000",
    'command: builtServerCommand(\n  "donor",\n  PORT,\n  "127.0.0.1",\n)',
    'serverHostname: "127.0.0.1",',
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
    'serverHostname: "localhost",',
    "function builtServerCommand(app: string, port: number, hostname: string) {",
  ])("leaves %j alone (guard)", (text) => {
    expect(loopbackBinds(text)).toEqual([]);
  });
});
