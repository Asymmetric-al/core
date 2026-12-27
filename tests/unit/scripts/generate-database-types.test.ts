import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  execute,
  generateDatabaseTypes,
  replayPublicSchema,
} from "../../../scripts/db/generate-types.mjs";
import type { SqlArgumentRules } from "../../../scripts/db/sql-null-arguments.mts";

const roots: string[] = [];

const rules: SqlArgumentRules = {
  tenantIds: {
    reason: "A tenant id keeps its type.",
    suffix: "_tenant_id",
    otherNames: [],
  },
  tenantArgumentsAcceptingNull: [],
  bigintArgumentsAcceptingDecimalText: [],
};

const schema = `export type Database = {
  public: {
    Tables: {
      missionaries: {
        Row: { id: string; party_id: string | null };
        Insert: { id: string };
        Update: { id?: string };
        Relationships: [];
      };
    };
    Views: { workers: { Row: { id: string }; Relationships: [] } };
    Functions: { worker_count: { Args: never; Returns: number } };
  };
};`;

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "database-types-"));
  roots.push(root);
  const output = path.join(root, "supabase.generated.ts");
  await writeFile(output, "previous");

  return { root, output };
}

const socket = "unix:///var/run/docker.sock";
const pipe = "npipe:////./pipe/docker_engine";

