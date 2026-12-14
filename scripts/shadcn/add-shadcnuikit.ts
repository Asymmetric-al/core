import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

type RegistryFile = {
  type?: string;
  target?: string;
  path?: string;
};

type RegistryItem = {
  name?: string;
  files?: RegistryFile[];
};

const REGISTRY_NAMESPACE = "@shadcnuikit";
const REGISTRY_BASE_URL = "https://shadcnuikit.com/r";
const SHADCN_CWD = "packages/ui";
const SHADCN_COMPONENT_PATH = "components/shadcn";

const SAFE_TARGET_PREFIXES = [
  "@ui/",
  "@components/",
  "@lib/",
  "@hooks/",
  "@utils/",
];

// This script runs under Bun (`bun run shadcn:uikit:add`) and the root does not
// install `@types/bun`. Declare the one Bun call it makes; the declaration is
// type-only and scoped to this module.
declare const Bun: {
  spawnSync: (options: {
    cmd: string[];
    stdin: "inherit";
    stdout: "inherit";
    stderr: "inherit";
    env: NodeJS.ProcessEnv;
  }) => { exitCode: number };
};

type ParsedArgs = {
  itemInputs: string[];
  dryRun: boolean;
  passthroughArgs: string[];
};

function printUsage(): void {
  console.error(
    [
      "Usage:",
      "  bun run shadcn:uikit:add <item> [item...] [-- <shadcn-add-options>]",
      "  bun run shadcn:uikit:add --dry-run <item> [item...]",
      "",
      "Examples:",
      "  bun run shadcn:uikit:add button1",
      "  bun run shadcn:uikit:add @shadcnuikit/button1 @shadcnuikit/chart1",
      "  bun run shadcn:uikit:add button1 -- --overwrite",
    ].join("\n"),
  );
}

function parseArgs(rawArgs: string[]): ParsedArgs {
  let dryRun = false;
  const itemInputs: string[] = [];
  const passthroughArgs: string[] = [];
  let collectPassthrough = false;

  for (const arg of rawArgs) {
    if (arg === "--") {
      collectPassthrough = true;
      continue;
    }

    if (!collectPassthrough && arg === "--dry-run") {
      dryRun = true;
      continue;
    }

    if (collectPassthrough) {
      passthroughArgs.push(arg);
      continue;
    }

    itemInputs.push(arg);
  }

  return {
    itemInputs,
    dryRun,
    passthroughArgs,
  };
}

function normalizeItemName(input: string): string {
  const trimmed = input.trim();

  if (!trimmed) {
    throw new Error("Received an empty item name.");
  }

  if (trimmed.startsWith(`${REGISTRY_NAMESPACE}/`)) {
    return trimmed.slice(`${REGISTRY_NAMESPACE}/`.length);
  }

  if (
    trimmed.startsWith("@") &&
    !trimmed.startsWith(`${REGISTRY_NAMESPACE}/`)
  ) {
    throw new Error(
      `Unsupported namespace in "${trimmed}". Use ${REGISTRY_NAMESPACE}/<item>.`,
    );
  }

  return trimmed;
}

async function readTokenFromEnvLocal(): Promise<string | undefined> {
  const envLocalPath = path.join(process.cwd(), ".env.local");

  try {
    const contents = await readFile(envLocalPath, "utf-8");

    const line = contents
      .split(/\r?\n/)
      .find((entry) => entry.trim().startsWith("REGISTRY_TOKEN="));

    if (!line) {
      return undefined;
    }

    const [, rawValue = ""] = line.split("=", 2);
    const value = rawValue.trim().replaceAll(/^['"]|['"]$/g, "");

    return value || undefined;
  } catch {
    return undefined;
  }
}

export function isSafeRegistryTarget(target: string): boolean {
  const trimmed = target.trim();

  if (!trimmed) {
    return false;
  }

  if (!SAFE_TARGET_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
    return false;
  }

  const lower = trimmed.toLowerCase();

  if (lower.startsWith("file:")) {
    return false;
  }

  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    return false;
  }

  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return false;
  }

  if (trimmed.includes("\\")) {
    return false;
  }

  const normalized = trimmed.replaceAll("\\", "/");

  return (
    normalized !== ".." &&
    !normalized.startsWith("../") &&
    !normalized.includes("/../") &&
    !normalized.endsWith("/..")
  );
}

