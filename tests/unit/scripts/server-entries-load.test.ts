import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { isObject, isNumber, isBoolean } from "../helpers/workflow-values";

import {
  hostingLayout,
  loaderEnvironment,
  serverEntries,
} from "../../../scripts/verify/server-entries-load.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const GATE = path.join(ROOT, "scripts/verify/server-entries-load.mjs");

type Failure = { name: string; code: string | number | null; message: string };

type Outcome = {
  built: boolean;
  loaded: string[];
  failures: Failure[];
  wrote: string[];
};

const isText = (value: unknown): value is string => typeof value === "string";

function isFailure(value: unknown): value is Failure {
  return (
    isObject(value) &&
    "name" in value &&
    "code" in value &&
    "message" in value &&
    typeof value.name === "string" &&
    typeof value.message === "string" &&
    (value.code === null ||
      typeof value.code === "string" ||
      typeof value.code === "number")
  );
}

function outcomeOf(value: unknown): Outcome {
  if (
    isObject(value) &&
    "built" in value &&
    "loaded" in value &&
    "failures" in value &&
    isBoolean(value.built) &&
    Array.isArray(value.loaded) &&
    value.loaded.every(isText) &&
    Array.isArray(value.failures) &&
    value.failures.every(isFailure)
  ) {
    const wrote =
      "wrote" in value && Array.isArray(value.wrote) ? value.wrote : [];

    return {
      built: value.built,
      loaded: value.loaded,
      failures: value.failures,
      wrote: wrote.filter(isText),
    };
  }

  throw new Error(
    `the gate answered in an unexpected shape: ${JSON.stringify(value).slice(0, 300)}`,
  );
}

