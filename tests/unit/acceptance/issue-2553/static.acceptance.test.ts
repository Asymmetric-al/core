import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  DOMAIN,
  importsOf,
  parse,
  phase30Files,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";

const CARRIER = `${DOMAIN}acting-person.ts`;
const DECISION_POINT = `${DOMAIN}data-tools-access.ts`;
const JOB_STEP = `${DOMAIN}job-step.ts`;
const REGISTER = "packages/api/src/workflows/chunk-jobs.ts";
const DRIVER = "packages/api/src/workflows/chunk-job.ts";
const NAME = "20270350120000_al2553_chunk_acting_person.sql";
const JOB = `${DOMAIN}people-job.ts`;

const JOB_MARKS = new Set([CARRIER, JOB_STEP, DRIVER]);

const FORBIDDEN = new Set([
  "WORKFLOW_SYSTEM_ACTOR_ID",
  "requireWorkflowAdminClient",
  "getAdminClient",
  "createAdminClient",
]);

const DECISION_NAMES = new Set(["createDataToolsAccess"]);
const TABLE_ACCESS = new Set(["from", "schema", "storage"]);
const BUILT_IN = new Set(["Array", "Buffer", "Object", "Uint8Array"]);

function targetsOf(files: Sources, file: string): string[] {
  return importsOf(files.get(file) ?? "").flatMap(
    (specifier) => resolve(files, file, specifier) ?? [],
  );
}

function jobModules(files: Sources): Set<string> {
  const { modules } = phase30Files(files);

  const jobs = new Set(
    [...modules].filter((file) =>
      targetsOf(files, file).some((target) => JOB_MARKS.has(target)),
    ),
  );

  for (const target of targetsOf(files, REGISTER)) {
    if (modules.has(target)) {
      jobs.add(target);
    }
  }

  for (const file of jobs) {
    for (const target of targetsOf(files, file)) {
      if (modules.has(target)) {
        jobs.add(target);
      }
    }
  }

  jobs.delete(CARRIER);
  jobs.delete(DECISION_POINT);

  return jobs;
}

const nameOf = (node: ts.Node) =>
  ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : "";

function readsATable(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node)) {
    return (
      TABLE_ACCESS.has(node.name.text) && !BUILT_IN.has(nameOf(node.expression))
    );
  }

  if (ts.isElementAccessExpression(node)) {
    return TABLE_ACCESS.has(nameOf(node.argumentExpression));
  }

  return (
    ts.isBindingElement(node) &&
    TABLE_ACCESS.has(nameOf(node.propertyName ?? node.name))
  );
}

function problemsIn(
  files: Sources,
  modules: Iterable<string>,
  isProblem: (node: ts.Node) => boolean,
): string[] {
  return [...modules].filter((file) => {
    let found = false;

    const visit = (node: ts.Node) => {
      found ||= isProblem(node);
      ts.forEachChild(node, visit);
    };

    visit(parse(file, files.get(file) ?? ""));

    return found;
  });
}

const privilegedModules = (files: Sources) =>
  problemsIn(files, phase30Files(files).modules, (node) =>
    FORBIDDEN.has(nameOf(node)),
  );

const jobProblems = (files: Sources) =>
  problemsIn(
    files,
    jobModules(files),
    (node) => DECISION_NAMES.has(nameOf(node)) || readsATable(node),
  );

const CACHE_CALLS = new Set([
  "cache",
  "memoize",
  "unstable_cache",
  "use cache",
  "use cache: private",
  "use cache: remote",
]);

const COLLECTIONS = new Set(["Map", "Set", "WeakMap", "WeakSet", "WeakRef"]);

const isAssignment = (node: ts.Node) =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
  node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

const remembers = (node: ts.Node) =>
  CACHE_CALLS.has(nameOf(node)) ||
  isAssignment(node) ||
  (ts.isNewExpression(node) && COLLECTIONS.has(nameOf(node.expression))) ||
  (ts.isVariableDeclarationList(node) && !node.getText().startsWith("const "));

const sources = repositorySources();

const withFile = (text: string, file = JOB): Sources =>
  new Map([...sources, [file, text]]);

