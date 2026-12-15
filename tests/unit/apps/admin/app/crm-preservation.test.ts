import { describe, expect, it } from "vitest";

import { crmInitials } from "../../../../../apps/admin/app/(app)/crm/crm-display";
import { writeCrmUrlState } from "../../../../../apps/admin/app/(app)/crm/crm-url-state";
import { getCrmSearchValue } from "../../../../../apps/admin/app/(app)/crm/records-grid";
import {
  crmRelationshipAuthority,
  crmRelationshipColumnTiers,
  crmRelationshipSecondaryLabel,
} from "../../../../../apps/admin/app/(app)/crm/relationships/columns";
import {
  diffCrmColumnVisibility,
  resolveCrmGridLayout,
} from "../../../../../apps/admin/app/(app)/crm/use-crm-grid-layout";

import type { CrmRelationshipRow } from "@asym/database/types";

function relationshipRow(
  overrides: Partial<CrmRelationshipRow> = {},
): CrmRelationshipRow {
  return {
    id: "rel-1",
    recordKind: "person",
    recordId: "rec-1",
    donorId: "donor-1",
    domain: "people",
    displayName: "Grace Community",
    secondaryLabel: null,
    relationshipKind: "donor",
    status: "active",
    location: null,
    sourceSystem: "Asym CRM",
    authorityScope: "crm_relationship",
    authorityLabel: "CRM",
    memberCount: null,
    commitmentAmountCents: null,
    commitmentCurrency: null,
    commitmentFrequency: null,
    lastActivityAt: null,
    primaryContactName: null,
    tenantId: "tenant-1",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    dedupeKey: null,
    ...overrides,
  };
}

describe("crm lint repair preservation", () => {
  it("preserves crmInitials behavior for empty, single, and multi-word names", () => {
    expect(crmInitials("")).toBe("?");
    expect(crmInitials("   ")).toBe("?");
    expect(crmInitials("A")).toBe("A");
    expect(crmInitials("Grace")).toBe("GR");
    expect(crmInitials("Grace Hopper")).toBe("GH");
    expect(crmInitials("Grace Brewster Murray Hopper")).toBe("GH");
  });

  it("preserves key absence in crmRelationshipColumnTiers without emitting undefined keys", () => {
    const both = crmRelationshipColumnTiers([
      relationshipRow({
        primaryContactName: "Jordan",
        commitmentAmountCents: 5000,
      }),
    ]);

    const contactOnly = crmRelationshipColumnTiers([
      relationshipRow({ primaryContactName: "Jordan" }),
    ]);

    const commitmentOnly = crmRelationshipColumnTiers([
      relationshipRow({ commitmentAmountCents: 0 }),
    ]);

    const neither = crmRelationshipColumnTiers([relationshipRow()]);

    expect(Object.hasOwn(both[0] ?? {}, "primaryContactName")).toBe(false);
    expect(Object.hasOwn(both[0] ?? {}, "commitmentAmountCents")).toBe(false);
    expect(Object.hasOwn(contactOnly[0] ?? {}, "primaryContactName")).toBe(
      false,
    );
    expect(contactOnly[0]?.commitmentAmountCents).toBe(false);
    expect(commitmentOnly[0]?.primaryContactName).toBe(false);
    expect(
      Object.hasOwn(commitmentOnly[0] ?? {}, "commitmentAmountCents"),
    ).toBe(false);
    expect(neither[0]?.primaryContactName).toBe(false);
    expect(neither[0]?.commitmentAmountCents).toBe(false);
  });

  it("maps every relationship authorityScope including crm_relationship", () => {
    expect(
      crmRelationshipAuthority(
        relationshipRow({ authorityScope: "crm_relationship" }),
      ),
    ).toBe("CRM");
    expect(
      crmRelationshipAuthority(
        relationshipRow({ authorityScope: "finance_summary" }),
      ),
    ).toBe("Summary from Contributions");
    expect(
      crmRelationshipAuthority(
        relationshipRow({ authorityScope: "member_care" }),
      ),
    ).toBe("Kept in Member Care");
    expect(
      crmRelationshipAuthority(
        relationshipRow({ authorityScope: "care_excluded" }),
      ),
    ).toBe("Kept in Member Care");
  });

  it("deduplicates secondaryLabel against frequency and contact name", () => {
    expect(
      crmRelationshipSecondaryLabel(
        relationshipRow({
          secondaryLabel: "Monthly",
          commitmentFrequency: " monthly ",
        }),
      ),
    ).toBeNull();
    expect(
      crmRelationshipSecondaryLabel(
        relationshipRow({
          secondaryLabel: "Lead Pastor",
          primaryContactName: "Jordan",
        }),
      ),
    ).toBe("Lead Pastor");
  });

  it("preserves CRM URL search and grid layout width resolution", () => {
    expect(
      getCrmSearchValue([{ id: "displayName", value: ["not-a-string"] }]),
    ).toBe("");
    expect(getCrmSearchValue([{ id: "displayName", value: "grace" }])).toBe(
      "grace",
    );

    const params = writeCrmUrlState(new URLSearchParams("donor=123"), {
      columnFilters: [{ id: "displayName", value: "  hopper  " }],
      sorting: [],
      view: "table",
    });

    expect(params.get("donor")).toBe("123");
    expect(params.get("q")).toBe("hopper");

    const layout = resolveCrmGridLayout({
      width: null,
      columns: [
        { id: "displayName", size: 260, minSize: 280 },
        { id: "status", size: 100 },
      ],
      fillColumnId: "displayName",
      tiers: [{ status: true }, { status: false }],
      overrides: { status: false },
    });

    expect(layout.columnSizing).toEqual({});
    expect(layout.columnVisibility).toEqual({ status: false });
    expect(
      diffCrmColumnVisibility({ status: false }, { status: true }),
    ).toEqual({ status: false });
  });
});