function lastJsonLine(stdout: string, stderr: string): z.core.util.JSONType {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  expect(line, stderr).toMatch(/^[[{]/);

  return z.json().parse(JSON.parse(line));
}

function loadUnderTheFlag(): Outcome {
  const run = spawnSync("bun", ["scripts/verify/server-entries-load.mjs"], {
    cwd: ROOT,
    encoding: "utf-8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NODE_BINARY: process.execPath },
  });

  return outcomeOf(lastJsonLine(run.stdout, run.stderr));
}

function inBun(
  script: string,
  env: Record<string, string> = {},
): z.core.util.JSONType {
  const run = spawnSync("bun", ["-e", script], {
    cwd: ROOT,
    encoding: "utf-8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GATE, NODE_BINARY: process.execPath, ...env },
  });

  return lastJsonLine(run.stdout, run.stderr);
}

const fixtures: string[] = [];

afterAll(() => {
  for (const root of fixtures) {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "server-entries-fixture-"));
  fixtures.push(root);

  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }

  return root;
}

const LOAD_FIXTURE = `
const { loadServerEntries } = await import(process.env.GATE);
const outcome = await loadServerEntries({
  node: process.env.NODE_BINARY,
  root: process.env.FIXTURE,
  entries: JSON.parse(process.env.ENTRIES),
  externals: new Set(JSON.parse(process.env.EXTERNALS)),
});
process.stdout.write(JSON.stringify(outcome));
`;

function loadFixture(
  root: string,
  entries: { name: string; file: string }[],
  externals: string[],
): Outcome {
  return outcomeOf(
    inBun(LOAD_FIXTURE, {
      FIXTURE: root,
      ENTRIES: JSON.stringify(
        entries.map((entry) => ({ problem: null, ...entry })),
      ),
      EXTERNALS: JSON.stringify(externals),
    }),
  );
}

const ESM_ONLY = {
  "node_modules/esm-only-fixture/package.json": JSON.stringify({
    name: "esm-only-fixture",
    type: "module",
    exports: "./index.js",
  }),
  "node_modules/esm-only-fixture/index.js": 'export default "esm only";\n',
};

const SUPPORT_HUB_WILDCARDS = [
  "@asym/api/admin/support-hub/reads/conversations",
  "@asym/api/admin/support-hub/reads/registry",
  "@asym/api/admin/support-hub/mutations/conversations",
  "@asym/api/admin/support-hub/mutations/registry",
  "@asym/api/admin/support-hub/mutations/run-macro",
];

const APP_ROUTES = [
  "apps/donor/app/api/[...slug]/route.ts",
  "apps/admin/app/(payload)/web-studio/api/[...slug]/route.ts",
  "apps/admin/app/api/admin/sites/route.ts",
  "apps/admin/app/api/invitations/accept/route.ts",
];

const POSTS_ENTRIES = [
  "@asym/api/posts",
  "@asym/api/posts/post",
  "@asym/api/posts/like",
  "@asym/api/posts/fire",
  "@asym/api/posts/prayer",
  "@asym/api/posts/withdraw",
  "@asym/api/admin/posts",
  "@asym/api/admin/posts/post",
  "@asym/api/admin/posts/review",
  "@asym/lib/posts/link-policy",
  "@asym/lib/html/sanitize",
  "@asym/lib/components/safe-html",
];

describe("AL-2671 hotfix: every server entry loads on a Node that cannot require() an ES module, as the hosting runtime", () => {
  it("loads each route-handler entry of packages/api, the post link policy, the HTML sanitizer, SafeHtml and every app route under --no-experimental-require-module", () => {
    const outcome = loadUnderTheFlag();
    expect(outcome.built).toBe(true);
    expect(outcome.failures).toEqual([]);

    for (const name of [
      ...POSTS_ENTRIES,
      ...SUPPORT_HUB_WILDCARDS,
      ...APP_ROUTES,
    ]) {
      expect(outcome.loaded, name).toContain(name);
    }

    expect(outcome.loaded.length).toBeGreaterThan(400);
  }, 300_000);
});

const EXTERNALS = `
const { hostingExternals } = await import(process.env.GATE);
const apps = process.env.APPS ? JSON.parse(process.env.APPS) : undefined;
const root = process.env.FIXTURE || undefined;
process.stdout.write(JSON.stringify([...(await hostingExternals(root, apps))].sort()));
`;

describe("AL-2671 issue 2874 item 32, point 1: the gate keeps external exactly what the hosting build keeps external", () => {
  it("adds to Next's own list what withSentryConfig (all three apps) and withPayload (admin) add", () => {
    const externals = inBun(EXTERNALS);

    for (const name of [
      "next",
      "react",
      "jsdom",
      "sharp",
      "pg",
      "pg-pool",
      "graphql",
      "tedious",
      "@sentry/server-runtime-injection",
      "file-type",
      "drizzle-kit",
      "json-schema-to-typescript",
    ]) {
      expect(externals, name).toContain(name);
    }
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 fix round R4: the external list is the production build's, whoever runs the gate", () => {
  it("is the same list under NODE_ENV development, test and production", () => {
    const lists = ["development", "test", "production"].map((mode) =>
      inBun(EXTERNALS, { NODE_ENV: mode }),
    );

    expect(lists[0]).toEqual(lists[2]);
    expect(lists[1]).toEqual(lists[2]);
  }, 180_000);

  it("includes what an app's own configuration lists in serverExternalPackages", () => {
    const root = fixture({
      "node_modules/next/dist/lib/server-external-packages.jsonc": "[]\n",
      "apps/fixture/next.config.ts":
        'const nextConfig = {\n  serverExternalPackages: ["direct-external", "@scope/direct-other"],\n};\n\nexport default nextConfig;\n',
    });

    const externals = inBun(EXTERNALS, {
      FIXTURE: root,
      APPS: JSON.stringify(["fixture"]),
    });

    expect(externals).toContain("direct-external");
    expect(externals).toContain("@scope/direct-other");
  }, 120_000);
});

const DUAL_REQUIRES_ESM = {
  "node_modules/dual-fixture/package.json": JSON.stringify({
    name: "dual-fixture",
    exports: { ".": { import: "./esm.mjs", require: "./cjs.cjs" } },
  }),
  "node_modules/dual-fixture/esm.mjs": 'export default "esm";\n',
  "node_modules/dual-fixture/cjs.cjs":
    'module.exports = require("esm-only-fixture");\n',
  ...ESM_ONLY,
};

describe("AL-2671 issue 2874 item 32, point 2: the gate loads an external by require(), as hosting loads it", () => {
  it("fails a dual package whose CommonJS branch requires an ES module, though its ES module branch would load", () => {
    const root = fixture({
      "entry.ts": 'import dual from "dual-fixture";\nexport default dual;\n',
      ...DUAL_REQUIRES_ESM,
    });

    const outcome = loadFixture(
      root,
      [{ name: "fixture", file: path.join(root, "entry.ts") }],
      ["dual-fixture"],
    );

    expect(outcome.loaded).toEqual([]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "fixture", code: "ERR_REQUIRE_ESM" }),
    ]);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 fix round R1: an external is the file the loader's own Node resolves for require()", () => {
  it("fails a package whose bun and module-sync branches are clean and whose require branch requires an ES module", () => {
    const root = fixture({
      "entry.ts":
        'import conditions from "conditions-fixture";\nexport default conditions;\n',
      "node_modules/conditions-fixture/package.json": JSON.stringify({
        name: "conditions-fixture",
        exports: {
          ".": {
            bun: "./clean.cjs",
            "module-sync": "./clean.mjs",
            require: "./requires-esm.cjs",
            default: "./requires-esm.cjs",
          },
        },
      }),
      "node_modules/conditions-fixture/clean.cjs":
        'module.exports = "clean";\n',
      "node_modules/conditions-fixture/clean.mjs": 'export default "clean";\n',
      "node_modules/conditions-fixture/requires-esm.cjs":
        'module.exports = require("esm-only-fixture");\n',
      ...ESM_ONLY,
    });

    const outcome = loadFixture(
      root,
      [{ name: "conditions", file: path.join(root, "entry.ts") }],
      ["conditions-fixture"],
    );

    expect(outcome.loaded).toEqual([]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "conditions", code: "ERR_REQUIRE_ESM" }),
    ]);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 fix round R2: what an entry imports from an external is taken from require(), as the hosting build's interop takes it", () => {
  it("loads a named export a CommonJS module sets at run time and a default written the Babel way, in a type: module package, and still fails the dual package", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "fixture", type: "module" }),
      "pool.ts": `import { Pool } from "pg-fixture";\nif (typeof Pool !== "function") throw new Error(\`Pool is \${typeof Pool}\`);\nexport const pool = Pool;\n`,
      "make.ts":
        'import Make, { helper } from "babel-fixture";\nif (Make() !== 1) throw new Error("Make is not the default");\nif (helper !== 2) throw new Error("helper is not named");\nexport const made = Make();\n',
      "dual.ts": 'import dual from "dual-fixture";\nexport default dual;\n',
      "node_modules/pg-fixture/package.json": JSON.stringify({
        name: "pg-fixture",
        main: "./index.js",
      }),
      "node_modules/pg-fixture/index.js":
        "function PG() {\n  this.Pool = function Pool() {};\n}\nmodule.exports = new PG();\n",
      "node_modules/babel-fixture/package.json": JSON.stringify({
        name: "babel-fixture",
        exports: { ".": { import: "./esm.mjs", require: "./cjs.cjs" } },
      }),
      "node_modules/babel-fixture/esm.mjs":
        "export default function Make() {\n  return 1;\n}\nexport const helper = 2;\n",
      "node_modules/babel-fixture/cjs.cjs":
        'Object.defineProperty(exports, "__esModule", { value: true });\nexports.default = function Make() {\n  return 1;\n};\nexports.helper = 2;\n',
      ...DUAL_REQUIRES_ESM,
    });

    const outcome = loadFixture(
      root,
      [
        { name: "pool", file: path.join(root, "pool.ts") },
        { name: "make", file: path.join(root, "make.ts") },
        { name: "dual", file: path.join(root, "dual.ts") },
      ],
      ["pg-fixture", "babel-fixture", "dual-fixture"],
    );

    expect(outcome.loaded).toEqual(["pool", "make"]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "dual", code: "ERR_REQUIRE_ESM" }),
    ]);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 addendum A1: an external that failed stays failed for every entry that reaches it", () => {
  it("fails a later importer though an earlier consumer caught the throw, and fails every consumer when none catches it", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "fixture", type: "module" }),
      "caught.ts":
        'try {\n  require("dual-fixture");\n} catch {\n  console.error("caught");\n}\nexport const caught = true;\n',
      "uncaught.ts":
        'const value = require("dual-fixture");\nexport const uncaught = value;\n',
      "imported.ts":
        'import dual from "dual-fixture";\nexport const imported = dual;\n',
      ...DUAL_REQUIRES_ESM,
    });

    const caught = loadFixture(
      root,
      [
        { name: "caught", file: path.join(root, "caught.ts") },
        { name: "imported", file: path.join(root, "imported.ts") },
      ],
      ["dual-fixture"],
    );

    expect(caught.loaded).toEqual(["caught"]);
    expect(caught.failures).toEqual([
      expect.objectContaining({ name: "imported", code: "ERR_REQUIRE_ESM" }),
    ]);

    const uncaught = loadFixture(
      root,
      [
        { name: "uncaught", file: path.join(root, "uncaught.ts") },
        { name: "imported", file: path.join(root, "imported.ts") },
      ],
      ["dual-fixture"],
    );

    expect(uncaught.loaded).toEqual([]);
    expect(uncaught.failures.map((failure) => failure.name)).toEqual([
      "uncaught",
      "imported",
    ]);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 addendum A2: an entry receives the external's own value", () => {
  it("gives a default import the very object hosting gives, a namespace import the external's own names, and loads a JSON import", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "fixture", type: "module" }),
      "values.ts": [
        'import Foo from "class-fixture";',
        'import table from "map-fixture";',
        'import plain from "plain-fixture";',
        'import Make from "babel-fixture";',
        'import data from "json-fixture/data.json";',
        'import * as ns from "ns-fixture";',
        'import * as plainNs from "plain-fixture";',
        "const check = (ok: boolean, what: string) => {",
        "  if (!ok) throw new Error(what);",
        "};",
        'check(new Foo().method() === 1, "a class default lost its prototype");',
        'check(new Foo() instanceof Foo, "instanceof failed on a class default");',
        'check(table instanceof Map && table.get(1) === 2, "a Map default lost its slots");',
        'check(Object.keys(plain).join() === "a,b", "a plain default lost its keys");',
        'check(JSON.stringify({ ...plain }) === \'{"a":1,"b":2}\', "a spread lost its keys");',
        'check(Make.tag === "fn", "the default\'s own tag was shadowed");',
        'check(data.answer === 42, "the JSON import did not load");',
        `check(Object.keys(ns).sort().join() === "default,tag", \`the namespace has \${Object.keys(ns).sort().join()}\`);`,
        `check(Object.keys(plainNs).sort().join() === "a,b,default", \`the plain namespace has \${Object.keys(plainNs).sort().join()}\`);`,
        "export const checked = true;",
        "",
      ].join("\n"),
      "node_modules/class-fixture/package.json": JSON.stringify({
        name: "class-fixture",
        main: "./index.js",
      }),
      "node_modules/class-fixture/index.js":
        "class Foo {\n  method() {\n    return 1;\n  }\n}\nmodule.exports = Foo;\n",
      "node_modules/map-fixture/package.json": JSON.stringify({
        name: "map-fixture",
        main: "./index.js",
      }),
      "node_modules/map-fixture/index.js":
        "module.exports = new Map([[1, 2]]);\n",
      "node_modules/plain-fixture/package.json": JSON.stringify({
        name: "plain-fixture",
        main: "./index.js",
      }),
      "node_modules/plain-fixture/index.js":
        "module.exports = { a: 1, b: 2 };\n",
      "node_modules/babel-fixture/package.json": JSON.stringify({
        name: "babel-fixture",
        main: "./index.js",
      }),
      "node_modules/babel-fixture/index.js":
        'Object.defineProperty(exports, "__esModule", { value: true });\nfunction Make() {\n  return 1;\n}\nMake.tag = "fn";\nexports.default = Make;\nexports.tag = "exports";\n',
      "node_modules/json-fixture/package.json": JSON.stringify({
        name: "json-fixture",
        type: "module",
        exports: { "./data.json": "./data.json" },
      }),
      "node_modules/json-fixture/data.json": '{ "answer": 42 }\n',
      "node_modules/ns-fixture/package.json": JSON.stringify({
        name: "ns-fixture",
        type: "module",
        exports: "./index.js",
      }),
      "node_modules/ns-fixture/index.js":
        'export default function Fn() {}\nexport const tag = "tag";\n',
    });

    const outcome = loadFixture(
      root,
      [{ name: "values", file: path.join(root, "values.ts") }],
      [
        "class-fixture",
        "map-fixture",
        "plain-fixture",
        "babel-fixture",
        "json-fixture",
        "ns-fixture",
      ],
    );

    expect(outcome.failures).toEqual([]);
    expect(outcome.loaded).toEqual(["values"]);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 addendum A3: a bundled require() of an external is a require()", () => {
  it("fails a bundled CommonJS module that requires an ES-module-only external, and imports that external for an import", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "fixture", type: "module" }),
      "cjs-caller.cjs": 'module.exports = require("esm-only-fixture");\n',
      "required.ts":
        'import caller from "./cjs-caller.cjs";\nexport const required = caller;\n',
      "imported.ts":
        'import esm from "esm-only-fixture";\nexport const imported = esm;\n',
      ...ESM_ONLY,
    });

    const outcome = loadFixture(
      root,
      [
        { name: "required", file: path.join(root, "required.ts") },
        { name: "imported", file: path.join(root, "imported.ts") },
      ],
      ["esm-only-fixture"],
    );

    expect(outcome.loaded).toEqual(["imported"]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "required", code: "ERR_REQUIRE_ESM" }),
    ]);
  }, 120_000);
});

