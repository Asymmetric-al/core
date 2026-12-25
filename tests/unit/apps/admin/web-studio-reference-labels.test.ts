import { describe, expect, it, vi } from "vitest";

import {
  isNamedReferenceColumn,
  isReferenceColumn,
  loadReferenceLabels,
  referenceColumnTitle,
} from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/reference-labels";

const labels = {
  missionaryId: [{ value: "5b0c-01", label: "Grace Okafor" }],
  fundId: [{ value: "f-01", label: "Clean Water" }],
};

describe("reference columns", () => {
  it("heads a reference column by the record it names once names load", () => {
    expect(referenceColumnTitle("missionaryId", labels)).toBe("Missionary");
    expect(referenceColumnTitle("fundId", labels)).toBe("Fund");
    expect(referenceColumnTitle("title", labels)).toBeNull();
    // Without names the cells show IDs: the field's own heading stands.
    expect(referenceColumnTitle("missionaryId", {})).toBeNull();
    expect(isNamedReferenceColumn("fundId", { fundId: [] })).toBe(false);
    expect(isNamedReferenceColumn("fundId", labels)).toBe(true);
    // Inherited object keys are not reference columns.
    expect(isReferenceColumn("constructor")).toBe(false);
    expect(
      referenceColumnTitle("toString", {
        toString: [{ value: "x", label: "y" }],
      }),
    ).toBeNull();
  });
});

describe("reference labels past the first page (ISM-63)", () => {
  it("names a fund and a missionary past the directory's 200-row page", async () => {
    const fetcher = vi.fn(async (path: string) => {
      const params = new URLSearchParams(path.split("?")[1]);
      const offset = Number(params.get("offset"));
      const count = offset === 0 ? 200 : 1;

      if (path.startsWith("/api/admin/funds?")) {
        return Response.json({
          funds: Array.from({ length: count }, (_, i) => ({
            id: `f-${offset + i}`,
            name: `Fund ${offset + i}`,
          })),
        });
      }

      return Response.json({
        missionaries: Array.from({ length: count }, (_, i) => ({
          id: `m-${offset + i}`,
          profile: { full_name: `Missionary ${offset + i}` },
        })),
      });
    });

    const { labels: named, unavailable } = await loadReferenceLabels({
      accessors: ["missionaryId", "fundId"],
      fetcher,
    });

    expect(unavailable).toEqual([]);
    expect(named.fundId).toHaveLength(201);
    expect(named.fundId?.at(-1)).toEqual({ value: "f-200", label: "Fund 200" });
    expect(named.missionaryId).toHaveLength(201);
    expect(named.missionaryId?.at(-1)).toEqual({
      value: "m-200",
      label: "Missionary 200",
    });
  });

  it("reports the list whose later page fails and keeps the other's names", async () => {
    const fetcher = vi.fn(async (path: string) => {
      if (path.startsWith("/api/admin/missionaries?")) {
        return Response.json({
          missionaries: [{ id: "m-1", profile: { full_name: "Grace Okafor" } }],
        });
      }

      return path.endsWith("offset=0")
        ? Response.json({
            funds: Array.from({ length: 200 }, (_, i) => ({
              id: `f-${i}`,
              name: `Fund ${i}`,
            })),
          })
        : new Response("down", { status: 503 });
    });

    await expect(
      loadReferenceLabels({ accessors: ["missionaryId", "fundId"], fetcher }),
    ).resolves.toEqual({
      labels: { missionaryId: [{ value: "m-1", label: "Grace Okafor" }] },
      unavailable: ["fundId"],
    });
  });
});
