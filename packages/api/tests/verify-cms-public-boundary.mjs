import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const apiDir = path.dirname(
  fileURLToPath(new URL("../package.json", import.meta.url)),
);

const repoDir = path.resolve(apiDir, "../..");

const fixtureDir = path.join(
  apiDir,
  "tests/fixtures/cms-public-client-boundary",
);

const buildDir = mkdtempSync(path.join(fixtureDir, ".next-boundary-"));

try {
  const build = spawnSync(
    process.execPath,
    [
      path.join(repoDir, "node_modules/next/dist/bin/next"),
      "build",
      fixtureDir,
    ],
    {
      cwd: repoDir,
      env: {
        ...process.env,
        CMS_PUBLIC_BOUNDARY_DIST_DIR: path.basename(buildDir),
      },
      encoding: "utf-8",
      timeout: 120_000,
    },
  );

  const output = `${build.stdout ?? ""}\n${build.stderr ?? ""}`;

  assert.equal(
    build.error,
    undefined,
    `Next build could not run: ${build.error}`,
  );
  assert.notEqual(build.status, 0, "client-context fixture unexpectedly built");
  assert.match(output, /cms\/public\/index\.ts/);
  assert.match(
    output,
    /['"]server-only['"] cannot be imported from a Client Component module/,
  );
  assert.match(output, /cms-public-client-boundary\/app\/page\.jsx/);
  console.log(
    "PASS: Next rejects the public package through a Client Component import",
  );
} finally {
  rmSync(buildDir, { recursive: true, force: true });
}

const adminFixtureImport = "../../../../../apps/admin/lib/admin-access";

assert.ok(
  existsSync(
    path.resolve(apiDir, "src/cms/public", `${adminFixtureImport}.ts`),
  ),
  "admin-app fixture import must target an existing source module",
);

const lintDir = mkdtempSync(path.join(tmpdir(), "cms-public-boundary-lint-"));

try {
  symlinkSync(
    path.join(repoDir, "node_modules"),
    path.join(lintDir, "node_modules"),
    "junction",
  );

  for (const file of [
    "oxlint.config.mts",
    "package.json",
    "packages/api/package.json",
    "scripts/lib/invoked-directly.mjs",
    "tooling/quality/compiler-identity.mjs",
    "tooling/quality/lint.mts",
    "tooling/quality/targets.mts",
    "tooling/quality/parity-rules.json",
    "tooling/eslint-config/comment-baseline.json",
    "tooling/quality/tenant-navigation.mjs",
    "tooling/eslint-config/tenant-navigation.mjs",
    "tooling/quality/own-api.mjs",
    "tooling/eslint-config/own-api.mjs",
    "tooling/quality/no-comments.mjs",
    "tooling/quality/no-mock-evasion.mjs",
    "tooling/eslint-config/no-comments.mjs",
    "tooling/eslint-config/reui-data-grid-exceptions.mjs",
    "tooling/eslint-config/ui-workspaces.mjs",
    "tests/fixtures/base-ui-compliance/tsconfig.json",
  ]) {
    mkdirSync(path.dirname(path.join(lintDir, file)), { recursive: true });
    copyFileSync(path.join(repoDir, file), path.join(lintDir, file));
  }

  const probeRelative =
    "packages/api/src/cms/public/forbidden-import-fixture.mjs";

  const probePath = path.join(lintDir, probeRelative);
  mkdirSync(path.dirname(probePath), { recursive: true });
  writeFileSync(
    probePath,
    `import "payload";\nimport "${adminFixtureImport}";\n`,
  );

  const lint = spawnSync(
    process.execPath,
    [
      path.join(lintDir, "tooling/quality/lint.mts"),
      "--format",
      "json",
      probeRelative,
    ],
    {
      cwd: lintDir,
      env: { ...process.env, CORE_LINT_PARALLEL: "1" },
      encoding: "utf-8",
      shell: false,
      timeout: 120_000,
    },
  );

  assert.equal(lint.error, undefined, `Oxlint could not run: ${lint.error}`);
  assert.equal(
    lint.status,
    1,
    `Expected Oxlint exit 1, got ${lint.status}: ${lint.stderr}`,
  );
  const report = JSON.parse(lint.stdout);

  const restricted = report.diagnostics.filter(
    (diagnostic) => diagnostic.code === "eslint(no-restricted-imports)",
  );

  const text = (message) => `${message.message} ${message.help ?? ""}`;
  assert.ok(
    restricted.some((message) =>
      text(message).includes(
        "public-content contract package must not import Payload",
      ),
    ),
    "Payload import was not rejected by the package boundary rule",
  );
  assert.ok(
    restricted.some(
      (message) =>
        text(message).includes("Cannot import from apps/admin") &&
        text(message).includes(adminFixtureImport),
    ),
    "admin-app import was not rejected by the package boundary rule",
  );
  console.log(
    "PASS: Oxlint rejects Payload and admin-app imports inside the public package",
  );
} finally {
  rmSync(lintDir, { recursive: true, force: true });
}