const EXTERNALS_OR_ERROR = `
const { hostingExternals } = await import(process.env.GATE);
try {
  const found = await hostingExternals(process.env.FIXTURE, JSON.parse(process.env.APPS));
  process.stdout.write(JSON.stringify({ externals: [...found].sort() }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: String(error?.message ?? error) }));
}
`;

describe("AL-2671 issue 2874 item 32 addendum A4: an app's own external list is read whole, or the gate fails", () => {
  it("fails, naming the app, on a list it cannot read as plain string literals", () => {
    const root = fixture({
      "node_modules/next/dist/lib/server-external-packages.jsonc": "[]\n",
      "apps/spread/next.config.ts":
        'const extra = ["hidden-external"];\nconst nextConfig = {\n  serverExternalPackages: [...extra],\n};\n\nexport default nextConfig;\n',
    });

    const result = inBun(EXTERNALS_OR_ERROR, {
      FIXTURE: root,
      APPS: JSON.stringify(["spread"]),
    });

    const { error } = z.strictObject({ error: z.string() }).parse(result);
    expect(error).toEqual(
      expect.stringMatching(
        /apps\/spread\/next\.config\.ts.*serverExternalPackages.*plain list of string literals/,
      ),
    );
  }, 120_000);

  it("ignores the word in a comment and reads the list", () => {
    const root = fixture({
      "node_modules/next/dist/lib/server-external-packages.jsonc": "[]\n",
      "apps/commented/next.config.ts":
        '// serverExternalPackages are listed below\nconst nextConfig = {\n  /* serverExternalPackages: [...nothing] */\n  serverExternalPackages: ["listed-external"],\n};\n\nexport default nextConfig;\n',
    });

    expect(
      inBun(EXTERNALS_OR_ERROR, {
        FIXTURE: root,
        APPS: JSON.stringify(["commented"]),
      }),
    ).toEqual({
      externals: ["listed-external", "next", "react", "react-dom"],
    });
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 final list F1: a dynamic import() of an external gives what a static import gives", () => {
  it("reads a named export of an ES-module-only external and of a CommonJS one through a dynamic import at load", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "fixture", type: "module" }),
      "dynamic.ts": `const esm = await import("esm-hello");\nif (esm.hello !== "hi") throw new Error(\`hello is \${esm.hello}\`);\nconst cjs = await import("cjs-named");\nif (cjs.foo !== 1) throw new Error(\`foo is \${cjs.foo}\`);\nexport const read = true;\n`,
      "node_modules/esm-hello/package.json": JSON.stringify({
        name: "esm-hello",
        type: "module",
        exports: "./index.js",
      }),
      "node_modules/esm-hello/index.js": 'export const hello = "hi";\n',
      "node_modules/cjs-named/package.json": JSON.stringify({
        name: "cjs-named",
        main: "./index.js",
      }),
      "node_modules/cjs-named/index.js": "exports.foo = 1;\n",
    });

    const outcome = loadFixture(
      root,
      [{ name: "dynamic", file: path.join(root, "dynamic.ts") }],
      ["esm-hello", "cjs-named"],
    );

    expect(outcome.failures).toEqual([]);
    expect(outcome.loaded).toEqual(["dynamic"]);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 final list F2: a namespace import has the names hosting enumerates", () => {
  it("leaves out __esModule of a Babel-style module and length, name and prototype of a class", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "fixture", type: "module" }),
      "names.ts": `import * as babelNs from "babel-ns";\nimport * as classNs from "class-ns";\nconst babel = Object.keys(babelNs).sort().join();\nif (babel !== "default,helper") throw new Error(\`babel namespace has \${babel}\`);\nconst klass = Object.keys(classNs).sort().join();\nif (klass !== "default") throw new Error(\`class namespace has \${klass}\`);\nexport const named = true;\n`,
      "node_modules/babel-ns/package.json": JSON.stringify({
        name: "babel-ns",
        main: "./index.js",
      }),
      "node_modules/babel-ns/index.js":
        'Object.defineProperty(exports, "__esModule", { value: true });\nexports.default = function Make() {\n  return 1;\n};\nexports.helper = 2;\n',
      "node_modules/class-ns/package.json": JSON.stringify({
        name: "class-ns",
        main: "./index.js",
      }),
      "node_modules/class-ns/index.js":
        "class Foo {\n  method() {\n    return 1;\n  }\n}\nmodule.exports = Foo;\n",
    });

    const outcome = loadFixture(
      root,
      [{ name: "names", file: path.join(root, "names.ts") }],
      ["babel-ns", "class-ns"],
    );

    expect(outcome.failures).toEqual([]);
    expect(outcome.loaded).toEqual(["names"]);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 final list F3: the gate reads an app's configuration exactly, or fails", () => {
  it("fails, naming the app, when anything follows the list in the property's value", () => {
    const root = fixture({
      "node_modules/next/dist/lib/server-external-packages.jsonc": "[]\n",
      "apps/concat/next.config.ts":
        'const nextConfig = {\n  serverExternalPackages: ["one"].concat(["two"]),\n};\n\nexport default nextConfig;\n',
    });

    const result = inBun(EXTERNALS_OR_ERROR, {
      FIXTURE: root,
      APPS: JSON.stringify(["concat"]),
    });

    const { error } = z.strictObject({ error: z.string() }).parse(result);
    expect(error).toEqual(
      expect.stringMatching(
        /apps\/concat\/next\.config\.ts.*plain list of string literals/,
      ),
    );
  }, 120_000);

  it("is not thrown by a quote in a regular expression before a comment", () => {
    const root = fixture({
      "node_modules/next/dist/lib/server-external-packages.jsonc": "[]\n",
      "apps/regex/next.config.ts":
        'const re = /\'/; // serverExternalPackages\nconst nextConfig = {\n  serverExternalPackages: ["listed-external"],\n  pattern: re,\n};\n\nexport default nextConfig;\n',
    });

    expect(
      inBun(EXTERNALS_OR_ERROR, {
        FIXTURE: root,
        APPS: JSON.stringify(["regex"]),
      }),
    ).toEqual({
      externals: ["listed-external", "next", "react", "react-dom"],
    });
  }, 120_000);

  it("finds a wrapper by its import specifier in any quote style, and never in a comment", () => {
    const root = fixture({
      "node_modules/next/dist/lib/server-external-packages.jsonc": "[]\n",
      "apps/quoted/node_modules/@sentry/nextjs/package.json": JSON.stringify({
        name: "@sentry/nextjs",
        exports: { "./config": "./config.mjs" },
      }),
      "apps/quoted/node_modules/@sentry/nextjs/config.mjs":
        'export const withSentryConfig = () => ({ serverExternalPackages: ["quoted-external"] });\n',
      "apps/quoted/next.config.ts":
        "import { withSentryConfig } from '@sentry/nextjs/config';\n// import { withPayload } from \"@payloadcms/next/withPayload\";\n\nexport default withSentryConfig({});\n",
    });

    const answer = inBun(EXTERNALS_OR_ERROR, {
      FIXTURE: root,
      APPS: JSON.stringify(["quoted"]),
    });

    expect(answer).toEqual({
      externals: ["next", "quoted-external", "react", "react-dom"],
    });
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 final list F4: a wildcard export reaches nested files", () => {
  it("lists every file the pattern reaches, a nested one included", () => {
    const root = fixture({
      "packages/api/package.json": JSON.stringify({
        name: "@asym/api",
        exports: { "./reads/*": "./src/reads/*.ts" },
      }),
      "packages/api/src/reads/top.ts": "export const top = 1;\n",
      "packages/api/src/reads/region/list.ts": "export const list = 1;\n",
    });

    expect(
      serverEntries(root, { apps: [] })
        .filter((entry: { name: string }) =>
          entry.name.startsWith("@asym/api/"),
        )
        .map((entry: { name: string; problem: string | null }) => [
          entry.name,
          entry.problem,
        ])
        .sort((left, right) => {
          const a = String(left);
          const b = String(right);

          if (a === b) {
            return 0;
          }

          return a < b ? -1 : 1;
        }),
    ).toEqual([
      ["@asym/api/reads/region/list", null],
      ["@asym/api/reads/top", null],
    ]);
  });
});

