import { readdirSync, readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, expectTypeOf, it } from "vitest";

import type {
  AboutPerson,
  HouseholdMember,
  ImportedPerson,
  ImportOwners,
  OptInEvidence,
  PersonAddition,
  PersonFilledIn,
  PersonRestricted,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import {
  calledName,
  DOMAIN,
  importsOf,
  parse,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";

const NAME = "20270357366960_al2568_add_only.sql";

const FIRE_TIME =
  readdirSync("supabase/migrations").find((name) =>
    /^\d{14}_al2259_fire_time_assignment\.sql$/.test(name),
  ) ?? "";

const REVIEW_PLAN = "20270357360500_al2561_review_plan.sql";
const HELD_ROWS = "20270357363180_al2570_held_rows.sql";
const MATCHING = "20270357366950_al2569_matching.sql";

const sources = repositorySources();
const modules = [...phase30Files(sources).modules];

const readMigration = (name: string) =>
  readFileSync(`supabase/migrations/${name}`, "utf-8");

const visitAll = (file: string, look: (node: ts.Node) => void) => {
  const visit = (node: ts.Node) => {
    look(node);
    ts.forEachChild(node, visit);
  };

  visit(parse(file, sources.get(file) ?? ""));
};

const callersOf = (name: string) =>
  modules.filter((file) => {
    let calls = false;
    visitAll(file, (node) => {
      calls ||=
        ts.isCallExpression(node) && calledName(node.expression) === name;
    });

    return calls;
  });

const declaredNames = () =>
  modules.flatMap((file) => {
    const names: string[] = [];
    visitAll(file, (node) => {
      if (
        (ts.isPropertySignature(node) ||
          ts.isMethodSignature(node) ||
          ts.isFunctionDeclaration(node) ||
          ts.isVariableDeclaration(node) ||
          ts.isPropertyAssignment(node)) &&
        node.name !== undefined &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
      ) {
        names.push(node.name.text);
      }
    });

    return names;
  });

describe("#2568 what an import can say to the owner of People", () => {
  it("has these ports and no other, so nothing replaces, takes off, consents or lifts", () => {
    expectTypeOf<keyof ImportOwners>().toEqualTypeOf<
      | "addPerson"
      | "addToHousehold"
      | "auditRestrictedMatches"
      | "custody"
      | "deceasedAmong"
      | "duplicateLinks"
      | "fileDuplicates"
      | "fillInPerson"
      | "findPeople"
      | "keepOptInEvidence"
      | "mayEditFields"
      | "ministryCountry"
      | "peopleFields"
      | "restrictPerson"
      | "revisionsOf"
      | "sightOf"
      | "staffAmong"
      | "validate"
      | "writesOf"
    >();
    expectTypeOf<PersonAddition["add"]>().toEqualTypeOf<
      "address" | "contact" | "empty_field" | "list" | "tag"
    >();
  });

  it("has no word in a request for anything but an addition", () => {
    type Write = "actingPerson" | "fence" | "identity" | "origin";

    expectTypeOf<keyof PersonFilledIn>().toEqualTypeOf<
      Write | "additions" | "binding" | "chosen" | "record"
    >();
    expectTypeOf<keyof AboutPerson>().toEqualTypeOf<Write | "personId">();
    expectTypeOf<keyof PersonRestricted>().toEqualTypeOf<
      Write | "binding" | "chosen" | "personId" | "restriction"
    >();
    expectTypeOf<keyof OptInEvidence>().toEqualTypeOf<
      Write | "given" | "personId"
    >();
    expectTypeOf<keyof HouseholdMember>().toEqualTypeOf<
      Write | "household" | "personId" | "revision"
    >();
    expectTypeOf<keyof ImportedPerson>().toEqualTypeOf<
      Write | "binding" | "restrictions" | "separateFrom" | "values"
    >();
    expectTypeOf<
      keyof Extract<PersonAddition, { add: "empty_field" }>
    >().toEqualTypeOf<"add" | "field" | "value">();
    expectTypeOf<
      keyof Extract<PersonAddition, { add: "contact" }>
    >().toEqualTypeOf<"add" | "field" | "primary" | "value">();
    expectTypeOf<
      keyof Extract<PersonAddition, { add: "address" }>
    >().toEqualTypeOf<"add" | "field" | "parts" | "previousEndsOn">();
    expectTypeOf<
      keyof Extract<PersonAddition, { add: "list" | "tag" }>
    >().toEqualTypeOf<"add" | "field" | "value">();
  });

  it("is asked in one place for each port", () => {
    for (const port of [
      "fillInPerson",
      "restrictPerson",
      "addToHousehold",
      "keepOptInEvidence",
    ]) {
      expect(callersOf(port), port).toEqual([`${DOMAIN}row-writer.ts`]);
    }

    expect(callersOf("addPerson")).toEqual([`${DOMAIN}people-import-job.ts`]);
  });

  it("names no command that takes away, replaces, consents or lifts", () => {
    const names = declaredNames();

    expect(names).toContain("fillInPerson");
    expect(
      names.filter((name) =>
        /^(?:remove|delete|replace|clear|overwrite|unsubscribe|lift|revoke|grant|record)\w*(?:tag|list|contact|phone|email|address|consent|restriction|permission|household)(?:e?s)?$|consent/i.test(
          name,
        ),
      ),
    ).toEqual([]);
  });

  it("connects to no change-of-address service", () => {
    expect(
      modules.filter((file) =>
        /\bfetch\(|https?:\/\/|ncoa|usps/i.test(sources.get(file) ?? ""),
      ),
    ).toEqual([]);
  });

  it("reaches nothing that sends, from the code that writes a row", () => {
    for (const file of ["row-writer.ts", "row-writes.ts", "column-use.ts"]) {
      const text = sources.get(`${DOMAIN}${file}`) ?? "";

      expect(
        importsOf(text).filter(
          (name) => name !== "zod" && !name.startsWith("./"),
        ),
        file,
      ).toEqual([]);
    }
  });
});

describe("#2568 migration and CI", () => {
  const functionIn = (text: string, name: string) =>
    new RegExp(
      `CREATE (?:OR REPLACE )?(FUNCTION ${name.replace(".", "\\.")}\\([\\s\\S]*?\\n\\$\\$;)`,
    ).exec(text)?.[1] ?? "";

  const withAccentSearch = (reader: string) => {
    const search = readMigration(
      "20270357366401_al2671_search_without_accents.sql",
    );

    const patch =
      search
        .split("('tenant_guard.read_import_review_rows(")[1]
        ?.split(") AS e (target, before, after)")[0] ?? "";

    const removed = [...patch.matchAll(/\$before\$([\s\S]*?)\$before\$/gu)];
    const added = [...patch.matchAll(/\$after\$([\s\S]*?)\$after\$/gu)];
    expect(removed).toHaveLength(2);
    expect(added).toHaveLength(2);

    let text = reader;

    for (const [step, [, before]] of removed.entries()) {
      const after = added[step]?.[1];

      if (!before || !after || !text.includes(before)) {
        throw new Error(
          "The import search patch no longer matches the review plan",
        );
      }

      text = text.replace(before, after);
    }

    return text;
  };

  it("names its rollback, which restores each function the migration replaced", () => {
    const sql = readMigration(NAME);
    const rollback = readMigration(`rollback_${NAME}`);
    expect(sql).toContain(`Down: rollback_${NAME}`);

    const earlier = new Map([
      ["private.guard_imports_migration_import", FIRE_TIME],
      ["private.guard_imports_migration_staged_row", REVIEW_PLAN],
      ["tenant_guard.confirm_data_import", FIRE_TIME],
      ["tenant_guard.read_import_chunk", FIRE_TIME],
      ["tenant_guard.read_import_chunk_sources", MATCHING],
      ["tenant_guard.record_import_outcomes", FIRE_TIME],
      ["tenant_guard.read_import_review_rows", REVIEW_PLAN],
      ["tenant_guard.read_import_review_records", REVIEW_PLAN],
      ["tenant_guard.read_import_plan_chunk", HELD_ROWS],
      ["tenant_guard.stage_import_plan_rows", REVIEW_PLAN],
    ]);

    const replaced = [
      ...sql.matchAll(/^CREATE OR REPLACE FUNCTION ([a-z_.]+)\(/gm),
    ].map(([, name]) => name);

    expect(replaced).toHaveLength(earlier.size);
    expect(new Set(replaced)).toEqual(new Set(earlier.keys()));

    for (const [name, file] of earlier) {
      const original = functionIn(readMigration(file), name);

      const before =
        name === "tenant_guard.read_import_review_rows"
          ? withAccentSearch(original)
          : original;

      expect(before, name).not.toBe("");
      expect(functionIn(rollback, name), name).toBe(before);
      expect(functionIn(sql, name), name).not.toBe(before);
    }
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2568/add-only.realstack.acceptance.test.ts",
    ]);
  });
});
