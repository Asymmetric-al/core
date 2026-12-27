import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadFieldPolicies } from "../../../../../packages/api/src/field-policies/index";
import { toErrorResponse } from "../../../../../packages/api/src/shared/http-errors";

type DatabaseRow = {
  record_type: string;
  field_key: string;
  surface: string;
  tenant_id: string | null;
  visible: boolean;
  editable: boolean;
  exportable: boolean;
  sensitivity_category: string;
};

interface PolicyRead {
  rows: DatabaseRow[];
  error: { message: string; code: string } | null;
}

const database = vi.hoisted((): PolicyRead => ({
  rows: [],
  error: null,
}));

const sessionClient = createFakeSupabaseClient(async (input) => {
  const { pathname, searchParams } = postgrestRequestUrl(input);
  const table = pathname.slice("/rest/v1/".length);

  if (database.error) {
    return Response.json(database.error, { status: 400 });
  }

  const query = strictTableClient({ field_policies: database.rows }).from(
    table,
  );

  for (const [column, term] of searchParams) {
    if (column === "select") {
      query.select(term);
    } else if (term.startsWith("eq.")) {
      query.eq(column, term.slice(3));
    } else if (term === "is.null") {
      query.is(column, null);
    } else {
      throw new Error(`Unsupported field policy filter ${column}`);
    }
  }

  const { data } = await query;

  return Response.json(data);
});

const observed = vi.spyOn(sessionClient, "from");

function row(overrides: Partial<DatabaseRow> = {}): DatabaseRow {
  return {
    record_type: "donors",
    field_key: "email",
    surface: "donor",
    tenant_id: null,
    visible: true,
    editable: true,
    exportable: false,
    sensitivity_category: "contact",
    ...overrides,
  };
}

function operations(
  policy: ReturnType<Awaited<ReturnType<typeof loadFieldPolicies>>["get"]>,
) {
  return {
    visible: policy?.visible ?? false,
    editable: policy?.editable ?? false,
    exportable: policy?.exportable ?? false,
  };
}

const denied = { visible: false, editable: false, exportable: false };

beforeEach(() => {
  database.rows = [];
  database.error = null;
  observed.mockClear();
});

describe("loadFieldPolicies request scope (WP2b, AL-2675; NR-56)", () => {
  it("reads field_policies through the exact client the operation supplied", async () => {
    database.rows = [row()];
    await loadFieldPolicies({
      sessionClient,
      surface: "donor",
      recordType: "donors",
    });
    expect(observed).toHaveBeenCalledWith("field_policies");
  });
});

describe("loadFieldPolicies when the rules can't be read", () => {
  it.each([
    [
      "42501",
      403,
      { error: "You do not have permission to perform this action." },
    ],
    ["57014", 500, { error: "Internal error" }],
  ])(
    "keeps the reason %s behind its own words, and out of the answer",
    async (code, status, body) => {
      database.error = {
        code,
        message: "permission denied for table field_policies",
      };

      const failure: unknown = await loadFieldPolicies({
        sessionClient,
        surface: "donor",
        recordType: "donors",
      }).catch((error: unknown) => error);

      expect(failure).toMatchObject({
        message: "Unable to load field policies",
        cause: { code },
      });
      const response = toErrorResponse(failure);
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toEqual(body);
    },
  );
});

