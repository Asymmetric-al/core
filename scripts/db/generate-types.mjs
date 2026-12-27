import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { POSTGRES_IMAGE } from "../api-contract/stack.mjs";
import { HOSTED_LIKE_INITDB_ARGS } from "../lib/database-locale.mjs";
import { formatSource } from "../lib/format-source.mts";
import { sqlArgumentRules } from "./sql-argument-rules.mts";
import { acceptSqlNullArguments } from "./sql-null-arguments.mts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const generatedFile = fileURLToPath(
  new URL(
    "../../packages/database/types/supabase.generated.ts",
    import.meta.url,
  ),
);

export async function execute(command, args, options = {}) {
  const { error, stdout } = await new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        encoding: "utf-8",
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        ...options,
      },
      (execError, output) => {
        resolve({ error: execError, stdout: output });
      },
    );
  });

  if (error) {
    options?.signal?.throwIfAborted();
    const action = args[0] === "--host" ? args[2] : path.basename(args[0]);
    throw new Error(`${action} failed (${error.code ?? error.signal})`);
  }

  return stdout;
}

function requireLocalEndpoint(endpoint) {
  if (
    typeof endpoint !== "string" ||
    !(
      /^unix:\/\/\/(?!\/)[^\\?#\s]+$/.test(endpoint) ||
      /^npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9._-]+$/.test(endpoint)
    )
  ) {
    throw new Error("A local Docker socket or pipe is required");
  }

  return endpoint;
}

async function localDockerEndpoint(run) {
  if (process.env.DOCKER_HOST) {
    const host = requireLocalEndpoint(process.env.DOCKER_HOST);

    if (!process.env.DOCKER_CONTEXT) {
      return host;
    }
  }

  const context = await run("docker", [
    "context",
    "inspect",
    "--format",
    "{{json .Endpoints.docker.Host}}",
  ]);

  let endpoint;

  try {
    endpoint = JSON.parse(context);
  } catch {
    throw new Error("Cannot identify the local Docker endpoint");
  }

  return requireLocalEndpoint(endpoint);
}

async function waitForPostgres(docker, container, signal) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await docker(
        [
          "exec",
          container,
          "pg_isready",
          "-q",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          "asymmetrical_test",
        ],
        { signal },
      );

      return;
    } catch (error) {
      if (attempt >= 44) {
        throw error;
      }

      await delay(1000, undefined, { signal });
    }
  }
}

async function generateFromDatabase(run, databaseUrl, env, signal) {
  const scripts = path.resolve(import.meta.dirname, "..");
  await run(
    process.execPath,
    [path.join(scripts, "verify/supabase-migrations.mjs")],
    { signal, env: { ...env, DATABASE_URL: databaseUrl } },
  );
  signal.throwIfAborted();
  const cwd = await mkdtemp(path.join(tmpdir(), "core-supabase-types-"));

  try {
    return await run(
      process.execPath,
      [
        path.join(scripts, "supabase-cli.mjs"),
        "gen",
        "types",
        "typescript",
        "--db-url",
        `${databaseUrl}?sslmode=disable`,
        "--schema",
        "public",
      ],
      { cwd, signal, env: { ...env, SUPABASE_DB_PASSWORD: env.PGPASSWORD } },
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function replayPublicSchema(run = execute) {
  const endpoint = await localDockerEndpoint(run);

  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(DOCKER_|PG|SUPABASE_(?!CLI_FORCE_PINNED$)|DATABASE_URL$|PSQL_BIN$)/i.test(
          key,
        ),
    ),
  );

  const password = randomBytes(24).toString("hex");
  const digest = POSTGRES_IMAGE.split("@")[1];

  const docker = (args, options) =>
    run("docker", ["--host", endpoint, ...args], { env, ...options });

  const local = await docker(["image", "ls", "--no-trunc", "--quiet"]);
  const controller = new AbortController();
  const { signal } = controller;
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);

  try {
    const container = (
      await docker(
        [
          "run",
          "--detach",
          "--rm",
          "--publish",
          "127.0.0.1::5432",
          "--env",
          "POSTGRES_DB=asymmetrical_test",
          "--env",
          `POSTGRES_INITDB_ARGS=${HOSTED_LIKE_INITDB_ARGS}`,
          "--env",
          "POSTGRES_PASSWORD",
          local.split(/\s+/).includes(digest) ? digest : POSTGRES_IMAGE,
        ],
        { env: { ...env, POSTGRES_PASSWORD: password } },
      )
    ).trim();

    if (!/^[a-f0-9]{64}$/.test(container)) {
      throw new Error("Missing new Docker container ID");
    }

    let result;
    let primaryError;
    let cleanupError;

    try {
      signal.throwIfAborted();

      const address = (
        await docker(["port", container, "5432/tcp"], { signal })
      ).trim();

      if (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(address)) {
        throw new Error("Expected one loopback address for the new database");
      }

      await waitForPostgres(docker, container, signal);
      result = await generateFromDatabase(
        run,
        `postgresql://postgres@${address}/asymmetrical_test`,
        { ...env, DOCKER_HOST: endpoint, PGPASSWORD: password },
        signal,
      );
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      try {
        await docker(["stop", container]);
      } catch (error) {
        if (!primaryError) {
          cleanupError = error;
        }
      }
    }

    if (cleanupError) {
      throw cleanupError;
    }

    signal.throwIfAborted();

    return result;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

function verifySchema(source) {
  const options = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2023.d.ts", "lib.es2023.intl.d.ts"],
    types: [],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
  };

  const schema = generatedFile.replaceAll("\\", "/");
  const check = `${schema}.check.ts`;

  const contract = `
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "./supabase.generated";
    type Public = Database["public"];
    type Client = SupabaseClient<Database, "public", "public", Public>;
    type Table = keyof Public["Tables"] & string;
    const hasNamedTables: [Table] extends [never] ? false : string extends Table ? false : true = true;
  `;

  const host = ts.createCompilerHost(options);
  const { fileExists, readFile: readHostFile } = host;
  host.fileExists = (name) => name === schema || fileExists(name);
  host.readFile = (name) => {
    if (name === schema) {
      return source;
    }

    if (name === check) {
      return contract;
    }

    return readHostFile(name);
  };

  const program = ts.createProgram([check], options, host);
  const [error] = ts.getPreEmitDiagnostics(program);

  if (error) {
    throw new Error(`Invalid generated Supabase schema (TS${error.code})`);
  }
}

export async function generateDatabaseTypes({
  output = generatedFile,
  replay = replayPublicSchema,
  check = false,
  rules = sqlArgumentRules,
}) {
  const generated = await formatSource(output, await replay(), "trusted");
  verifySchema(generated);

  const source = await formatSource(
    output,
    acceptSqlNullArguments(generated, rules),
    "trusted",
  );

  verifySchema(source);

  if (check) {
    if ((await readFile(output, "utf-8")) !== source) {
      throw new Error("Generated Supabase types are stale");
    }

    return;
  }

  const temporary = `${output}.${randomUUID()}.tmp`;

  try {
    await writeFile(temporary, source, { flag: "wx" });
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
}

if (invokedDirectly(import.meta.url)) {
  const args = process.argv.slice(2);

  if (args.length > 1 || (args.length && args[0] !== "--check")) {
    console.error("Usage: bun run db:types [--check]");
    process.exitCode = 2;
  } else {
    await generateDatabaseTypes({ check: args.length === 1 });
  }
}
