import { describe, expect, it } from "vitest";

import { filterAndSortDonors } from "../../../../apps/missionary/app/donors/donors-list-model";

import { createDonor } from "./partner-rows";

const defaultFilters = {
  searchTerm: "",
  pledgeFilter: "All",
  sortBy: "last_gift" as const,
  sortAsc: false,
};

describe("filterAndSortDonors", () => {
  it("matches search text across donor identity fields", () => {
    const donors = [
      createDonor({
        id: "name-match",
        name: "Ada Lovelace",
        email: "ada@example.com",
      }),
      createDonor({
        id: "org-match",
        name: "Grace Hopper",
        organization: "Naval Computing Lab",
      }),
      createDonor({
        id: "miss",
        name: "Katherine Johnson",
        email: "katherine@example.com",
      }),
    ];

    const result = filterAndSortDonors(donors, {
      ...defaultFilters,
      searchTerm: "computing",
    });

    expect(result.map((donor) => donor.id)).toEqual(["org-match"]);
  });

  it("trims search text before matching donor identity fields", () => {
    const donors = [
      createDonor({
        id: "alpha",
        name: "Alpha Partner",
        organization: "Local Computing Lab",
      }),
      createDonor({
        id: "zulu",
        name: "Zulu Partner",
      }),
    ];

    expect(
      filterAndSortDonors(donors, {
        ...defaultFilters,
        searchTerm: "  computing  ",
      }).map((donor) => donor.id),
    ).toEqual(["alpha"]);

    expect(
      filterAndSortDonors(donors, {
        ...defaultFilters,
        searchTerm: "   ",
        sortBy: "name",
        sortAsc: true,
      }).map((donor) => donor.id),
    ).toEqual(["alpha", "zulu"]);
  });

  it("applies the search and monthly giving filters together", () => {
    const donors = [
      createDonor({ id: "included", name: "Ada One", has_active_pledge: true }),
      createDonor({ id: "wrong-name", name: "Bo", has_active_pledge: true }),
      createDonor({ id: "wrong-pledge", name: "Ada Two" }),
    ];

    const matching = (pledgeFilter: string) =>
      filterAndSortDonors(donors, {
        ...defaultFilters,
        searchTerm: "ada",
        pledgeFilter,
      }).map((donor) => donor.id);

    expect(matching("Active")).toEqual(["included"]);
    expect(matching("Inactive")).toEqual(["wrong-pledge"]);
  });

  it("does not match a redacted anonymous partner on the original email", () => {
    const donors = [
      createDonor({
        id: "anonymous",
        name: "Anonymous partner",
        email: "",
      }),
      createDonor({
        id: "named",
        name: "Ada Lovelace",
        email: "ada@example.com",
      }),
    ];

    expect(
      filterAndSortDonors(donors, {
        ...defaultFilters,
        searchTerm: "ada@example.com",
      }).map((donor) => donor.id),
    ).toEqual(["named"]);
  });

  it("preserves the descending default for gift date", () => {
    const donors = [
      createDonor({
        id: "older-smaller",
        total_given: 100,
        last_gift_date: "2026-01-01T00:00:00.000Z",
      }),
      createDonor({
        id: "newer-larger",
        total_given: 500,
        last_gift_date: "2026-03-01T00:00:00.000Z",
      }),
    ];

    expect(
      filterAndSortDonors(donors, {
        ...defaultFilters,
        sortBy: "last_gift",
      }).map((donor) => donor.id),
    ).toEqual(["newer-larger", "older-smaller"]);
  });

  it("sorts names ascending when sortAsc is true", () => {
    const donors = [
      createDonor({ id: "alpha", name: "Alpha" }),
      createDonor({ id: "zulu", name: "Zulu" }),
    ];

    const result = filterAndSortDonors(donors, {
      ...defaultFilters,
      sortBy: "name",
      sortAsc: true,
    });

    expect(result.map((donor) => donor.id)).toEqual(["alpha", "zulu"]);
  });
});