describe("#2553 job steps", () => {
  it("use no system actor and no service-role client of their own", () => {
    expect(privilegedModules(sources)).toEqual([]);
  });

  it.each([
    'import { WORKFLOW_SYSTEM_ACTOR_ID as actor } from "../../workflows/claims";',
    'import { requireWorkflowAdminClient as open } from "../../workflows/admin-client";',
    'import * as admin from "@asym/database/supabase/admin"; admin.getAdminClient();',
    'import * as admin from "@asym/database/supabase/admin"; admin["getAdminClient"]();',
    'const { getAdminClient: open } = await import("@asym/database/supabase/admin");',
  ])("would be found with %s", (text) => {
    expect(privilegedModules(withFile(text))).toEqual([JOB]);
  });

  it("ask the decision point only through the carrier, and read no table", () => {
    expect(jobProblems(sources)).toEqual([]);
  });

  it.each([
    'import { createDataToolsAccess as open } from "./data-tools-access";',
    'const { createDataToolsAccess: open } = await import("./data-tools-access");',
    'await client.from("people").insert(rows);',
    'await client["from"]("people").insert(rows);',
    "const { from } = client;",
    "const { from: table } = client;",
    'await client.schema("private").rpc("x");',
  ])("would be found in a job that holds %s", (text) => {
    expect(
      jobProblems(
        withFile(
          `import { createActingPersonCarrier } from "./acting-person";\n${text}`,
        ),
      ),
    ).toEqual([JOB]);
  });

  it("are followed into the files a registered job uses", () => {
    const helper = `${DOMAIN}people-rows.ts`;

    const files = new Map([
      ...sources,
      [
        REGISTER,
        'import { job } from "../admin/imports-migration/people-job";',
      ],
      [JOB, 'export { job } from "./people-rows";'],
      [helper, 'export const job = await client.from("people").select();'],
    ]);

    expect(jobProblems(files)).toEqual([helper]);
  });

  it("may build arrays and read their own record by a command", () => {
    expect(
      jobProblems(
        withFile(
          'import { createActingPersonCarrier } from "./acting-person"; Array.from([1]); await client.rpc("read_import");',
        ),
      ),
    ).toEqual([]);
  });
});

describe("#2553 the carrier remembers nothing", () => {
  it("holds no variable, collection or cache between two checks", () => {
    expect(problemsIn(sources, [CARRIER], remembers)).toEqual([]);
  });

  it.each([
    "let last;",
    "const seen = new Map();",
    "state.last = decision;",
    "const decide = cache(ask);",
    "const decide = unstable_cache(ask);",
    'async function decide() { "use cache"; }',
  ])("would be found with %s", (text) => {
    expect(
      problemsIn(
        withFile(`${sources.get(CARRIER) ?? ""}\n${text}`, CARRIER),
        [CARRIER],
        remembers,
      ),
    ).toEqual([CARRIER]);
  });

  it("is unknown to the workflow primitive", () => {
    const naming = [...sources].flatMap(([file, text]) =>
      file.startsWith("packages/api/src/workflows/chunk-") &&
      /data-tools|imports-migration/i.test(text)
        ? [file]
        : [],
    );

    expect(naming).toEqual([]);
  });
});

describe("#2553 migration and CI", () => {
  it("names its rollback, which refuses to forget a recorded person", () => {
    const forward = readFileSync(`supabase/migrations/${NAME}`, "utf-8");

    const rollback = readFileSync(
      `supabase/migrations/rollback_${NAME}`,
      "utf-8",
    );

    expect(forward).toContain(`rollback_${NAME}`);

    const refusal = rollback.indexOf("RAISE EXCEPTION 'Chunks record");
    expect(refusal).toBeGreaterThan(0);
    expect(refusal).toBeLessThan(
      rollback.indexOf("DROP COLUMN acting_person_id"),
    );
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep(
      "Verify tenant isolation (real stack)",
      [
        "tests/unit/acceptance/issue-2553/acting-person.realstack.acceptance.test.ts",
      ],
      { TENANT_GUARD_IT_ADMIN_DATABASE_URL: `\${{ env.DATABASE_URL }}` },
    );
  });
});
