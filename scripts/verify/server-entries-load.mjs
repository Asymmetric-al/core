import { spawn, spawnSync } from "node:child_process";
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
import { pathToFileURL } from "node:url";

import { invokedDirectly } from "../lib/invoked-directly.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");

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
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { entries, externals } = JSON.parse(readFileSync(process.env.SERVER_ENTRIES, "utf8"));
const keyOf = (specifier, from) => JSON.stringify([specifier, from]);
const requireFrom = (from) => createRequire(path.join(from, "noop.js"));
const progress = (line) => appendFileSync(process.env.SERVER_PROGRESS, line + "\\n");

function moduleType(file) {
  if (file.endsWith(".mjs")) return "module";
  if (file.endsWith(".cjs") || file.endsWith(".json")) return "commonjs";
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

const LEAVES = [null, Object.prototype, Array.prototype, Function.prototype];

function exportNames(raw) {
  const names = new Set();
  for (let at = raw; (typeof at === "object" || typeof at === "function") && !LEAVES.includes(at); at = Object.getPrototypeOf(at))
    for (const key of Object.getOwnPropertyNames(at)) names.add(key);
  for (const key of ["__esModule", "default", ...(typeof raw === "function" ? ["length", "name", "prototype"] : [])])
    names.delete(key);
  const view = {};
  for (const key of names) Object.defineProperty(view, key, { get: () => raw[key], enumerable: true });
  return view;
}

globalThis.__hostingExternal = (specifier, from, mode) => {
  const preloaded = mode === "require" ? undefined : imported.get(keyOf(specifier, from));
  if (preloaded?.error) throw preloaded.error;
  const raw = preloaded ? preloaded.namespace : requireFrom(from)(specifier);
  return mode === "names" ? exportNames(raw) : raw;
};

let current = null;
const wrote = new Set();
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (...args) => {
    if (current && !wrote.has(current)) {
      wrote.add(current);
      progress(JSON.stringify({ wrote: current }));
    }
    return write(...args);
  };
}

const loaded = [];
const failures = [];
for (const { name, out } of entries) {
  current = name;
  progress(JSON.stringify({ start: name }));
  try {
    await import(pathToFileURL(out).href);
    loaded.push(name);
    progress(JSON.stringify({ loaded: name }));
  } catch (error) {
    const failure = {
      name,
      code: error?.code ?? null,
      message: String(error?.message ?? error).split("\\n")[0].slice(0, 300),
    };
    failures.push(failure);
    progress(JSON.stringify({ failure }));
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
    readFileSync(path.join(root, "packages/api/package.json"), "utf-8"),
  );

  return Object.entries(api.exports).flatMap(([key, target]) => {
    const name = `@asym/api${key.slice(1)}`;

    if (typeof target !== "string" || !/\.tsx?$/.test(target)) {
      return [
        [
          name,
          typeof target === "string"
            ? path.posix.join("packages/api", target)
            : null,
          "UNSUPPORTED_EXPORT",
        ],
      ];
    }

    if (!target.includes("*")) {
      return [[name, path.posix.join("packages/api", target)]];
    }

    const [before, after] = target.split("*");
    const dir = path.posix.join("packages/api", before);

    const matched = existsSync(path.join(root, dir))
      ? readdirSync(path.join(root, dir), { recursive: true })
          .map((file) => String(file).split(path.sep).join("/"))
          .filter((file) => file.endsWith(after))
      : [];

    if (matched.length === 0) {
      return [[name, path.posix.join("packages/api", target), "NO_MATCH"]];
    }

    return matched.map((file) => [
      name.replace("*", file.slice(0, -after.length)),
      path.posix.join(dir, file),
    ]);
  });
}

function compareText(left, right) {
  if (left < right) {
    return -1;
  }

  return left > right ? 1 : 0;
}

function routeFiles(root, relative) {
  return readdirSync(path.join(root, relative), { withFileTypes: true })
    .flatMap((entry) => {
      const child = path.posix.join(relative, entry.name);

      if (entry.isDirectory()) {
        return entry.name === "node_modules" ? [] : routeFiles(root, child);
      }

      return /^route\.(tsx?|jsx?|mjs)$/.test(entry.name)
        ? [[child, child]]
        : [];
    })
    .sort(([left], [right]) => compareText(left, right));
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
    if (before === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = before;
    }
  }
}

const EXTERNALS_KEY = "serverExternalPackages";