export function sanitizeRegistryPayload(payload: RegistryItem): RegistryItem {
  const files = payload.files ?? [];

  const sanitizedFiles = files.map((file) => {
    const sanitized: RegistryFile = { ...file };
    const target = sanitized.target?.trim();

    // shadcn v3.8+ validates explicit targets for safety. Some third-party
    // payloads include paths that are valid for the provider but unsafe for the
    // local filesystem. Keep only repo aliases and let the CLI validate last.
    if (target && isSafeRegistryTarget(target)) {
      sanitized.target = target;
    } else {
      delete sanitized.target;
    }

    return sanitized;
  });

  return {
    ...payload,
    files: sanitizedFiles,
  };
}

type RegistryErrorBody = {
  message: string;
};

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isRegistryFile(value: unknown): value is RegistryFile {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (!("type" in value) || isOptionalString(value.type)) &&
    (!("target" in value) || isOptionalString(value.target)) &&
    (!("path" in value) || isOptionalString(value.path))
  );
}

function isRegistryItem(value: unknown): value is RegistryItem {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (!("name" in value) || isOptionalString(value.name)) &&
    (!("files" in value) ||
      value.files === undefined ||
      (Array.isArray(value.files) && value.files.every(isRegistryFile)))
  );
}

function isRegistryErrorBody(value: unknown): value is RegistryErrorBody {
  return (
    typeof value === "object" &&
    value !== null &&
    "message" in value &&
    typeof value.message === "string" &&
    value.message.length > 0
  );
}

async function fetchRegistryItem(
  name: string,
  token: string,
): Promise<RegistryItem> {
  const url = `${REGISTRY_BASE_URL}/${encodeURIComponent(name)}.json`;

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;

    try {
      const body: unknown = await response.json();

      if (isRegistryErrorBody(body)) {
        message = body.message;
      }
    } catch {
      // Ignore parse errors and keep HTTP status.
    }

    throw new Error(`Failed to fetch "${name}" from shadcnuikit: ${message}`);
  }

  const payload: unknown = await response.json();

  if (!isRegistryItem(payload)) {
    throw new Error(
      `Failed to fetch "${name}" from shadcnuikit: the registry item is malformed`,
    );
  }

  return sanitizeRegistryPayload(payload);
}

async function main(): Promise<void> {
  const parsedArgs = parseArgs(process.argv.slice(2));

  if (parsedArgs.itemInputs.length === 0) {
    printUsage();
    process.exit(1);
  }

  const itemNames = parsedArgs.itemInputs.map(normalizeItemName);
  const token = process.env.REGISTRY_TOKEN ?? (await readTokenFromEnvLocal());

  if (!token) {
    throw new Error(
      "Missing REGISTRY_TOKEN. Set it in your environment or in .env.local.",
    );
  }

  const tempDir = await mkdtemp(path.join(process.cwd(), ".shadcnuikit-"));

  try {
    const tempRegistryFiles: string[] = [];

    for (const name of itemNames) {
      const payload = await fetchRegistryItem(name, token);
      const filename = `${path.basename(name)}.json`;
      const filePath = path.join(tempDir, filename);
      await writeFile(filePath, JSON.stringify(payload, null, 2), "utf-8");
      tempRegistryFiles.push(
        path.relative(process.cwd(), filePath).replaceAll("\\", "/"),
      );
    }

    const cmd = [
      "bunx",
      "--bun",
      "shadcn@4.22.1",
      "add",
      ...tempRegistryFiles,
      "--cwd",
      SHADCN_CWD,
      "--path",
      SHADCN_COMPONENT_PATH,
      ...parsedArgs.passthroughArgs,
      "--yes",
    ];

    if (parsedArgs.dryRun) {
      console.log("Dry run: sanitized registry payloads prepared.");

      for (const tempFile of tempRegistryFiles) {
        console.log(`  - ${tempFile}`);
      }

      console.log(`Dry run: would execute: ${cmd.join(" ")}`);

      return;
    }

    const result = Bun.spawnSync({
      cmd,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: process.env,
    });

    if (result.exitCode !== 0) {
      process.exit(result.exitCode);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

const executedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;

if (executedPath === import.meta.filename) {
  await main();
}
