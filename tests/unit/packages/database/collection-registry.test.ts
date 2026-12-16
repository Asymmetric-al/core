import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { collectionRegistry } from "../../../../packages/database/collections";

describe("collection registry", () => {
  it("has no kind for a browser table or local-only collection: the apps read table rows through their own routes (AL-2671 N6 part 3a)", () => {
    const source = readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../../packages/database/collections/registry.ts",
      ),
      "utf-8",
    );

    expect(source).not.toContain('"supabase-table"');
    expect(source).not.toContain('"local-only"');
  });

  it("promises no table a browser collection later (AL-2671 N6 part 3a, fix round)", () => {
    expect(
      collectionRegistry
        .filter((entry) =>
          /before browser collection|live query composition/i.test(entry.notes),
        )
        .map((entry) => entry.name),
    ).toEqual([]);
  });

  it("keeps registry names unique", () => {
    const names = collectionRegistry.map((entry) => entry.name);

    expect(new Set(names).size).toBe(names.length);
  });

  it("realtime-syncs no table to the browser (AL-2671 N6 part 3a)", () => {
    expect(collectionRegistry.map((entry) => entry.realtime)).not.toContain(
      "enabled",
    );
  });

  it("marks Support Hub collections as route-backed server-command reads", () => {
    const supportHub = collectionRegistry.find(
      (entry) => entry.name === "supportHubCollections",
    );

    expect(supportHub).toMatchObject({
      kind: "route-backed",
      mutationPolicy: "server-command",
      realtime: "not-applicable",
      rls: "not-applicable",
    });
    expect(supportHub?.notes).not.toContain("local-only");
    expect(supportHub?.notes).toContain("no tenant-wide messages collection");
    expect(supportHub?.notes).toContain("route + adapter");
  });

  it("keeps the requested tables server-only: page code reaches them only through its own app's API", () => {
    const serverOnlyTables = collectionRegistry
      .filter((entry) => entry.kind === "server-only")
      .map((entry) => entry.tableName)
      .toSorted();

    expect(serverOnlyTables).toEqual([
      "donor_feed_preferences",
      "follower_requests",
      "missionary_tasks",
      "pdf_templates",
      "tenants",
    ]);
  });
});