async function readConfiguration(text, app) {
  const { default: ts } = await import("typescript");
  const source = ts.createSourceFile("next.config.ts", text, 99, true, 3);
  const imports = new Set();
  const externals = [];

  const refuse = () => {
    throw new Error(
      `apps/${app}/next.config.ts: ${EXTERNALS_KEY} is not a plain list of string literals, so the gate cannot read it. Write it as ["package", ...], or teach the gate the new form.`,
    );
  };

  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.add(node.moduleSpecifier.text);
    }

    const named =
      node.parent !== undefined &&
      ts.isPropertyAssignment(node.parent) &&
      node.parent.name === node;

    if (ts.isIdentifier(node) && node.text === EXTERNALS_KEY && !named) {
      refuse();
    }

    if (ts.isPropertyAssignment(node) && node.name.text === EXTERNALS_KEY) {
      const list = node.initializer;

      if (
        !ts.isArrayLiteralExpression(list) ||
        !list.elements.every(ts.isStringLiteral)
      ) {
        refuse();
      }

      externals.push(...list.elements.map((element) => element.text));
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return { imports, externals };
}

export async function hostingExternals(root = ROOT, apps = ROUTE_APPS) {
  const listed = readFileSync(
    path.join(
      root,
      "node_modules/next/dist/lib/server-external-packages.jsonc",
    ),
    "utf-8",
  )
    .replaceAll(/^\s*\/\/.*$/gm, "")
    .replaceAll(/,(\s*\])/g, "$1");

  const added = [];

  for (const app of apps) {
    const config = path.join(root, "apps", app, "next.config.ts");

    const { imports, externals: own } = await readConfiguration(
      readFileSync(config, "utf-8"),
      app,
    );

    added.push(...own);

    for (const [specifier, wrap] of WRAPPERS) {
      if (!imports.has(specifier)) {
        continue;
      }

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
  progress = "",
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
    SERVER_PROGRESS: progress,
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

export function nodeBuiltins(node = "node") {
  const run = spawnSync(
    node,
    ["-p", "JSON.stringify(require('node:module').builtinModules)"],
    { encoding: "utf-8", env: loaderEnvironment("") },
  );

  if (run.status !== 0) {
    throw new Error(`${node} did not list its built-in modules.`);
  }

  return new Set(JSON.parse(run.stdout));
}

function installedFile(specifier, from) {
  const name = packageName(specifier);

  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);

    if (existsSync(path.join(candidate, "package.json"))) {
      return Bun.resolveSync(
        path.join(candidate, specifier.slice(name.length)),
        from,
      );
    }

    if (path.dirname(dir) === dir) {
      return null;
    }
  }
}

const packageName = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

export function nodeResolver(node = "node") {
  const answers = new Map();

  return (specifier, from) => {
    const key = JSON.stringify([specifier, from]);

    if (!answers.has(key)) {
      const run = spawnSync(
        node,
        [
          "--no-experimental-require-module",
          "-p",
          `require.resolve(${JSON.stringify(specifier)}, { paths: [${JSON.stringify(from)}] })`,
        ],
        { encoding: "utf-8", env: loaderEnvironment("") },
      );

      answers.set(key, run.status === 0 ? run.stdout.trim() : specifier);
    }

    return answers.get(key);
  };
}

const RUNTIME_BUILTINS = new Set(builtinModules);
const VALUE = "hosting-external";
const IMPORT = "hosting-import";

export const hostingLayout = (
  externals,
  {
    builtins = RUNTIME_BUILTINS,
    seen = new Set(),
    resolveWithNode = (specifier) => specifier,
  } = {},
) => ({
  name: "packages-the-hosting-build-keeps-external",
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith(`${VALUE}:`)) {
        return { path: args.path.slice(VALUE.length + 1), namespace: VALUE };
      }

      if (args.path === "server-only") {
        return { path: "node:process", external: true };
      }

      if (args.path.startsWith("node:") || builtins.has(args.path)) {
        return { path: args.path, external: true };
      }

      if (externals.has(packageName(args.path)) && args.resolveDir) {
        if (args.kind === "require-resolve") {
          return {
            path: resolveWithNode(args.path, args.resolveDir),
            external: true,
          };
        }

        if (args.kind === "require-call") {
          return {
            path: JSON.stringify([args.path, args.resolveDir, "require"]),
            namespace: VALUE,
          };
        }

        const key = JSON.stringify([args.path, args.resolveDir]);
        seen.add(key);

        if (args.kind === "dynamic-import") {
          return {
            path: JSON.stringify([args.path, args.resolveDir, "import"]),
            namespace: VALUE,
          };
        }

        return { path: key, namespace: IMPORT };
      }

      if (!RUNTIME_BUILTINS.has(args.path) || !args.resolveDir) {
        return;
      }

      const installed = installedFile(args.path, args.resolveDir);

      return installed ? { path: installed } : undefined;
    });
    build.onLoad({ filter: /.*/, namespace: VALUE }, (args) => {
      const [specifier, from, mode] = JSON.parse(args.path);

      return {
        loader: "js",
        contents: `Object.defineProperty(module, "exports", {\n  get: () => globalThis.__hostingExternal(${JSON.stringify(specifier)}, ${JSON.stringify(from)}, ${JSON.stringify(mode)}),\n  enumerable: true,\n  configurable: true,\n});\n`,
      };
    });
    build.onLoad({ filter: /.*/, namespace: IMPORT }, (args) => {
      const [value, names] = ["import", "names"].map((mode) =>
        JSON.stringify(
          `${VALUE}:${JSON.stringify([...JSON.parse(args.path), mode])}`,
        ),
      );

      return {
        loader: "js",
        contents: `import value from ${value};\nexport * from ${names};\nexport default value !== null && typeof value === "object" && value[Symbol.toStringTag] === "Module" ? value.default : value;\n`,
      };
    });
  },
});

