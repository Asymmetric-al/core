import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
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
import { z } from "zod";

import { serverEnv } from "../../../scripts/e2e/server-env.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const adminDir = path.join(repoRoot, "apps/admin");
const IMPORT_MAP = "app/(payload)/web-studio/importMap.js";
const MIGRATIONS = "src/migrations";
const TYPES_FILE = "payload-types.ts";
const TIME_LIMIT = 60_000;
const STOP_GRACE_MS = 2000;
const STOP_CEILING_MS = 5000;
const STOP_POLL_MS = 25;

let outputDir = "";

const output = (file: string) => {
  if (!outputDir) {
    throw new Error("Temporary output directory is not initialized.");
  }

  return path.join(outputDir, file);
};

const buildConfigSource = (
  targetDir: string,
) => `import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import config from ${JSON.stringify(pathToFileURL(path.join(adminDir, "payload.config.ts")).href)};

const adminDir = ${JSON.stringify(adminDir)};
const outputDir = ${JSON.stringify(targetDir)};

const inOutput = (realPath) => {
  const resolved = path.resolve(adminDir, realPath);
  const relative = path.relative(adminDir, resolved);

  if (
    relative === ".." ||
    relative.startsWith(\`..\${path.sep}\`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(\`Payload path \${resolved} is outside \${adminDir}.\`);
  }

  return path.join(outputDir, relative);
};

const resolveImportMapFile = (built) => {
  if (built.admin.importMap.importMapFile) {
    return path.resolve(adminDir, built.admin.importMap.importMapFile);
  }

  const adminFolder = (built.routes?.admin ?? "/admin").replace(
    /(^|\\/)_/g,
    "$1%5F",
  );

  const candidates = [
    path.resolve(adminDir, \`app/(payload)\${adminFolder}\`),
    path.resolve(adminDir, \`src/app/(payload)\${adminFolder}\`),
    path.resolve(adminDir, "app/_payload"),
    path.resolve(adminDir, "src/app/_payload"),
  ];

  const directory = candidates.find((candidate) => existsSync(candidate));

  if (!directory) {
    throw new Error(
      \`Could not find Payload import map folder. Looked in \${candidates.join(" and ")}\`,
    );
  }

  return path.resolve(directory, "importMap.js");
};

export default config.then((built) => {
  const importMapFile = inOutput(resolveImportMapFile(built));
  const typesFile = inOutput(built.typescript.outputFile);
  mkdirSync(path.dirname(importMapFile), { recursive: true });
  mkdirSync(path.dirname(typesFile), { recursive: true });

  return {
    ...built,
    telemetry: false,
    admin: {
      ...built.admin,
      importMap: {
        ...built.admin.importMap,
        baseDir: inOutput(built.admin.importMap.baseDir),
        importMapFile,
      },
    },
    typescript: {
      ...built.typescript,
      autoGenerate: false,
      outputFile: typesFile,
    },
    db: {
      ...built.db,
      init: (args) => {
        const adapter = built.db.init(args);
        const migrationDir = inOutput(adapter.migrationDir);
        mkdirSync(migrationDir, { recursive: true });

        if (process.env.PAYLOAD_TEST_MIGRATION_DIR_RECORD) {
          writeFileSync(
            process.env.PAYLOAD_TEST_MIGRATION_DIR_RECORD,
            migrationDir,
          );
        }

        return Object.assign(adapter, { migrationDir });
      },
    },
  };
});
`;

type CommandResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

const activeStops = new Set<() => Promise<void>>();
const runningChildren = new Set<Promise<void>>();

const isMissingProcess = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ESRCH";

const signalGroup = (pid: number, signal: NodeJS.Signals | 0) => {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, signal);

    return true;
  } catch (error) {
    if (isMissingProcess(error)) {
      return false;
    }

    throw error;
  }
};

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const stopGroup = async (pid: number) => {
  if (!signalGroup(pid, "SIGTERM")) {
    return;
  }

  const forceAt = Date.now() + STOP_GRACE_MS;
  const giveUpAt = Date.now() + STOP_CEILING_MS;
  let forced = false;

  while (signalGroup(pid, 0)) {
    if (!forced && Date.now() >= forceAt) {
      forced = true;
      signalGroup(pid, "SIGKILL");
    }

    if (Date.now() >= giveUpAt) {
      return;
    }

    await pause(STOP_POLL_MS);
  }
};