describe("AL-2671 issue 2874 item 32 final list F5: the report keeps what it knows", () => {
  it("reports a refused export beside a build that failed, instead of throwing both away", () => {
    const root = fixture({
      "broken.ts": 'import gone from "./not-there";\nexport default gone;\n',
    });

    const outcome = outcomeOf(
      inBun(LOAD_FIXTURE, {
        FIXTURE: root,
        ENTRIES: JSON.stringify([
          {
            name: "@asym/api/gone",
            file: path.join(root, "gone.ts"),
            problem: "MISSING_FILE",
          },
          { name: "broken", file: path.join(root, "broken.ts"), problem: null },
        ]),
        EXTERNALS: JSON.stringify([]),
      }),
    );

    expect(outcome.built).toBe(false);
    expect(outcome.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "@asym/api/gone",
          code: "MISSING_FILE",
        }),
        expect.objectContaining({ name: "build" }),
      ]),
    );
  }, 120_000);

  it("keeps who printed, and survives an unreadable journal line, when the time runs out", () => {
    const root = fixture({
      "printing.ts": 'console.log("printed");\nexport const printed = true;\n',
      "scribbling.ts":
        'import { appendFileSync } from "node:fs";\nappendFileSync(process.env.SERVER_PROGRESS ?? "", "not json\\n");\nawait new Promise((resolve) => setTimeout(resolve, 30_000));\nexport const late = true;\n',
    });

    const outcome = outcomeOf(
      inBun(LOAD_WITH_LIMIT, {
        FIXTURE: root,
        ENTRIES: JSON.stringify([
          {
            name: "printing",
            file: path.join(root, "printing.ts"),
            problem: null,
          },
          {
            name: "scribbling",
            file: path.join(root, "scribbling.ts"),
            problem: null,
          },
        ]),
        LIMIT: "5000",
      }),
    );

    expect(outcome.loaded).toEqual(["printing"]);
    expect(outcome.wrote).toEqual(["printing"]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "scribbling", code: "LOAD_TIMEOUT" }),
    ]);
  }, 120_000);

  it.skipIf(process.platform === "win32")(
    "ends the loader's whole process group when the time runs out, on POSIX",
    async () => {
      const root = fixture({});
      const pidFile = path.join(root, "grandchild.pid");
      writeFileSync(
        path.join(root, "spawning.ts"),
        `import { spawn } from "node:child_process";\nimport { writeFileSync } from "node:fs";\nconst child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });\nwriteFileSync(${JSON.stringify(pidFile)}, String(child.pid));\nawait new Promise((resolve) => setTimeout(resolve, 30_000));\nexport const late = true;\n`,
      );

      const outcome = outcomeOf(
        inBun(LOAD_WITH_LIMIT, {
          FIXTURE: root,
          ENTRIES: JSON.stringify([
            {
              name: "spawning",
              file: path.join(root, "spawning.ts"),
              problem: null,
            },
          ]),
          LIMIT: "5000",
        }),
      );

      expect(outcome.failures).toEqual([
        expect.objectContaining({ name: "spawning", code: "LOAD_TIMEOUT" }),
      ]);
      const grandchild = Number(readFileSync(pidFile, "utf-8"));
      expect(grandchild).toBeGreaterThan(0);
      const reapTimeoutMs = 2000;
      await vi.waitFor(
        () => {
          expect(() => process.kill(grandchild, 0)).toThrow(
            expect.objectContaining({ code: "ESRCH" }),
          );
        },
        { timeout: reapTimeoutMs },
      );
    },
    120_000,
  );
});

