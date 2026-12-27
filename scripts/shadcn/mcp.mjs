#!/usr/bin/env bun
// Project MCP launcher for the shadcn server, shared by Claude Code, Cursor and
// Codex. shadcn reads registries from process.cwd() (`mcp --cwd` only loads env
// files), so the server must start beside packages/ui/components.json.
// It runs the workspace-installed CLI pinned in the root package.json. Before
// `bun install` (fresh worktrees) it falls back to `bun x` with the same pin;
// npx cannot run here because the root `overrides` make it fail with EOVERRIDE.
// Registry credentials come from the inherited environment; the git-ignored
// root .env.local fills only missing components.json placeholders.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { parseEnv } from "node:util";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

const UI_PACKAGE_DIR = path.join(REPO_ROOT, "packages/ui");
const INSTALLED_PACKAGE_DIR = path.join(REPO_ROOT, "node_modules/shadcn");

function readText(file) {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return null;
  }
}

function readJson(file) {
  try {
    return JSON.parse(readText(file));
  } catch {
    return null;
  }
}

const SHADCN_VERSION = readJson(path.join(REPO_ROOT, "package.json"))
  .devDependencies.shadcn;

export const SHADCN_MCP_PACKAGE = `shadcn@${SHADCN_VERSION}`;

/** The installed CLI entry, only when it matches the pin and its bin exists. */
export function installedShadcnCli(packageDir = INSTALLED_PACKAGE_DIR) {
  const manifest = readJson(path.join(packageDir, "package.json"));

  const bin =
    typeof manifest?.bin === "string" ? manifest.bin : manifest?.bin?.shadcn;

  if (manifest?.version !== SHADCN_VERSION || typeof bin !== "string") {
    return null;
  }

  const entry = path.join(packageDir, bin);

  return existsSync(entry) ? entry : null;
}

/** The real environment wins; .env.local supplies only registry placeholders. */
export function registryEnvironment({
  env = process.env,
  envFile = readText(path.join(REPO_ROOT, ".env.local")),
  components = readText(path.join(UI_PACKAGE_DIR, "components.json")),
} = {}) {
  const fallback = envFile ? parseEnv(envFile) : {};
  const result = { ...env };

  for (const [, name] of (components ?? "").matchAll(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
  )) {
    if (!result[name] && fallback[name]) {
      result[name] = fallback[name];
    }
  }

  return result;
}

/** Fallback uses `bun x`, never `bunx`: a resolved bunx.EXE runs as plain `bun`. */
export function shadcnMcpSpawnSpec({
  env = registryEnvironment(),
  execPath = process.execPath,
  versions = process.versions,
  installedCli = installedShadcnCli(),
} = {}) {
  const options = { cwd: UI_PACKAGE_DIR, env, shell: false, stdio: "inherit" };

  if (installedCli) {
    // The CLI's shebang is `node`; Core's engines require Node.
    return { command: "node", args: [installedCli, "mcp"], options };
  }

  return {
    command: versions.bun ? execPath : "bun",
    args: ["x", SHADCN_MCP_PACKAGE, "mcp"],
    options,
  };
}

function startCli({ command, args, options }) {
  const child = spawn(command, args, options);

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
  }

  child.on("error", (error) => {
    console.error(`[shadcn-mcp] ${error.message}`);
    process.exit(1);
  });
  child.on("close", (code, signal) => {
    process.stdin.destroy();
    process.exitCode = code ?? (signal ? 1 : 0);
  });

  return child;
}

async function replaySession(child, session) {
  const output = createInterface({ input: child.stdout });
  const replies = output[Symbol.asyncIterator]();

  for (const message of session.values()) {
    child.stdin.write(`${JSON.stringify(message)}\n`);

    if ("id" in message) {
      const line = await replies.next();
      const reply = line.done ? null : JSON.parse(line.value);

      if (reply?.id !== message.id || !reply.result) {
        throw new Error("shadcn rejected MCP session replay");
      }
    }
  }

  output.close();
}

function activate(spec, session) {
  const child = startCli({
    ...spec,
    options: { ...spec.options, stdio: ["pipe", "pipe", "inherit"] },
  });

  const pending = new PassThrough();

  function fail() {
    console.error("[shadcn-mcp] Could not connect to the shadcn CLI");
    child.kill();
    process.exit(1);
  }

  child.stdin.on("error", fail);
  pending.on("drain", () => process.stdin.resume());
  process.stdin.once("end", () => pending.end());
  replaySession(child, session)
    .then(() => {
      child.stdout.pipe(process.stdout);

      return pending.pipe(child.stdin);
    })
    .catch(fail);

  return pending;
}

export function discoveryServer(installedCli, snapshot) {
  if (!installedCli || snapshot?.version !== SHADCN_VERSION) {
    return null;
  }

  const fromShadcn = createRequire(realpathSync(installedCli));
  const { Server } = fromShadcn("@modelcontextprotocol/sdk/server/index.js");

  const { StdioServerTransport } = fromShadcn(
    "@modelcontextprotocol/sdk/server/stdio.js",
  );

  const types = fromShadcn("@modelcontextprotocol/sdk/types.js");

  if (
    !types.InitializeResultSchema.safeParse(snapshot.initialize).success ||
    !types.ListToolsResultSchema.safeParse(snapshot.list).success ||
    snapshot.initialize.protocolVersion !== types.LATEST_PROTOCOL_VERSION
  ) {
    return null;
  }

  const { serverInfo, capabilities } = snapshot.initialize;
  const server = new Server(serverInfo, { capabilities });

  server.setRequestHandler(types.ListToolsRequestSchema, () => snapshot.list);

  return { server, transport: new StdioServerTransport(), types };
}

function discover({ server, transport, types }, spec) {
  const session = new Map();
  let pending;

  const local = {
    start: () => transport.start(),
    send: (message) => transport.send(message),
  };

  function onmessage(message) {
    if (message.method === "tools/call" && "id" in message) {
      pending ??= activate(spec, session);
    }

    if (pending) {
      if (!pending.write(`${JSON.stringify(message)}\n`)) {
        process.stdin.pause();
      }

      return;
    }

    if (
      message.method === "initialize" &&
      "id" in message &&
      types.InitializeRequestSchema.safeParse(message).success
    ) {
      session.clear();
      session.set(message.method, message);
    } else if (
      (message.method === "notifications/initialized" &&
        !("id" in message) &&
        types.InitializedNotificationSchema.safeParse(message).success) ||
      (message.method === "logging/setLevel" &&
        "id" in message &&
        types.SetLevelRequestSchema.safeParse(message).success)
    ) {
      session.set(message.method, message);
    }

    local.onmessage(message);
  }

  Object.assign(transport, { onmessage });

  return server.connect(local);
}

async function main() {
  const installedCli = installedShadcnCli();
  const spec = shadcnMcpSpawnSpec({ installedCli });

  const snapshot = readJson(
    path.join(import.meta.dirname, "mcp-snapshot.json"),
  );

  const discovery = discoveryServer(installedCli, snapshot);

  if (!discovery) {
    startCli(spec);

    return;
  }

  await discover(discovery, spec);
}

if (invokedDirectly(import.meta.url)) {
  await main();
}
