import { spawn } from "node:child_process";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildDocumentPurposeCatalogManifest,
  getDocumentPurposeCatalogDigest,
} from "../../../../packages/api/src/generated-documents/purpose-catalog";
import { DOCUMENT_PURPOSE_CATALOG } from "../../../../packages/api/src/generated-documents/purpose-catalog/catalog";
import {
  DIGEST_TEST_FILE,
  hexDigestLiterals,
  leafPaths,
  mutatedLeaf,
  PURPOSE_ID,
  readRepoFile,
  REPO_ROOT,
  withLeaf,
} from "./catalog-scan";

const LEAF_TEST =
  "criterion 1: every one-leaf mutation of every entry moves the public-seam digest away from the pinned literal";

const MUTATION_CONFIG = path.join(
  REPO_ROOT,
  "tests/unit/acceptance/issue-2068/mutation/vitest.mutation.config.mts",
);

const VITEST_CLI = path.join(REPO_ROOT, "node_modules/vitest/vitest.mjs");

function pinnedLiterals(): string[] {
  return [...new Set(hexDigestLiterals(readRepoFile(DIGEST_TEST_FILE)))];
}

function livePin(): string | undefined {
  const live = getDocumentPurposeCatalogDigest();

  return pinnedLiterals().find((literal) => literal === live);
}

interface ChildRun {
  status: number | null;
  output: string;
}

function runDigestTest(
  env: Record<string, string>,
  filters = [DIGEST_TEST_FILE],
): Promise<ChildRun> {
  const childEnv: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(VITEST|TINYPOOL)/.test(key)) {
      childEnv[key] = value;
    }
  }

  Object.assign(childEnv, env, { CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" });

  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        VITEST_CLI,
        "run",
        "--config",
        MUTATION_CONFIG,
        "--no-fsModuleCache",
        "--no-cache",
        "--maxWorkers=1",
        ...filters,
      ],
      { cwd: REPO_ROOT, env: childEnv },
    );

    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, output }));
  });
}

