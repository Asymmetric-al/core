import { beforeAll, describe, expect, it } from "vitest";

/**
 * CRM grids size to their panel: the name column takes the leftover width,
 * and lower-priority columns start hidden when the panel cannot fit them, so
 * names are not cut off while low-value columns hold space and the grid never
 * scrolls sideways by default.
 */

type Visibility = Record<string, boolean>;

type Layout = {
  columnVisibility: Visibility;
  columnSizing: Record<string, number>;
};

type LayoutColumn = { id: string; size: number; minSize?: number };

let resolveCrmGridLayout: (input: {
  width: number | null;
  columns: LayoutColumn[];
  fillColumnId: string;
  tiers: Visibility[];
  overrides: Visibility;
  keepVisible?: string[];
  fillMinimums?: (number | undefined)[];
}) => Layout;

let crmGridLayoutColumns: typeof import("../../../../../apps/admin/app/(app)/crm/use-crm-grid-layout").crmGridLayoutColumns;

let diffCrmColumnVisibility: (
  next: Visibility,
  defaults: Visibility,
) => Visibility;

let applyCrmColumnToggle: (
  current: Visibility,
  next: Visibility,
  defaults: Visibility,
) => Visibility;

beforeAll(async () => {
  ({
    resolveCrmGridLayout,
    crmGridLayoutColumns,
    diffCrmColumnVisibility,
    applyCrmColumnToggle,
  } =
    await import("../../../../../apps/admin/app/(app)/crm/use-crm-grid-layout"));
});

const columns = [
  { id: "name", size: 260, minSize: 240 },
  { id: "type", size: 110 },
  { id: "owner", size: 180 },
  { id: "amount", size: 130 },
  { id: "tags", size: 120 },
];

const tiers: Visibility[] = [
  {},
  { tags: false },
  { tags: false, owner: false },
];

function visibleTotal(layout: Layout): number {
  return columns
    .filter((column) => layout.columnVisibility[column.id] !== false)
    .reduce(
      (sum, column) => sum + (layout.columnSizing[column.id] ?? column.size),
      0,
    );
}

