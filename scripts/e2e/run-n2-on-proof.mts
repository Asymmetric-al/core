import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

import { requireDisposableDatabase } from "../lib/environment-marker.mjs";
import { isLoopbackDatabaseUrl, runPsqlQuery } from "../lib/psql.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { appServerEnv, testRunEnv } from "./server-env.mjs";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

export const PROOF_CONFIG = "playwright.n2-on.config.ts";

export const PERSON_P_EMAIL = "demo-owner@givehope.test";
export const NAME_A = "give-hope-demo.localhost";

export interface ProofPorts {
  front: number;
  admin: number;
  missionary: number;
}

export function proofPorts(env: NodeJS.ProcessEnv = process.env): ProofPorts {
  const front = Number(env.N2_ON_FRONT_PORT ?? 25_410);

  return {
    front,
    admin: Number(env.N2_ON_ADMIN_PORT ?? front + 1),
    missionary: Number(env.N2_ON_MISSIONARY_PORT ?? front + 2),
  };
}

export interface StackValues {
  apiUrl: string;
  anonKey: string;
  serviceKey: string;
  secretKey: string;
  dbUrl: string;
}

export function stackValuesFromStatus(
  output: string,
  workdirVariable = "N2_ON_SUPABASE_WORKDIR",
): StackValues {
  const reported: Record<string, string> = {};

  for (const line of output.split(/\r?\n/)) {
    const match = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());

    if (match?.[1] !== undefined && match[2] !== undefined) {
      reported[match[1]] = match[2];
    }
  }

  const apiUrl = reported.API_URL;
  const anonKey = reported.ANON_KEY;
  const serviceKey = reported.SERVICE_ROLE_KEY;
  const secretKey = reported.SECRET_KEY;
  const dbUrl = reported.DB_URL;

  if (!apiUrl || !anonKey || !serviceKey || !secretKey || !dbUrl) {
    const missing = [
      "API_URL",
      "ANON_KEY",
      "SERVICE_ROLE_KEY",
      "SECRET_KEY",
      "DB_URL",
    ].filter((name) => !reported[name]);

    throw new Error(
      `the local Supabase stack did not report ${missing.join(", ")}; start it with \`bun run supabase -- start --workdir <scratch copy>\` and set ${workdirVariable}`,
    );
  }

  const values = { apiUrl, anonKey, serviceKey, secretKey, dbUrl };

  if (!isLoopbackDatabaseUrl(values.dbUrl)) {
    throw new Error("the stack's database is not on this machine");
  }

  if (!["127.0.0.1", "localhost"].includes(new URL(values.apiUrl).hostname)) {
    throw new Error("the stack's API is not on this machine");
  }

  return values;
}

export interface RunSecrets {
  adminStampKey: string;
  missionaryStampKey: string;
  payloadSecret: string;
  password: string;
}

export function freshSecrets(): RunSecrets {
  return {
    adminStampKey: randomBytes(32).toString("hex"),
    missionaryStampKey: randomBytes(32).toString("hex"),
    payloadSecret: randomBytes(32).toString("hex"),
    password: `N2on-${randomBytes(18).toString("base64url")}`,
  };
}

export function appEnvironment(
  stack: StackValues,
  ports: ProofPorts,
  secrets: RunSecrets,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const front = `http://${NAME_A}:${ports.front}`;

  return {
    ...appServerEnv([], base),
    CORE_SERVE_UNDER_PATHS: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: stack.apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: stack.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: stack.serviceKey,
    SUPABASE_SECRET_KEY: stack.secretKey,
    SUPABASE_DB_URL: stack.dbUrl,
    PAYLOAD_DATABASE_URI: stack.dbUrl,
    PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
    PAYLOAD_SECRET: secrets.payloadSecret,
    NEXT_PUBLIC_DONOR_URL: front,
    DONOR_APP_URL: front,
    ALLOW_DEMO_ACCOUNTS: "false",
    DEMO_ONLY_LOGIN: "false",
    E2E_AUTH_BYPASS: "false",
    FRONT_ADMIN_ORIGIN: `http://localhost:${ports.admin}`,
    FRONT_MISSIONARY_ORIGIN: `http://localhost:${ports.missionary}`,
    CORE_LOCAL_NAME_PORT: String(ports.front),
  };
}