describe("loadFieldPolicies static ceiling", () => {
  it("returns a typed policy for a classified whole column", async () => {
    database.rows = [row()];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "donor",
      recordType: "donors",
    });

    expect(policies.get("email")).toEqual({
      recordType: "donors",
      fieldKey: "email",
      surface: "donor",
      tenantId: null,
      visible: true,
      editable: true,
      exportable: false,
      sensitivityCategory: "contact",
    });
  });

  it("retains the requested surface and record type", async () => {
    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "donor",
      recordType: "donors",
    });

    expect({
      surface: policies.surface,
      recordType: policies.recordType,
    }).toEqual({
      surface: "donor",
      recordType: "donors",
    });
  });

  it.each(["donor", "missionary", "public", "export"])(
    "does not synthesize permission for an unclassified key on %s",
    async (surface) => {
      const policies = await loadFieldPolicies({
        sessionClient,
        surface,
        recordType: "donors",
      });

      expect(operations(policies.get("future_private_column"))).toEqual(denied);
    },
  );

  it("leaves dotted keys inert even when an explicit positive row exists", async () => {
    database.rows = [row({ field_key: "address.street" })];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "donor",
      recordType: "donors",
    });

    expect(operations(policies.get("address.street"))).toEqual(denied);
  });

  it("reads a whole JSONB column without evaluating child keys", async () => {
    database.rows = [row({ field_key: "address" })];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "donor",
      recordType: "donors",
    });

    expect(policies.get("address")?.sensitivityCategory).toBe("contact");
  });

  it("does not infer child access from a positive whole-column policy", async () => {
    database.rows = [row({ field_key: "address" })];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "donor",
      recordType: "donors",
    });

    expect(operations(policies.get("address.street"))).toEqual(denied);
  });

  it("does not reuse policies from another record type", async () => {
    database.rows = [row()];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "donor",
      recordType: "profiles",
    });

    expect(operations(policies.get("email"))).toEqual(denied);
  });

  it("does not reuse policies from another surface", async () => {
    database.rows = [row()];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "missionary",
      recordType: "donors",
    });

    expect(operations(policies.get("email"))).toEqual(denied);
  });

  it("admits a benign classified baseline row on a future text surface with its exact flags", async () => {
    database.rows = [
      row({
        field_key: "display_name",
        surface: "future_surface_491",
        editable: false,
        exportable: true,
        sensitivity_category: "public",
      }),
    ];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "future_surface_491",
      recordType: "donors",
    });

    expect(policies.get("display_name")).toEqual({
      recordType: "donors",
      fieldKey: "display_name",
      surface: "future_surface_491",
      tenantId: null,
      visible: true,
      editable: false,
      exportable: true,
      sensitivityCategory: "public",
    });
  });

  it("keeps a future surface blind when no exact baseline row admits its field", async () => {
    database.rows = [
      row({ field_key: "display_name", sensitivity_category: "public" }),
    ];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "future_surface_491",
      recordType: "donors",
    });

    expect(operations(policies.get("display_name"))).toEqual(denied);
  });

  it("does not activate reserved tenant overrides", async () => {
    database.rows = [
      row({ visible: false, editable: false }),
      row({ tenant_id: "tenant-491", exportable: true }),
    ];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "donor",
      recordType: "donors",
      tenantId: "tenant-491",
    });

    expect(operations(policies.get("email"))).toEqual(denied);
  });

  it("fails closed when a stored category is unrecognized", async () => {
    database.rows = [
      row({ sensitivity_category: "future_sensitive_category" }),
    ];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "donor",
      recordType: "donors",
    });

    expect(operations(policies.get("email"))).toEqual(denied);
  });

  describe.each([
    "stripe_charge_id",
    "stripe_customer_id",
    "stripe_subscription_id",
    "stripe_payment_intent_id",
    "stripe_payment_method_id",
    "stripe_refund_ids",
  ])("%s", (fieldKey) => {
    it.each(["donor", "missionary", "public", "export", "future_surface_491"])(
      `${fieldKey} cannot disclose through an erroneously permissive row on %s`,
      async (surface) => {
        database.rows = [
          row({
            field_key: fieldKey,
            surface,
            exportable: true,
            sensitivity_category: "public",
          }),
        ];

        const policies = await loadFieldPolicies({
          sessionClient,
          surface,
          recordType: "donors",
        });

        expect(operations(policies.get(fieldKey))).toEqual(denied);
      },
    );
  });

  it.each([
    "stripe_charge_id",
    "stripe_customer_id",
    "stripe_subscription_id",
    "stripe_payment_intent_id",
    "stripe_payment_method_id",
    "stripe_refund_ids",
  ])(
    "%s remains non-exportable in Mission Control despite a permissive policy row",
    async (fieldKey) => {
      database.rows = [
        row({
          record_type: "donations",
          field_key: fieldKey,
          surface: "mission_control",
          exportable: true,
          sensitivity_category: "financial",
        }),
      ];

      const policies = await loadFieldPolicies({
        sessionClient,
        surface: "mission_control",
        recordType: "donations",
      });

      expect(policies.get(fieldKey)?.exportable ?? false).toBe(false);
    },
  );

  it("the refund identifier array remains non-editable in Mission Control despite a permissive policy row", async () => {
    database.rows = [
      row({
        record_type: "donations",
        field_key: "stripe_refund_ids",
        surface: "mission_control",
        exportable: true,
        sensitivity_category: "financial",
      }),
    ];

    const policies = await loadFieldPolicies({
      sessionClient,
      surface: "mission_control",
      recordType: "donations",
    });

    expect(policies.get("stripe_refund_ids")?.editable ?? false).toBe(false);
  });

  describe.each([
    "receipts",
    "gift_receipt_records",
    "contribution_receipt_snapshots",
  ])("%s", (recordType) => {
    it.each([
      "mission_control",
      "donor",
      "missionary",
      "public",
      "export",
      "future_surface_491",
    ])(
      `${recordType} cannot gain access from a row or fallback on %s`,
      async (surface) => {
        database.rows = [
          row({
            record_type: recordType,
            field_key: "amount",
            surface,
            exportable: true,
            sensitivity_category: "public",
          }),
          row({
            record_type: "donations",
            field_key: "amount",
            surface,
            exportable: true,
            sensitivity_category: "financial",
          }),
        ];

        const policies = await loadFieldPolicies({
          sessionClient,
          surface,
          recordType,
        });

        expect(operations(policies.get("amount"))).toEqual(denied);
      },
    );
  });
});
