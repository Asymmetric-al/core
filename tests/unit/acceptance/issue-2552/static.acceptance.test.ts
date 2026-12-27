import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { runServiceRoleClientGate } from "../../../../scripts/verify/service-role-client-gate.mjs";
import {
  DOMAIN,
  calledName,
  importsOf,
  parse,
  phase30Files,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";

const NAME = "20270313050000_al2552_import_switches.sql";
const OPERATIONS = `${DOMAIN}activation-operations.ts`;
const STATE = `${DOMAIN}switch-state.ts`;
const SCRIPT = "scripts/platform/imports-switches.ts";

const COMMANDS = [
  "change_imports_switch",
  "set_import_reversal_everywhere",
  "record_imports_gate_evidence",
  "record_global_imports_gate_evidence",
  "halt_imports_kind",
];

const READS = [
  "read_imports_switches",
  "read_job_imports_switches",
  "imports_switches",
];

const read = (file: string) => readFileSync(file, "utf-8");
const sources = repositorySources();

const importersOf = (files: Sources, target: string) =>
  [...files].flatMap(([file, text]) =>
    importsOf(text).some(
      (specifier) => resolve(files, file, specifier) === target,
    )
      ? [file]
      : [],
  );

const filesNaming = (files: Sources, names: readonly string[]) =>
  [...files].flatMap(([file, text]) =>
    names.some((name) => new RegExp(`["'\`]${name}["'\`]`).test(text))
      ? [file]
      : [],
  );

const environmentReaders = (files: Sources) =>
  [...phase30Files(files).modules].filter((file) =>
    /process\.env|@asym\/env|import\.meta\.env/.test(files.get(file) ?? ""),
  );

const READERS = new Set(["staffSwitchReader", "jobSwitchReader"]);
const RAW_ANSWERS = new Set(["readSwitchStates", "parseSwitchStates"]);

const CHECKS = new Set([
  "checkTarget",
  "checkAnyDataToolsKind",
  "checkImportReversal",
]);

function goesStraightIntoACheck(reader: ts.Identifier): boolean {
  const named =
    ts.isPropertyAccessExpression(reader.parent) &&
    reader.parent.name === reader
      ? reader.parent
      : reader;

  const made = named.parent;

  return (
    ts.isCallExpression(made) &&
    made.expression === named &&
    ts.isCallExpression(made.parent) &&
    made.parent.arguments.some((argument) => argument === made) &&
    CHECKS.has(calledName(made.parent.expression))
  );
}

function readsPastTheChecks(file: string, text: string): boolean {
  let found = false;

  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node)) {
      const plainImport =
        ts.isImportSpecifier(node.parent) &&
        node.parent.propertyName === undefined;

      found ||=
        RAW_ANSWERS.has(node.text) ||
        (READERS.has(node.text) &&
          !plainImport &&
          !goesStraightIntoACheck(node));
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return found;
}

const readersPastTheChecks = (files: Sources) =>
  [...files].flatMap(([file, text]) =>
    /SwitchReader|SwitchStates/.test(text) && readsPastTheChecks(file, text)
      ? [file]
      : [],
  );

describe("#2552 operations command", () => {
  it("is imported by no application, route or other package file", () => {
    expect(importersOf(sources, OPERATIONS)).toEqual([]);
    expect(filesNaming(sources, COMMANDS)).toEqual([OPERATIONS]);
  });

  it.each([
    'import { changeSwitch } from "../../../../../packages/api/src/admin/imports-migration/activation-operations";',
    'export * from "../../../../../packages/api/src/admin/imports-migration/activation-operations";',
  ])("would be found in a route that holds %s", (text) => {
    const route = "apps/admin/app/api/data-tools/route.ts";

    const files = new Map([
      [route, text],
      [OPERATIONS, ""],
    ]);

    expect(importersOf(files, OPERATIONS)).toEqual([route]);
  });

  it("runs on the operator's own token and adds no service-role client", () => {
    expect(
      z.looseObject({ ok: z.boolean() }).parse(runServiceRoleClientGate()).ok,
    ).toBe(true);
    expect(read(SCRIPT)).not.toMatch(
      /service_?role|secret_?key|DATABASE_URL|createAdminClient/i,
    );
  });
});