export function serverEnvironment(
  app: "donor" | "admin" | "missionary",
  env: NodeJS.ProcessEnv,
  secrets: RunSecrets,
): NodeJS.ProcessEnv {
  if (app === "donor") {
    return {
      ...env,
      FRONT_STAMP_KEY_ADMIN: secrets.adminStampKey,
      FRONT_STAMP_KEY_MISSIONARY: secrets.missionaryStampKey,
    };
  }

  if (app === "admin") {
    return {
      ...env,
      FRONT_STAMP_KEY: secrets.adminStampKey,
      OPERATIONS_NAMES: new URL(env.FRONT_ADMIN_ORIGIN ?? "").host,
    };
  }

  return { ...env, FRONT_STAMP_KEY: secrets.missionaryStampKey };
}

export function proofEnvironment(
  ports: ProofPorts,
  secrets: RunSecrets,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...testRunEnv({}, base),
    N2_ON_BASE_URL: `http://${NAME_A}:${ports.front}`,
    N2_ON_OPERATIONS_URL: `http://localhost:${ports.admin}`,
    N2_ON_MISSIONARY_URL: `http://localhost:${ports.missionary}`,
    N2_ON_PASSWORD: secrets.password,
  };
}

function sql(dbUrl: string, statement: string): string {
  return runPsqlQuery({
    databaseUrl: dbUrl,
    sql: statement,
    cwd: REPO_ROOT,
  }).trim();
}

export function readPersonId(query: (statement: string) => string): string {
  const id = query(
    `SELECT id FROM auth.users WHERE email = '${PERSON_P_EMAIL}'`,
  ).trim();

  if (!id) {
    throw new Error(
      `the scratch database has no ${PERSON_P_EMAIL}; reset the stack from the seed`,
    );
  }

  return id;
}

export interface ProofDatabase {
  query: (statement: string) => string;
  setPassword: (userId: string, password: string) => Promise<void>;
}

export interface Restore {
  password: { userId: string; hash: string } | null;
}

export function emptyRestore(): Restore {
  return { password: null };
}

export async function setProofPassword(
  database: ProofDatabase,
  userId: string,
  password: string,
  restore: Restore,
): Promise<void> {
  const hash = database
    .query(`SELECT encrypted_password FROM auth.users WHERE id = '${userId}'`)
    .trim();

  if (!hash) {
    throw new Error(
      "the scratch database returned no password hash to put back",
    );
  }

  restore.password = { userId, hash };
  await database.setPassword(userId, password);
}

export function restorePassword(
  database: ProofDatabase,
  restore: Restore,
): void {
  if (restore.password === null) {
    return;
  }

  const { userId, hash } = restore.password;
  database.query(
    `UPDATE auth.users SET encrypted_password = '${hash.replaceAll("'", "''")}' WHERE id = '${userId}'`,
  );
}

export function finish(restore: () => void, stop: () => void): void {
  try {
    restore();
  } finally {
    stop();
  }
}

