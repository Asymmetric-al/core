import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { LIVE_IMPORT_OWNERS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { LIVE_OWNERS } from "../../../../packages/api/src/admin/imports-migration/source-bindings";
import { DATA_TOOLS_STRINGS } from "../issue-2545/data-tools-strings";
import {
  calledName,
  DOMAIN,
  importsOf,
  parse,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import { expectProgramSuites } from "../shared/realstack-step";

const NAME = "20270357366524_al2569_matching.sql";
const HELD = "20270357363180_al2570_held_rows.sql";
const OVERRIDES = "20270357364400_al2559_column_overrides.sql";

const readMigration = (name: string) =>
  readFileSync(`supabase/migrations/${name}`, "utf-8");

const sql = readMigration(NAME);
const rollback = readMigration(`rollback_${NAME}`);
const sources = repositorySources();
const modules = [...phase30Files(sources).modules];

const REFUSED =
  /merge|bulk|delete|pledge|consent|gift|refund|address_?change|change_?of_?address|move_?address/i;

const KNOWN = new Set([
  "mergedInto",
  "merged",
  "merged_cell",
  "giftFile",
  "gift_file",
  "giftId",
  "delete",
]);

const DELETES_ONLY_STAGING: ReadonlyMap<string, readonly string[]> = new Map([
  [`${DOMAIN}import-words.ts`, ["rowsDeleted"]],
  [`${DOMAIN}retention-ports.ts`, ["deleteStoredFile"]],
  [`${DOMAIN}retention-sweep-job.ts`, ["deleteArtifact", "deletePiece"]],
  [
    `${DOMAIN}retention-sweep-records.ts`,
    ["deleted", "deletePiece", "delete_import_sweep_artifact"],
  ],
]);

const HOLD_REPORT_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  [
    `${DOMAIN}legal-hold-records.ts`,
    [
      "already_deleted",
      "partly_deleted",
      "alreadyDeleted",
      "partlyDeleted",
      "import_deleted",
    ],
  ],
  [`${DOMAIN}outcome-codes.ts`, ["import_already_deleted"]],
]);

const LED_TO_THEIR_OWNER: ReadonlyMap<string, readonly string[]> = new Map([
  [`${DOMAIN}reversal-families.ts`, ["gift_batches", "recurring_gifts"]],
]);

function commandsIn(file: string, text: string): readonly string[] {
  const found: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      found.push(calledName(node.expression));
    }

    if (
      ts.isPropertySignature(node) ||
      ts.isMethodSignature(node) ||
      ts.isMethodDeclaration(node) ||
      (ts.isPropertyAssignment(node) &&
        !(
          file ===
            "apps/admin/features/data-tools/import-page/problem-cells.tsx" &&
          node.name.getText() === "enableRowDelete" &&
          node.initializer.kind === ts.SyntaxKind.FalseKeyword
        ) &&
        !HOLD_REPORT_FIELDS.get(file)?.includes(node.name.getText()))
    ) {
      found.push(node.name.getText());
    }

    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
      node.name !== undefined
    ) {
      found.push(node.name.getText());
    }

    if (
      ts.isStringLiteral(node) &&
      ts.isCallExpression(node.parent) &&
      /^[a-z]+(?:_[a-z]+)+$/.test(node.text)
    ) {
      found.push(node.text);
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return found;
}

const refusedIn = (file: string, text: string) =>
  commandsIn(file, text).filter(
    (name) =>
      REFUSED.test(name) &&
      !KNOWN.has(name) &&
      DELETES_ONLY_STAGING.get(file)?.includes(name) !== true &&
      LED_TO_THEIR_OWNER.get(file)?.includes(name) !== true,
  );

const callersOf = (name: string) =>
  modules.filter((file) => {
    let calls = false;

    const visit = (node: ts.Node) => {
      calls ||=
        ts.isCallExpression(node) && calledName(node.expression) === name;
      ts.forEachChild(node, visit);
    };

    visit(parse(file, sources.get(file) ?? ""));

    return calls;
  });

const functionIn = (text: string, name: string) =>
  new RegExp(
    `CREATE (?:OR REPLACE )?(FUNCTION tenant_guard\\.${name}\\([\\s\\S]*?\\n\\$\\$;)`,
  ).exec(text)?.[1] ?? "";