describe("#2552 switch reads", () => {
  it("happen only in the one state module and the operations command", () => {
    expect(filesNaming(sources, READS)).toEqual(
      expect.arrayContaining([OPERATIONS, STATE]),
    );
    expect(filesNaming(sources, READS)).toHaveLength(2);
  });

  it("are answered only by the three checks outside the state module", () => {
    expect(new Set(readersPastTheChecks(sources))).toEqual(
      new Set([OPERATIONS, STATE]),
    );
  });

  it.each([
    'import { readSwitchStates } from "./switch-state";',
    "const states = await staffSwitchReader(client)(tenantId);",
    "const states = await jobSwitchReader(clientOf(job), requestId)(tenantId);",
    "const read = staffSwitchReader(client); const states = await read(tenantId);",
    "const make = staffSwitchReader; const states = await make(client)(tenantId);",
    'import { staffSwitchReader as make } from "./switch-state";',
    'export { staffSwitchReader } from "./switch-state";',
    "const states = await state.jobSwitchReader(client, requestId)(tenantId);",
    "const states = await answerOf(staffSwitchReader(client), tenantId);",
  ])("would be found past the checks in a module that holds %s", (text) => {
    const file = `${DOMAIN}preview.ts`;

    expect(readersPastTheChecks(new Map([[file, text]]))).toEqual([file]);
  });

  it.each([
    'import { checkTarget, staffSwitchReader } from "./switch-state"; const { on } = await checkTarget(staffSwitchReader(client), tenantId, "people_import");',
    "const { on } = await checkAnyDataToolsKind(jobSwitchReader(client, requestId), tenantId);",
    "const { on } = await state.checkImportReversal(state.staffSwitchReader(client), tenantId);",
  ])("may go through a check in any module: %s", (text) => {
    expect(
      readersPastTheChecks(new Map([[`${DOMAIN}preview.ts`, text]])),
    ).toEqual([]);
  });

  it("never come from an environment setting in a Phase 30 module", () => {
    expect(environmentReaders(sources)).toEqual([]);
    expect(
      environmentReaders(
        new Map([
          [`${DOMAIN}gate.ts`, "export const on = process.env.IMPORTS_ON;"],
        ]),
      ),
    ).toEqual([`${DOMAIN}gate.ts`]);
  });
});

describe("#2552 migration", () => {
  const sql = read(`supabase/migrations/${NAME}`);

  const topLevel = sql
    .replaceAll(/\$\$.*?\$\$/gs, "")
    .replaceAll(/^\s*--.*$/gm, "");

  it("switches nothing on and records no evidence", () => {
    const inserts = topLevel.match(/INSERT INTO [\w.]+/g);

    expect(inserts).toEqual(["INSERT INTO public.field_policies"]);
    expect(topLevel).not.toMatch(
      /^\s*(?:PERFORM|CALL|DO|SELECT (?!field\.record_type))\b/m,
    );

    for (const file of ["supabase/seed.sql", "supabase/config.toml"]) {
      expect(read(file)).not.toMatch(
        /imports_migration_(?:switch|gate|global)|imports_switch|imports_gate/,
      );
    }
  });

  it("names its rollback, which drops each table it creates", () => {
    const rollback = read(`supabase/migrations/rollback_${NAME}`);
    const created = [...topLevel.matchAll(/CREATE TABLE (public\.\w+)/g)];

    expect(sql).toContain(`rollback_${NAME}`);
    expect(created).toHaveLength(4);

    for (const [, table = ""] of created) {
      expect(rollback).toContain(`DROP TABLE ${table};`);
    }
  });
});

describe("#2552 CI", () => {
  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2552/import-switches.realstack.acceptance.test.ts",
    ]);
  });
});
