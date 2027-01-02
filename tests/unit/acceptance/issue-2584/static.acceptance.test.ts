import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";

import { DOMAIN } from "../shared/phase-30-sources";
import {
  expectRealstackStep,
  migrationJobs,
  stepTestPaths,
} from "../shared/realstack-step";

const sourceOf = (file: string) => readFileSync(DOMAIN + file, "utf-8");

const readers = (match: RegExp) =>
  readdirSync(DOMAIN)
    .filter((file) => file.endsWith(".ts"))
    .filter((file) => match.test(sourceOf(file)));

const download = sourceOf("results-download.ts");

test("#2584 only the two downloads write files, and both with the shared encoders", () => {
  expect(readers(/from "@asym\/lib\/xlsx"/u)).toEqual([
    "results-download.ts",
    "row-download.ts",
  ]);
  expect(readers(/from "@asym\/lib\/csv"/u)).toEqual(["results-download.ts"]);
  expect(download).not.toMatch(
    /startsFormula|quotePrefix|inlineStr|trigger|\.replace(?:All)?\(/iu,
  );
  expect(readers(/new Set\(\[?\s*"="/u)).toEqual([]);
});

test("#2584 keeps no copy and tells logs and traces nothing about a row", () => {
  expect(
    readers(
      /\.rpc\(|\.from\(|storage|bucket|custody|console|capture|createTelemetry|headers|host/iu,
    ),
  ).not.toEqual(
    expect.arrayContaining([
      expect.stringMatching(/^(?:results|row)-download/u),
    ]),
  );

  const [, facts = ""] =
    /audit\.record\(\{[\s\S]*?facts: (\{[^}]*\})/u.exec(download) ?? [];

  expect(facts).toBe("{ rowCount, planRevision, requestId: operationId }");
  expect(download.match(/audit\.record\(/gu)).toHaveLength(1);
});

test("#2584 asks for no fresh proof within the budget and connects no owner", () => {
  const routes = sourceOf("import-routes.ts");

  const route = routes.slice(
    routes.indexOf("export const downloadResults"),
    routes.indexOf("export const editRows"),
  );

  expect(route).toContain("loadFieldPolicies({");
  expect(route).not.toContain("freshProof");
  expect(sourceOf("import-owners.ts")).toContain(
    "export const LIVE_IMPORT_OWNERS: ImportOwners | undefined = undefined;",
  );
});

test.each([
  "tests/unit/acceptance/issue-2580/people.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2567/after-confirm.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2584/download.realstack.acceptance.test.ts",
])("#2584 runs %s on a real database in migrate", (file) => {
  const owners = migrationJobs()
    .flatMap((job) => job.steps ?? [])
    .filter((step) => stepTestPaths(step).includes(file));

  expect(owners).toHaveLength(1);
  expectRealstackStep(
    owners[0]?.name ?? "",
    [file],
    { TENANT_GUARD_IT_ADMIN_DATABASE_URL: `\${{ env.DATABASE_URL }}` },
    { oneFileAtATime: true },
  );
});
