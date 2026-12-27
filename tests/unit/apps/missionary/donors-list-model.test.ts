import { describe, expect, it } from "vitest";

import { filterAndSortDonors } from "../../../../apps/missionary/app/donors/donors-list-model";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const defaultFilters = {
  searchTerm: "",
  pledgeFilter: "All",
  sortBy: "last_gift" as const,
  sortAsc: false,
};

function createDonor(overrides: Partial<Donor>): Donor {
  return {
    id: "donor-1",
    name: "Default Donor",
    initials: "DD",
    type: "Individual",
    status: "Active",
    total_given: 0,
    last_gift_date: null,
    last_gift_amount: null,
    frequency: "One-time",
    email: "default@example.com",
    phone: "555-0100",
    preferred_contact: "email",
    location: "Unknown",
    address: {},
    joined_date: "2026-01-01T00:00:00.000Z",
    tags: [],
    score: 0,
    activities: [],
    recurring_donations: [],
    has_active_pledge: false,
    ...overrides,
  };
}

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

  it.each(["quinones", "QUIÑONES", "Quin\u0303ones"])(
    "finds a partner's name, organization and location with or without accents, typed as %s",
    (searchTerm) => {
      const donors = [
        createDonor({ id: "accented", name: "Ana Quiñones" }),
        createDonor({ id: "plain", name: "Jose Quinones" }),
        createDonor({ id: "separate-accent", name: "Luis Quin\u0303ones" }),
        createDonor({ id: "organization", organization: "Fundación Quiñones" }),
        createDonor({ id: "location", location: "Quiñones, Puerto Rico" }),
        createDonor({ id: "miss", name: "Ana Quintero" }),
      ];

      expect(
        filterAndSortDonors(donors, { ...defaultFilters, searchTerm })
          .map((donor) => donor.id)
          .toSorted((a, b) => a.localeCompare(b)),
      ).toEqual([
        "accented",
        "location",
        "organization",
        "plain",
        "separate-accent",
      ]);
    },
  );

  it("keeps the letters of other scripts apart and takes every character as text", () => {
    const donors = [
      createDonor({ id: "short-i", name: "Йовков" }),
      createDonor({ id: "plain-i", name: "Иовков" }),
      createDonor({ id: "signs", name: "100% (a_b) [c]" }),
    ];

    const found = (searchTerm: string) =>
      filterAndSortDonors(donors, { ...defaultFilters, searchTerm }).map(
        (donor) => donor.id,
      );

    expect(found("йовков")).toEqual(["short-i"]);
    expect(found("Йовков".normalize("NFD"))).toEqual(["short-i"]);
    expect(found("иовков")).toEqual(["plain-i"]);
    expect(found("0% (A_B) [")).toEqual(["signs"]);
    expect(found("100.")).toEqual([]);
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

  it("finds a hidden partner by the words shown, with or without accents", () => {
    const donors = [
      createDonor({ id: "anonymous", name: "Anonymous partner", email: "" }),
      createDonor({ id: "named", name: "Ana Quiñones" }),
    ];

    const found = (searchTerm: string) =>
      filterAndSortDonors(donors, { ...defaultFilters, searchTerm }).map(
        (donor) => donor.id,
      );

    expect(found("ánonymous")).toEqual(["anonymous"]);
    expect(found("quinones")).toEqual(["named"]);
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