const runCommand = async (
  command: string,
  args: string[],
  options: {
    cwd: string;
    env?: Record<string, string>;
    signal: AbortSignal;
  },
): Promise<CommandResult> => {
  if (options.signal.aborted) {
    throw new Error(`Command aborted before start: ${command}`);
  }

  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env
      ? { NODE_ENV: process.env.NODE_ENV, ...options.env }
      : undefined,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });

  const pid = child.pid;
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf-8");
  child.stderr.setEncoding("utf-8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  const pendingStops: Promise<void>[] = [];

  const stop = () => {
    const existing = pendingStops[0];

    if (existing !== undefined) {
      return existing;
    }

    const stopping =
      pid !== undefined && pid > 0 ? stopGroup(pid) : Promise.resolve();

    pendingStops.push(stopping);

    return stopping;
  };

  activeStops.add(stop);

  let settleDone: () => void = () => undefined;

  const done = new Promise<void>((resolve) => {
    settleDone = resolve;
  });

  runningChildren.add(done);

  const onAbort = () => {
    stop().catch(() => undefined);
  };

  options.signal.addEventListener("abort", onAbort, { once: true });

  try {
    const result = await new Promise<CommandResult>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, exitSignal) => {
        resolve({ code, signal: exitSignal, stdout, stderr });
      });
    });

    if (options.signal.aborted) {
      await stop();
      throw new Error(`Command aborted: ${command} ${args.join(" ")}`);
    }

    if (pid !== undefined && pid > 0 && signalGroup(pid, 0)) {
      await stop();
    }

    return result;
  } finally {
    options.signal.removeEventListener("abort", onAbort);
    await Promise.allSettled(pendingStops);
    activeStops.delete(stop);
    settleDone();
    runningChildren.delete(done);
  }
};

const runChecked = async (
  command: string,
  args: string[],
  options: {
    cwd: string;
    env?: Record<string, string>;
    signal: AbortSignal;
  },
) => {
  const result = await runCommand(command, args, options);

  if (result.code !== 0) {
    throw new Error(
      `Command failed (${String(result.code ?? result.signal)}): ${command} ${args.join(" ")}\n${result.stdout}${result.stderr}`,
    );
  }

  return result;
};

const payload = async (
  args: string[],
  options: {
    signal: AbortSignal;
    extraEnv?: Record<string, string>;
  },
) => {
  await runChecked(
    process.execPath,
    [path.join(repoRoot, "scripts/cms/run-payload-command.mjs"), ...args],
    {
      cwd: repoRoot,
      signal: options.signal,
      env: serverEnv({
        NODE_ENV: "test",
        SKIP_ENV_VALIDATION: "1",
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
        PAYLOAD_SECRET: "generated-files",
        PAYLOAD_DATABASE_URI: "postgresql://nobody@127.0.0.1:1/none",
        PAYLOAD_CONFIG_PATH: output("payload.config.mts"),
        PAYLOAD_TS_OUTPUT_PATH: "",
        CMS_WEB_STUDIO_NATIVE_MEDIA: "",
        CMS_WEB_STUDIO_NATIVE_NAVIGATION: "",
        CMS_WEB_STUDIO_NATIVE_PAGES: "",
        ...options.extraEnv,
      }),
    },
  );
};

beforeAll(() => {
  outputDir = mkdtempSync(path.join(tmpdir(), "core-payload-generated-"));
  mkdirSync(output(MIGRATIONS), { recursive: true });
  symlinkSync(
    path.join(adminDir, "node_modules"),
    output("node_modules"),
    "junction",
  );
  writeFileSync(output("payload.config.mts"), buildConfigSource(outputDir));

  const realMigrationsDir = path.join(adminDir, MIGRATIONS);

  for (const file of readdirSync(realMigrationsDir)) {
    if (!file.endsWith(".json")) {
      continue;
    }

    const stem = file.slice(0, -".json".length);

    if (existsSync(path.join(realMigrationsDir, `${stem}.ts`))) {
      copyFileSync(
        path.join(realMigrationsDir, file),
        output(path.join(MIGRATIONS, file)),
      );
    }
  }
});