async function setPassword(
  stack: StackValues,
  userId: string,
  password: string,
): Promise<void> {
  const response = await fetch(
    `${stack.apiUrl}/auth/v1/admin/users/${userId}`,
    {
      method: "PUT",
      headers: {
        apikey: stack.serviceKey,
        authorization: `Bearer ${stack.serviceKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ password }),
    },
  );

  if (!response.ok) {
    throw new Error(`could not set the proof's password (${response.status})`);
  }
}

function stackDatabase(stack: StackValues): ProofDatabase {
  return {
    query: (statement) => sql(stack.dbUrl, statement),
    setPassword: (userId, password) => setPassword(stack, userId, password),
  };
}

function loadAverage(): number {
  return Number(readFileSync("/proc/loadavg", "utf-8").split(" ")[0]);
}

export async function waitForQuietMachine(
  limit: number,
  stopped?: Promise<unknown>,
  load: () => number = loadAverage,
  loadReadable: () => boolean = () => os.platform() === "linux",
): Promise<void> {
  const ended = stopped?.then(() => true);

  while (loadReadable() && load() >= limit) {
    process.stdout.write(
      `[n2-on] one-minute load is at or above ${limit}; waiting\n`,
    );
    let timer: NodeJS.Timeout | undefined;

    const paused = new Promise<boolean>((resolve) => {
      timer = setTimeout(resolve, 20_000, false);
    });

    const stop = await Promise.race(
      ended === undefined ? [paused] : [paused, ended],
    );

    clearTimeout(timer);

    if (stop) {
      return;
    }
  }
}

function run(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; log: string },
) {
  const log = createWriteStream(options.log, { flags: "a" });

  return new Promise<number>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on("error", reject);
    child.on("close", (code) => {
      log.end();
      resolve(code ?? 1);
    });
  });
}

async function build(env: NodeJS.ProcessEnv, logDir: string): Promise<void> {
  for (const app of ["donor", "missionary", "admin"] as const) {
    await waitForQuietMachine(10);
    process.stdout.write(`[n2-on] building ${app} with the switch on\n`);

    const code = await run("bun", ["run", "build"], {
      cwd: path.join(REPO_ROOT, "apps", app),
      env,
      log: path.join(logDir, `build-${app}.log`),
    });

    if (code !== 0) {
      throw new Error(`the ${app} build failed; see ${logDir}`);
    }
  }
}