beforeEach(() => {
  vi.stubEnv("DOCKER_HOST", socket);
  vi.stubEnv("DOCKER_CONTEXT", undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();

  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

test("checks regenerated public types without publishing a stale or partial file", async () => {
  const { root, output } = await fixture();
  const replay = () => Promise.resolve(schema);
  await expect(
    generateDatabaseTypes({ output, replay, rules, check: true }),
  ).rejects.toThrow(/stale/);
  await expect(readFile(output, "utf-8")).resolves.toBe("previous");
  await generateDatabaseTypes({ output, replay, rules });
  const formatted = await readFile(output, "utf-8");
  expect(formatted).toContain("id: string; party_id: string | null");
  await generateDatabaseTypes({ output, replay, rules, check: true });
  await generateDatabaseTypes({ output, replay, rules });
  await expect(readFile(output, "utf-8")).resolves.toBe(formatted);
  await expect(readdir(root)).resolves.toEqual(["supabase.generated.ts"]);
});

test("writes SQL NULL into function arguments after formatting and keeps tenant ids non-null", async () => {
  const { output } = await fixture();

  const replay = () =>
    Promise.resolve(
      schema.replace(
        "worker_count: { Args: never; Returns: number }",
        "worker_count: { Args: { p_limit: number; p_tenant_id: string }; Returns: number }",
      ),
    );

  await generateDatabaseTypes({ output, replay, rules });
  const written = await readFile(output, "utf-8");
  expect(written).toContain(
    "Args: { p_limit: number | null; p_tenant_id: string }",
  );
  await generateDatabaseTypes({ output, replay, rules, check: true });
});

test("applies the committed argument rules and refuses output that lacks a listed name before replacing the previous types", async () => {
  const { output } = await fixture();

  await expect(
    generateDatabaseTypes({ output, replay: () => Promise.resolve(schema) }),
  ).rejects.toThrow(
    "No SQL function has the argument p_tenant, which is listed as a tenant id",
  );
  await expect(readFile(output, "utf-8")).resolves.toBe("previous");
});

test.each([
  ["empty output", ""],
  ["no public schema", "export type Database = { private: {} }"],
  [
    "empty schema",
    "export type Database = { public: { Tables: { [_ in never]: never }; Views: {}; Functions: {} } }",
  ],
  ["missing export", schema.slice("export ".length)],
  [
    "row only",
    "export type Database = { public: { Tables: { workers: { Row: { id: string } } } } }",
  ],
  ["incomplete table", schema.replace("Insert: { id: string };", "")],
  [
    "incomplete view",
    schema.replace(
      "Row: { id: string }; Relationships: []",
      "Row: { id: string }",
    ),
  ],
  ["incomplete function", schema.replace("Returns: number", "")],
  [
    "missing type reference",
    schema.replace("party_id: string", "party_id: MissingType"),
  ],
])("refuses %s before replacing the previous types", async (_, source) => {
  const { output } = await fixture();
  await expect(
    generateDatabaseTypes({ output, replay: () => Promise.resolve(source) }),
  ).rejects.toThrow(/Invalid generated Supabase schema/);
  await expect(readFile(output, "utf-8")).resolves.toBe("previous");
});

test("refuses truncated output before replacing the previous types", async () => {
  const { output } = await fixture();
  const replay = () => Promise.resolve(schema.slice(0, -2));

  await expect(generateDatabaseTypes({ output, replay })).rejects.toThrow(
    /Oxfmt failed .*supabase\.generated\.ts: .*EOF/,
  );
  await expect(readFile(output, "utf-8")).resolves.toBe("previous");
});

test("leaves the output intact when migration replay fails", async () => {
  const { output } = await fixture();
  await expect(
    generateDatabaseTypes({
      output,
      replay: () => {
        throw new Error("Migration replay failed");
      },
    }),
  ).rejects.toThrow("Migration replay failed");
  await expect(readFile(output, "utf-8")).resolves.toBe("previous");
});

const container = "a".repeat(64);

test("refuses unreadable context output before creating a container", async () => {
  vi.stubEnv("DOCKER_HOST", undefined);
  const run = vi.fn(() => Promise.resolve("invalid JSON"));

  await expect(replayPublicSchema(run)).rejects.toThrow(
    "Cannot identify the local Docker endpoint",
  );
  expect(run).toHaveBeenCalledExactlyOnceWith("docker", [
    "context",
    "inspect",
    "--format",
    "{{json .Endpoints.docker.Host}}",
  ]);
});

test("never stops an unverified container ID", async () => {
  const run = vi.fn(() => Promise.resolve("not-a-container"));

  await expect(replayPublicSchema(run)).rejects.toThrow(
    "Missing new Docker container ID",
  );
  expect(run).toHaveBeenCalledTimes(2);
});

test.each([
  "tcp://127.0.0.1:2375",
  "ssh://remote",
  "unix://remote/run/docker.sock",
  "unix:///var/run/docker.sock?host=remote",
  "npipe:////remote/pipe/docker_engine",
])("refuses a nonlocal DOCKER_HOST %s before invoking Docker", async (host) => {
  vi.stubEnv("DOCKER_HOST", host);
  const run = vi.fn(() => Promise.resolve(""));
  await expect(replayPublicSchema(run)).rejects.toThrow(/local Docker/);
  expect(run).not.toHaveBeenCalled();
});

test.each([undefined, socket])(
  "refuses a remote active context before launching even with DOCKER_HOST %s",
  async (host) => {
    vi.stubEnv("DOCKER_HOST", host);
    vi.stubEnv("DOCKER_CONTEXT", "remote");
    const run = vi.fn(() => Promise.resolve(JSON.stringify("ssh://remote")));
    await expect(replayPublicSchema(run)).rejects.toThrow(/local Docker/);
    expect(run).toHaveBeenCalledExactlyOnceWith("docker", [
      "context",
      "inspect",
      "--format",
      "{{json .Endpoints.docker.Host}}",
    ]);
  },
);

test.each([socket, pipe])(
  "pins %s and the new container's loopback port for replay and type generation",
  async (endpoint) => {
    if (endpoint === pipe) {
      vi.stubEnv("DOCKER_HOST", undefined);
      vi.stubEnv("DOCKER_CONTEXT", "desktop");
    }

    vi.stubEnv("DOCKER_TLS_VERIFY", "1");
    vi.stubEnv("DOCKER_CERT_PATH", "other");
    vi.stubEnv("DOCKER_CONFIG", "other");
    vi.stubEnv("PGHOST", "other");
    vi.stubEnv("PSQL_BIN", "other");
    vi.stubEnv("SUPABASE_ACCESS_TOKEN", "other");

    const calls: string[][] = [];

    const run = (
      command: string,
      args: string[],
      options?: { env?: NodeJS.ProcessEnv },
    ) => {
      if (args[0] === "context") {
        return Promise.resolve(JSON.stringify(endpoint));
      }

      const env = options?.env;

      expect(env).toBeDefined();
      expect(env?.DOCKER_CONTEXT).toBeUndefined();
      expect(env?.DOCKER_TLS_VERIFY).toBeUndefined();
      expect(env?.DOCKER_CERT_PATH).toBeUndefined();
      expect(env?.DOCKER_CONFIG).toBeUndefined();
      expect(env?.PGHOST).toBeUndefined();
      expect(env?.PSQL_BIN).toBeUndefined();
      expect(env?.SUPABASE_ACCESS_TOKEN).toBeUndefined();
      expect(env?.DOCKER_HOST).toBe(
        command === "docker" ? undefined : endpoint,
      );
      calls.push([command, ...args]);

      if (args.includes("run")) {
        return Promise.resolve(container);
      }

      if (args.includes("port")) {
        return Promise.resolve("127.0.0.1:54361");
      }

      return Promise.resolve(args.includes("gen") ? schema : "");
    };

    await expect(replayPublicSchema(run)).resolves.toBe(schema);

    for (const call of calls.filter(([command]) => command === "docker")) {
      expect(call.slice(1, 3)).toEqual(["--host", endpoint]);
    }

    expect(calls[1]).toContain("127.0.0.1::5432");

    const initdb =
      "POSTGRES_INITDB_ARGS=--locale-provider=icu --icu-locale=en-US --locale=en_US.UTF-8";

    expect(calls[1]?.[(calls[1]?.indexOf(initdb) ?? 0) - 1]).toBe("--env");
    expect(calls[2]).toEqual([
      "docker",
      "--host",
      endpoint,
      "port",
      container,
      "5432/tcp",
    ]);

    const replay = calls.findIndex((call) =>
      call.some((arg) => arg.endsWith("supabase-migrations.mjs")),
    );

    expect(replay).toBeGreaterThan(0);
    expect(calls[replay + 1]?.slice(2)).toEqual([
      "gen",
      "types",
      "typescript",
      "--db-url",
      "postgresql://postgres@127.0.0.1:54361/asymmetrical_test?sslmode=disable",
      "--schema",
      "public",
    ]);
    expect(calls.at(-1)).toEqual([
      "docker",
      "--host",
      endpoint,
      "stop",
      container,
    ]);
  },
);

test.each(["0.0.0.0:5454", "127.0.0.1:5432\n127.0.0.1:5433", ""])(
  "rejects an unexpected Docker address %j and releases only its new container",
  async (address) => {
    const calls: string[][] = [];
    await expect(
      replayPublicSchema(async (command: string, args: string[]) => {
        calls.push([command, ...args.slice(2)]);

        if (args.includes("run")) {
          return container;
        }

        return address;
      }),
    ).rejects.toThrow(/loopback/);
    expect(calls).toHaveLength(4);
    expect(calls.at(-1)).toEqual(["docker", "stop", container]);
  },
);

test("releases its container on a failed migration and never starts the CLI", async () => {
  const calls: string[][] = [];
  await expect(
    replayPublicSchema(async (command: string, args: string[]) => {
      calls.push([command, ...args]);

      if (args.includes("run")) {
        return container;
      }

      if (args.includes("port")) {
        return "127.0.0.1:54370";
      }

      if (command === process.execPath) {
        throw new Error("replay failed");
      }

      return "";
    }),
  ).rejects.toThrow("replay failed");
  expect(calls.flat()).not.toContain("gen");
  expect(calls.at(-1)).toEqual(["docker", "--host", socket, "stop", container]);
});

test("preserves the primary failure when container stop also fails", async () => {
  await expect(
    replayPublicSchema(async (command: string, args: string[]) => {
      if (args.includes("run")) {
        return container;
      }

      if (args.includes("port")) {
        return "127.0.0.1:54370";
      }

      if (command === process.execPath) {
        throw new Error("replay failed");
      }

      if (args.includes("stop")) {
        throw new Error("stop failed");
      }

      return "";
    }),
  ).rejects.toThrow("replay failed");
});

function signalListeners() {
  return {
    SIGINT: process.listeners("SIGINT"),
    SIGTERM: process.listeners("SIGTERM"),
  };
}

function interruptReplay(
  before: ReturnType<typeof signalListeners>,
  signal: "SIGINT" | "SIGTERM",
) {
  const listeners = process
    .listeners(signal)
    .filter((listener) => !before[signal].includes(listener));

  expect(listeners).toHaveLength(1);

  for (const listener of listeners) {
    listener(signal);
  }
}

test.each(["SIGINT", "SIGTERM"] as const)(
  "cancels replay and stops only its own container on %s",
  async (signal) => {
    const before = signalListeners();
    const calls: string[][] = [];
    let completed = false;

    const run = async (
      command: string,
      args: string[],
      options?: { signal?: AbortSignal },
    ) => {
      calls.push([command, ...args]);

      if (args.includes("run")) {
        return container;
      }

      if (args.includes("port")) {
        return "127.0.0.1:54370";
      }

      if (args[0]?.endsWith("supabase-migrations.mjs")) {
        const pending = delay(1000, undefined, { signal: options?.signal });

        interruptReplay(before, signal);
        await pending;
        completed = true;
      }

      return "";
    };

    await expect(replayPublicSchema(run)).rejects.toThrow(/abort/i);
    expect(completed).toBe(false);
    expect(calls.flat()).not.toContain("gen");
    expect(calls.filter((call) => call.includes("stop"))).toEqual([
      ["docker", "--host", socket, "stop", container],
    ]);
    expect(signalListeners()).toEqual(before);
  },
);

test("discards the result if interrupted while stopping its container", async () => {
  const before = signalListeners();

  const run = async (_command: string, args: string[]) => {
    if (args.includes("run")) {
      return container;
    }

    if (args.includes("port")) {
      return "127.0.0.1:54370";
    }

    if (args.includes("gen")) {
      return schema;
    }

    if (args.includes("stop")) {
      interruptReplay(before, "SIGTERM");
    }

    return "";
  };

  await expect(replayPublicSchema(run)).rejects.toThrow(/abort/i);
  expect(signalListeners()).toEqual(before);
});

test("reports a failed command by its action and exit status alone", async () => {
  const bin = await mkdtemp(path.join(tmpdir(), "database-types-bin-"));
  const secret = "child-output-secret";
  const script = path.join(bin, "failing-step.mjs");

  roots.push(bin);
  await writeFile(
    script,
    `console.log(${JSON.stringify(secret)});\nconsole.error(${JSON.stringify(secret)});\nprocess.exit(7);\n`,
  );

  const scriptFailure = execute(process.execPath, [script]);

  await expect(scriptFailure).rejects.toStrictEqual(
    new Error("failing-step.mjs failed (7)"),
  );
  await expect(scriptFailure).rejects.not.toHaveProperty("cause");

  const hostFailure = execute(process.execPath, [
    "--host",
    `unix:///tmp/${secret}.sock`,
    "image",
    "ls",
  ]);

  await expect(hostFailure).rejects.toStrictEqual(
    new Error("image failed (9)"),
  );
  await expect(hostFailure).rejects.not.toHaveProperty("cause");
});

test("stops immediately if Docker is missing", async () => {
  await expect(
    replayPublicSchema(() => {
      throw new Error("docker not installed");
    }),
  ).rejects.toThrow("docker not installed");
});
