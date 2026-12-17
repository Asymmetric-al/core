import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { fixture, policies } from "./fixtures";
import { loadFieldPolicies } from "../../../../../packages/api/src/field-policies/index";
import { resolveProjection } from "../../../../../packages/api/src/projection/index";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");

beforeAll(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("Unexpected external fetch in unit test");
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("WP8b PR 2a receipt facts and posted tables field-policy admission", () => {
  it("classifies posted_gifts, posted_gift_lines, posted_gift_entries and gift_receipt_facts in manifest.json while keeping reserved receipt names refused", () => {
    const manifest = z
      .object({
        record_types: z.record(z.string(), z.looseObject({})),
        reserved_record_types: z.record(z.string(), z.looseObject({})),
      })
      .parse(
        JSON.parse(
          readFileSync(
            path.join(REPO_ROOT, "docs/security/field-policies/manifest.json"),
            "utf-8",
          ),
        ),
      );

    for (const table of [
      "posted_gifts",
      "posted_gift_lines",
      "posted_gift_entries",
      "gift_receipt_facts",
    ]) {
      expect(Object.hasOwn(manifest.record_types, table)).toBe(true);
    }

    for (const reserved of [
      "receipts",
      "gift_receipt_records",
      "contribution_receipt_snapshots",
    ]) {
      expect(Object.hasOwn(manifest.reserved_record_types, reserved)).toBe(
        true,
      );
      expect(Object.hasOwn(manifest.record_types, reserved)).toBe(false);
    }
  });

  it("loadFieldPolicies and resolveProjection admit gift_receipt_facts while refusing receipts, gift_receipt_records and contribution_receipt_snapshots", async () => {
    const fakeRows = [
      {
        record_type: "gift_receipt_facts",
        field_key: "receipt_number",
        surface: "donor",
        tenant_id: null,
        visible: true,
        editable: false,
        exportable: false,
        sensitivity_category: "financial",
      },
      {
        record_type: "gift_receipt_facts",
        field_key: "donor_legal_name",
        surface: "donor",
        tenant_id: null,
        visible: true,
        editable: false,
        exportable: false,
        sensitivity_category: "contact",
      },
      {
        record_type: "receipts",
        field_key: "receipt_number",
        surface: "donor",
        tenant_id: null,
        visible: true,
        editable: false,
        exportable: false,
        sensitivity_category: "financial",
      },
      {
        record_type: "gift_receipt_records",
        field_key: "receipt_number",
        surface: "donor",
        tenant_id: null,
        visible: true,
        editable: false,
        exportable: false,
        sensitivity_category: "financial",
      },
      {
        record_type: "contribution_receipt_snapshots",
        field_key: "receipt_number",
        surface: "donor",
        tenant_id: null,
        visible: true,
        editable: false,
        exportable: false,
        sensitivity_category: "financial",
      },
    ];

    const fakeSession = createFakeSupabaseClient(async (input) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      const table = pathname.slice("/rest/v1/".length);
      const query = strictTableClient({ field_policies: fakeRows }).from(table);

      for (const [column, term] of searchParams) {
        if (column === "select") {
          query.select(term);
        } else if (term.startsWith("eq.")) {
          query.eq(column, term.slice(3));
        } else if (term === "is.null") {
          query.is(column, null);
        } else {
          throw new Error(`Unsupported receipt policy filter ${column}`);
        }
      }

      const { data } = await query;

      return Response.json(data);
    });

    const loadedFacts = await loadFieldPolicies({
      sessionClient: fakeSession,
      surface: "donor",
      recordType: "gift_receipt_facts",
    });

    expect(loadedFacts.get("receipt_number")).toMatchObject({
      recordType: "gift_receipt_facts",
      visible: true,
      editable: false,
    });
    expect(loadedFacts.get("donor_legal_name")).toMatchObject({
      recordType: "gift_receipt_facts",
      visible: true,
      editable: false,
    });

    const base = fixture("donor", "gift_receipt_facts");

    const projectedFacts = resolveProjection({
      ...base,
      row: {
        ...base.row,
        receipt_number: 42,
        donor_legal_name: "Ada Lovelace",
      },
      auth: {
        ...base.auth,
        ceiling: {
          ...base.auth.ceiling,
          readableFields: ["receipt_number", "donor_legal_name"],
        },
      },
      policies: policies("donor", "gift_receipt_facts", [
        {
          fieldKey: "receipt_number",
          visible: true,
          editable: false,
          exportable: false,
          sensitivityCategory: "financial",
        },
        {
          fieldKey: "donor_legal_name",
          visible: true,
          editable: false,
          exportable: false,
          sensitivityCategory: "contact",
        },
      ]),
    });

    expect(projectedFacts).toEqual({
      kind: "allowed",
      projection: {
        receipt_number: 42,
        donor_legal_name: "Ada Lovelace",
      },
    });

    for (const reserved of [
      "receipts",
      "gift_receipt_records",
      "contribution_receipt_snapshots",
    ]) {
      const loadedReserved = await loadFieldPolicies({
        sessionClient: fakeSession,
        surface: "donor",
        recordType: reserved,
      });

      expect(loadedReserved.get("receipt_number")).toBeUndefined();

      const reservedInput = fixture("donor", reserved);
      expect(
        resolveProjection({
          ...reservedInput,
          row: { ...reservedInput.row, receipt_number: 1 },
          auth: {
            ...reservedInput.auth,
            ceiling: {
              ...reservedInput.auth.ceiling,
              readableFields: ["receipt_number"],
            },
          },
          policies: policies("donor", reserved, [
            {
              fieldKey: "receipt_number",
              visible: true,
              editable: false,
              exportable: false,
              sensitivityCategory: "financial",
            },
          ]),
        }),
      ).toEqual({ kind: "refused" });
    }
  });
});