describe("AL-2671 issue 2874 item 32 final list F6: require.resolve of an external is answered by the loader's own Node", () => {
  it("answers from the importing package's directory, a nested node_modules included", () => {
    const root = fixture({
      "entry.ts": `import { where } from "outer";\nif (!where.split(String.fromCharCode(92)).join(String.fromCharCode(47)).endsWith(["node_modules", "outer", "node_modules", "inner", "index.js"].join(String.fromCharCode(47)))) throw new Error(\`resolved \${where}\`);\nexport const resolved = where;\n`,
      "node_modules/outer/package.json": JSON.stringify({
        name: "outer",
        main: "./index.js",
      }),
      "node_modules/outer/index.js":
        'exports.where = require.resolve("inner");\n',
      "node_modules/outer/node_modules/inner/package.json": JSON.stringify({
        name: "inner",
        main: "./index.js",
      }),
      "node_modules/outer/node_modules/inner/index.js": "module.exports = 1;\n",
    });

    const outcome = loadFixture(
      root,
      [{ name: "resolving", file: path.join(root, "entry.ts") }],
      ["inner"],
    );

    expect(outcome.failures).toEqual([]);
    expect(outcome.loaded).toEqual(["resolving"]);
  }, 120_000);
});

const LOAD_WITH_LIMIT = `
const { loadServerEntries } = await import(process.env.GATE);
const started = Date.now();
const outcome = await loadServerEntries({
  node: process.env.NODE_BINARY,
  root: process.env.FIXTURE,
  entries: JSON.parse(process.env.ENTRIES),
  externals: new Set(),
  limit: Number(process.env.LIMIT),
});
process.stdout.write(JSON.stringify({ ...outcome, seconds: (Date.now() - started) / 1000 }));
`;