describe("issue #2068 done criterion 1: the literal pin", () => {
  it('criterion 1: "The new test asserts a literal 64-character hex digest" equal to the live digest at both seams', () => {
    const live = getDocumentPurposeCatalogDigest();
    expect(live).toMatch(/^[0-9a-f]{64}$/);
    expect(buildDocumentPurposeCatalogManifest().digest).toBe(live);
    expect(
      pinnedLiterals(),
      `${DIGEST_TEST_FILE} has no quoted 64-character hex literal equal to the live catalog digest ${live}`,
    ).toContain(live);
  });

  it('criterion 1: the pin is asserted "at both seams" (the test names getDocumentPurposeCatalogDigest and buildDocumentPurposeCatalogManifest)', () => {
    const source = readRepoFile(DIGEST_TEST_FILE);
    expect(source).toMatch(/\bgetDocumentPurposeCatalogDigest\s*\(/);
    expect(source).toMatch(/\bbuildDocumentPurposeCatalogManifest\s*\(/);
    expect(livePin(), "no live digest pin found").toBeDefined();
  });
});

describe('issue #2068 done criterion 1: "Changing any one field of any entry ... makes it fail"', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it(
    LEAF_TEST,
    async () => {
      const sweep = process.env.ACC_2068_SWEEP_PIN;
      const pin = sweep ?? livePin();
      expect(
        pin,
        `${DIGEST_TEST_FILE} has no literal pin equal to the live digest`,
      ).toBeDefined();

      if (!pin || !pinnedLiterals().includes(pin)) {
        throw new Error("Missing catalog pin");
      }

      if (!sweep) {
        const run = await runDigestTest(
          {
            ACC_2068_MUTANT_MODULE: "./catalog",
            ACC_2068_MUTANT_PURPOSE: PURPOSE_ID,
            ACC_2068_MUTANT_PATH: JSON.stringify([
              "approved_data_view",
              "view_version",
            ]),
            ACC_2068_SWEEP_PIN: pin,
          },
          [
            import.meta.filename,
            "-t",
            LEAF_TEST,
            "--reporter=verbose",
            "--hideSkippedTests",
          ],
        );

        if (run.status !== 0 || !run.output.includes(LEAF_TEST)) {
          throw new Error(`Catalog sweep failed:\n${run.output}`);
        }

        return;
      }

      const catalog = DOCUMENT_PURPOSE_CATALOG;
      const survivors: string[] = [];
      let checked = 0;

      for (const [purposeId, entry] of Object.entries(catalog)) {
        for (const leaf of leafPaths(entry)) {
          vi.stubEnv("ACC_2068_MUTANT_PURPOSE", purposeId);
          vi.stubEnv("ACC_2068_MUTANT_PATH", JSON.stringify(leaf.path));
          vi.resetModules();

          const serialization =
            await import("../../../../packages/api/src/generated-documents/purpose-catalog/serialization");

          const digest = serialization.getDocumentPurposeCatalogDigest();

          const manifest = serialization.buildDocumentPurposeCatalogManifest();
          const manifestDigest = manifest.digest;
          expect(manifest.entries).toContainEqual(
            withLeaf(entry, leaf.path, mutatedLeaf(leaf.value)),
          );

          if (digest === pin || manifestDigest === pin) {
            survivors.push(`${purposeId} ${leaf.path.join(".")}`);
          }

          checked += 1;
        }
      }

      expect(checked).toBeGreaterThan(100);
      expect(
        survivors,
        `one-field mutations that keep the pinned digest:\n${survivors.join("\n")}`,
      ).toEqual([]);
    },
    120_000,
  );
});

describe('issue #2068 done criterion 1: the pinned test "fail[s]" on a one-field or serializer change', () => {
  const catalogLeaves: { label: string; purpose: string; leaf: string[] }[] = [
    {
      label: `${PURPOSE_ID} approved_data_view.view_version`,
      purpose: PURPOSE_ID,
      leaf: ["approved_data_view", "view_version"],
    },
    {
      label: "us.qcd.acknowledgment@1 forbidden_facts.deny_set_version",
      purpose: "us.qcd.acknowledgment@1",
      leaf: ["forbidden_facts", "deny_set_version"],
    },
    {
      label: "custom.business_document@1 access_policy.portal",
      purpose: "custom.business_document@1",
      leaf: ["access_policy", "portal"],
    },
  ];

  const serializerMutations = [
    "canonical_order",
    "serializer_version_bump",
    "serializer_version_export",
    "manifest_schema_version",
    "manifest_algorithm",
  ];

  it("control: the pinned digest test passes with no mutation", async () => {
    const run = await runDigestTest({});
    expect(run.status, run.output).toBe(0);
  }, 120_000);

  it.each(catalogLeaves)(
    "criterion 1: changing one field ($label) makes the pinned digest test fail",
    async ({ label, purpose, leaf }) => {
      const run = await runDigestTest({
        ACC_2068_MUTANT_MODULE: "./catalog",
        ACC_2068_MUTANT_PURPOSE: purpose,
        ACC_2068_MUTANT_PATH: JSON.stringify(leaf),
      });

      expect(
        run.status,
        `${DIGEST_TEST_FILE} still passes under mutation "${label}", so the pin does not catch it`,
      ).not.toBe(0);
      expect(
        run.output,
        `${DIGEST_TEST_FILE} failed under "${label}" but not with an assertion failure:\n${run.output}`,
      ).toMatch(/AssertionError/);
    },
    120_000,
  );

  it.each(serializerMutations)(
    "criterion 1: changing the serializer (%s) makes the pinned digest test fail",
    async (mutation) => {
      const run = await runDigestTest({
        ACC_2068_MUTANT_MODULE: "./serialization",
        ACC_2068_SERIALIZER_MUTATION: mutation,
      });

      expect(
        run.status,
        `${DIGEST_TEST_FILE} still passes under mutation "${mutation}", so the pin does not catch it`,
      ).not.toBe(0);
      expect(
        run.output,
        `${DIGEST_TEST_FILE} failed under "${mutation}" but not with an assertion failure:\n${run.output}`,
      ).toMatch(/AssertionError/);
    },
    120_000,
  );
});
