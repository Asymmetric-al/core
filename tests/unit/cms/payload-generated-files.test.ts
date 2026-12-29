import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrations } from "../../../apps/admin/src/migrations";
import { serverEnv } from "../../../scripts/e2e/server-env.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const adminDir = path.join(repoRoot, "apps/admin");
const IMPORT_MAP = "app/(payload)/web-studio/importMap.js";
const MIGRATIONS = "src/migrations";
const TYPES = "payload-types.ts";
const TIME_LIMIT = 60_000;

const migrationFiles = readdirSync(path.join(adminDir, MIGRATIONS));

const migrationNames = (extension: string) =>
  migrationFiles
    .filter((file) => file.endsWith(extension) && file !== "index.ts")
    .map((file) => path.basename(file, extension))
    .sort();

let outputDir: string;
const output = (file: string) => path.join(outputDir, file);

const configSource = (
  directory: string,
) => `import assert from "node:assert/strict";
import path from "node:path";
import config from ${JSON.stringify(pathToFileURL(path.join(adminDir, "payload.config.ts")).href)};

const moved = (configured, expected) => {
  assert.equal(path.resolve(configured), path.join(${JSON.stringify(adminDir)}, expected));

  return path.join(${JSON.stringify(directory)}, expected);
};

export default config.then((built) => ({
  ...built,
  telemetry: false,
  admin: {
    ...built.admin,
    importMap: {
      ...built.admin.importMap,
      baseDir: moved(built.admin.importMap.baseDir, ""),
      importMapFile: moved(
        built.admin.importMap.importMapFile ?? ${JSON.stringify(path.join(adminDir, IMPORT_MAP))},
        ${JSON.stringify(IMPORT_MAP)},
      ),
    },
  },
  typescript: {
    ...built.typescript,
    autoGenerate: false,
    outputFile: moved(built.typescript.outputFile, ${JSON.stringify(TYPES)}),
  },
  db: {
    ...built.db,
    init: (args) => {
      const adapter = built.db.init(args);

      return Object.assign(adapter, {
        migrationDir: moved(adapter.migrationDir, ${JSON.stringify(MIGRATIONS)}),
      });
    },
  },
}));
`;

const unfinished = new Set<Promise<unknown>>();

const endGroup = (leader: number | undefined) => {
  if (leader === undefined) {
    return;
  }

  try {
    process.kill(-leader, "SIGKILL");
  } catch (error) {
    if (!(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    )) {
      throw error;
    }
  }
};

const run = async (
  signal: AbortSignal,
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
) => {
  signal.throwIfAborted();

  const child = spawn(command, args, {
    ...options,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const chunks: Buffer[] = [];

  const collect = (chunk: Buffer) => {
    chunks.push(chunk);
  };

  child.stdout.on("data", collect);
  child.stderr.on("data", collect);

  const closed = once(child, "close");
  const stop = () => endGroup(child.pid);

  unfinished.add(closed);
  signal.addEventListener("abort", stop, { once: true });

  try {
    await closed;
  } finally {
    signal.removeEventListener("abort", stop);
    unfinished.delete(closed);
  }

  signal.throwIfAborted();
  expect(child.exitCode, Buffer.concat(chunks).toString()).toBe(0);
};

const payload = (signal: AbortSignal, ...args: string[]) =>
  run(
    signal,
    process.execPath,
    [path.join(repoRoot, "scripts/cms/run-payload-command.mjs"), ...args],
    {
      cwd: repoRoot,
      env: {
        ...serverEnv({
          SKIP_ENV_VALIDATION: "1",
          NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
          NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
          PAYLOAD_SECRET: "generated-files",
          PAYLOAD_DATABASE_URI: "postgresql://nobody@127.0.0.1:1/none",
          PAYLOAD_CONFIG_PATH: output("payload.config.mts"),
          PAYLOAD_TS_OUTPUT_PATH: output(TYPES),
          CMS_WEB_STUDIO_NATIVE_MEDIA: "true",
          CMS_WEB_STUDIO_NATIVE_NAVIGATION: "true",
          CMS_WEB_STUDIO_NATIVE_PAGES: "true",
        }),
        NODE_ENV: "test",
      },
    },
  );

beforeAll(() => {
  outputDir = mkdtempSync(path.join(tmpdir(), "core-payload-generated-"));
  mkdirSync(path.dirname(output(IMPORT_MAP)), { recursive: true });
  mkdirSync(output(MIGRATIONS), { recursive: true });
  symlinkSync(
    path.join(adminDir, "node_modules"),
    output("node_modules"),
    "junction",
  );
  writeFileSync(output("payload.config.mts"), configSource(outputDir));

  for (const file of migrationFiles.filter((name) => name.endsWith(".json"))) {
    copyFileSync(
      path.join(adminDir, MIGRATIONS, file),
      output(path.join(MIGRATIONS, file)),
    );
  }
});

afterAll(async () => {
  await Promise.allSettled(unfinished);
  rmSync(outputDir, { recursive: true, force: true, maxRetries: 5 });
});

describe("the files Payload generates from Web Studio's configuration (AL-1343)", () => {
  it("runs every migration, and has one for every snapshot", () => {
    const names = migrations.map(({ name }) => name);

    expect(names).toEqual(migrationNames(".ts"));
    expect(names).toEqual(expect.arrayContaining(migrationNames(".json")));
  });

  it.concurrent(
    "makes the committed import map again, byte for byte",
    async ({ signal }) => {
      await payload(signal, "generate:importmap");
      await run(
        signal,
        process.execPath,
        [path.join(repoRoot, "scripts/dev/postprocess-payload-importmap.mjs")],
        { cwd: outputDir },
      );

      expect(
        readFileSync(output(IMPORT_MAP), "utf-8"),
        "Run `bun run cms:importmap` with no `CMS_WEB_STUDIO_NATIVE_*` variable set and commit the file.",
      ).toBe(readFileSync(path.join(adminDir, IMPORT_MAP), "utf-8"));
    },
    TIME_LIMIT,
  );

  it.concurrent(
    "finds no change to the collections without its committed migration",
    async ({ signal }) => {
      await payload(signal, "migrate:create", "missing", "--skip-empty");

      expect(
        readdirSync(output(MIGRATIONS))
          .filter((file) => file.endsWith("_missing.ts"))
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
    async ({ signal }) => {
      await payload(signal, "generate:types");
      writeFileSync(
        output("types-probe.ts"),
        `import type { CollectionSlug } from "payload";

export const known: CollectionSlug = "pages";
// @ts-expect-error Without the generated types every name would do.
export const unknown: CollectionSlug = "no-such-collection";
`,
      );
      writeFileSync(
        output("tsconfig.json"),
        JSON.stringify({
          extends: path.join(adminDir, "tsconfig.json"),
          compilerOptions: { incremental: false },
          files: [output(TYPES), output("types-probe.ts")],
          include: [
            path.join(adminDir, "payload.config.ts"),
            path.join(adminDir, "app/(payload)/**/*"),
          ],
          exclude: [path.join(adminDir, TYPES)],
        }),
      );

      await expect(
        run(
          signal,
          "bun",
          ["run", "tsc", "--noEmit", "--project", output("tsconfig.json")],
          { cwd: adminDir },
        ),
      ).resolves.toBeUndefined();
    },
    TIME_LIMIT,
  );
});