describe("AL-2671 issue 2874 item 32 addendum A6: the loader has a time limit", () => {
  it("fails an entry that does not finish loading within the limit, by its name, instead of waiting for it", () => {
    const root = fixture({
      "quick.ts": "export const quick = true;\n",
      "slow.ts":
        "await new Promise((resolve) => setTimeout(resolve, 30_000));\nexport const late = true;\n",
    });

    const answer = inBun(LOAD_WITH_LIMIT, {
      FIXTURE: root,
      ENTRIES: JSON.stringify([
        { name: "quick", file: path.join(root, "quick.ts"), problem: null },
        { name: "slow", file: path.join(root, "slow.ts"), problem: null },
      ]),
      LIMIT: "5000",
    });

    const outcome = outcomeOf(answer);
    expect(outcome.loaded).toEqual(["quick"]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "slow", code: "LOAD_TIMEOUT" }),
    ]);
    expect(outcome.failures[0]?.message).toEqual(
      expect.stringContaining("slow"),
    );
    expect(
      isObject(answer) &&
        "seconds" in answer &&
        isNumber(answer.seconds) &&
        answer.seconds < 25,
    ).toBe(true);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 fix round R3: the loader runs as production", () => {
  it("fails an entry that throws at load only under production, and gives an entry a placeholder made for the run where it needs one only to load", () => {
    const root = fixture({
      "production.ts":
        'if (process.env.NODE_ENV === "production") throw new Error("only in production");\nexport const mode = process.env.NODE_ENV;\n',
      "secret.ts":
        'if (!process.env.PAYLOAD_SECRET) throw new Error("no placeholder");\nexport const ready = true;\n',
    });

    const outcome = loadFixture(
      root,
      [
        { name: "production", file: path.join(root, "production.ts") },
        { name: "secret", file: path.join(root, "secret.ts") },
      ],
      [],
    );

    expect(outcome.loaded).toEqual(["secret"]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "production" }),
    ]);
    expect(outcome.failures[0]?.message).toEqual(
      expect.stringContaining("only in production"),
    );
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32, point 3: the gate's coverage is widened, and an export it cannot load fails", () => {
  it("lists each module a wildcard export of packages/api reaches, and every route file of the three apps", () => {
    const names = serverEntries().map((entry: { name: string }) => entry.name);

    for (const name of [...SUPPORT_HUB_WILDCARDS, ...APP_ROUTES]) {
      expect(names, name).toContain(name);
    }
  });

  it("fails an export whose file is missing, instead of dropping it", () => {
    const root = fixture({
      "packages/api/package.json": JSON.stringify({
        name: "@asym/api",
        exports: { "./gone": "./src/gone.ts", "./here": "./src/here.ts" },
      }),
      "packages/api/src/here.ts": "export const here = 1;\n",
    });

    const listed = serverEntries(root, { apps: [] }).filter(
      (entry: { name: string }) => entry.name.startsWith("@asym/api/"),
    );

    expect(listed).toEqual([
      {
        name: "@asym/api/gone",
        file: path.join(root, "packages/api/src/gone.ts"),
        problem: "MISSING_FILE",
      },
      {
        name: "@asym/api/here",
        file: path.join(root, "packages/api/src/here.ts"),
        problem: null,
      },
    ]);

    const outcome = outcomeOf(
      inBun(LOAD_FIXTURE, {
        FIXTURE: root,
        ENTRIES: JSON.stringify(listed),
        EXTERNALS: JSON.stringify([]),
      }),
    );

    expect(outcome.loaded).toEqual(["@asym/api/here"]);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ name: "@asym/api/gone", code: "MISSING_FILE" }),
    ]);
  }, 120_000);
});

