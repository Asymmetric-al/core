import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import config, {
  parityPaths,
  parityRules,
  policyRules,
  presetParityRules,
  reasons,
  scopedPresetParityRules,
} from "../../../oxlint.config.mts";
import {
  countFindings,
  oneTimeAdditions,
  readPending,
} from "../../../scripts/verify/lint-pending.mts";
import {
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const shared = [
  "eslint/no-array-constructor",
  "eslint/no-restricted-imports",
  "eslint/no-unused-expressions",
  "eslint/no-unused-vars",
  "eslint/no-var",
  "eslint/prefer-const",
  "eslint/prefer-rest-params",
  "eslint/prefer-spread",
  "import/no-duplicates",
  "typescript/ban-ts-comment",
  "typescript/no-duplicate-enum-values",
  "typescript/no-empty-object-type",
  "typescript/no-explicit-any",
  "typescript/no-extra-non-null-assertion",
  "typescript/no-misused-new",
  "typescript/no-namespace",
  "typescript/no-non-null-asserted-optional-chain",
  "typescript/no-this-alias",
  "typescript/no-unnecessary-type-constraint",
  "typescript/no-unsafe-declaration-merging",
  "typescript/no-unsafe-function-type",
  "typescript/no-wrapper-object-types",
  "typescript/prefer-as-const",
  "typescript/prefer-namespace-keyword",
  "typescript/triple-slash-reference",
];

const javascriptSyntax = new Set([
  "typescript/ban-ts-comment",
  "typescript/no-this-alias",
  "typescript/triple-slash-reference",
]);
const inJavaScript = (rule: string) =>
  !rule.startsWith("typescript/") || javascriptSyntax.has(rule);
const engineSkips = (rule: string, place: string) =>
  javascriptSyntax.has(rule) && place === "a JavaScript script";

const unrestricted = "eslint/no-restricted-imports";

const full = (rule: string) => (rule.includes("/") ? rule : `eslint/${rule}`);
const level = (value: unknown) => {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return first === "error" || first === "off" || first === "warn"
    ? first
    : undefined;
};
const matches = (file: string, globs: readonly string[] | undefined) =>
  (globs ?? []).some((glob) => path.posix.matchesGlob(file, glob));
const overrides = config.overrides ?? [];
const pendingReason =
  "Design L5: a policy rule not yet enforced in a workspace, owned by the task its pending entry names.";
const preset = Object.entries({ ...core.rules, ...antiSlop.rules });

function resolve(file: string, { pending }: { pending: boolean }) {
  const state = new Map<string, unknown>(
    preset.map(([name, value]) => [full(name), value]),
  );
  for (const inherited of core.overrides)
    if (matches(file, inherited.files))
      for (const [name, value] of Object.entries(inherited.rules))
        state.set(full(name), value);
  overrides.forEach((override, index) => {
    if (!pending && reasons.overrides[index]?.reason === pendingReason) return;
    if (!matches(file, override.files) || matches(file, override.excludeFiles))
      return;
    for (const [name, value] of Object.entries(override.rules ?? {}))
      state.set(full(name), value);
  });
  return state;
}

const workspaces = ["apps", "packages"].flatMap((area) =>
  readdirSync(path.join(root, area), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${area}/${entry.name}`),
);
const tooling = readdirSync(path.join(root, "tooling"), {
  withFileTypes: true,
})
  .filter((entry) => entry.isDirectory())
  .map((entry) => `tooling/${entry.name}`);

const typescriptSamples = [
  "tests/support/policy-sample.ts",
  "tests/unit/policy-sample.test.ts",
  "scripts/policy-sample.mts",
  "policy-sample.mts",
  ...tooling.map((dir) => `${dir}/policy-sample.mts`),
  ...workspaces.flatMap((dir) => [
    `${dir}/policy-sample.ts`,
    `${dir}/tests/policy-sample.test.ts`,
  ]),
];
const javascriptSamples = [
  "tests/support/policy-sample.mjs",
  "scripts/policy-sample.mjs",
  "policy-sample.mjs",
  ...workspaces.map((dir) => `${dir}/policy-sample.js`),
];

type Seeded = { rule: string; place: string; file: string };
type Finding = { file: string; rule: string; url: string | undefined };
type Report = { number_of_files: number; diagnostics: unknown[] };

function isReport(value: unknown): value is Report {
  return (
    typeof value === "object" &&
    value !== null &&
    "number_of_files" in value &&
    typeof value.number_of_files === "number" &&
    "diagnostics" in value &&
    Array.isArray(value.diagnostics)
  );
}

function isNamed(value: unknown): value is { filename: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "filename" in value &&
    typeof value.filename === "string"
  );
}

function hasRuleUrl(value: unknown): value is { url: string } {
  return isNamed(value) && "url" in value && typeof value.url === "string";
}

function launch(
  directory: string,
  files: string[],
  env: Record<string, string>,
): Finding[] {
  const result = spawnSync(
    process.execPath,
    ["tooling/quality/lint.mts", "--format", "json", ...files],
    {
      cwd: directory,
      encoding: "utf-8",
      env: { ...process.env, CORE_LINT_PARALLEL: "1", ...env },
      maxBuffer: 64 * 1024 * 1024,
      shell: false,
      timeout: timeout - 10_000,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 1)
    throw new Error(
      `Launcher returned ${result.status}: ${result.stderr || result.stdout.slice(0, 1200)}`,
    );
  const report: unknown = JSON.parse(result.stdout);
  if (!isReport(report) || report.number_of_files !== files.length)
    throw new Error(
      `Expected an Oxlint JSON report over ${files.length} files: ${result.stdout.slice(0, 1200)}`,
    );
  return report.diagnostics.map((diagnostic) => {
    const [row] = countFindings({
      number_of_files: 1,
      diagnostics: [diagnostic],
    });
    return {
      file: isNamed(diagnostic)
        ? diagnostic.filename.replaceAll("\\", "/")
        : "",
      rule: row?.rule ?? "",
      url: hasRuleUrl(diagnostic) ? diagnostic.url : undefined,
    };
  });
}

const fired = (findings: Finding[], item: Seeded) =>
  findings.some(
    (finding) => finding.file === item.file && finding.rule === item.rule,
  );

function samplesOf(glob: string): string[] {
  const brace = /\{([^{}]+)\}/.exec(glob);
  if (brace)
    return (brace[1] ?? "")
      .split(",")
      .flatMap((choice) => samplesOf(glob.replace(brace[0], choice)));
  if (glob.endsWith("/**"))
    return ["ts", "tsx", "js"].map(
      (ext) => `${glob.slice(0, -3)}/policy-sample/sample.${ext}`,
    );
  return [glob.replaceAll("**/", "policy-sample/").replaceAll("*", "sample")];
}

describe("rules that are both parity and preset rules", () => {
  it("are exactly the 25 the ruling names", () => {
    expect([...presetParityRules].sort()).toEqual(shared);
    expect(shared.filter((rule) => !parityRules.has(rule))).toEqual([]);
  });

  it("are no longer turned off in the block that applies the adaptations to every source file (C2)", () => {
    const block = overrides.find(
      (override) =>
        override.files?.length === 1 &&
        override.files[0] === "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}" &&
        override.rules?.["no-unused-vars"] !== undefined,
    );
    expect(block).toBeUndefined();
  });

  it.each(shared)(
    "%s is an error in every TypeScript sample, product, test, script and tooling alike (C2)",
    (rule) => {
      const off = typescriptSamples.filter(
        (file) =>
          level(resolve(file, { pending: false }).get(rule)) !== "error",
      );
      expect(off).toEqual([]);
    },
  );

  it.each(shared)(
    "%s is an error in every JavaScript sample where JavaScript can express it; a rule JavaScript cannot express is on only on its parity paths, because the Design L2 block turns it off there (C2)",
    (rule) => {
      const state = (file: string) =>
        level(resolve(file, { pending: false }).get(rule));
      const wrong = inJavaScript(rule)
        ? javascriptSamples.filter((file) => state(file) !== "error")
        : javascriptSamples.filter(
            (file) =>
              state(file) === "error" && !matches(file, parityPaths.get(rule)),
          );
      expect(wrong).toEqual([]);
    },
  );

  it("brings no import-tier ban into root tests and scripts, and replaces no tier's ban list (C4)", () => {
    const outsideEveryTier = [
      "tests/support/policy-sample.ts",
      "tests/unit/policy-sample.test.ts",
      "scripts/policy-sample.mts",
      "scripts/policy-sample.mjs",
      "policy-sample.mts",
    ];
    expect(
      outsideEveryTier.filter(
        (file) =>
          resolve(file, { pending: true }).get(unrestricted) !== "error",
      ),
    ).toEqual([]);
    const tiers = reasons.overrides.filter((entry) => {
      const value = entry.override.rules?.["no-restricted-imports"];
      return value !== undefined && value !== "off";
    });
    expect(tiers.length).toBeGreaterThan(0);
    const withoutBanList = tiers.filter((tier) => {
      const value = tier.override.rules?.["no-restricted-imports"];
      return (
        !Array.isArray(value) || value[1] === undefined || value[1] === null
      );
    });
    expect(withoutBanList).toEqual([]);
    expect(
      tiers
        .flatMap((tier) => tier.override.files ?? [])
        .filter(
          (file) => file.startsWith("tests/") || file.startsWith("scripts/"),
        ),
    ).toEqual([]);
  });
});

describe("parity rules with the pending list applied (C1)", () => {
  it.each([...parityRules].sort())(
    "%s is an error on a sample from each of its parity paths",
    (rule) => {
      const globs = parityPaths.get(rule) ?? [];
      expect(globs).not.toEqual([]);
      const off = globs
        .flatMap(samplesOf)
        .filter((file) => !matches(file, ["**/*.config.mjs"]))
        .filter(
          (file) =>
            level(resolve(file, { pending: true }).get(rule)) !== "error",
        );
      expect(off).toEqual([]);
    },
  );

  it("never pends a parity rule on its parity paths, and would report an entry for a package or for every workspace", () => {
    const within = (workspace: string | undefined, file: string) => {
      if (workspace === undefined) return true;
      if (workspace === "(root)") return !file.includes("/");
      return file.startsWith(`${workspace}/`);
    };
    const covered = (entries: { rule: string; workspace?: string }[]) =>
      entries
        .filter((entry) => parityRules.has(entry.rule))
        .flatMap((entry) =>
          (parityPaths.get(entry.rule) ?? [])
            .flatMap(samplesOf)
            .flatMap((file) =>
              within(entry.workspace, file) ? [`${entry.rule} ${file}`] : [],
            ),
        );
    expect(covered(readPending())).toEqual([]);
    expect(covered([{ rule: "react/rules-of-hooks" }])).not.toEqual([]);
    expect(
      covered([{ rule: "react/rules-of-hooks", workspace: "packages/ui" }]),
    ).not.toEqual([]);
    expect(
      covered([{ rule: "react/rules-of-hooks", workspace: "tests" }]),
    ).toEqual([]);
  });

  it("keeps every parity rule ESLint enforces in the nine vendored ReUI grid files an error there, except the hook dependency lists the grid's own block names; every other policy rule is off there, the parity rules ESLint does not enforce there among them (Design L2)", () => {
    const grid =
      reasons.overrides.find((entry) =>
        entry.reason.startsWith(
          "Design L2: no new policy applies to the vendored ReUI grid",
        ),
      )?.override.files ?? [];
    expect(grid).toHaveLength(9);
    const off = grid.flatMap((file) => {
      const state = resolve(file, { pending: true });
      return [...parityRules]
        .sort()
        .flatMap((rule) =>
          matches(file, parityPaths.get(rule)) &&
          level(state.get(rule)) !== "error"
            ? [`${rule} ${file}`]
            : [],
        );
    });
    expect(off).toEqual(grid.map((file) => `react/exhaustive-deps ${file}`));
    const [first = ""] = grid;
    const state = resolve(first, { pending: true });
    const others = [...policyRules].filter((rule) => !parityRules.has(rule));
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter((rule) => level(state.get(rule)) !== "off")).toEqual(
      [],
    );
    const unenforced = [...parityRules].filter(
      (rule) => !matches(first, parityPaths.get(rule)),
    );
    expect(unenforced).toContain("typescript/no-explicit-any");
    expect(
      unenforced.filter((rule) => level(state.get(rule)) !== "off"),
    ).toEqual([]);
  });
});

describe("pending entries for no-explicit-any and no-unused-vars (C5, C6)", () => {
  const debt = ["typescript/no-explicit-any", "eslint/no-unused-vars"];

  it("are only the one-time additions, outside product code", () => {
    const entries = readPending().filter((entry) => debt.includes(entry.rule));
    expect(
      entries.filter(
        (entry) =>
          !/^(?:tests|scripts|tooling\/[\w-]+)$/.test(entry.workspace ?? ""),
      ),
    ).toEqual([]);
    expect(entries.filter((entry) => !entry.task.startsWith("RS-"))).toEqual(
      [],
    );
    expect(entries.map(({ rule, workspace }) => ({ rule, workspace }))).toEqual(
      oneTimeAdditions
        .filter((addition) => debt.includes(addition.rule))
        .map(({ rule, workspace }) => ({ rule, workspace })),
    );
  });

  it.each(debt)(
    "%s is an error on a product sample in every workspace, with the pending list applied",
    (rule) => {
      const off = workspaces
        .flatMap((dir) => [
          `${dir}/policy-sample.ts`,
          `${dir}/src/policy-sample.tsx`,
        ])
        .filter(
          (file) =>
            level(resolve(file, { pending: true }).get(rule)) !== "error",
        );
      expect(off).toEqual([]);
    },
  );
});

describe("VR-4 seeded violations of the 25 rules through the real root config, with no pending list (C3)", () => {
  const seedRoot = path.join(
    root,
    "tests/fixtures/quality/eslint-parity/seeds",
  );
  const javascriptSeeds = new Map([
    [
      "eslint/no-unused-expressions",
      "export function touch(value) {\n  value.ready;\n}\n",
    ],
    [
      "eslint/prefer-spread",
      "export const largest = (values) => Math.max.apply(Math, values);\n",
    ],
  ]);
  const places = [
    { name: "a root test", dir: "tests/support/policy-scope", ext: "ts" },
    { name: "a script", dir: "scripts/policy-scope", ext: "mts" },
    { name: "a JavaScript script", dir: "scripts/policy-scope", ext: "mjs" },
    { name: "a product file", dir: "packages/lib/policy-scope", ext: "ts" },
  ];
  const seeded: Seeded[] = [];
  const gridSeed = {
    rule: "eslint/no-var",
    place: "a vendored ReUI grid file",
    file: "packages/ui/components/reui/data-grid/data-grid.tsx",
  };
  let directory: string;
  let findings: Finding[];

  beforeAll(() => {
    directory = mkdtempSync(path.join(tmpdir(), "quality-parity-scope-"));
    for (const file of [
      "oxlint.config.mts",
      "scripts/verify/lint-pending.mts",
      "tooling/quality/lint.mts",
      "tooling/quality/eslint-parity.json",
      "tests/fixtures/base-ui-compliance/tsconfig.json",
    ]) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      copyFileSync(path.join(root, file), path.join(directory, file));
    }
    symlinkSync(
      path.join(root, "node_modules"),
      path.join(directory, "node_modules"),
      "junction",
    );
    for (const rule of shared) {
      const [seedFile = ""] = readdirSync(path.join(seedRoot, rule));
      const declaration = seedFile.includes(".d.");
      for (const place of places) {
        const javascript = place.ext === "mjs";
        if (javascript && !inJavaScript(rule)) continue;
        const text = javascript
          ? (javascriptSeeds.get(rule) ??
            readFileSync(path.join(seedRoot, rule, seedFile), "utf-8"))
          : readFileSync(path.join(seedRoot, rule, seedFile), "utf-8");
        const file = `${place.dir}/${rule.replace("/", "-")}${declaration ? ".d" : ""}.${place.ext}`;
        mkdirSync(path.dirname(path.join(directory, file)), {
          recursive: true,
        });
        writeFileSync(path.join(directory, file), text);
        seeded.push({ rule, place: place.name, file });
      }
    }
    const [gridSeedFile = ""] = readdirSync(path.join(seedRoot, gridSeed.rule));
    mkdirSync(path.dirname(path.join(directory, gridSeed.file)), {
      recursive: true,
    });
    copyFileSync(
      path.join(seedRoot, gridSeed.rule, gridSeedFile),
      path.join(directory, gridSeed.file),
    );
    findings = launch(
      directory,
      [...seeded, gridSeed].map((item) => item.file),
      {},
    );
  }, timeout);

  afterAll(() => removeFixture(tmpdir(), directory));

  it("seeds every rule in every place JavaScript or TypeScript can express it", () => {
    for (const rule of shared)
      expect(
        seeded.flatMap((item) => (item.rule === rule ? [item.place] : [])),
      ).toEqual(
        places.flatMap((place) =>
          place.ext !== "mjs" || inJavaScript(rule) ? [place.name] : [],
        ),
      );
  });

  it.each(shared.filter((rule) => rule !== unrestricted))(
    "%s fails in a root test, a script and a product file, and in a JavaScript script unless it is typescript/ban-ts-comment, no-this-alias or triple-slash-reference, which the pinned Oxlint does not run on a JavaScript file",
    (rule) => {
      const missed = seeded.flatMap((item) =>
        item.rule === rule && !fired(findings, item) ? [item.place] : [],
      );
      expect(missed).toEqual(
        seeded.flatMap((item) =>
          item.rule === rule && engineSkips(rule, item.place)
            ? [item.place]
            : [],
        ),
      );
    },
  );

  it("no-var still fails in a vendored ReUI grid file, and no rule outside the parity record reports there (Design L2)", () => {
    expect(fired(findings, gridSeed)).toBe(true);
    expect(
      findings.flatMap((finding) =>
        finding.file === gridSeed.file && !parityRules.has(finding.rule)
          ? [finding.rule]
          : [],
      ),
    ).toEqual([]);
  });

  it("no-restricted-imports fails only in the product file: root tests and scripts are outside every tier (C4)", () => {
    expect(
      seeded.flatMap((item) =>
        item.rule === unrestricted && fired(findings, item) ? [item.place] : [],
      ),
    ).toEqual(["a product file"]);
  });
});

const scopedShared = [
  "nextjs/inline-script-id",
  "nextjs/no-assign-module-variable",
  "nextjs/no-document-import-in-page",
  "nextjs/no-duplicate-head",
  "nextjs/no-head-import-in-document",
  "nextjs/no-html-link-for-pages",
  "nextjs/no-script-component-in-head",
  "nextjs/no-sync-scripts",
  "react/display-name",
  "react/error-boundaries",
  "react/exhaustive-deps",
  "react/globals",
  "react/immutability",
  "react/jsx-key",
  "react/jsx-no-comment-textnodes",
  "react/jsx-no-duplicate-props",
  "react/jsx-no-undef",
  "react/no-children-prop",
  "react/no-danger-with-children",
  "react/no-direct-mutation-state",
  "react/no-find-dom-node",
  "react/no-is-mounted",
  "react/no-render-return-value",
  "react/no-string-refs",
  "react/no-unescaped-entities",
  "react/preserve-manual-memoization",
  "react/purity",
  "react/refs",
  "react/rules-of-hooks",
  "react/set-state-in-effect",
  "react/set-state-in-render",
  "react/static-components",
  "react/use-memo",
];
const jsxShared = new Set([
  "react/jsx-key",
  "react/jsx-no-comment-textnodes",
  "react/jsx-no-duplicate-props",
  "react/jsx-no-undef",
  "react/no-children-prop",
  "react/no-danger-with-children",
  "react/no-string-refs",
  "react/no-unescaped-entities",
]);
const isNext = (rule: string) => rule.startsWith("nextjs/");
const reactShared = scopedShared.filter((rule) => !isNext(rule));
const nextShared = scopedShared.filter(isNext);
const appDirs = workspaces.filter((dir) => dir.startsWith("apps/"));
const packageDirs = workspaces.filter((dir) => dir.startsWith("packages/"));
const appConfigs = appDirs.flatMap((dir) =>
  readdirSync(path.join(root, dir))
    .filter((name) => name.endsWith(".config.mjs"))
    .map((name) => `${dir}/${name}`),
);
const workspaceOf = (file: string) => {
  const [first = "", second = ""] = file.split("/");
  return ["apps", "packages", "tooling"].includes(first)
    ? `${first}/${second}`
    : first;
};
const pendingFor = (rule: string, file: string) =>
  readPending().some(
    (entry) =>
      entry.rule === rule &&
      (entry.workspace === undefined || entry.workspace === workspaceOf(file)),
  );
const onParityPaths = (rule: string, file: string) =>
  matches(file, parityPaths.get(rule)) && !matches(file, ["**/*.config.mjs"]);

describe("parity rules the scoped React and Next presets turn on (second ruling, C9, C15)", () => {
  it("are exactly the 33 the second ruling names, beside the 25", () => {
    expect([...scopedPresetParityRules].sort()).toEqual(scopedShared);
    expect(scopedShared.filter((rule) => !parityRules.has(rule))).toEqual([]);
    expect(scopedShared.filter((rule) => presetParityRules.has(rule))).toEqual(
      [],
    );
  });

  it("leave only the parity rules no preset turns on in the block that applies the adaptations to every source file", () => {
    const block = reasons.overrides.find((entry) =>
      entry.reason.includes("the adaptations apply to every source file"),
    );
    expect(
      Object.entries(block?.override.rules ?? {})
        .filter(
          ([name, value]) => value === "off" && parityRules.has(full(name)),
        )
        .map(([name]) => full(name))
        .sort(),
    ).toEqual(["react/require-render-return", "typescript/no-require-imports"]);
  });

  it("are checked in the five app config files that ESLint's parity paths leave out", () => {
    expect(appConfigs).toEqual([
      "apps/admin/eslint.config.mjs",
      "apps/donor/eslint.config.mjs",
      "apps/factory-console/eslint.config.mjs",
      "apps/factory-console/postcss.config.mjs",
      "apps/missionary/eslint.config.mjs",
    ]);
  });

  it.each(reactShared)(
    "%s is an error, with the pending list applied, on every package and root-test sample whose workspace has no entry for it, on .tsx for the JSX rules; without the list it is an error in a root test too, so only an entry keeps it off there (C9)",
    (rule) => {
      const samples = [
        ...packageDirs.flatMap((dir) => [
          `${dir}/src/policy-sample.tsx`,
          `${dir}/tests/policy-sample.test.tsx`,
          ...(jsxShared.has(rule) ? [] : [`${dir}/policy-sample.ts`]),
        ]),
        "tests/support/policy-sample.tsx",
        "tests/unit/policy-sample.test.tsx",
        ...(jsxShared.has(rule) ? [] : ["tests/unit/policy-sample.test.ts"]),
      ];
      const wrong = samples.filter(
        (file) =>
          level(resolve(file, { pending: true }).get(rule)) !==
          (pendingFor(rule, file) ? "off" : "error"),
      );
      expect(wrong).toEqual([]);
      expect(
        samples.filter(
          (file) => file.startsWith("packages/") && !pendingFor(rule, file),
        ).length,
      ).toBeGreaterThan(0);
      expect(
        level(
          resolve("tests/support/policy-sample.tsx", { pending: false }).get(
            rule,
          ),
        ),
      ).toBe("error");
    },
  );

  it.each(nextShared)(
    "%s is an error, with the pending list applied, in each app config file and on an app page (C9, C15)",
    (rule) => {
      const samples = [
        ...appConfigs,
        ...appDirs.map((dir) => `${dir}/app/policy-sample/page.tsx`),
      ];
      expect(
        samples.filter(
          (file) =>
            level(resolve(file, { pending: true }).get(rule)) !== "error",
        ),
      ).toEqual([]);
    },
  );

  it.each(scopedShared)(
    "%s keeps its preset's scope: off where neither its preset nor ESLint's paths apply (C9)",
    (rule) => {
      const outside = isNext(rule)
        ? [
            "packages/api/policy-sample.tsx",
            "tests/support/policy-sample.tsx",
            "scripts/policy-sample.mts",
          ]
        : [
            "scripts/policy-sample.mts",
            "scripts/policy-sample.mjs",
            "tooling/quality/policy-sample.mts",
            "policy-sample.mts",
            ...(jsxShared.has(rule) ? ["packages/api/policy-sample.ts"] : []),
          ];
      expect(
        outside
          .filter((file) => !onParityPaths(rule, file))
          .filter(
            (file) =>
              level(resolve(file, { pending: false }).get(rule)) === "error",
          ),
      ).toEqual([]);
    },
  );

  it.each(["react/require-render-return", "typescript/no-require-imports"])(
    "%s, which no preset turns on, stays on ESLint's paths alone",
    (rule) => {
      expect(
        [
          "packages/api/src/policy-sample.tsx",
          "tests/support/policy-sample.tsx",
          "scripts/policy-sample.mts",
        ]
          .filter((file) => !onParityPaths(rule, file))
          .filter(
            (file) =>
              level(resolve(file, { pending: true }).get(rule)) === "error",
          ),
      ).toEqual([]);
    },
  );
});

describe("VR-4 seeded violations of the 33 rules through the real root config and launcher, with the pending list applied (C10)", () => {
  const seedRoot = path.join(
    root,
    "tests/fixtures/quality/eslint-parity/seeds",
  );
  const silentSeed = "react/preserve-manual-memoization";
  const documentRule = "nextjs/no-head-import-in-document";
  const reactPlaces = [
    { name: "a product file", dir: "packages/api/policy-scope" },
    { name: "a root test", dir: "tests/support/policy-scope" },
  ];
  const configPlace = "an app config file";
  const seeded: Seeded[] = [];
  let held: Seeded[] = [];
  let directory: string;
  let findings: Finding[];

  const seedFiles = (rule: string) => {
    const name = rule.replace("/", "-");
    if (!isNext(rule))
      return reactPlaces.map((place) => ({
        place: place.name,
        file: `${place.dir}/${name}.tsx`,
      }));
    return [
      {
        place: configPlace,
        file:
          rule === documentRule
            ? "apps/admin/pages/_document.config.mjs"
            : `apps/admin/policy-scope-${name}.config.mjs`,
      },
    ];
  };
  const seededPlaces = (rule: string) =>
    seeded.flatMap((item) => (item.rule === rule ? [item.place] : []));

  const seedText = (rule: string) => {
    const [first = ""] = readdirSync(path.join(seedRoot, rule), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort();
    return readFileSync(first, "utf-8");
  };

  const gridSeed = (dependencies: string) => `import * as React from "react";

declare function useDataTableVirtualization(options: {
  count: number;
  scrollElementRef: React.RefObject<HTMLDivElement | null>;
}): { isEnabled: boolean; virtualItems: number[] };

export function DataGrid({ table }: { table: { getRowModel: () => { rows: string[] } } }) {
  const parentRef = React.useRef<HTMLDivElement>(null);
  const [selectedCells, setSelectedCells] = React.useState<number[]>([]);
  const { rows } = table.getRowModel();

  const { isEnabled, virtualItems } = useDataTableVirtualization({
    count: rows.length,
    scrollElementRef: parentRef,
  });

  const virtualRows = isEnabled ? virtualItems : rows.map((_, index) => index);

  const selectCell = React.useCallback((rowIndex: number) => {
    setSelectedCells([rowIndex]);
  }, ${dependencies});

  return <div ref={parentRef}><button type="button" onClick={() => selectCell(0)}>{virtualRows.length} {selectedCells.length}</button></div>;
}
`;

  const oneTimeCases: {
    rule: string;
    workspaces: string[];
    twin: string;
    violation?: string;
  }[] = [
    {
      rule: "react/refs",
      workspaces: ["packages/ui", "packages/missionary"],
      twin: "export function Field({ value }: { value: number }) {\n  return <p>{value}</p>;\n}\n",
    },
    {
      rule: "react/purity",
      workspaces: ["packages/lib"],
      twin: "export function Clock({ now }: { now: number }) {\n  return <p>{now}</p>;\n}\n",
    },
    {
      rule: "react/preserve-manual-memoization",
      workspaces: ["packages/ui"],
      violation: gridSeed("[]"),
      twin: gridSeed("[setSelectedCells]"),
    },
    {
      rule: "react/use-memo",
      workspaces: ["packages/ui"],
      twin: 'import { useMemo } from "react";\n\nexport function Label({ text }: { text: string }) {\n  const upper = useMemo(() => text.toUpperCase(), [text]);\n\n  return <p>{upper}</p>;\n}\n',
    },
    {
      rule: "react/set-state-in-effect",
      workspaces: [
        "packages/ui",
        "packages/lib",
        "packages/auth",
        "packages/database",
        "tests",
      ],
      twin: "export function Loader({ ready }: { ready: boolean }) {\n  return <p>{String(ready)}</p>;\n}\n",
    },
    {
      rule: "react/immutability",
      workspaces: ["packages/ui", "tests"],
      twin: "export function Title(props: { title: string }) {\n  return <h1>{props.title}</h1>;\n}\n",
    },
    {
      rule: "react/exhaustive-deps",
      workspaces: ["tests"],
      twin: 'import { useEffect } from "react";\n\nexport function useTitle(value: string) {\n  useEffect(() => {\n    document.title = value;\n  }, [value]);\n}\n',
    },
    {
      rule: "react/static-components",
      workspaces: ["packages/database"],
      twin: "function Inner() {\n  return <p>inner</p>;\n}\n\nexport function Outer() {\n  return <Inner />;\n}\n",
    },
    {
      rule: "react/globals",
      workspaces: ["packages/database", "tests"],
      violation:
        "let renders = 0;\n\nexport function Counter() {\n  renders += 1;\n\n  return <p>{renders}</p>;\n}\n",
      twin: "export function Counter({ renders }: { renders: number }) {\n  return <p>{renders}</p>;\n}\n",
    },
  ];

  const controls = oneTimeCases.flatMap(
    ({ rule, workspaces: scopes, twin, violation }) =>
      scopes.map((workspace) => {
        const file = `${workspace}/policy-scope/${rule.replace("/", "-")}`;

        return {
          rule,
          workspace,
          bad: `${file}-invalid.tsx`,
          good: `${file}-valid.tsx`,
          violation: violation ?? seedText(rule),
          twin,
        };
      }),
  );

  beforeAll(() => {
    directory = mkdtempSync(path.join(tmpdir(), "quality-parity-scope-2-"));
    for (const file of [
      "oxlint.config.mts",
      "scripts/verify/lint-pending.mts",
      "tooling/quality/lint.mts",
      "tooling/quality/eslint-parity.json",
      "tooling/quality/pending.json",
      "tests/fixtures/base-ui-compliance/tsconfig.json",
    ]) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      copyFileSync(path.join(root, file), path.join(directory, file));
    }
    symlinkSync(
      path.join(root, "node_modules"),
      path.join(directory, "node_modules"),
      "junction",
    );
    for (const rule of scopedShared)
      for (const { place, file } of seedFiles(rule)) {
        mkdirSync(path.dirname(path.join(directory, file)), {
          recursive: true,
        });
        writeFileSync(path.join(directory, file), seedText(rule));
        seeded.push({ rule, place, file });
      }

    for (const { bad, good, violation, twin } of controls) {
      mkdirSync(path.dirname(path.join(directory, bad)), { recursive: true });
      writeFileSync(path.join(directory, bad), violation);
      writeFileSync(path.join(directory, good), twin);
    }

    findings = launch(
      directory,
      [
        ...seeded.map((item) => item.file),
        ...controls.flatMap(({ bad, good }) => [bad, good]),
      ],
      { CORE_LINT_AUDIT_PENDING: "0" },
    );

    held = seeded.filter((item) => pendingFor(item.rule, item.file));
  }, timeout * 2);

  afterAll(() => removeFixture(tmpdir(), directory));

  it("covers every rule and workspace of the 16 one-time React entries", () => {
    expect(new Set(controls.map(({ bad }) => bad)).size).toBe(16);
    expect(controls).toHaveLength(16);
  });

  it.each(controls)(
    "$rule rejects the violation in $workspace and accepts the valid twin",
    ({ rule, bad, good }) => {
      expect(findings.filter(({ file }) => file === good)).toEqual([]);
      expect(findings).toContainEqual({
        file: bad,
        rule,
        url: `https://oxc.rs/docs/guide/usage/linter/rules/${rule}.html`,
      });
    },
  );

  it.each(reactShared)(
    "%s is seeded in a product file and in a root test",
    (rule) => {
      expect(seededPlaces(rule)).toEqual(
        reactPlaces.map((place) => place.name),
      );
    },
  );

  it.each(nextShared)(
    "%s is seeded in an app config file only, because the Next preset covers only the four apps; the config file for no-head-import-in-document is named _document, the name that rule looks for",
    (rule) => {
      expect(seededPlaces(rule)).toEqual([configPlace]);
    },
  );

  it("places every seed outside ESLint's paths for its rule, except the package seeds of the two hook rules ESLint enforces in every package, and every product seed outside any pending entry", () => {
    const everyPackage = new Set([
      "react/exhaustive-deps",
      "react/rules-of-hooks",
    ]);
    expect(
      seeded.filter(
        (item) =>
          onParityPaths(item.rule, item.file) !==
          (everyPackage.has(item.rule) && item.place === "a product file"),
      ),
    ).toEqual([]);
    expect(
      seeded.filter(
        (item) =>
          item.place !== "a root test" && pendingFor(item.rule, item.file),
      ),
    ).toEqual([]);
    expect(
      seeded.filter(
        (item) =>
          level(resolve(item.file, { pending: false }).get(item.rule)) !==
          "error",
      ),
    ).toEqual([]);
  });

  it.each(scopedShared)(
    "%s fails through the root config wherever it is seeded, unless a tests entry holds its root-test seed, or it is react/preserve-manual-memoization, whose PL-0 seed the pinned Oxlint reports nothing on (finding PL-0-F2)",
    (rule) => {
      const missed = seeded.flatMap((item) =>
        item.rule === rule && !fired(findings, item) ? [item.place] : [],
      );
      expect(missed).toEqual(
        seeded.flatMap((item) =>
          item.rule === rule && (rule === silentSeed || held.includes(item))
            ? [item.place]
            : [],
        ),
      );
    },
  );

  it("enforces all four former root-test exceptions with the pending list applied", () => {
    expect(held).toEqual([]);
    expect(
      seeded.filter(
        (item) =>
          item.place === "a root test" &&
          item.rule !== silentSeed &&
          !fired(findings, item),
      ),
    ).toEqual([]);
  });
});
