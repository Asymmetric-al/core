import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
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

export const LOAD_PLACEHOLDERS = [
  [
    "PAYLOAD_SECRET",
    "apps/admin/app/(payload)/web-studio/api/[...slug]/route.ts",
  ],
];

const LOAD_EACH = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { entries, externals } = JSON.parse(readFileSync(process.env.SERVER_ENTRIES, "utf8"));
const keyOf = (specifier, from) => JSON.stringify([specifier, from]);
const requireFrom = (from) => createRequire(path.join(from, "noop.js"));

function moduleType(file) {
  if (file.endsWith(".mjs")) return "module";
  if (file.endsWith(".cjs")) return "commonjs";
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, "package.json");
    if (existsSync(manifest))
      return JSON.parse(readFileSync(manifest, "utf8")).type === "module" ? "module" : "commonjs";
    if (path.dirname(dir) === dir) return "commonjs";
  }
}

function importedOnly(specifier, from) {
  try {
    return moduleType(requireFrom(from).resolve(specifier)) === "module";
  } catch (error) {
    return error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED";
  }
}

const imported = new Map();
for (const [specifier, from] of externals) {
  if (!importedOnly(specifier, from)) continue;
  try {
    const url = import.meta.resolve(specifier, pathToFileURL(path.join(from, "noop.js")).href);
    imported.set(keyOf(specifier, from), { namespace: await import(url) });
  } catch (error) {
    imported.set(keyOf(specifier, from), { error });
  }
}

function presentDefault(raw) {
  if (raw === null || (typeof raw !== "object" && typeof raw !== "function")) return raw;
  if (!raw.__esModule || !("default" in raw)) return raw;
  const target = raw.default;
  if (target === null || (typeof target !== "object" && typeof target !== "function")) return raw;
  const presented =
    typeof target === "function"
      ? Object.setPrototypeOf(function (...args) {
          return new.target ? Reflect.construct(target, args, new.target) : target.apply(this, args);
        }, target)
      : Object.create(target);
  for (const key of new Set([...Object.getOwnPropertyNames(raw), "__esModule"])) {
    try {
      Object.defineProperty(presented, key, { get: () => raw[key], enumerable: true, configurable: true });
    } catch {
      continue;
    }
  }
  return presented;
}

globalThis.__hostingExternal = (specifier, from) => {
  const preloaded = imported.get(keyOf(specifier, from));
  if (preloaded?.error) throw preloaded.error;
  if (preloaded) return presentDefault({ __esModule: true, ...preloaded.namespace });
  return presentDefault(requireFrom(from)(specifier));
};

let current = null;
const wrote = new Set();
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (...args) => {
    if (current) wrote.add(current);
    return write(...args);
  };
}

const loaded = [];
const failures = [];
for (const { name, out } of entries) {
  current = name;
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
  current = null;
}
writeFileSync(
  process.env.SERVER_RESULT,
  JSON.stringify({ loaded, failures, wrote: entries.map((entry) => entry.name).filter((name) => wrote.has(name)) }),
);
process.exit(0);
`;

export const ROUTE_APPS = ["admin", "donor", "missionary"];

function apiEntries(root) {
  const api = JSON.parse(
    readFileSync(path.join(root, "packages/api/package.json"), "utf8"),
  );
  return Object.entries(api.exports).flatMap(([key, target]) => {
    const name = `@asym/api${key.slice(1)}`;
    if (typeof target !== "string" || !/\.tsx?$/.test(target))
      return [
        [
          name,
          typeof target === "string"
            ? path.posix.join("packages/api", target)
            : null,
          "UNSUPPORTED_EXPORT",
        ],
      ];
    if (!target.includes("*"))
      return [[name, path.posix.join("packages/api", target)]];
    const [before, after] = target.split("*");
    const dir = path.posix.join("packages/api", before);
    const matched = existsSync(path.join(root, dir))
      ? readdirSync(path.join(root, dir)).filter((file) => file.endsWith(after))
      : [];
    if (matched.length === 0)
      return [[name, path.posix.join("packages/api", target), "NO_MATCH"]];
    return matched.map((file) => [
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
  ].map(([name, file, problem = null]) => ({
    name,
    file: file === null ? null : path.join(root, file),
    problem:
      problem ?? (existsSync(path.join(root, file)) ? null : "MISSING_FILE"),
  }));
}

const PROBLEMS = {
  MISSING_FILE: (entry, root) =>
    `${path.relative(root, entry.file)} does not exist`,
  NO_MATCH: (entry, root) =>
    `the wildcard export matches no file (${path.relative(root, entry.file)})`,
  UNSUPPORTED_EXPORT: () =>
    "the export does not name one TypeScript file, so the gate cannot load it",
};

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

async function asProduction(run) {
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = before;
  }
}

function configuredExternals(text, config) {
  const mentions = text.match(/\bserverExternalPackages\b/g)?.length ?? 0;
  const lists = [
    ...text.matchAll(/\bserverExternalPackages\s*:\s*\[([^\]]*)\]/g),
  ];
  if (lists.length !== mentions)
    throw new Error(
      `${config} sets serverExternalPackages in a form the gate cannot read; list the packages as string literals.`,
    );
  return lists.flatMap(([, body]) =>
    [...body.matchAll(/["'`]([^"'`]+)["'`]/g)].map(([, name]) => name),
  );
}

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
    added.push(...configuredExternals(text, config));
    for (const [specifier, wrap] of WRAPPERS) {
      if (!text.includes(`"${specifier}"`)) continue;
      const wrapped = await asProduction(async () =>
        wrap(
          await import(pathToFileURL(Bun.resolveSync(specifier, config)).href),
        ),
      );
      added.push(...(wrapped.serverExternalPackages ?? []));
    }
  }
  return new Set([...FRAMEWORK, ...JSON.parse(listed), ...added]);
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

