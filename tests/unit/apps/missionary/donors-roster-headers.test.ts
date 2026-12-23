import { describe, expect, it } from "vitest";

import { createDonorColumns } from "../../../../apps/missionary/app/donors/donors-page-columns";

// The roster sorts through its own Sort menu. Headers that look sortable (or
// open a menu that only hides the column) would be a second, misleading way.
describe("partner roster headers", () => {
  it("shows the visible columns as plain titles", () => {
    const columns = createDonorColumns();

    const name = columns.find(
      (candidate) =>
        "accessorKey" in candidate && candidate.accessorKey === "name",
    );

    expect(name?.enableSorting).toBe(false);
    expect(name?.enableHiding).toBe(false);
  });

  it("offers no lifetime giving or status column", () => {
    const keys = createDonorColumns().map((column) =>
      "accessorKey" in column ? column.accessorKey : column.id,
    );

    expect(keys).toEqual(["name", "frequency"]);
  });
});
