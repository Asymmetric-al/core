import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { compileNativeOverlay } from "../../setup/native-compiler";

const ROOT = path.resolve(import.meta.dirname, "../../..");

const DECLARATIONS = [
  ["apps/admin/static-images.d.ts", "apps/admin/tsconfig.json"],
  [
    "packages/api/src/health/release-contract.d.mts",
    "packages/api/tsconfig.json",
  ],
  ["packages/auth/policy-pages.d.mts", "packages/auth/tsconfig.json"],
  ["packages/env/src/database-url.d.mts", "packages/env/tsconfig.json"],
  ["scripts/lib/published-passwords.d.mts", "scripts/tsconfig.json"],
  ["scripts/verify/ci-preflight.d.mts", "scripts/tsconfig.json"],
  [
    "tests/fixtures/base-ui-compliance/styles.d.ts",
    "tests/fixtures/base-ui-compliance/tsconfig.json",
  ],
] as const;

const NOT_HAND_WRITTEN = [
  "vendor/",
  ".agents/skills/",
  ".claude/skills/",
  ".cursor/skills/",
];

const TIMEOUT = 120_000;

function located(file: string, config: string, text?: string): string[] {
  const absolute = path.join(ROOT, file);
  const files = new Map<string, string>();

  if (text !== undefined) {
    files.set(absolute, text);
  }

  const { diagnostics } = compileNativeOverlay({
    config: path.join(ROOT, config),
    compilerOptions: { noEmit: true, skipLibCheck: false },
    roots: [absolute],
    files,
  });

  return diagnostics
    .filter((diagnostic) => diagnostic.file === absolute)
    .map(
      (diagnostic) =>
        `${file}(${diagnostic.line},${diagnostic.column}): TS${diagnostic.code}`,
    );
}

describe("hand-written declaration files, which skipLibCheck leaves unchecked in every gate", () => {
  it("lists tracked and new declaration files outside vendor and skill trees", () => {
    const listed = spawnSync(
      "git",
      [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        "*.d.ts",
        "*.d.mts",
        "*.d.cts",
      ],
      { cwd: ROOT, encoding: "utf-8" },
    );

    expect(listed.status, listed.stderr).toBe(0);

    expect(
      listed.stdout
        .split("\0")
        .filter(
          (file) =>
            file !== "" &&
            !NOT_HAND_WRITTEN.some((prefix) => file.startsWith(prefix)),
        )
        .toSorted(),
    ).toEqual(DECLARATIONS.map(([file]) => file));
  });

  it.each(DECLARATIONS)(
    "%s has no error when its body is checked",
    { timeout: TIMEOUT },
    (file, config) => {
      expect(located(file, config)).toEqual([]);
    },
  );

  it(
    "reports a name that a declaration file does not resolve",
    { timeout: TIMEOUT },
    () => {
      const [file, config] = DECLARATIONS[2];
      const text = readFileSync(path.join(ROOT, file), "utf-8");
      const line = text.split("\n").length;

      expect(
        located(
          file,
          config,
          `${text}export declare const probe: MissingPolicy;\n`,
        ),
      ).toEqual([`${file}(${line},29): TS2304`]);
    },
  );
});
