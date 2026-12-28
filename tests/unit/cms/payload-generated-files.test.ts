import { execFile } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { serverEnv } from "../../../scripts/e2e/server-env.mjs";

const run = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, "../../..");
const adminDir = path.join(repoRoot, "apps/admin");
const IMPORT_MAP = "app/(payload)/web-studio/importMap.js";
const MIGRATIONS = "src/migrations";
const TIME_LIMIT = 60_000;

const outputDir = mkdtempSync(path.join(tmpdir(), "core-payload-generated-"));
const output = (file: string) => path.join(outputDir, file);

const configSource = `import config from ${JSON.stringify(pathToFileURL(path.join(adminDir, "payload.config.ts")).href)};

export default config.then((built) => ({
  ...built,
  telemetry: false,
  admin: {
    ...built.admin,
    importMap: {
      ...built.admin.importMap,
      baseDir: ${JSON.stringify(outputDir)},
      importMapFile: ${JSON.stringify(output(IMPORT_MAP))},
    },
  },
  db: {
    ...built.db,
    init: (args) =>
      Object.assign(built.db.init(args), {
        migrationDir: ${JSON.stringify(output(MIGRATIONS))},
      }),
  },
}));
`;

const payload = async (...args: string[]) => {
  const command = run(
    process.execPath,
    [path.join(repoRoot, "scripts/cms/run-payload-command.mjs"), ...args],
    {
      cwd: repoRoot,
      env: serverEnv({
        NODE_ENV: "test",
        SKIP_ENV_VALIDATION: "1",
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
        PAYLOAD_SECRET: "generated-files",
        PAYLOAD_DATABASE_URI: "postgresql://nobody@127.0.0.1:1/none",
        PAYLOAD_CONFIG_PATH: output("payload.config.mts"),
        PAYLOAD_TS_OUTPUT_PATH: output("payload-types.ts"),
      }),
    },
  );

  command.child.stdin?.end();

  await command;
};

beforeAll(() => {
  mkdirSync(path.dirname(output(IMPORT_MAP)), { recursive: true });
  mkdirSync(output(MIGRATIONS), { recursive: true });
  symlinkSync(
    path.join(adminDir, "node_modules"),
    output("node_modules"),
    "junction",
  );
  writeFileSync(output("payload.config.mts"), configSource);

  for (const file of readdirSync(path.join(adminDir, MIGRATIONS))) {
    if (file.endsWith(".json")) {
      copyFileSync(
        path.join(adminDir, MIGRATIONS, file),
        output(path.join(MIGRATIONS, file)),
      );
    }
  }
});

afterAll(() => {
  rmSync(outputDir, { recursive: true, force: true });
});

describe("the files Payload generates from Web Studio's configuration (AL-1343)", () => {
  it.concurrent(
    "makes the committed import map again, byte for byte",
    async () => {
      await payload("generate:importmap");
      await run(
        process.execPath,
        [path.join(repoRoot, "scripts/dev/postprocess-payload-importmap.mjs")],
        { cwd: outputDir },
      );

      expect(
        readFileSync(output(IMPORT_MAP), "utf-8"),
        "Run `bun run cms:importmap` and commit the file.",
      ).toBe(readFileSync(path.join(adminDir, IMPORT_MAP), "utf-8"));
    },
    TIME_LIMIT,
  );

  it.concurrent(
    "finds no change to the collections without its committed migration",
    async () => {
      await payload("migrate:create", "missing", "--skip-empty");

      expect(
        readdirSync(output(MIGRATIONS))
          .filter((file) => file.endsWith(".ts") && file !== "index.ts")
          .map((file) =>
            readFileSync(output(path.join(MIGRATIONS, file)), "utf-8"),
          ),
        "Run `bun run cms:migrate:create` and commit the migration.",
      ).toEqual([]);
    },
    TIME_LIMIT,
  );

  it.concurrent(
    "compiles Web Studio with the types a development server writes",
    async () => {
      await payload("generate:types");
      writeFileSync(
        output("tsconfig.json"),
        JSON.stringify({
          extends: path.join(adminDir, "tsconfig.json"),
          compilerOptions: { incremental: false },
          include: [
            path.join(adminDir, "payload.config.ts"),
            path.join(adminDir, "app/(payload)/**/*"),
            output("payload-types.ts"),
          ],
          exclude: [path.join(adminDir, "payload-types.ts")],
        }),
      );

      const { code = 0, stdout } = await run(
        "bun",
        ["run", "tsc", "--noEmit", "--project", output("tsconfig.json")],
        { cwd: adminDir },
      ).catch(
        (error: { code: number | string | null; stdout: string }) => error,
      );

      expect({ code, stdout }).toEqual({ code: 0, stdout: "" });
    },
    TIME_LIMIT,
  );
});