const RUNTIME_BUILTINS = new Set(builtinModules);
const EXTERNAL = "hosting-external";

export const hostingLayout = (
  externals,
  { builtins = RUNTIME_BUILTINS, seen = new Set() } = {},
) => ({
  name: "packages-the-hosting-build-keeps-external",
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path === "server-only")
        return { path: "node:process", external: true };
      if (args.path.startsWith("node:") || builtins.has(args.path))
        return { path: args.path, external: true };
      if (externals.has(packageName(args.path)) && args.resolveDir) {
        if (args.kind === "require-resolve") {
          try {
            return {
              path: Bun.resolveSync(args.path, args.resolveDir),
              external: true,
            };
          } catch {
            return { path: args.path, external: true };
          }
        }
        const key = JSON.stringify([args.path, args.resolveDir]);
        seen.add(key);
        return { path: key, namespace: EXTERNAL };
      }
      if (!RUNTIME_BUILTINS.has(args.path) || !args.resolveDir)
        return undefined;
      const installed = installedFile(args.path, args.resolveDir);
      return installed ? { path: installed } : undefined;
    });
    build.onLoad({ filter: /.*/, namespace: EXTERNAL }, (args) => {
      const [specifier, from] = JSON.parse(args.path);
      return {
        loader: "js",
        contents: `module.exports = globalThis.__hostingExternal(${JSON.stringify(specifier)}, ${JSON.stringify(from)});\n`,
      };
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
  result = "",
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
    SERVER_RESULT: result,
    NODE_ENV: "production",
    SKIP_ENV_VALIDATION: "1",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
    ...Object.fromEntries(
      LOAD_PLACEHOLDERS.map(([name]) => [
        name,
        randomBytes(32).toString("hex"),
      ]),
    ),
  };
}

export async function loadServerEntries({
  node = "node",
  root = ROOT,
  entries = serverEntries(root),
  externals,
} = {}) {
  const present = entries.filter((entry) => !entry.problem);
  const refused = entries
    .filter((entry) => entry.problem)
    .map((entry) => ({
      name: entry.name,
      code: entry.problem,
      message: PROBLEMS[entry.problem](entry, root),
    }));
  const out = mkdtempSync(path.join(tmpdir(), "asym-server-entries-"));
  try {
    const seen = new Set();
    const built = await Bun.build({
      entrypoints: present.map((entry) => entry.file),
      outdir: out,
      root,
      target: "node",
      format: "esm",
      splitting: true,
      conditions: ["node"],
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      plugins: [
        hostingLayout(externals ?? (await hostingExternals(root)), {
          builtins: nodeBuiltins(node),
          seen,
        }),
      ],
    });
    if (!built.success)
      return {
        built: false,
        loaded: [],
        failures: [
          ...refused,
          ...built.logs.map((log) => ({
            name: "build",
            code: null,
            message: String(log).slice(0, 300),
          })),
        ],
        wrote: [],
      };
    const list = path.join(out, "entries.json");
    const result = path.join(out, "result.json");
    writeFileSync(
      list,
      JSON.stringify({
        entries: present.map((entry) => ({
          name: entry.name,
          out: path.join(
            out,
            path
              .relative(root, entry.file)
              .replace(/\.(tsx?|jsx?|mjs)$/, ".js"),
          ),
        })),
        externals: [...seen].map((key) => JSON.parse(key)),
      }),
    );
    const child = spawnSync(
      node,
      [
        "--no-experimental-require-module",
        "--experimental-import-meta-resolve",
        "--input-type=module",
        "-e",
        LOAD_EACH,
      ],
      {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        env: loaderEnvironment(list, process.env, process.platform, result),
      },
    );
    if (child.status !== 0 || !existsSync(result))
      return {
        built: true,
        loaded: [],
        failures: [
          ...refused,
          {
            name: "loader",
            code: child.status,
            message: (child.stderr || child.stdout).slice(0, 600),
          },
        ],
        wrote: [],
      };
    const answer = JSON.parse(readFileSync(result, "utf8"));
    return {
      built: true,
      loaded: answer.loaded,
      failures: [...refused, ...answer.failures],
      wrote: answer.wrote,
    };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const result = await loadServerEntries({
    node: process.env.NODE_BINARY || "node",
  });
  process.stdout.write(`\n${JSON.stringify(result)}\n`);
  process.exit(result.failures.length === 0 ? 0 : 1);
}
