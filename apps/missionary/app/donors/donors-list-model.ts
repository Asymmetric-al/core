import { foldForSearch } from "@asym/lib/search-text";

import { parseDisplayDate } from "./donors-page-dates";

import type { Donor } from "./donor-types";

export type SortOption = "name" | "last_gift" | "joined_date";

interface DonorListFilters {
  searchTerm: string;
  pledgeFilter: string;
  sortBy: SortOption;
  sortAsc: boolean;
}

function includesSearchTerm(
  value: string | null | undefined,
  searchTerm: string,
): boolean {
  return foldForSearch(value || "").includes(searchTerm);
}

function matchesSearchTerm(
  donor: Donor,
  normalizedSearchTerm: string,
): boolean {
  return (
    includesSearchTerm(donor.name, normalizedSearchTerm) ||
    includesSearchTerm(donor.email, normalizedSearchTerm) ||
    includesSearchTerm(donor.location, normalizedSearchTerm) ||
    includesSearchTerm(donor.organization, normalizedSearchTerm)
  );
}

function matchesPledge(donor: Donor, pledgeFilter: string): boolean {
  if (pledgeFilter === "All") {
    return true;
  }

  if (pledgeFilter === "Active") {
    return donor.has_active_pledge;
  }

  return pledgeFilter === "Inactive" && !donor.has_active_pledge;
}

function compareDonors(a: Donor, b: Donor, sortBy: SortOption): number {
  switch (sortBy) {
    case "name": {
      return (a.name || "").localeCompare(b.name || "");
    }

    case "last_gift": {
      const dateA = a.last_gift_date
        ? parseDisplayDate(a.last_gift_date).getTime()
        : 0;

      const dateB = b.last_gift_date
        ? parseDisplayDate(b.last_gift_date).getTime()
        : 0;

      return dateA - dateB;
    }

    case "joined_date": {
      const joinA = a.joined_date
        ? parseDisplayDate(a.joined_date).getTime()
        : 0;

      const joinB = b.joined_date
        ? parseDisplayDate(b.joined_date).getTime()
        : 0;

      return joinA - joinB;
    }

    default: {
      const exhaustive: never = sortBy;
      throw new Error(`Unhandled donor sort: ${String(exhaustive)}`);
    }
  }
}

export function filterAndSortDonors(
  donors: Donor[],
  filters: DonorListFilters,
): Donor[] {
  const normalizedSearchTerm = foldForSearch(filters.searchTerm.trim());

  return donors
    .filter((donor) => {
      const matchesSearch = matchesSearchTerm(donor, normalizedSearchTerm);

      return matchesSearch && matchesPledge(donor, filters.pledgeFilter);
    })
    .sort((a, b) => {
      const comparison = compareDonors(a, b, filters.sortBy);

      return filters.sortAsc ? comparison : -comparison;
    });
}