describe("#2569 what an import can't do", () => {
  it("has no command and no owner port to merge, bulk delete, or change pledges, consents, gifts or addresses", () => {
    for (const forbidden of [
      "const x = { mergePeople: async () => {} };",
      "interface Ports { readonly recordConsent: () => void }",
      "owners.bulkDelete(people);",
      'rpc("upload_pledges", {});',
      "function changeOfAddress() {}",
      "owners.changeGift(gift);",
    ]) {
      expect(refusedIn("a.ts", forbidden), forbidden).not.toEqual([]);
    }

    expect(
      refusedIn(
        `${DOMAIN}legal-hold-records.ts`,
        'owners.alreadyDeleted(); rpc("import_deleted", {});',
      ),
    ).toEqual(["alreadyDeleted", "import_deleted"]);

    expect(
      refusedIn(
        "apps/admin/features/data-tools/import-page/problem-cells.tsx",
        "const config = {enableRowDelete:true}",
      ),
    ).toEqual(["enableRowDelete"]);
    expect(
      refusedIn(
        `${DOMAIN}reversal-families.ts`,
        "const rows = { gift_batches: 1 }; owners.changeGift(gift);",
      ),
    ).toEqual(["changeGift"]);
    expect(modules).toContain(`${DOMAIN}import-owners.ts`);
    expect(
      modules.flatMap((file) =>
        refusedIn(file, sources.get(file) ?? "").map(
          (name) => `${file}: ${name}`,
        ),
      ),
    ).toEqual([]);
  });

  it("names no such command in the database", () => {
    const created = [
      ...sql.matchAll(/CREATE FUNCTION (?:public|tenant_guard)\.(\w+)/g),
    ].map(([, name = ""]) => name);

    expect(created).toHaveLength(12);
    expect(created.filter((name) => REFUSED.test(name))).toEqual([]);
    expect(sql).not.toMatch(
      /\b(?:INSERT INTO|UPDATE|DELETE FROM) public\.(?:crm_|donors|parties|profiles)/,
    );
  });

  it("never asks the matching of another part of Core", () => {
    expect(
      modules.filter((file) =>
        importsOf(sources.get(file) ?? "").some((specifier) =>
          /mapping\/duplicates|donor-match/.test(specifier),
        ),
      ),
    ).toEqual([]);
  });

  it("says nowhere that it merges, dedupes or upserts", () => {
    const refused = /\b(?:de-?dup\w*|upsert\w*|merg(?:e|es|ing))\b/i;

    expect("Dedupe these people").toMatch(refused);
    expect(DATA_TOOLS_STRINGS.filter(({ text }) => refused.test(text))).toEqual(
      [],
    );
  });
});

describe("#2569 one place for each question", () => {
  it("asks the owners about a person in the matcher, adds them in the row writer, and files in the import job", () => {
    for (const [port, file] of [
      ["findPeople", "import-matcher.ts"],
      ["revisionsOf", "import-matcher.ts"],
      ["addPerson", "row-writer.ts"],
      ["fileDuplicates", "people-import-job.ts"],
      ["duplicateLinks", "record-sight.ts"],
    ] as const) {
      expect(callersOf(port), port).toEqual([`${DOMAIN}${file}`]);
    }

    expect(callersOf("lookUp")).not.toContain(`${DOMAIN}people-import-job.ts`);
  });

  it("has no live owner yet, so nothing is matched, bound or filed", () => {
    expect(LIVE_IMPORT_OWNERS).toBeUndefined();
    expect(LIVE_OWNERS).toBeUndefined();
  });
});

describe("#2569 migration and CI", () => {
  it("names its rollback, which takes away what is new and restores the earlier function", () => {
    const earlier = functionIn(
      readMigration(OVERRIDES),
      "record_data_import_columns",
    );

    expect(sql).toContain(`Down: rollback_${NAME}`);
    expect(earlier).toContain("override_reason_is_not_usable");
    expect(functionIn(rollback, "record_data_import_columns")).toBe(earlier);
    expect(functionIn(sql, "record_data_import_columns")).toContain(
      "override_reason_is_not_usable",
    );
    expect(functionIn(sql, "record_data_import_columns")).not.toBe(earlier);
    expect(rollback).toContain(
      "DROP TABLE public.imports_migration_row_duplicates;",
    );
    expect(rollback).toContain("DROP COLUMN source_namespace_id;");

    for (const [, name = ""] of sql.matchAll(
      /CREATE FUNCTION ((?:public|tenant_guard)\.\w+)/g,
    )) {
      expect(rollback, name).toContain(`DROP FUNCTION ${name}(`);
    }
  });

  it("replaces one function of the review, and the rollback restores it", () => {
    const earlier = functionIn(readMigration(HELD), "record_import_plan_rows");
    const replaced = functionIn(sql, "record_import_plan_rows");

    expect(
      [...sql.matchAll(/CREATE OR REPLACE FUNCTION \w+\.(\w+)/g)].map(
        ([, name]) => name,
      ),
    ).toEqual(["record_import_plan_rows"]);
    expect(replaced).toContain("a held row, and no other row");
    expect(replaced).toContain("fitted_record_ids");
    expect(earlier).toContain("a held row, and no other row");
    expect(functionIn(rollback, "record_import_plan_rows")).toBe(earlier);
    expect(rollback).toContain("DROP COLUMN fitted_record_ids;");
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectProgramSuites([
      "tests/unit/acceptance/issue-2569/matching.realstack.acceptance.test.ts",
    ]);
  });
});