describe("AL-2671 issue 2874 item 32 fix round R7: nothing is dropped or lost without a name", () => {
  it("fails a wildcard export that matches no file and refuses an export it cannot load as a TypeScript file, each by its name", () => {
    const root = fixture({
      "packages/api/package.json": JSON.stringify({
        name: "@asym/api",
        exports: {
          "./empty/*": "./src/empty/*.ts",
          "./conditional": { default: "./src/conditional.ts" },
          "./data": "./src/data.json",
          "./here": "./src/here.ts",
        },
      }),
      "packages/api/src/empty/readme.md": "no module here\n",
      "packages/api/src/here.ts": "export const here = 1;\n",
    });

    const listed = serverEntries(root, { apps: [] }).filter(
      (entry: { name: string }) => entry.name.startsWith("@asym/api/"),
    );

    expect(
      listed.map((entry: { name: string; problem: string | null }) => [
        entry.name,
        entry.problem,
      ]),
    ).toEqual([
      ["@asym/api/empty/*", "NO_MATCH"],
      ["@asym/api/conditional", "UNSUPPORTED_EXPORT"],
      ["@asym/api/data", "UNSUPPORTED_EXPORT"],
      ["@asym/api/here", null],
    ]);
  });

  it("reads its result whatever an entry prints while it loads, and names the entry that printed", () => {
    const root = fixture({
      "printing.ts":
        'console.log("{ not the result");\nprocess.stdout.write("stray\\n");\nexport const printed = true;\n',
      "quiet.ts": "export const quiet = true;\n",
    });

    const outcome = loadFixture(
      root,
      [
        { name: "printing", file: path.join(root, "printing.ts") },
        { name: "quiet", file: path.join(root, "quiet.ts") },
      ],
      [],
    );

    expect(outcome.loaded).toEqual(["printing", "quiet"]);
    expect(outcome.failures).toEqual([]);
    expect(outcome.wrote).toEqual(["printing"]);
  }, 120_000);
});

type Resolved =
  | { path: string; external?: boolean; namespace?: string }
  | undefined;

type ResolveArgs = { path: string; resolveDir: string; kind?: string };

type Loaded = { contents: string; loader: string } | undefined;

type Load = (args: { path: string }) => Loaded;

