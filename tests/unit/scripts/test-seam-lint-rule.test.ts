import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, expect, test } from "vitest";

import config from "../../../oxlint.config.mts";
import { testSeams } from "../../../tooling/quality/no-mock-evasion.mjs";
import {
  lintSamples,
  policyFixture,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const rule = "core-testing/no-test-seam";
const code = "core-testing(no-test-seam)";

const seams = [
  ["createAuthContextReader", "packages/auth/context.ts", "getAuthContext"],
  [
    "createTenantServerReader",
    "packages/auth/tenant-server.ts",
    "readDocumentScope",
  ],
  [
    "runWithSupportRouteServices",
    "packages/api/src/admin/support-hub/route-services.ts",
    "requireSupportHubAccess",
  ],
  [
    "runWithSupportHubTenant",
    "packages/api/src/admin/support-hub/request-context.ts",
    "withSupportHubAccess",
  ],
  [
    "runWithOperationResources",
    "packages/api/src/shared/with-operation.ts",
    "withOperation",
  ],
  ["runWithMediaReads", "packages/api/src/media/route.ts", "readMediaVariant"],
  [
    "runWithOwnMediaUploads",
    "packages/api/src/media/own-upload.ts",
    "issueSignedUpload",
  ],
] as const;

const published = new Map<string, readonly string[]>([
  ["createAuthContextReader", ["@asym/auth", "@asym/auth/context"]],
  ["createTenantServerReader", ["@asym/auth/tenant-server"]],
  ["runWithMediaReads", ["@asym/api/media/route"]],
  ["runWithOwnMediaUploads", ["@asym/api/media/own-upload"]],
]);

type Form = {
  form: string;
  area: string;
  extension: string;
  write: (name: string, from: string) => string;
};

const forms: readonly Form[] = [
  {
    form: "a named import",
    area: "apps/admin/lib",
    extension: ".ts",
    write: (name, from) =>
      `import { ${name} } from "${from}";\n\nexport const seam = ${name};\n`,
  },
  {
    form: "a renamed import",
    area: "apps/missionary/app/api/probe",
    extension: ".ts",
    write: (name, from) =>
      `import { ${name} as seam } from "${from}";\n\nexport { seam };\n`,
  },
  {
    form: "a re-export",
    area: "packages/lib",
    extension: ".ts",
    write: (name, from) => `export { ${name} } from "${from}";\n`,
  },
  {
    form: "a renamed re-export",
    area: "packages/api/src/probe",
    extension: ".ts",
    write: (name, from) => `export { ${name} as seam } from "${from}";\n`,
  },
  {
    form: "a namespace import and member access",
    area: "scripts/probe",
    extension: ".ts",
    write: (name, from) =>
      `import * as seams from "${from}";\n\nexport const seam = seams.${name};\n`,
  },
  {
    form: "a namespace import and computed member access",
    area: "tooling/quality",
    extension: ".ts",
    write: (name, from) =>
      `import * as seams from "${from}";\n\nexport const seam = seams["${name}"];\n`,
  },
  {
    form: "a dynamic import with a destructured name",
    area: "apps/donor/lib",
    extension: ".ts",
    write: (name, from) =>
      `export async function load() {\n  const { ${name} } = await import("${from}");\n\n  return ${name};\n}\n`,
  },
  {
    form: "a dynamic import and member access",
    area: "packages/ui/components",
    extension: ".ts",
    write: (name, from) =>
      `export async function load() {\n  return (await import("${from}")).${name};\n}\n`,
  },
  {
    form: "a dynamic import whose callback destructures the name",
    area: "scripts",
    extension: ".mts",
    write: (name, from) =>
      `export const load = () => import("${from}").then(({ ${name} }) => ${name});\n`,
  },
  {
    form: "a require with a destructured name",
    area: "scripts/probe",
    extension: ".cjs",
    write: (name, from) =>
      `const { ${name} } = require("${from}");\n\nmodule.exports = ${name};\n`,
  },
  {
    form: "a require and member access",
    area: "apps/admin/lib",
    extension: ".cjs",
    write: (name, from) => `module.exports = require("${from}").${name};\n`,
  },
  {
    form: "a namespace member used as a JSX element",
    area: "packages/ui/components",
    extension: ".tsx",
    write: (name, from) =>
      `import * as seams from "${from}";\n\nexport const View = () => <seams.${name} />;\n`,
  },
];

const testScopes = [
  "tests/unit/probe.test",
  "tests/helpers/probe",
  "packages/api/tests/unit/probe.test",
  "packages/auth/tests/probe",
  "packages/api/tests/oracles/probe.oracle",
  "apps/factory-console/tests/e2e/probe.spec",
  "apps/admin/__tests__/probe",
  "packages/auth/probe.test",
  "scripts/probe.spec",
  "tooling/quality/probe.test",
];

const relativeTo = (area: string, file: string) => {
  const target = path.posix.relative(area, file.replace(/\.ts$/u, ""));

  return target.startsWith(".") ? target : `./${target}`;
};

type Probe = { file: string; name: string; form: string };

const samples = new Map<string, string>();

function probe(file: string, name: string, form: string, source: string) {
  samples.set(file, source);

  return { file, name, form };
}

const inProduct: Probe[] = seams.flatMap(([name, file], seam) => [
  ...forms.map(({ form, area, extension, write }, index) =>
    probe(
      `${area}/seam-${seam}-form-${index}${extension}`,
      name,
      form,
      write(name, relativeTo(area, file)),
    ),
  ),
  ...(published.get(name) ?? []).map((specifier, index) =>
    probe(
      `apps/admin/lib/seam-${seam}-package-${index}.ts`,
      name,
      `a named import from ${specifier}`,
      `import { ${name} } from "${specifier}";\n\nexport const seam = ${name};\n`,
    ),
  ),
  probe(
    `${path.posix.dirname(file)}/seam-${seam}-same-package.ts`,
    name,
    "a relative import beside its defining file",
    `import { ${name} } from "${relativeTo(path.posix.dirname(file), file)}";\n\nexport const seam = ${name};\n`,
  ),
]);

const inTests: Probe[] = seams.flatMap(([name, file], seam) => [
  ...testScopes.map((scope, index) =>
    probe(
      `${scope.replace("probe", `seam-${seam}-scope-${index}`)}.ts`,
      name,
      "a named import",
      `import { ${name} } from "${relativeTo(path.posix.dirname(scope), file)}";\n\nexport const seam = ${name};\n`,
    ),
  ),
  ...forms.map(({ form, extension, write }, index) =>
    probe(
      `packages/api/tests/unit/seam-${seam}-form-${index}.test${extension}`,
      name,
      form,
      write(name, relativeTo("packages/api/tests/unit", file)),
    ),
  ),
]);

const crossing = "packages/auth/tenant-server.ts";

const inDefiningFiles: Probe[] = seams.map(([name, file]) =>
  probe(
    file,
    name,
    "its own definition, destructuring, export and member access",
    `${
      file === crossing
        ? 'import { createAuthContextReader } from "./context";\n\nexport const reader = createAuthContextReader;\n\n'
        : ""
    }const seams = { ${name}: () => 1 };\nconst { ${name} } = seams;\n\nexport { ${name} };\nexport const again = seams.${name};\n`,
  ),
);

const unseen: Probe[] = [
  probe(
    "apps/admin/lib/seam-unseen-0.ts",
    "createAuthContextReader",
    "a name built at run time",
    'import * as context from "@asym/auth/context";\n\nconst name = ["create", "AuthContextReader"].join("");\nconst members: Record<string, unknown> = context;\n\nexport const seam = Reflect.get(context, name);\nexport const again = members[name];\n',
  ),
  probe(
    "apps/admin/lib/seam-unseen-1.ts",
    "createAuthContextReader",
    "a type-only position",
    'export type Seam =\n  typeof import("@asym/auth/context").createAuthContextReader;\n',
  ),
  probe(
    "apps/admin/lib/seam-unseen-2.ts",
    "createAuthContextReader",
    "an export of everything",
    'export * from "@asym/auth/context";\n',
  ),
];

let directory = "";
let findings: ReturnType<typeof lintSamples> = [];

const hitsAt = (file: string) =>
  findings
    .filter((row) => row.filename === file && row.code === code)
    .map((row) => [row.message, row.help ?? ""].join(" "));

beforeAll(() => {
  directory = policyFixture();
  findings = lintSamples(directory, samples, 1);
}, timeout);

afterAll(() => {
  if (directory) {
    removeFixture(tmpdir(), directory);
  }
});

test("lists exactly the seven test seams with the file that defines each", () => {
  expect(testSeams.map(({ name, file }) => [name, file])).toEqual(
    seams.map(([name, file]) => [name, file]),
  );
});

test.each(seams)(
  "%s is still exported as a function by %s",
  async (name, file) => {
    const loaded: unknown = await import(path.join(root, file));

    expect(loaded).toHaveProperty(name, expect.any(Function));
  },
);

test("turns the rule on in one block for apps, packages, scripts and tooling outside the test paths, and no other block sets it", () => {
  const blocks = (config.overrides ?? []).filter(
    (override) => override.rules?.[rule] !== undefined,
  );

  expect(blocks).toEqual([
    {
      files: ["apps", "packages", "scripts", "tooling"].map(
        (area) => `${area}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`,
      ),
      excludeFiles: ["**/tests/**", "**/__tests__/**", "**/*.{test,spec}.*"],
      rules: { [rule]: "error" },
    },
  ]);
  expect(config).not.toHaveProperty("rules");
});

test.each(inProduct)(
  "reports $form of $name in the product file $file, naming the function and what production uses",
  ({ file, name }) => {
    const replacement =
      seams.find((seam) => seam[0] === name)?.[2] ?? "an unlisted seam";

    const hits = hitsAt(file);

    expect(hits.length).toBeGreaterThan(0);
    expect(
      hits.filter(
        (hit) =>
          !hit.includes(`Only tests may use ${name}:`) ||
          !hit.includes("Production uses ") ||
          !hit.includes(replacement),
      ),
    ).toEqual([]);
  },
);

test.each(inTests)(
  "does not report $form of $name in the test file $file",
  ({ file }) => {
    expect(hitsAt(file)).toEqual([]);
  },
);

test.each(inDefiningFiles)(
  "does not report $form of $name in $file, the file that defines it",
  ({ file, name }) => {
    expect(hitsAt(file).filter((hit) => hit.includes(name))).toEqual([]);
  },
);

test("still reports another seam in a defining file", () => {
  const hits = hitsAt(crossing);

  expect(hits.length).toBeGreaterThan(0);
  expect(
    hits.filter(
      (hit) => !hit.includes("Only tests may use createAuthContextReader:"),
    ),
  ).toEqual([]);
});

test.each(unseen)(
  "does not see $form of $name in the product file $file, which the rulebook leaves to review",
  ({ file }) => {
    expect(hitsAt(file)).toEqual([]);
  },
);

test("reports nowhere but the product probes and the crossing in a defining file", () => {
  const expected = new Set([...inProduct.map((row) => row.file), crossing]);

  expect(
    findings.filter((row) => row.code === code && !expected.has(row.filename)),
  ).toEqual([]);
});
