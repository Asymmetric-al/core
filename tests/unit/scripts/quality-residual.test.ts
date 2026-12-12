import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { ESLint } from "eslint";
import { afterAll, beforeAll, expect, test } from "vitest";

import {
  invoke,
  policyFiles,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const config = join(root, "tooling/quality/eslint-residual.config.mjs");
const residual = new ESLint({ cwd: root, overrideConfigFile: config });
const jsRules = ["ban-ts-comment", "no-this-alias", "triple-slash-reference"];
const hooks = ["react-hooks/config", "react-hooks/gating"];
const javascript = [
  '/// <reference path="./missing.d.ts" />',
  "// @ts-ignore",
  "export function owner() { const alias = this; return alias; }",
].join("\n");
const compiler =
  'export function Screen() { "use memo if(bad-name)"; return <div />; }';
const invalidConfig =
  'export default {reactCompiler:{ compilationMode: "invalid" }};';
const deprecated =
  'import React from "react"; export class Screen extends React.Component {componentWillMount(){} render(){return null;}}';
const legacyApi =
  'import React from "react"; export const types = React.PropTypes;';
const seeds = {
  "apps/admin/src/types.jsx": legacyApi,
  "packages/api/src/owner.mjs": javascript,
  "packages/api/src/owner.ts": javascript,
  "apps/admin/src/screen.jsx": compiler,
  "apps/admin/next.config.ts": invalidConfig,
  "apps/admin/src/old.jsx": deprecated,
  "apps/admin/src/annotated.tsx":
    'export function Screen() { "use memo"; return <div>{Date.now()}</div>; }',
};
let directory: string;
let findings: { filename: string; code: string }[];
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "quality-residual-"));
  symlinkSync(
    join(root, "node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  for (const file of [
    ...policyFiles,
    "tooling/quality/lint.mts",
    "tooling/quality/pending.json",
  ]) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    copyFileSync(join(root, file), join(directory, file));
  }
  for (const [file, text] of Object.entries(seeds)) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    writeFileSync(join(directory, file), text);
  }
  const result = invoke(
    ["--format", "json", ...Object.keys(seeds)],
    directory,
    join(directory, "tooling/quality/lint.mts"),
  );
  expect(result.status).toBe(1);
  const report: { number_of_files: number; diagnostics: typeof findings } =
    JSON.parse(result.stdout);
  expect(report.number_of_files).toBe(Object.keys(seeds).length);
  findings = report.diagnostics;
}, timeout);
afterAll(() => removeFixture(tmpdir(), directory));

const codes = (file: string) =>
  findings
    .filter((row) => row.filename.replaceAll("\\", "/") === file)
    .map((row) => row.code);
async function errors(engine: ESLint, filePath: string, source: string) {
  const [result] = await engine.lintText(source, { filePath });
  if (
    !result ||
    result.fatalErrorCount ||
    result.messages.some(
      (message) =>
        message.ruleId === null && !message.message.includes("noInlineConfig"),
    )
  )
    throw new Error(JSON.stringify(result?.messages));
  return result.messages
    .filter((message) => message.severity === 2)
    .map((message) => message.ruleId)
    .sort();
}

test("the three JavaScript checks still reject the API workspace seed on the bridge", async () => {
  const file = "packages/api/src/owner.mjs";
  const expected = jsRules.map((rule) => "@typescript-eslint/" + rule);
  expect(
    await errors(
      new ESLint({ cwd: join(root, "packages/api") }),
      join(root, file),
      javascript,
    ),
  ).toEqual(expected);
  for (const rule of jsRules) {
    expect(codes(file)).not.toContain("typescript(" + rule + ")");
    expect(codes("packages/api/src/owner.ts")).toContain(
      "typescript(" + rule + ")",
    );
  }
  for (const ext of ["js", "jsx", "mjs", "cjs"]) {
    const target = "packages/api/src/owner." + ext;
    expect(await errors(residual, target, javascript)).toEqual(expected);
    expect(
      await errors(
        residual,
        target,
        "export function owner() { return this; }",
      ),
    ).toEqual([]);
  }
});

