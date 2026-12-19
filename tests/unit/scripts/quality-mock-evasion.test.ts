import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  lintSamples,
  policyFixture,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

describe("MK-1 module mock evasion rules", () => {
  let directory = "";

  beforeAll(() => {
    directory = policyFixture();
  }, timeout);

  afterAll(() => {
    if (directory) {
      removeFixture(tmpdir(), directory);
    }
  });

  it(
    "rejects aliased vi, namespace vitest, namespace spyOn, and restricted vi methods",
    () => {
      const samples = new Map<string, string>([
        [
          "tests/unit/mk1-evasion-alias.test.ts",
          `import { expect, test, vi, vi as renamedVi } from "vitest";

renamedVi.mock("./target");

vi["mock"]("./target");

const alias = vi;
const transitive = alias;
const { doMock } = vi;
const extracted = vi.mock;

function deferredInstall() {
  laterAlias.doMock("./target");
}

const laterAlias = vi;

test("evades via aliases", () => {
  let destructured: typeof vi.doMock = () => vi;
  ({ doMock: destructured } = vi);
  alias.mock("./target");
  transitive["doMock"]("./target");
  doMock("./target");
  extracted("./target");
  (0, vi.doMock)("./target");
  (0, vi).doMock("./target");
  vi.doMock.call(null, "./target");
  destructured("./target");
  deferredInstall();
  expect(true).toBe(true);
});
`,
        ],
        [
          "tests/unit/mk1-evasion-vitest-ns.test.ts",
          `import * as testApi from "vitest";

const { vi: renamed } = testApi;

testApi.test("evades via vitest namespace", async () => {
  testApi.vi.mock("./target");
  renamed.doMock("./target");
  const dynamicVitest = await import("vitest");
  dynamicVitest.vi.mock("./target");
  await import("vitest").then(({ vi: promisedVi }) => promisedVi.doMock("./target"));
  await import("vitest").then(({ vi: { doMock: promisedDoMock } }) => promisedDoMock("./target"));
  testApi.expect(true).toBe(true);
});
`,
        ],
        [
          "tests/unit/mk1-evasion-spy-ns.test.ts",
          `import * as subject from "./subject";
import * as testApi from "vitest";
import { expect, test, vi } from "vitest";

const aliasedSubject = subject;
const { spyOn } = vi;

test("evades via module namespace spyOn", async () => {
  vi.spyOn(subject, "run");
  vi.spyOn(aliasedSubject, "run");
  testApi.vi.spyOn(subject, "run");
  spyOn(subject, "run");
  const dynamic = await import("./subject");
  vi.spyOn(dynamic, "run");
  const actual = await vi.importActual("./subject");
  vi.spyOn(actual, "run");
  await import("./subject").then((mod) => vi.spyOn(mod, "run"));
  let outerTarget = subject;

  function resetLater() {
    outerTarget = { run: () => 0 };
  }

  vi.spyOn(outerTarget, "run");
  resetLater();
  expect(true).toBe(true);
});
`,
        ],
        [
          "tests/unit/mk1-helper-evasion.ts",
          `import * as subject from "./subject";
import { vi } from "vitest";

export function evadeInHelper() {
  const alias = vi;
  alias.doMock("./target");
  vi.spyOn(subject, "run");
}
`,
        ],
        [
          "tests/setup/mk1-setup-evasion.ts",
          `import * as subject from "./subject";
import { vi } from "vitest";

export function evadeInSetup() {
  const alias = vi;
  alias.doMock("./target");
  vi.spyOn(subject, "run");
}
`,
        ],
        [
          "tests/unit/mk1-restricted-methods.test.ts",
          `import { expect, test, vi } from "vitest";

vi.unmock("./target");

test("uses denied vi mock methods", async () => {
  vi.mockObject({ run: () => 1 });
  await vi.importMock("./target");
  expect(true).toBe(true);
});
`,
        ],
      ]);

      const diagnostics = lintSamples(directory, samples, 1);

      const byFile = (file: string) =>
        diagnostics
          .filter((row) => row.filename === file)
          .map((row) => row.code);

      const placedInFile = (file: string) =>
        diagnostics
          .filter((row) => row.filename === file)
          .map((row) =>
            [
              ...row.labels.map(({ span }) => `${span.line}:${span.column}`),
              row.code,
            ].join(" "),
          )
          .toSorted((left, right) =>
            left.localeCompare(right, "en", { numeric: true }),
          );

      expect(placedInFile("tests/unit/mk1-evasion-alias.test.ts")).toEqual([
        "3:1 anti-slop(no-module-mocking)",
        "3:1 core-testing(no-mock-evasion)",
        "5:1 anti-slop(no-module-mocking)",
        "5:1 core-testing(no-mock-evasion)",
        "13:3 core-testing(no-mock-evasion)",
        "21:3 core-testing(no-mock-evasion)",
        "22:3 core-testing(no-mock-evasion)",
        "23:3 core-testing(no-mock-evasion)",
        "24:3 core-testing(no-mock-evasion)",
        "25:3 core-testing(no-mock-evasion)",
        "26:3 core-testing(no-mock-evasion)",
        "27:3 core-testing(no-mock-evasion)",
        "28:3 core-testing(no-mock-evasion)",
      ]);

      expect(byFile("tests/unit/mk1-evasion-vitest-ns.test.ts")).toEqual([
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
      ]);

      expect(byFile("tests/unit/mk1-evasion-spy-ns.test.ts")).toEqual([
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
      ]);

      expect(byFile("tests/unit/mk1-helper-evasion.ts")).toEqual([
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
      ]);

      expect(byFile("tests/setup/mk1-setup-evasion.ts")).toEqual([
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
      ]);

      expect(byFile("tests/unit/mk1-restricted-methods.test.ts")).toEqual([
        "vitest(no-restricted-vi-methods)",
        "vitest(no-restricted-vi-methods)",
        "vitest(no-restricted-vi-methods)",
      ]);
    },
    timeout,
  );

  it(
    "rejects the vitest export when it is renamed, aliased or read from a namespace",
    () => {
      const diagnostics = lintSamples(
        directory,
        new Map([
          [
            "tests/unit/mk1-vitest-export-evasion.ts",
            `import * as testApi from "vitest";
import { vitest, vitest as renamed } from "vitest";

const alias = vitest;

export function evadeThroughVitest() {
  renamed.mock("./target");
  alias.doMock("./target");
  testApi.vitest.mock("./target");
}
`,
          ],
        ]),
        1,
      );

      expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
        "core-testing(no-mock-evasion)",
      ]);
    },
    timeout,
  );

  it(
    "rejects each aliased, computed or namespace form it reads as a call when the call is written with new",
    () => {
      const samples = new Map<string, string>([
        [
          "tests/unit/mk1-new-alias.test.ts",
          `import { expect, test, vi, vi as renamedVi } from "vitest";

new renamedVi.mock("./target");

new vi["mock"]("./target");

const alias = vi;
const transitive = alias;
const { doMock } = vi;
const extracted = vi.mock;

function deferredInstall() {
  new laterAlias.doMock("./target");
}

const laterAlias = vi;

test("evades via aliases with new", () => {
  let destructured: typeof vi.doMock = () => vi;
  ({ doMock: destructured } = vi);
  new alias.mock("./target");
  new transitive["doMock"]("./target");
  new doMock("./target");
  new extracted("./target");
  new (0, vi.doMock)("./target");
  new (0, vi).doMock("./target");
  new vi.doMock.call(null, "./target");
  new destructured("./target");
  deferredInstall();
  expect(true).toBe(true);
});
`,
        ],
        [
          "tests/unit/mk1-new-vitest-ns.test.ts",
          `import * as testApi from "vitest";

const { vi: renamed } = testApi;

testApi.test("evades via vitest namespace with new", async () => {
  new testApi.vi.mock("./target");
  new renamed.doMock("./target");
  const dynamicVitest = await import("vitest");
  new dynamicVitest.vi.mock("./target");
  await import("vitest").then(({ vi: promisedVi }) => new promisedVi.doMock("./target"));
  await import("vitest").then(({ vi: { doMock: promisedDoMock } }) => new promisedDoMock("./target"));
  testApi.expect(true).toBe(true);
});
`,
        ],
        [
          "tests/unit/mk1-new-spy-ns.test.ts",
          `import * as subject from "./subject";
import * as testApi from "vitest";
import { expect, test, vi } from "vitest";

const aliasedSubject = subject;
const { spyOn } = vi;

test("evades via module namespace spyOn with new", async () => {
  new vi.spyOn(subject, "run");
  new vi.spyOn(aliasedSubject, "run");
  new testApi.vi.spyOn(subject, "run");
  new spyOn(subject, "run");
  const dynamic = await import("./subject");
  new vi.spyOn(dynamic, "run");
  const actual = await vi.importActual("./subject");
  new vi.spyOn(actual, "run");
  await import("./subject").then((mod) => new vi.spyOn(mod, "run"));
  let outerTarget = subject;

  function resetLater() {
    outerTarget = { run: () => 0 };
  }

  new vi.spyOn(outerTarget, "run");
  resetLater();
  expect(true).toBe(true);
});
`,
        ],
        [
          "tests/unit/mk1-new-vitest-export.ts",
          `import * as testApi from "vitest";
import { vitest, vitest as renamed } from "vitest";

const alias = vitest;

export function evadeThroughVitest() {
  new renamed.mock("./target");
  new alias.doMock("./target");
  new testApi.vitest.mock("./target");
}
`,
        ],
      ]);

      const diagnostics = lintSamples(directory, samples, 1);

      const aliased = "aliased or destructured";
      const framework = "namespace import of vitest";
      const spy = "namespace import with spyOn";

      const reasons = (file: string) =>
        diagnostics
          .filter(
            (row) =>
              row.filename === file &&
              row.code === "core-testing(no-mock-evasion)",
          )
          .map(
            (row) =>
              [aliased, framework, spy].find((reason) =>
                row.message.includes(reason),
              ) ?? row.message,
          );

      expect(reasons("tests/unit/mk1-new-alias.test.ts")).toEqual(
        Array.from({ length: 11 }, () => aliased),
      );
      expect(reasons("tests/unit/mk1-new-vitest-ns.test.ts")).toEqual([
        framework,
        aliased,
        framework,
        aliased,
        aliased,
      ]);
      expect(reasons("tests/unit/mk1-new-spy-ns.test.ts")).toEqual(
        Array.from({ length: 8 }, () => spy),
      );
      expect(reasons("tests/unit/mk1-new-vitest-export.ts")).toEqual([
        aliased,
        aliased,
        framework,
      ]);
    },
    timeout,
  );

  it(
    "rejects an aliased vi in the helper trees the module mock gate reads, where Oxlint does not ignore the path",
    () => {
      const evasion = `import { vi } from "vitest";

export function evadeInHelper() {
  const alias = vi;
  alias.doMock("./target");
}
`;

      const files = [
        "tests/fixtures/mk1-fixture-evasion.ts",
        "tests/mocks/mk1-mocks-evasion.ts",
        "tests/e2e/mk1-e2e-evasion.spec.ts",
        "packages/api/tests/fixtures/mk1-api-evasion.ts",
        "packages/auth/tests/fixtures/mk1-auth-evasion.ts",
        "__mocks__/mk1-root-evasion.ts",
        "packages/ui/src/__mocks__/mk1-ui-evasion.ts",
      ];

      const diagnostics = lintSamples(
        directory,
        new Map(files.map((file) => [file, evasion])),
        1,
      );

      expect(
        files.map((file) =>
          diagnostics
            .filter((row) => row.filename === file)
            .map((row) => row.code),
        ),
      ).toEqual(files.map(() => ["core-testing(no-mock-evasion)"]));
    },
    timeout,
  );

  it(
    "accepts clean spies on objects and globals, normal namespace calls, and shadowed bindings",
    () => {
      const samples = new Map<string, string>([
        [
          "tests/unit/mk1-clean-spies.test.ts",
          `import * as subject from "./subject";
import { expect, test, vi } from "vitest";

test("allows legitimate spies and namespace usage", () => {
  const local = { run: () => 1, mock: (_name: string) => undefined };
  const log = vi.spyOn(console, "error").mockReturnValue(undefined);
  const run = vi.spyOn(local, "run");
  let target = subject;
  target = local;
  const reassigned = vi.spyOn(target, "run");

  local.mock("not-vitest");
  expect(subject).toBeTypeOf("object");
  expect(local.run()).toBe(1);
  expect(log).toBeDefined();
  expect(run).toHaveBeenCalledOnce();
  expect(reassigned).toBeDefined();
});
`,
        ],
      ]);

      const diagnostics = lintSamples(directory, samples, 0);

      expect(diagnostics).toEqual([]);

      const shadowed = lintSamples(
        directory,
        new Map([
          [
            "tests/unit/mk1-shadowed-bindings.test.ts",
            `import * as subject from "./subject";
import { expect, test, vi } from "vitest";

function helper(vi: { mock: (target: string) => void }) {
  vi.mock("./shadowed");
}

function spyShadowed(subject: { run: () => number }) {
  return vi.spyOn(subject, "run");
}

test("distinguishes local parameters from imported bindings", () => {
  const local = { run: () => 1, mock: (_name: string) => undefined };
  const shadowed = spyShadowed(local);
  helper(local);
  expect(subject).toBeTypeOf("object");
  expect(shadowed).toBeDefined();
});
`,
          ],
        ]),
        1,
      );

      expect(shadowed.map((diagnostic) => diagnostic.code)).toEqual([
        "eslint(no-shadow)",
        "eslint(no-shadow)",
      ]);
    },
    timeout,
  );

  it(
    "deletes an inherited STRIPE_SECRET_KEY in tests/setup/unit-env.ts",
    () => {
      const result = spawnSync(
        process.execPath,
        [
          path.join(root, "node_modules/vitest/vitest.mjs"),
          "run",
          "tests/unit/unit-test-harness.test.ts",
          "-t",
          "clears STRIPE_SECRET_KEY in unit-env setup",
        ],
        {
          cwd: root,
          encoding: "utf-8",
          timeout: timeout - 10_000,
          env: {
            ...process.env,
            STRIPE_SECRET_KEY: "sk_test_mk1_probe_should_be_deleted",
          },
        },
      );

      if (result.error) {
        throw result.error;
      }

      expect(result.status).toBe(0);
      expect(stripVTControlCharacters(result.stdout)).toMatch(
        /Tests\s+1 passed\b/,
      );
    },
    timeout,
  );
});
