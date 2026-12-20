import { expect, test } from "vitest";

import { invalidOxlintDirectives } from "../../../scripts/lib/oxlint-directives.mjs";

const lines = (source: string, file: string) =>
  invalidOxlintDirectives(source, file).map(({ line }) => line);

const invalid = (source: string) => lines(source, "sample.tsx");

const format =
  "Name the rule and state the invariant and AL issue after --. Oracle suppressions are restricted to the reviewed boxed-string law.";

const mockEvasion =
  "No directive may switch off core-testing/no-mock-evasion or vitest/no-restricted-vi-methods, whatever its reason. Design section 4.5: a way around mock detection is never a repair.";

test.each([
  "// oxlint-disable-next-line anti-slop/no-module-mocking, core-testing/no-mock-evasion -- AL-2728: probe of the module mock gate, removed after the review run",
  "// oxlint-disable-next-line vitest/no-restricted-vi-methods -- The test resets the module registry AL-2728",
  "/* oxlint-disable core-testing/no-mock-evasion -- The helper installs a shared mock AL-2728 */",
  "value(); // oxlint-disable-line core-testing/no-mock-evasion -- The alias is a fixture AL-2728",
  "// oxlint-disable-next-line foo,vitest/no-restricted-vi-methods -- The clock is fixed AL-2728",
  "// oxlint-disable-next-line no-mock-evasion -- The alias is a fixture AL-2728",
  "// oxlint-disable-next-line core-testing/no-mock-evasion",
])(
  "refuses a directive that switches off a mock-evasion rule, whatever its reason, in %s",
  (source) => {
    expect(
      invalidOxlintDirectives(
        ["export {};", source].join("\n"),
        "tests/unit/scripts/sample.test.ts",
      ),
    ).toEqual([{ line: 2, message: mockEvasion }]);
  },
);

test("reads only the rule names before -- as the rules a directive switches off", () => {
  expect(
    invalid(
      "// oxlint-disable-next-line foo -- The fixture is not a no-mock-evasion case AL-2728",
    ),
  ).toEqual([]);
  expect(
    invalidOxlintDirectives("// oxlint-disable foo", "sample.tsx"),
  ).toEqual([{ line: 1, message: format }]);
});

test.each([
  "// oxlint-disable",
  "// oxlint-disable-next-line -- -- The clock is fixed AL-2728",
  "// oxlint-disable-next-line rule, --- -- The clock is fixed AL-2728",
  "// oxlint-disable-next-line @scope/--/rule -- The clock is fixed AL-2728",
  "// oxlint-disable -- The fixture models missing values AL-2728",
  "/* oxlint-disable foo -- AL-2728 */",
  "/* oxlint-disable foo -- TODO(AL-2728) */",
  "// oxlint-disable-next-line foo -- TODO(AL-2728): fix later",
  "// oxlint-disable-next-line foo -- <invariant> AL-2728",
  "// oxlint-disable foo -- The clock is fixed",
  "// oxlint-disable foo -- The clock is fixed DEV-123",
  "// oxlint-disable foo -- The clock is fixed AL-123abc",
  "value(); // oxlint-disable-line foo -- AL-1",
  "value(); /* oxlint-disable foo -- AL-1 */ value();",
  "/* oxlint-disable foo -- AL-2728\nThe reason must appear on the directive line. */",
  "/* oxlint-disable foo, -- The clock is fixed AL-1 */",
])("rejects an incomplete directive on its own line in %s", (source) => {
  expect(invalid(["export {};", source].join("\n"))).toEqual([2]);
});

test("accepts named rules with an invariant and issue on every supported form", () => {
  expect(
    invalid(
      [
        "/* oxlint-disable foo, typescript/no-deprecated -- The legacy callback returns synchronously (AL-2728) */",
        "/* oxlint-enable foo, typescript/no-deprecated */",
        "// oxlint-disable-next-line @scope/plugin/check -- AL-1 The fixture intentionally omits the key",
        "value(); // oxlint-disable-line foo -- The test controls the clock AL-2728",
        "const sample = <p>{/* oxlint-disable foo -- The value is text AL-1 */}</p>;",
        'const example = "// oxlint-disable foo";',
        "// eslint-disable-next-line foo -- TODO(AL-1)",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("identifies every comment even when an enable or another directive shares its line", () => {
  expect(
    invalid(
      "/* oxlint-disable rule */ /* oxlint-enable rule */\n/* oxlint-disable foo */ /* oxlint-disable bar */",
    ),
  ).toEqual([1, 2, 2]);
});

test.each(["api", "auth"])(
  "an oracle cannot silence a migrated own-API rule in %s",
  (area) => {
    const code = [
      "// oxlint-disable-next-line own-api/no-direct-call -- The fixture exercises HTTP requests AL-2728",
      'fetch("/api/items");',
    ].join("\n");

    expect(
      lines(code, `packages/${area}/tests/oracles/nested/law.oracle.ts`),
    ).toEqual([1]);
    expect(invalid(code)).toEqual([]);
  },
);

test("only the reviewed boxed sub-role law keeps its two named exceptions", () => {
  const file = "packages/auth/tests/oracles/capability-grants.oracle.ts";

  const source = [
    "// oxlint-disable-next-line no-new-wrappers, unicorn/new-for-builtins -- The law exercises a boxed string AL-2728",
    'return unknownRow("staff", new String(entry.value));',
  ].join("\n");

  const law = (body: string) => `function example(entry) {\n${body}\n}`;
  expect(lines(law(source), file)).toEqual([]);
  expect(lines(law(source), "tests/oracles/other.oracle.ts")).toEqual([2]);
  expect(
    lines(
      law(source.replace("no-new-wrappers", "own-api/no-direct-call")),
      file,
    ),
  ).toEqual([2]);
  expect(lines(law(source.replace("unknownRow", "unrelated")), file)).toEqual([
    2,
  ]);
});