function startServer(
  app: "donor" | "admin" | "missionary",
  port: number,
  env: NodeJS.ProcessEnv,
  logDir: string,
): ChildProcess {
  const log = createWriteStream(path.join(logDir, `server-${app}.log`), {
    flags: "a",
  });

  const child = spawn(
    path.join(REPO_ROOT, "apps", app, "node_modules", ".bin", "next"),
    ["start", "-p", String(port), "-H", "localhost"],
    {
      cwd: path.join(REPO_ROOT, "apps", app),
      env: { ...env, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  child.stdout?.pipe(log);
  child.stderr?.pipe(log);

  return child;
}

export async function assertPortsFree(
  ports: readonly number[],
  host = "localhost",
): Promise<void> {
  for (const port of ports) {
    await new Promise<void>((resolve, reject) => {
      const probe = createServer();
      probe.once("error", (error: NodeJS.ErrnoException) => {
        reject(
          error.code === "EADDRINUSE"
            ? new Error(
                `port ${port} is in use; stop the server there before the proof starts its own`,
              )
            : error,
        );
      });
      probe.listen(port, host, () => {
        probe.close(() => resolve());
      });
    });
  }
}

interface WatchedProcess {
  once: ((
    event: "exit",
    listener: (code: number | null, signal: string | null) => void,
  ) => void) &
    ((event: "error", listener: (error: Error) => void) => void);
}

export interface ServerWatch {
  failure: () => string | null;
  failed: () => Promise<string>;
}

export function watchServers(
  servers: readonly { name: string; process: WatchedProcess }[],
): ServerWatch {
  let failure: string | null = null;
  let announce: (message: string) => void = () => undefined;

  const failed = new Promise<string>((resolve) => {
    announce = resolve;
  });

  const fail = (message: string) => {
    if (failure !== null) {
      return;
    }

    failure = message;
    announce(message);
  };

  for (const { name, process: child } of servers) {
    child.once("exit", (code, signal) => {
      fail(`${name} exited (code ${code ?? signal ?? "unknown"})`);
    });
    child.once("error", (error) => {
      fail(`${name} could not start: ${error.message}`);
    });
  }

  return { failure: () => failure, failed: () => failed };
}

export interface HeldInterrupts {
  signal: () => NodeJS.Signals | null;
  wait: () => Promise<NodeJS.Signals>;
  release: () => void;
}

export async function serveUntilStopped(
  interrupts: Pick<HeldInterrupts, "wait">,
  watch: Pick<ServerWatch, "failed">,
): Promise<number> {
  const failure = await Promise.race([
    interrupts.wait().then(() => null),
    watch.failed(),
  ]);

  if (failure !== null) {
    throw new Error(failure);
  }

  return 0;
}

const HELD_SIGNALS = ["SIGINT", "SIGTERM"] as const;

export function holdInterrupts(): HeldInterrupts {
  let received: NodeJS.Signals | null = null;
  const waiting: ((signal: NodeJS.Signals) => void)[] = [];

  const handlers = HELD_SIGNALS.map((name) => {
    const handler = () => {
      received ??= name;

      for (const resolve of waiting.splice(0)) {
        resolve(name);
      }
    };

    process.on(name, handler);

    return [name, handler] as const;
  });

  return {
    signal: () => received,
    wait: () =>
      received
        ? Promise.resolve(received)
        : new Promise((resolve) => {
            waiting.push(resolve);
          }),
    release: () => {
      for (const [name, handler] of handlers) {
        process.off(name, handler);
      }
    },
  };
}

export async function waitForServer(
  port: number,
  failure: () => string | null,
  timeoutMs = 180_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const failed = failure();

    if (failed) {
      throw new Error(failed);
    }

    try {
      await fetch(`http://localhost:${port}/`, { redirect: "manual" });

      return;
    } catch {
      await new Promise((resolve) => {
        setTimeout(resolve, 1000);
      });
    }
  }

  throw new Error(`no server answered on localhost:${port}`);
}

export async function waitForServers(
  ports: readonly number[],
  watch: Pick<ServerWatch, "failure">,
  interrupts: Pick<HeldInterrupts, "signal">,
): Promise<number | null> {
  const stopped = () =>
    watch.failure() ?? (interrupts.signal() ? "interrupted" : null);

  for (const port of ports) {
    if (interrupts.signal()) {
      return 130;
    }

    try {
      await waitForServer(port, stopped);
    } catch (error) {
      if (interrupts.signal()) {
        return 130;
      }

      throw error;
    }
  }

  return interrupts.signal() ? 130 : null;
}

type SpecProcess = {
  once: ((event: "exit", listener: (code: number | null) => void) => void) &
    ((event: "error", listener: (error: Error) => void) => void);
  kill: (signal: NodeJS.Signals) => boolean;
};

export async function runProofSpecs(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  interrupts: Pick<HeldInterrupts, "wait" | "signal">,
  watch: Pick<ServerWatch, "failed">,
  start: (
    command: string,
    commandArgs: readonly string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; stdio: "inherit" },
  ) => SpecProcess = (command, commandArgs, options) =>
    spawn(command, [...commandArgs], { ...options, shell: false }),
): Promise<number> {
  const child = start(
    process.execPath,
    [
      path.join(REPO_ROOT, "node_modules", "@playwright", "test", "cli.js"),
      ...args,
    ],
    { cwd: REPO_ROOT, env, stdio: "inherit" },
  );

  const exited = new Promise<number>((resolve) => {
    child.once("exit", (code) => resolve(code ?? 1));
    child.once("error", () => resolve(1));
  });

  const outcome = await Promise.race([
    exited.then((code) => ({ kind: "exited" as const, code })),
    interrupts.wait().then(() => ({ kind: "interrupted" as const })),
    watch.failed().then((failure) => ({ kind: "failed" as const, failure })),
  ]);

  if (outcome.kind === "exited") {
    return interrupts.signal() ? 130 : outcome.code;
  }

  child.kill("SIGTERM");
  await exited;

  if (outcome.kind === "interrupted") {
    return 130;
  }

  throw new Error(outcome.failure);
}

export interface Options {
  build: boolean;
  serveOnly: boolean;
  playwrightArgs: string[];
}

export function parseOptions(argv: readonly string[]): Options {
  const separator = argv.indexOf("--");
  const own = separator === -1 ? argv : argv.slice(0, separator);

  const unknown = own.filter(
    (arg) => !["--skip-build", "--serve-only"].includes(arg),
  );

  if (unknown.length > 0) {
    throw new Error(`unknown option ${unknown[0]}`);
  }

  return {
    build: !own.includes("--skip-build"),
    serveOnly: own.includes("--serve-only"),
    playwrightArgs: separator === -1 ? [] : argv.slice(separator + 1),
  };
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
): Promise<number> {
  const options = parseOptions(argv);
  const workdir = process.env.N2_ON_SUPABASE_WORKDIR?.trim();

  if (!workdir) {
    throw new Error(
      "set N2_ON_SUPABASE_WORKDIR to the scratch copy of supabase/ the local stack runs from",
    );
  }

  const status = spawnSync(
    "bun",
    ["run", "supabase", "--", "status", "-o", "env", "--workdir", workdir],
    {
      cwd: REPO_ROOT,
      encoding: "utf-8",
      shell: false,
    },
  );

  const stack = stackValuesFromStatus(status.stdout ?? "");
  requireDisposableDatabase({
    databaseUrl: stack.dbUrl,
    action: "change the proof's sign-in password",
    psqlBin: "psql",
  });
  const database = stackDatabase(stack);
  const personId = readPersonId((statement) => database.query(statement));
  const ports = proofPorts();
  const secrets = freshSecrets();
  const env = appEnvironment(stack, ports, secrets);
  const logDir = path.join(REPO_ROOT, ".e2e-logs", "n2-on");
  mkdirSync(logDir, { recursive: true });

  if (options.build) {
    await build(env, logDir);
  }

  const servers: ChildProcess[] = [];
  const restore = emptyRestore();
  await assertPortsFree([ports.front, ports.admin, ports.missionary]);
  const interrupts = holdInterrupts();

  try {
    const started: { name: string; process: ChildProcess }[] = [];

    for (const [app, port] of [
      ["donor", ports.front],
      ["admin", ports.admin],
      ["missionary", ports.missionary],
    ] as const) {
      const server = startServer(
        app,
        port,
        serverEnvironment(app, env, secrets),
        logDir,
      );

      servers.push(server);
      started.push({ name: app, process: server });
    }

    const watch = watchServers(started);

    const interrupted = await waitForServers(
      [ports.front, ports.admin, ports.missionary],
      watch,
      interrupts,
    );

    if (interrupted !== null) {
      return interrupted;
    }

    await setProofPassword(database, personId, secrets.password, restore);

    if (options.serveOnly) {
      process.stdout.write(
        `[n2-on] serving at http://${NAME_A}:${ports.front}; stop with Ctrl-C\n`,
      );

      return await serveUntilStopped(interrupts, watch);
    }

    await waitForQuietMachine(
      10,
      Promise.race([interrupts.wait(), watch.failed()]),
    );
    const failed = watch.failure();

    if (failed) {
      throw new Error(failed);
    }

    if (interrupts.signal()) {
      return 130;
    }

    return await runProofSpecs(
      ["test", "-c", PROOF_CONFIG, ...options.playwrightArgs],
      proofEnvironment(ports, secrets),
      interrupts,
      watch,
    );
  } finally {
    try {
      finish(
        () => restorePassword(database, restore),
        () => {
          for (const server of servers) {
            server.kill("SIGTERM");
          }
        },
      );
    } finally {
      interrupts.release();
    }
  }
}

if (invokedDirectly(import.meta.url)) {
  let code: number;

  try {
    code = await main();
  } catch (error) {
    process.stderr.write(
      `[n2-on] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }

  process.exit(code);
}
