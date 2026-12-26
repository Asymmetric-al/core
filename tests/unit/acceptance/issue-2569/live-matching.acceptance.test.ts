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
import { newestFunctionBodies } from "../../helpers/newest-function-bodies";
import { expectRealstackStep } from "../shared/realstack-step";

const NAME = "20270357404000_al2569_live_matching.sql";
const QUESTIONS = "20270357404001_al2569_import_questions.sql";
const TENANT = "0f6b7f4e-2f0f-4b53-9a52-0d8a3f3a7c01";
const PERSON = "0f6b7f4e-2f0f-4b53-9a52-0d8a3f3a7c02";

const readMigration = (name: string) =>
  readFileSync(`supabase/migrations/${name}`, "utf-8");

const rollback = readMigration(`rollback_${NAME}`);

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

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
    expect(fields.map(({ kind, partOf }) => partOf ?? kind)).toEqual([
      "text",
      "text",
      "email",
      "phone",
      ...Array.from({ length: 6 }, () => "address"),
    ]);
    expect(
      fields.flatMap(({ key, kind }) => (kind === "postal_code" ? [key] : [])),
    ).toEqual(["address_zip"]);
    expect(new Set(fields.map(({ cardinality }) => cardinality))).toEqual(
      new Set(["single"]),
    );
    expect(catalogRevision).toBe(
      `crm-people-${digestOf(JSON.stringify(CRM_PEOPLE_FIELDS))}`,
    );
    expect(policyRevision).toBe(CRM_PEOPLE_RULES);
  });

  it("has a new revision of the rules whenever a rule changes", () => {
    const bodies = newestFunctionBodies();

    const rules = [
      "public.normalize_email",
      "private.normalize_safety_text",
      "private.crm_folded_text",
      "private.crm_present_name",
      "private.crm_first_name_agrees",
      "private.crm_person_revision",
      "private.crm_surviving_donor",
      "private.crm_people_by_email",
      "private.crm_people_at_email",
      "private.crm_surviving_people",
      "private.crm_name_text",
      "private.crm_phone_text",
      "private.crm_email_key",
      "private.crm_person_values",
      "private.crm_typed_email",
      "private.find_crm_people",
      "private.check_crm_people",
    ].map((name) => bodies.get(name));

    expect(rules).not.toContain(undefined);
    expect({
      [CRM_PEOPLE_RULES]: digestOf(rules.join("\n")),
    }).toEqual({ "crm-people-rules-4": "653b3d783d3e6784" });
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

  it("sends a marker without any surviving donor to review", async () => {
    await expect(
      ask({
        outcome: "answered",
        tenant_id: TENANT,
        people: [{ row_number: 0, shares: true }],
      }),
    ).resolves.toEqual([{ found: "shared_mailbox", records: [] }]);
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

  const OTHER = "0f6b7f4e-2f0f-4b53-9a52-0d8a3f3a7c03";

  const mailbox = async (
    ...people: readonly (readonly [string, boolean, "holds" | "shares"])[]
  ) => {
    const [found] = await ask({
      outcome: "answered",
      tenant_id: TENANT,
      people: people.map(([id, agrees, how]) => ({
        row_number: 0,
        id,
        revision: "r",
        agrees,
        ...(how === "shares" && { shares: true }),
      })),
    });

    return found;
  };

  it("keeps every candidate for review even when only the holder agrees", async () => {
    await expect(
      mailbox([TENANT, false, "shares"], [PERSON, true, "holds"]),
    ).resolves.toEqual({
      found: "shared_mailbox",
      records: [
        { id: TENANT, revision: "r", firstName: "differs" },
        { id: PERSON, revision: "r", firstName: "agrees" },
      ],
    });
  });

  it.each([
    ["a person who shares it agrees", [false, true]],
    ["both agree", [true, true]],
    ["nobody agrees", [false, false]],
  ] as const)(
    "leaves a shared address to a member when %s",
    async (_, [holder, sharer]) => {
      await expect(
        mailbox([TENANT, holder, "holds"], [PERSON, sharer, "shares"]),
      ).resolves.toEqual({
        found: "shared_mailbox",
        records: [
          {
            id: TENANT,
            revision: "r",
            firstName: holder ? "agrees" : "differs",
          },
          {
            id: PERSON,
            revision: "r",
            firstName: sharer ? "agrees" : "differs",
          },
        ],
      });
    },
  );

  it("matches nobody by a shared address that has two holders, or none", async () => {
    await expect(
      mailbox(
        [TENANT, true, "holds"],
        [PERSON, false, "holds"],
        [OTHER, false, "shares"],
      ),
    ).resolves.toMatchObject({ found: "shared_mailbox" });
    await expect(mailbox([TENANT, true, "shares"])).resolves.toMatchObject({
      found: "shared_mailbox",
    });
  });

  it("asks the check beside whom a person is added, and says what is left out", async () => {
    const sent: unknown[] = [];

    const owner = createCrmPeopleOwner({
      rpc: async (_, args) => {
        sent.push(args);

        return await Promise.resolve({
          data: {
            outcome: "answered",
            tenant_id: TENANT,
            people: [
              { row_number: 0, refused: [], changes: [], left_out: ["email"] },
              { row_number: 1, refused: [], changes: [] },
              { row_number: 2, refused: ["phone"], changes: [] },
            ],
          },
          error: null,
        });
      },
    });

    await expect(
      owner.validate({
        actingPerson: acting,
        importId: PERSON,
        people: [
          { row: 2, values: [], separateFrom: [TENANT] },
          { row: 3, values: [], separateFrom: [] },
          { row: 4, values: [] },
        ],
      }),
    ).resolves.toEqual([
      { outcome: "accepted", changes: [], leftOut: ["email"] },
      { outcome: "accepted", changes: [] },
      { outcome: "refused", fields: ["phone"] },
    ]);
    expect(sent).toMatchObject([
      {
        p_rows: [
          { row_number: 0, separate_from: [TENANT] },
          { row_number: 1, separate_from: [] },
          { row_number: 2, separate_from: [] },
        ],
      },
    ]);
  });

  it("takes no answer that lacks a row", async () => {
    const owner = createCrmPeopleOwner(
      answering({ outcome: "answered", tenant_id: TENANT, people: [] }),
    );

    await expect(
      owner.validate({
        actingPerson: acting,
        importId: PERSON,
        people: [{ row: 2, values: [] }],
      }),
    ).rejects.toThrow("crm_people_failed");
    await expect(
      owner.fileDuplicates({
        actingPerson: acting,
        importId: PERSON,
        people: [
          {
            identity: "i",
            row: 2,
            personId: PERSON,
            matchedId: PERSON,
            reason: "uncertain_match",
          },
        ],
      }),
    ).rejects.toThrow("crm_people_failed");
  });

  it("is plugged in nowhere yet", () => {
    expect(LIVE_IMPORT_OWNERS).toBeUndefined();
  });

  it("stops its rollback once something was filed", () => {
    expect(rollback).toContain("USING ERRCODE = '55000'");
    expect(rollback).toContain("DROP TABLE private.crm_duplicate_filings;");
    expect(rollback).toContain(
      "DROP INDEX public.donor_merge_candidates_pair_idx;",
    );
  });

  it("stops its rollback while the questions of an import are there", () => {
    expect(rollback).toMatch(
      /to_regprocedure\('public\.file_crm_duplicates\(uuid,uuid,uuid,jsonb\)'\) IS NOT NULL THEN\s+RAISE EXCEPTION '[^']+' USING ERRCODE = '55000'/,
    );
  });

  it.each([
    [NAME, 17],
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