export const LOAD_LIMIT_MS = 180_000;

function timedOut(progressFile, limit) {
  const lines = existsSync(progressFile)
    ? readFileSync(progressFile, "utf-8").split("\n").filter(Boolean)
    : [];

  const loaded = [];
  const failures = [];
  const wrote = [];
  let pending = null;

  for (const text of lines) {
    let line;

    try {
      line = JSON.parse(text);
    } catch {
      continue;
    }

    if (line.start) {
      pending = line.start;
    }

    if (line.loaded) {
      loaded.push(line.loaded);
    }

    if (line.failure) {
      failures.push(line.failure);
    }

    if (line.wrote) {
      wrote.push(line.wrote);
    }

    if (line.loaded || line.failure) {
      pending = null;
    }
  }

  failures.push({
    name: pending ?? "loader",
    code: "LOAD_TIMEOUT",
    message: `the loader ran out of its ${limit / 1000}-second limit${pending ? ` while loading ${pending}` : ""}`,
  });

  return { loaded, failures, wrote };
}

function runLoader(node, args, options, limit) {
  return new Promise((resolve) => {
    const group = process.platform !== "win32";
    const child = spawn(node, args, { ...options, detached: group });
    let stdout = "";
    let stderr = "";
    child.stdout.on(
      "data",
      (chunk) => (stdout = (stdout + chunk).slice(-8192)),
    );
    child.stderr.on(
      "data",
      (chunk) => (stderr = (stderr + chunk).slice(-8192)),
    );
    let limitReached = false;

    const timer = setTimeout(() => {
      limitReached = true;

      try {
        if (group) {
          process.kill(-child.pid, "SIGKILL");
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        child.kill("SIGKILL");
      }
    }, limit);

    child.on("exit", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut: limitReached });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        status: null,
        stdout,
        stderr: String(error),
        timedOut: limitReached,
      });
    });
  });
}

export async function loadServerEntries({
  node = "node",
  root = ROOT,
  entries = serverEntries(root),
  externals,
  limit = LOAD_LIMIT_MS,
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
      throw: false,
      plugins: [
        hostingLayout(externals ?? (await hostingExternals(root)), {
          builtins: nodeBuiltins(node),
          seen,
          resolveWithNode: nodeResolver(node),
        }),
      ],
    });

    if (!built.success) {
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
    }

    const list = path.join(out, "entries.json");
    const result = path.join(out, "result.json");
    const progress = path.join(out, "progress.jsonl");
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

    const child = await runLoader(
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
        env: loaderEnvironment(
          list,
          process.env,
          process.platform,
          result,
          progress,
        ),
      },
      limit,
    );

    if (child.timedOut) {
      const cut = timedOut(progress, limit);

      return {
        built: true,
        loaded: cut.loaded,
        failures: [...refused, ...cut.failures],
        wrote: cut.wrote,
      };
    }

    if (child.status !== 0 || !existsSync(result)) {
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
    }

    const answer = JSON.parse(readFileSync(result, "utf-8"));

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

if (invokedDirectly(import.meta.url)) {
  const result = await loadServerEntries({
    node: process.env.NODE_BINARY || "node",
  });

  process.stdout.write(`\n${JSON.stringify(result)}\n`);
  process.exit(result.failures.length === 0 ? 0 : 1);
}
