import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const LIBRARY_ENTRIES = [
  ["@asym/lib/posts/link-policy", "packages/lib/posts/link-policy.ts"],
  ["@asym/lib/html/sanitize", "packages/lib/html/sanitize.ts"],
  ["@asym/lib/components/safe-html", "packages/lib/components/safe-html.tsx"],
];

const LOAD_EACH = `
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const entries = JSON.parse(readFileSync(process.env.SERVER_ENTRIES, "utf8"));
const loaded = [];
const failures = [];
for (const { name, out } of entries) {
  try {
    await import(pathToFileURL(out).href);
    loaded.push(name);
  } catch (error) {
    failures.push({
      name,
      code: error?.code ?? null,
      message: String(error?.message ?? error).split("\\n")[0].slice(0, 300),
    });
  }
}
process.stdout.write(JSON.stringify({ loaded, failures }));
`;

export function serverEntries(root = ROOT) {
  const api = JSON.parse(
    readFileSync(path.join(root, "packages/api/package.json"), "utf8"),
  );
  const fromApi = Object.entries(api.exports)
    .filter(
      ([, target]) =>
        typeof target === "string" &&
        /\.tsx?$/.test(target) &&
        !target.includes("*"),
    )
    .map(([key, target]) => [
      `@asym/api${key.slice(1)}`,
      path.join("packages/api", target),
    ]);
  return [...fromApi, ...LIBRARY_ENTRIES]
    .map(([name, file]) => ({ name, file: path.join(root, file) }))
    .filter((entry) => existsSync(entry.file));
}

const FRAMEWORK = new Set(["next", "react", "react-dom"]);

export function hostingExternals(root = ROOT) {
  const listed = readFileSync(
    path.join(
      root,
      "node_modules/next/dist/lib/server-external-packages.jsonc",
    ),
    "utf8",
  )
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,(\s*\])/g, "$1");
  return new Set([...FRAMEWORK, ...JSON.parse(listed)]);
}

const packageName = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

const REQUIRED = new Set(["require-call", "require-resolve"]);

export function externalSpecifier(
  resolved,
  platform = process.platform,
  kind = "import-statement",
) {
  const windows = platform === "win32";
  return !REQUIRED.has(kind) &&
    (windows ? path.win32 : path.posix).isAbsolute(resolved)
    ? pathToFileURL(resolved, { windows }).href
    : resolved;
}

export const hostingLayout = (
  externals,
  {
    platform = process.platform,
    resolve = (specifier, from) => Bun.resolveSync(specifier, from),
  } = {},
) => ({
  name: "packages-the-hosting-build-keeps-external",
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path === "server-only")
        return { path: "node:process", external: true };
      if (args.path.startsWith("node:") || builtinModules.includes(args.path))
        return { path: args.path, external: true };
      if (!externals.has(packageName(args.path)) || !args.resolveDir)
        return undefined;
      try {
        return {
          path: externalSpecifier(
            resolve(args.path, args.resolveDir),
            platform,
            args.kind,
          ),
          external: true,
        };
      } catch {
        return { path: args.path, external: true };
      }
    });
  },
});

const LOADER_SYSTEM = {
  win32: [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "SystemDrive",
    "windir",
    "ComSpec",
    "TEMP",
    "TMP",
    "USERPROFILE",
  ],
  posix: ["PATH", "HOME"],
};

export function loaderEnvironment(
  list,
  env = process.env,
  platform = process.platform,
) {
  const windows = platform === "win32";
  const read = (name) => {
    const key = windows
      ? Object.keys(env).find(
          (each) => each.toUpperCase() === name.toUpperCase(),
        )
      : name;
    return key === undefined ? undefined : env[key];
  };
  const system = (windows ? LOADER_SYSTEM.win32 : LOADER_SYSTEM.posix).flatMap(
    (name) => {
      const value = read(name);
      return value === undefined ? [] : [[name, value]];
    },
  );
  return {
    ...Object.fromEntries(system),
    SERVER_ENTRIES: list,
    SKIP_ENV_VALIDATION: "1",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
  };
}

export async function loadServerEntries({ node = "node" } = {}) {
  const entries = serverEntries();
  const out = mkdtempSync(path.join(tmpdir(), "asym-server-entries-"));
  try {
    const built = await Bun.build({
      entrypoints: entries.map((entry) => entry.file),
      outdir: out,
      root: ROOT,
      target: "node",
      format: "esm",
      splitting: true,
      conditions: ["node"],
      plugins: [hostingLayout(hostingExternals())],
    });
    if (!built.success)
      return {
        built: false,
        loaded: [],
        failures: built.logs.map((log) => ({
          name: "build",
          code: null,
          message: String(log).slice(0, 300),
        })),
      };
    const list = path.join(out, "entries.json");
    writeFileSync(
      list,
      JSON.stringify(
        entries.map((entry) => ({
          name: entry.name,
          out: path.join(
            out,
            path.relative(ROOT, entry.file).replace(/\.tsx?$/, ".js"),
          ),
        })),
      ),
    );
    const child = spawnSync(
      node,
      [
        "--no-experimental-require-module",
        "--input-type=module",
        "-e",
        LOAD_EACH,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        env: loaderEnvironment(list),
      },
    );
    if (child.status !== 0)
      return {
        built: true,
        loaded: [],
        failures: [
          {
            name: "loader",
            code: child.status,
            message: (child.stderr || child.stdout).slice(0, 600),
          },
        ],
      };
    return { built: true, ...JSON.parse(child.stdout) };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const result = await loadServerEntries({
    node: process.env.NODE_BINARY || "node",
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(result.failures.length === 0 ? 0 : 1);
}