describe("CRM grid layout", () => {
  it("keeps the widest tier and declared sizes before the panel is measured", () => {
    const layout = resolveCrmGridLayout({
      width: null,
      columns,
      fillColumnId: "name",
      tiers,
      overrides: {},
    });

    expect(layout.columnVisibility).toEqual({});
    expect(layout.columnSizing).toEqual({});
  });

  it("gives the leftover width to the name column when every column fits", () => {
    const layout = resolveCrmGridLayout({
      width: 1000,
      columns,
      fillColumnId: "name",
      tiers,
      overrides: {},
    });

    expect(layout.columnVisibility).toEqual({});
    expect(layout.columnSizing).toEqual({ name: 1000 - 110 - 180 - 130 - 120 });
    expect(visibleTotal(layout)).toBe(1000);
  });

  it("drops to the first tier that fits instead of scrolling sideways", () => {
    const medium = resolveCrmGridLayout({
      width: 700,
      columns,
      fillColumnId: "name",
      tiers,
      overrides: {},
    });

    expect(medium.columnVisibility).toEqual({ tags: false });
    expect(visibleTotal(medium)).toBe(700);

    const narrow = resolveCrmGridLayout({
      width: 500,
      columns,
      fillColumnId: "name",
      tiers,
      overrides: {},
    });

    expect(narrow.columnVisibility).toEqual({ tags: false, owner: false });
    expect(visibleTotal(narrow)).toBe(500);
  });

  it("lets View menu choices win and keeps the name at its minimum", () => {
    const layout = resolveCrmGridLayout({
      width: 500,
      columns,
      fillColumnId: "name",
      tiers,
      overrides: { tags: true, owner: true },
    });

    expect(layout.columnVisibility).toEqual({ tags: true, owner: true });
    // Too many columns for the panel: the name holds its minimum and the
    // grid scrolls, rather than squeezing the name to nothing.
    expect(layout.columnSizing).toEqual({ name: 240 });
  });

  it("keeps a sorted or filtered column visible, dropping to a tier that fits it", () => {
    // tags is hidden from the second tier on, but it is the sorted column.
    const layout = resolveCrmGridLayout({
      width: 700,
      columns,
      fillColumnId: "name",
      tiers,
      overrides: {},
      keepVisible: ["tags"],
    });

    expect(layout.columnVisibility).toEqual({ tags: true, owner: false });
    expect(visibleTotal(layout)).toBe(700);
  });

  it("still lets a View menu choice hide a kept column", () => {
    const layout = resolveCrmGridLayout({
      width: 1000,
      columns,
      fillColumnId: "name",
      tiers,
      overrides: { tags: false },
      keepVisible: ["tags"],
    });

    expect(layout.columnVisibility.tags).toBe(false);
  });

  it("chooses a tier only when it leaves the name its tier minimum", () => {
    // The widest tier needs the name at 400px or more, not just its 240px
    // column minimum; below that the next tier (tags hidden) is used.
    const resolve = (width: number) =>
      resolveCrmGridLayout({
        width,
        columns,
        fillColumnId: "name",
        tiers,
        overrides: {},
        fillMinimums: [400],
      });

    // 110 + 180 + 130 + 120 = 540 beside the name: 940 leaves it 400.
    expect(resolve(940).columnVisibility).toEqual({});
    expect(resolve(940).columnSizing).toEqual({ name: 400 });
    expect(resolve(939).columnVisibility).toEqual({ tags: false });
    expect(visibleTotal(resolve(939))).toBe(939);
  });

  it("reads ids and sizes from column definitions", () => {
    expect(
      crmGridLayoutColumns([
        { id: "displayName", size: 260, minSize: 240 },
        { accessorKey: "recordType", size: 110 },
        { accessorKey: "tags" },
      ]),
    ).toEqual([
      { id: "displayName", size: 260, minSize: 240 },
      { id: "recordType", size: 110, minSize: undefined },
      { id: "tags", size: 150, minSize: undefined },
    ]);
  });

  it("stores only the columns the viewer changed from the defaults", () => {
    expect(
      diffCrmColumnVisibility(
        { tags: false, owner: true, type: true },
        { tags: false },
      ),
    ).toEqual({});
    expect(
      diffCrmColumnVisibility({ tags: true, owner: false }, { tags: false }),
    ).toEqual({ tags: true, owner: false });
  });

  it("preserves hidden overrides on a narrow width when toggling another column", () => {
    const defaults = { tags: false, owner: false };
    const current = { tags: true, owner: false };

    const toggledOff = applyCrmColumnToggle(
      current,
      { tags: false, owner: false },
      defaults,
    );

    expect(toggledOff).toEqual({ owner: false });

    const roundTripped = applyCrmColumnToggle(
      {},
      { tags: true, owner: false },
      defaults,
    );

    expect(roundTripped).toEqual({ tags: true });
    expect(
      applyCrmColumnToggle(
        roundTripped,
        { tags: false, owner: false },
        defaults,
      ),
    ).toEqual({});
  });
});

describe("CRM party column budget", () => {
  it.each([
    "all",
    "people",
    "churches",
    "organizations",
    "households",
  ] as const)(
    "keeps identity, actions and sort visible in %s",
    async (scope) => {
      const { getCrmColumns, columnTiers } =
        await import("../../../../../apps/admin/app/(app)/crm/columns");

      const fields = crmGridLayoutColumns(
        getCrmColumns({ scope, onViewRecord: () => {} }),
      );

      const choices = columnTiers(scope);
      expect(fields.map((item) => item.id)).not.toContain("lifetimeGiving");

      for (const width of [580, 820, 1160, 1440]) {
        const { columnVisibility, columnSizing } = resolveCrmGridLayout({
          width,
          columns: fields,
          fillColumnId: "name",
          tiers: choices,
          keepVisible: ["createdAt"],
          overrides: {},
        });

        for (const id of ["name", "actions", "createdAt"]) {
          expect(columnVisibility[id]).not.toBe(false);
        }

        let used = 0;

        for (const c of fields) {
          if (columnVisibility[c.id] !== false) {
            used += columnSizing[c.id] ?? c.size;
          }
        }

        expect(used).toBeLessThanOrEqual(width);
        expect(columnSizing.name).toBeGreaterThanOrEqual(254);
      }
    },
  );
});
