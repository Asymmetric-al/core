import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const E2E_ROOT = path.join(process.cwd(), "tests", "e2e");

function listE2eTypeScriptFiles(directory: string): string[] {
  const entries = readdirSync(directory, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...listE2eTypeScriptFiles(fullPath));
      continue;
    }

    if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(fullPath);
    }
  }

  return files;
}

describe("e2e flake guards", () => {
  it("avoids fixed sleep waits in Playwright e2e files", () => {
    const offenders: string[] = [];

    for (const filePath of listE2eTypeScriptFiles(E2E_ROOT)) {
      const contents = readFileSync(filePath, "utf-8");

      if (contents.includes("waitForTimeout(")) {
        offenders.push(path.relative(process.cwd(), filePath));
      }
    }

    expect(offenders).toEqual([]);
  });

  it("waits for the worker dialog to finish opening before its scoped axe reading", () => {
    const source = readFileSync(
      path.join(E2E_ROOT, "auth-worker-record.spec.ts"),
      "utf-8",
    );

    const dialogReads = [
      ...source.matchAll(
        /await expectAccessible\(page, '\[role="dialog"\]'\)/g,
      ),
    ];

    expect(dialogReads.length).toBeGreaterThan(0);

    const earlyReads = dialogReads.filter(
      ({ index }) =>
        !/await waitForOverlayOpen\(page\.getByRole\("dialog"\)\);\s*$/.test(
          source.slice(0, index),
        ),
    );

    expect(
      earlyReads.map(({ index }) => source.slice(0, index).split("\n").length),
    ).toEqual([]);
  });

  it("checks the address after a sign-out in a way that survives a cancelled page load", () => {
    const untilNextAction =
      /name: "(?:Sign|Log) out"[\s\S]*?\.click\([\s\S]*?(?=name: "(?:Sign|Log) out"|\.click\(|\.goto\(|\bsignIn\w*\(|\n(?:test|\}\);)|$)/g;

    const stopsAtFirstCancelledLoad =
      /\.waitForURL\(|\.toHaveURL\((?!\s*(?:["'`/]|new (?:RegExp|URL)\())/g;

    const offenders = listE2eTypeScriptFiles(E2E_ROOT).flatMap((filePath) => {
      const source = readFileSync(filePath, "utf-8");

      return [...source.matchAll(untilNextAction)].flatMap((signOut) =>
        [...signOut[0].matchAll(stopsAtFirstCancelledLoad)].map(
          ({ index }) =>
            `${path.relative(process.cwd(), filePath)}:${source.slice(0, signOut.index + index).split("\n").length}`,
        ),
      );
    });

    expect(offenders).toEqual([]);
  });

  it("keeps CI Playwright retries enabled for transient navigation flakes", () => {
    const config = readFileSync(
      path.join(process.cwd(), "playwright.config.ts"),
      "utf-8",
    );

    expect(config).toContain("retries: process.env.CI ? 2 : 0");
  });
});
