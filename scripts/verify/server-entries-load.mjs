import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { builtinModules, createRequire } from "node:module";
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

export const ROUTE_APPS = ["admin", "donor", "missionary"];

function apiEntries(root) {
  const api = JSON.parse(
    readFileSync(path.join(root, "packages/api/package.json"), "utf8"),
  );
  return Object.entries(api.exports).flatMap(([key, target]) => {
    if (typeof target !== "string" || !/\.tsx?$/.test(target)) return [];
    const name = `@asym/api${key.slice(1)}`;
    if (!target.includes("*"))
      return [[name, path.posix.join("packages/api", target)]];
    const [before, after] = target.split("*");
    const dir = path.posix.join("packages/api", before);
    return readdirSync(path.join(root, dir))
      .filter((file) => file.endsWith(after))
      .map((file) => [
        name.replace("*", file.slice(0, -after.length)),
        path.posix.join(dir, file),
      ]);
  });
}

function routeFiles(root, relative) {
  return readdirSync(path.join(root, relative), { withFileTypes: true })
    .flatMap((entry) => {
      const child = path.posix.join(relative, entry.name);
      if (entry.isDirectory())
        return entry.name === "node_modules" ? [] : routeFiles(root, child);
      return /^route\.(tsx?|jsx?|mjs)$/.test(entry.name)
        ? [[child, child]]
        : [];
    })
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

export function serverEntries(root = ROOT, { apps = ROUTE_APPS } = {}) {
  return [
    ...apiEntries(root),
    ...LIBRARY_ENTRIES,
    ...apps.flatMap((app) => routeFiles(root, `apps/${app}/app`)),
  ].map(([name, file]) => ({
    name,
    file: path.join(root, file),
    missing: !existsSync(path.join(root, file)),
  }));
}

const FRAMEWORK = new Set(["next", "react", "react-dom"]);

const WRAPPERS = [
  ["@payloadcms/next/withPayload", (wrapper) => wrapper.withPayload({})],
  [
    "@sentry/nextjs/config",
    (wrapper) =>
      wrapper.withSentryConfig(
        {},
        { telemetry: false, silent: true, sourcemaps: { disable: true } },
      ),
  ],
];

export async function hostingExternals(root = ROOT, apps = ROUTE_APPS) {
  const listed = readFileSync(
    path.join(
      root,
      "node_modules/next/dist/lib/server-external-packages.jsonc",
    ),
    "utf8",
  )
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,(\s*\])/g, "$1");
  const added = [];
  for (const app of apps) {
    const config = path.join(root, "apps", app, "next.config.ts");
    const text = readFileSync(config, "utf8");
    for (const [specifier, wrap] of WRAPPERS) {
      if (!text.includes(`"${specifier}"`)) continue;
      const wrapper = await import(
        pathToFileURL(Bun.resolveSync(specifier, config)).href
      );
      added.push(...(wrap(wrapper).serverExternalPackages ?? []));
    }
  }
  return new Set([...FRAMEWORK, ...JSON.parse(listed), ...added]);
}

export function hostingResolve(specifier, from) {
  try {
    return createRequire(path.join(from, "noop.js")).resolve(specifier);
  } catch {
    return Bun.resolveSync(specifier, from);
  }
}

export function nodeBuiltins(node = "node") {
  const run = spawnSync(
    node,
    ["-p", "JSON.stringify(require('node:module').builtinModules)"],
    { encoding: "utf8", env: loaderEnvironment("") },
  );
  if (run.status !== 0)
    throw new Error(`${node} did not list its built-in modules.`);
  return new Set(JSON.parse(run.stdout));
}

function installedFile(specifier, from) {
  const name = packageName(specifier);
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json")))
      return Bun.resolveSync(
        path.join(candidate, specifier.slice(name.length)),
        from,
      );
    if (path.dirname(dir) === dir) return null;
  }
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

const RUNTIME_BUILTINS = new Set(builtinModules);

export const hostingLayout = (
  externals,
  {
    platform = process.platform,
    resolve = hostingResolve,
    builtins = RUNTIME_BUILTINS,
  } = {},
) => ({
  name: "packages-the-hosting-build-keeps-external",
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path === "server-only")
        return { path: "node:process", external: true };
      if (args.path.startsWith("node:") || builtins.has(args.path))
        return { path: args.path, external: true };
      if (!externals.has(packageName(args.path))) {
        if (!RUNTIME_BUILTINS.has(args.path) || !args.resolveDir)
          return undefined;
        const installed = installedFile(args.path, args.resolveDir);
        return installed ? { path: installed } : undefined;
      }
      if (!args.resolveDir) return undefined;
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
    NODE_ENV: "test",
    SKIP_ENV_VALIDATION: "1",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
  };
}

export async function loadServerEntries({
  node = "node",
  root = ROOT,
  entries = serverEntries(root),
  externals,
} = {}) {
  const present = entries.filter((entry) => !entry.missing);
  const absent = entries
    .filter((entry) => entry.missing)
    .map((entry) => ({
      name: entry.name,
      code: "MISSING_FILE",
      message: `${path.relative(root, entry.file)} does not exist`,
    }));
  const out = mkdtempSync(path.join(tmpdir(), "asym-server-entries-"));
  try {
    const built = await Bun.build({
      entrypoints: present.map((entry) => entry.file),
      outdir: out,
      root,
      target: "node",
      format: "esm",
      splitting: true,
      conditions: ["node"],
      plugins: [
        hostingLayout(externals ?? (await hostingExternals(root)), {
          builtins: nodeBuiltins(node),
        }),
      ],
    });
    if (!built.success)
      return {
        built: false,
        loaded: [],
        failures: [
          ...absent,
          ...built.logs.map((log) => ({
            name: "build",
            code: null,
            message: String(log).slice(0, 300),
          })),
        ],
      };
    const list = path.join(out, "entries.json");
    writeFileSync(
      list,
      JSON.stringify(
        present.map((entry) => ({
          name: entry.name,
          out: path.join(
            out,
            path
              .relative(root, entry.file)
              .replace(/\.(tsx?|jsx?|mjs)$/, ".js"),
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
        cwd: root,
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
          ...absent,
          {
            name: "loader",
            code: child.status,
            message: (child.stderr || child.stdout).slice(0, 600),
          },
        ],
      };
    const answer = JSON.parse(child.stdout);
    return {
      built: true,
      loaded: answer.loaded,
      failures: [...absent, ...answer.failures],
    };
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