afterAll(async () => {
  await Promise.allSettled([...activeStops].map((stop) => stop()));
  await Promise.allSettled(runningChildren);

  if (outputDir) {
    rmSync(outputDir, { recursive: true, force: true });
    outputDir = "";
  }
});

describe("the files Payload generates from Web Studio's configuration (AL-1343)", () => {
  it.concurrent("pairs every migration snapshot with an executable migration listed in order in index.ts", async () => {
    const realMigrationsDir = path.join(adminDir, MIGRATIONS);
    const entries = readdirSync(realMigrationsDir);

    const snapshots = entries
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -".json".length))
      .sort();

    const executable = entries
      .filter((file) => file.endsWith(".ts") && file !== "index.ts")
      .map((file) => file.slice(0, -".ts".length))
      .sort();

    const executableSet = new Set(executable);

    expect(
      snapshots.filter((name) => !executableSet.has(name)),
      "Every migration snapshot in apps/admin/src/migrations must have a same-stem .ts migration.",
    ).toEqual([]);

    const indexModule = z
      .object({
        migrations: z.array(
          z.object({
            name: z.string(),
            up: z.function(),
            down: z.function(),
          }),
        ),
      })
      .parse(
        await import(
          pathToFileURL(path.join(realMigrationsDir, "index.ts")).href
        ),
      );

    const listed = indexModule.migrations.map((migration) => migration.name);

    expect(
      listed,
      "apps/admin/src/migrations/index.ts must list every executable migration in order.",
    ).toEqual(executable);

    expect(
      listed.filter((name) => snapshots.includes(name)),
      "apps/admin/src/migrations/index.ts must list every snapshot's migration in order.",
    ).toEqual(snapshots);
  });

  it.concurrent(
    "makes the committed import map again, byte for byte",
    async ({ signal }) => {
      await payload(["generate:importmap"], { signal });
      await runChecked(
        process.execPath,
        [path.join(repoRoot, "scripts/dev/postprocess-payload-importmap.mjs")],
        { cwd: outputDir, signal },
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
      const recordPath = output("migration-dir.txt");

      await payload(["migrate:create", "missing", "--skip-empty"], {
        signal,
        extraEnv: { PAYLOAD_TEST_MIGRATION_DIR_RECORD: recordPath },
      });

      const usedMigrationDir = readFileSync(recordPath, "utf-8");

      expect(usedMigrationDir).toBe(output(MIGRATIONS));

      expect(
        readdirSync(usedMigrationDir)
          .filter((file) => file.endsWith(".ts") && file !== "index.ts")
          .map((file) =>
            readFileSync(path.join(usedMigrationDir, file), "utf-8"),
          ),
        "Run `bun run cms:migrate:create` and commit the migration.",
      ).toEqual([]);
    },
    TIME_LIMIT,
  );

  it.concurrent(
    "compiles Web Studio with the types a development server writes",
    async ({ signal }) => {
      await payload(["generate:types"], { signal });
      const typesFile = output(TYPES_FILE);
      const typesProbe = output("types-probe.ts");

      writeFileSync(
        typesProbe,
        [
          'import type { CollectionSlug } from "payload";',
          'export const knownSlug: CollectionSlug = "pages";',
          "// @ts-expect-error an unknown slug must not fit CollectionSlug",
          'export const unknownSlug: CollectionSlug = "not-a-real-collection-slug";',
          "",
        ].join("\n"),
      );

      writeFileSync(
        output("tsconfig.json"),
        JSON.stringify({
          extends: path.join(adminDir, "tsconfig.json"),
          compilerOptions: { incremental: false },
          files: [typesFile, typesProbe],
          include: [
            path.join(adminDir, "payload.config.ts"),
            path.join(adminDir, "app/(payload)/**/*"),
          ],
          exclude: [path.join(adminDir, TYPES_FILE)],
        }),
      );

      const result = await runCommand(
        "bun",
        ["run", "tsc", "--noEmit", "--project", output("tsconfig.json")],
        { cwd: adminDir, signal },
      );

      expect({
        code: result.code,
        stdout: result.stdout,
        stderr: result.stderr,
      }).toEqual({ code: 0, stdout: "", stderr: "" });
    },
    TIME_LIMIT,
  );
});
