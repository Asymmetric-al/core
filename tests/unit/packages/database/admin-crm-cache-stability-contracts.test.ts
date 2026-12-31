import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const root = new URL("../../../../", import.meta.url);

function readRepoFile(path: string) {
  return readFileSync(new URL(path, root), "utf-8");
}

describe("admin CRM TanStack cache stability contracts", () => {
  it("normalizes the relationships domain filter inside the query key", () => {
    const source = readRepoFile(
      "packages/database/hooks/admin-crm-relationships.ts",
    );

    // Sorted, stable serialization keeps equivalent domain sets on one entry.
    expect(source).toMatch(/\[\.\.\.domains\]\.sort\(\)/);
    expect(source).toMatch(/domains: selectedDomains, search/);
    expect(source).toMatch(
      /fetchCrmRelationships\(\{\s*domains: selectedDomains,/,
    );
  });

  it("bounds the party window without staging a second collection", () => {
    const partiesSource = readRepoFile(
      "packages/database/hooks/admin-crm-parties.ts",
    );

    const keysetSource = readRepoFile(
      "packages/database/hooks/crm-keyset-list.ts",
    );

    expect(partiesSource).toContain("useCrmKeysetList");
    expect(partiesSource).not.toMatch(/maxPages/);
    expect(partiesSource).not.toMatch(
      /useGridStaging|useLiveQuery|placeholderData/,
    );
    expect(keysetSource).toContain("const WINDOW_PAGES = 20;");
    expect(keysetSource).toMatch(
      /getNextPageParam:[^?]+pages\.length < WINDOW_PAGES/,
    );
    expect(keysetSource).toMatch(
      /getPreviousPageParam:[^?]+pages\.length < WINDOW_PAGES/,
    );
    expect(keysetSource).not.toMatch(/maxPages/);
    expect(keysetSource).not.toMatch(
      /useGridStaging|useLiveQuery|placeholderData/,
    );
  });

  it("invalidates the drawer detail query when CRM mutations succeed", () => {
    const hookSource = readRepoFile(
      "packages/database/hooks/admin-crm-detail.ts",
    );

    const drawerSource = readRepoFile(
      "apps/admin/app/(app)/crm/detail-drawer.tsx",
    );

    // The drawer reads detail via this hook, keyed under the detail prefix.
    expect(drawerSource).toMatch(/useAdminCrmRecordDetail\(contact\.id\)/);
    expect(drawerSource).toMatch(/useCreateLinkedCrmNote\(contact\.id\)/);
    expect(hookSource).toMatch(/ADMIN_CRM_RECORD_DETAIL_QUERY_KEY/);
    expect(hookSource).toMatch(/"admin",\s*"crm",\s*"records",\s*"detail"/);
    expect(hookSource).toMatch(
      /CRM_DETAIL_QUERY_KEY = ADMIN_CRM_RECORD_DETAIL_QUERY_KEY/,
    );

    // Note save must invalidate the detail prefix so the open record refetches.
    const detailInvalidations = hookSource.match(
      /queryKey: CRM_DETAIL_QUERY_KEY/g,
    );

    expect(detailInvalidations?.length ?? 0).toBeGreaterThanOrEqual(1);

    const listInvalidations = hookSource.match(
      /queryKey: CRM_RECORDS_QUERY_KEY/g,
    );

    expect(listInvalidations?.length ?? 0).toBeGreaterThanOrEqual(1);
  });
});