function layoutOf(externals: Set<string>) {
  let resolve: ((args: ResolveArgs) => Resolved) | undefined;
  const loaders = new Map<string, Load>();
  hostingLayout(externals).setup({
    onResolve: (_options: unknown, resolver: typeof resolve) => {
      resolve = resolver;
    },
    onLoad: (options: { namespace: string }, loader: Load) => {
      loaders.set(options.namespace, loader);
    },
  });

  if (!resolve) {
    throw new Error("the layout registered no resolver");
  }

  const resolveWith = resolve;

  const load = (resolved: Resolved, resolveDir: string): string => {
    const loader = resolved?.namespace && loaders.get(resolved.namespace);

    if (!resolved || loader === undefined || loader === "") {
      throw new Error(`no shim for ${JSON.stringify(resolved)}`);
    }

    const contents = loader({ path: resolved.path })?.contents ?? "";
    const next = /from ("(?:[^"\\\n]|\\.)*")/.exec(contents)?.[1];

    return next === undefined
      ? contents
      : load(
          resolveWith({ path: z.string().parse(JSON.parse(next)), resolveDir }),
          resolveDir,
        );
  };

  return { resolve: resolveWith, load };
}

describe("AL-2671 issue 2874 item 32 fix round R5: the gate gives the same verdict on Windows as on Linux", () => {
  it("writes no file path of an external into the bundle: the loader's Node resolves it from the importing directory, on Windows and on Linux", () => {
    for (const [resolveDir, kind] of [
      [String.raw`C:\Users\x\core\packages\api\src`, "require-call"],
      [String.raw`C:\Users\x\core\packages\api\src`, "import-statement"],
      ["/home/x/core/packages/api/src", "require-call"],
      ["/home/x/core/packages/api/src", "dynamic-import"],
    ] as const) {
      const { resolve, load } = layoutOf(new Set(["next"]));
      const resolved = resolve({ path: "next/constants", resolveDir, kind });
      expect(
        resolved?.external === true && !/^(file|node):/.test(resolved.path),
        `${kind} from ${resolveDir}: ${JSON.stringify(resolved)}`,
      ).toBe(false);
      const shim = load(resolved, resolveDir);
      expect(shim).toContain(JSON.stringify("next/constants"));
      expect(shim).toContain(JSON.stringify(resolveDir));
      expect(shim).toContain(
        JSON.stringify(kind === "require-call" ? "require" : "import"),
      );
    }
  });

  const loaderVariables = z.record(z.string(), z.string());

  it("starts the loader on Windows with the system variables a process needs there, and hands it no secret of its environment", () => {
    const secrets = {
      SUPABASE_SECRET_KEY: "sb_secret_fixture",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-fixture",
      RESEND_API_KEY: "re_fixture",
      GITHUB_TOKEN: "ghp_fixture",
      AWS_SECRET_ACCESS_KEY: "aws-fixture",
      DATABASE_URL: "postgresql://user:pass@db.example.test/core",
      PAYLOAD_SECRET: "payload-secret-fixture",
    };

    const system = {
      Path: String.raw`C:\Windows\system32;C:\Program Files\nodejs`,
      SystemRoot: String.raw`C:\Windows`,
      TEMP: String.raw`C:\Users\x\AppData\Local\Temp`,
      TMP: String.raw`C:\Users\x\AppData\Local\Temp`,
      USERPROFILE: String.raw`C:\Users\x`,
      ComSpec: String.raw`C:\Windows\system32\cmd.exe`,
    };

    const env = loaderVariables.parse(
      loaderEnvironment("entries.json", { ...system, ...secrets }, "win32"),
    );

    const upper = new Map(
      Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]),
    );

    expect(upper.get("PATH")).toBe(system.Path);
    expect(upper.get("SYSTEMROOT")).toBe(system.SystemRoot);
    expect(upper.get("TEMP")).toBe(system.TEMP);
    expect(upper.get("TMP")).toBe(system.TMP);
    expect(upper.get("USERPROFILE")).toBe(system.USERPROFILE);
    expect(upper.get("COMSPEC")).toBe(system.ComSpec);
    expect(upper.get("SERVER_ENTRIES")).toBe("entries.json");
    expect(upper.get("NODE_ENV")).toBe("production");

    for (const [name, value] of Object.entries(secrets)) {
      expect(Object.values(env), name).not.toContain(value);
    }

    expect(
      Object.keys(env).filter((key) =>
        /secret|token|service_role|api_key|password|database_url/i.test(key),
      ),
    ).toEqual(["PAYLOAD_SECRET"]);
    expect(upper.get("PAYLOAD_SECRET")).toMatch(/^[0-9a-f]{64}$/);
    expect(
      loaderVariables.parse(loaderEnvironment("entries.json", system, "win32"))
        .PAYLOAD_SECRET,
    ).not.toBe(upper.get("PAYLOAD_SECRET"));
  });

  it("starts the loader on Linux with its path and home, as production, and hands it no secret of its environment", () => {
    const env = loaderVariables.parse(
      loaderEnvironment(
        "entries.json",
        {
          PATH: "/usr/bin",
          HOME: "/home/x",
          SUPABASE_SECRET_KEY: "sb_secret_fixture",
        },
        "linux",
      ),
    );

    expect(env).toMatchObject({
      PATH: "/usr/bin",
      HOME: "/home/x",
      SERVER_ENTRIES: "entries.json",
      NODE_ENV: "production",
    });
    expect(Object.values(env)).not.toContain("sb_secret_fixture");
    expect(Object.keys(env)).not.toContain("SUPABASE_SECRET_KEY");
  });
});