test("annotation mode is independent of the two compiler lint options", async () => {
  for (const app of ["admin", "donor", "missionary"]) {
    const source = readFileSync(
      join(root, "apps", app, "next.config.ts"),
      "utf-8",
    );
    expect(source).toMatch(
      /reactCompiler:\s*\{\s*compilationMode:\s*"annotation",?\s*\}/u,
    );
  }
  const incumbent = new ESLint({
    cwd: join(root, "apps/admin"),
    overrideConfig: {
      languageOptions: { parserOptions: { projectService: false } },
    },
  });
  for (const file of [
    "apps/admin/src/screen.jsx",
    "apps/admin/next.config.ts",
  ] as const) {
    const path = join(root, file);
    for (const engine of [incumbent, residual]) {
      const effective = await engine.calculateConfigForFile(path);
      expect(hooks.map((rule) => effective.rules[rule])).toEqual([[2], [2]]);
      expect(await errors(engine, path, seeds[file])).toEqual([]);
    }
    expect(
      codes(file).filter((code) => /\((?:config|gating)\)$/u.test(code)),
    ).toEqual([]);
  }
  const annotated = "apps/admin/src/annotated.tsx";
  expect(
    await errors(incumbent, join(root, annotated), seeds[annotated]),
  ).toContain("react-hooks/purity");
  expect(codes(annotated)).toContain("react(purity)");
});

test("the bridge preserves compiler failures when options are supplied", async () => {
  const file = "apps/admin/src/screen.jsx";
  const gating = new ESLint({
    overrideConfigFile: config,
    overrideConfig: {
      rules: {
        "react-hooks/gating": ["error", { dynamicGating: { source: "gates" } }],
      },
    },
  });
  expect(await errors(gating, file, compiler)).toContain("react-hooks/gating");
  expect(
    await errors(gating, file, compiler.replace("bad-name", "flag")),
  ).toEqual([]);
  const invalid = new ESLint({
    overrideConfigFile: config,
    overrideConfig: {
      rules: { "react-hooks/config": ["error", { target: "invalid" }] },
    },
  });
  await expect(invalid.lintText(compiler, { filePath: file })).rejects.toThrow(
    /not a valid target/iu,
  );
});

test.each(["admin", "donor", "factory-console", "missionary"])(
  "retains React deprecations in %s while the typed successor has gaps",
  async (app) => {
    const file = "apps/" + app + "/src/old.jsx";
    expect(await errors(residual, file, deprecated)).toEqual([
      "react/no-deprecated",
    ]);
    expect(
      await errors(
        residual,
        file,
        deprecated.replace("componentWillMount", "componentDidMount"),
      ),
    ).toEqual([]);
    expect(await errors(residual, file, legacyApi)).toEqual([
      "react/no-deprecated",
    ]);
    expect(codes("apps/admin/src/types.jsx")).not.toContain("react(no-unsafe)");
    expect(codes("apps/admin/src/old.jsx")).toContain("react(no-unsafe)");
  },
);

const unit = 'import {test} from "vitest"; test("example",()=>true);';
const property =
  'import {oracleProperty} from "@tanstack/oracles"; oracleProperty({model: ({now})=>now, check: (expected, actual) => expected === actual});';
const oracles = [
  [
    "no-disabled",
    unit.replace('test("example"', 'test.skip("example"'),
    property,
  ],
  [
    "no-oracle-disable",
    "/* eslint-disable oracle/no-disabled */\n" + property,
    property,
  ],
  ["no-unit-test", unit, property],
  [
    "oracle-property-only",
    'import fc from "fast-check"; fc.assert(fc.property(fc.integer(), Number.isInteger));',
    property,
  ],
  ["pure-model", property.replace("=>now", "=>Date.now()"), property],
  [
    "replayable-seed",
    "export const options = {seed:Date.now()};",
    "export const options = {seed:42};",
  ],
] as const;
test.each(oracles)(
  "oracle/%s cannot be silenced on a nested oracle path",
  async (name, bad, good) => {
    const rule = "oracle/" + name;
    for (const area of ["api", "auth"]) {
      const file = "packages/" + area + "/tests/oracles/nested/law.oracle.ts";
      const effective = await residual.calculateConfigForFile(file);
      expect(effective?.linterOptions.noInlineConfig).toBe(true);
      expect(effective?.rules[rule]).toEqual([2]);
      expect(await errors(residual, file, bad)).toContain(rule);
      expect(await errors(residual, file, good)).toEqual([]);
      const suppressed = "/* eslint-disable " + rule + " */\n" + bad;
      const rejected = await errors(residual, file, suppressed);
      expect(rejected).toContain(rule);
      expect(rejected).toContain("oracle/no-oracle-disable");
      expect(
        await errors(
          residual,
          file,
          "/* oxlint-disable " +
            rule +
            " -- The seed remains observable AL-2728 */\n" +
            bad,
        ),
      ).toContain(rule);
    }
  },
);
test("the residual bridge leaves regular tests alone and skips oracle gap copies", async () => {
  expect(
    (await residual.calculateConfigForFile("apps/admin/tests/example.test.ts"))
      ?.rules["oracle/no-unit-test"],
  ).toBeUndefined();
  expect(
    await residual.isPathIgnored(
      "packages/api/.oracle-gaps-17/tests/oracles/example.oracle.ts",
    ),
  ).toBe(true);
});
