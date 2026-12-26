import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Json, RpcClient } from "@asym/database/types";
import { describe, expect, it } from "vitest";

import {
  createCrmPeopleOwner,
  CRM_PEOPLE_FIELDS,
  CRM_PEOPLE_RULES,
} from "../../../../packages/api/src/admin/crm/import-people";
import { LIVE_IMPORT_OWNERS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { expectRealstackStep } from "../shared/realstack-step";

const NAME = "20270357404000_al2569_live_matching.sql";
const QUESTIONS = "20270357404001_al2569_import_questions.sql";
const TENANT = "0f6b7f4e-2f0f-4b53-9a52-0d8a3f3a7c01";
const PERSON = "0f6b7f4e-2f0f-4b53-9a52-0d8a3f3a7c02";

const readMigration = (name: string) =>
  readFileSync(`supabase/migrations/${name}`, "utf-8");

const sql = readMigration(NAME);
const rollback = readMigration(`rollback_${NAME}`);

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

const functionText = (name: string) => {
  const start = sql.indexOf(`CREATE FUNCTION private.${name}(`);

  return start === -1 ? "" : sql.slice(start, sql.indexOf("\n$$;", start));
};

const answering = (data: Json): RpcClient => ({
  rpc: async () => await Promise.resolve({ data, error: null }),
});

const acting = {
  tenantId: identifier(TENANT),
  personId: identifier(PERSON),
};

const ask = async (data: Json) =>
  await createCrmPeopleOwner(answering(data)).findPeople({
    actingPerson: acting,
    importId: PERSON,
    people: [{ row: 2, values: [{ field: "email", value: "a@example.org" }] }],
  });

describe("#2569 the live matching owner", () => {
  it("offers a short catalog, with one value for each field", async () => {
    const { fields, catalogRevision, policyRevision } =
      await createCrmPeopleOwner(answering(null)).peopleFields(acting);

    expect(fields.map(({ key }) => key)).toEqual([
      "first_name",
      "last_name",
      "email",
      "phone",
      "address_street",
      "address_street2",
      "address_city",
      "address_state",
      "address_zip",
      "address_country",
    ]);
    expect(new Set(fields.map(({ cardinality }) => cardinality))).toEqual(
      new Set(["single"]),
    );
    expect(catalogRevision).toBe(
      `crm-people-${digestOf(JSON.stringify(CRM_PEOPLE_FIELDS))}`,
    );
    expect(policyRevision).toBe(CRM_PEOPLE_RULES);
  });

  it("has a new revision of the rules whenever a rule changes", () => {
    const rules = [
      "crm_folded_text",
      "crm_first_name_agrees",
      "crm_person_revision",
      "find_crm_people",
      "check_crm_people",
    ].map(functionText);

    expect(rules).not.toContain("");
    expect({
      [CRM_PEOPLE_RULES]: digestOf(rules.join("\n")),
    }).toEqual({ "crm-people-rules-1": "303054a043b92846" });
  });

  it("takes no answer of another organization, and none it does not know", async () => {
    await expect(
      ask({ outcome: "answered", tenant_id: PERSON, people: [] }),
    ).rejects.toThrow("crm_people_failed");
    await expect(ask({ outcome: "unknown_anchor" })).rejects.toThrow(
      "crm_import_not_known",
    );
    await expect(ask({ outcome: "answered", people: [] })).rejects.toThrow(
      "tenant_id",
    );
    await expect(
      ask({ outcome: "answered", tenant_id: TENANT, people: [] }),
    ).resolves.toEqual([{ found: "nobody" }]);
  });

  it("names several people when the database finds several, and chooses none", async () => {
    const person = (id: string, agrees: boolean) => ({
      row_number: 0,
      id,
      revision: "r",
      agrees,
    });

    await expect(
      ask({
        outcome: "answered",
        tenant_id: TENANT,
        people: [person(TENANT, true), person(PERSON, false)],
      }),
    ).resolves.toEqual([
      {
        found: "several_people",
        records: [
          { id: TENANT, revision: "r", firstName: "agrees" },
          { id: PERSON, revision: "r", firstName: "differs" },
        ],
      },
    ]);
  });

  it("is plugged in nowhere yet", () => {
    expect(LIVE_IMPORT_OWNERS).toBeUndefined();
  });

  it("stops its rollback once something was filed", () => {
    expect(rollback).toContain("USING ERRCODE = '55000'");
    expect(rollback).toContain("DROP TABLE private.crm_duplicate_filings;");
  });

  it.each([
    [NAME, 15],
    [QUESTIONS, 6],
  ])(
    "names the rollback of %s, which takes its functions away",
    (name, count) => {
      const forward = readMigration(name);
      const back = readMigration(`rollback_${name}`);

      const created = [
        ...forward.matchAll(
          /CREATE FUNCTION ((?:public|private|tenant_guard)\.\w+)/g,
        ),
      ].map(([, made = ""]) => made);

      expect(forward).toContain(`Down: rollback_${name}`);
      expect(created).toHaveLength(count);
      expect(
        created.filter((made) => !back.includes(`DROP FUNCTION ${made}(`)),
      ).toEqual([]);
    },
  );

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2569/live-matching.realstack.acceptance.test.ts",
    ]);
  });
});
