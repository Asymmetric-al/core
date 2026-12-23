import type { Address, Donor } from "./donor-types";

export type DonorsPageFilterState = {
  searchTerm: string;
  pledgeFilter: string;
};

export type DonorsPageSummary = {
  activePledgeCount: number;
  monthlyPledgeTotal: number | null;
};

export function createDefaultDonorsFilters(): DonorsPageFilterState {
  return {
    searchTerm: "",
    pledgeFilter: "All",
  };
}

export function hasDonorsActiveFilters(filters: DonorsPageFilterState) {
  return filters.pledgeFilter !== "All" || filters.searchTerm.trim().length > 0;
}

export type PartnerLinkStep = "wait" | "open" | "load-more" | "missing";

/**
 * What to do with a link that names one partner (`/donors?partner=<id>`).
 * Partners load a page at a time, so a partner who isn't loaded yet may be
 * on a later page; only once every page is in can they be called missing.
 */
export function nextPartnerLinkStep(
  partnerId: string,
  loadedIds: readonly string[],
  list: {
    isLoading: boolean;
    hasError: boolean;
    hasMore: boolean;
    isLoadingMore: boolean;
  },
): PartnerLinkStep {
  if (list.isLoading || list.hasError) {
    return "wait";
  }

  if (loadedIds.includes(partnerId)) {
    return "open";
  }

  if (list.isLoadingMore) {
    return "wait";
  }

  return list.hasMore ? "load-more" : "missing";
}

export const ANONYMOUS_DONOR_LABEL = "Anonymous partner";

function anonymousDonorInitials(label: string) {
  return (
    label
      .split(" ")
      .map((part) => part[0] ?? "")
      .join("")
      .toUpperCase()
      .slice(0, 2) || "??"
  );
}

export function toPartnerSafeDonor(donor: Donor): Donor {
  if (!donor.is_anonymous) {
    return donor;
  }

  return {
    ...donor,
    type: null,
    name: ANONYMOUS_DONOR_LABEL,
    initials: anonymousDonorInitials(ANONYMOUS_DONOR_LABEL),
    email: "",
    phone: "",
    mobile: undefined,
    work_phone: undefined,
    avatar_url: undefined,
    location: "",
    address: {},
    work_address: undefined,
    website: undefined,
    organization: undefined,
    title: undefined,
    birthday: undefined,
    anniversary: undefined,
    spouse: undefined,
    notes: undefined,
    tags: [],
    activities: [],
    recurring_donations: [],
    is_anonymous: true,
  };
}

export function getDonorCallHref(
  donor: Pick<Donor, "phone" | "mobile" | "is_anonymous">,
): string | null {
  if (donor.is_anonymous) {
    return null;
  }

  const number = donor.phone?.trim() || donor.mobile?.trim();

  if (!number) {
    return null;
  }

  return `tel:${number}`;
}

export function getDonorEmailHref(
  email: string | null | undefined,
  isAnonymous = false,
): string | null {
  if (isAnonymous) {
    return null;
  }

  const value = email?.trim();

  if (!value) {
    return null;
  }

  return `mailto:${value}`;
}

export function getDonorCallUnavailableReason(
  donor: Pick<Donor, "phone" | "mobile" | "is_anonymous">,
): string | null {
  if (donor.is_anonymous) {
    return "Anonymous partners can’t be called";
  }

  return getDonorCallHref(donor) ? null : "No phone number on file";
}

export function getDonorEmailUnavailableReason(
  email: string | null | undefined,
  isAnonymous = false,
): string | null {
  if (isAnonymous) {
    return "Anonymous partners can’t be emailed";
  }

  return getDonorEmailHref(email) ? null : "No email address on file";
}

export function createDonorsPageSummary(donors: Donor[]): DonorsPageSummary {
  const summary: DonorsPageSummary = {
    activePledgeCount: 0,
    monthlyPledgeTotal: null,
  };

  for (const donor of donors) {
    if (donor.has_active_pledge) {
      summary.activePledgeCount += 1;
    }
  }

  return summary;
}

export function formatDonorAddress(address: Address): string[] {
  const parts: string[] = [];

  if (address.street) {
    parts.push(address.street);
  }

  if (address.street2) {
    parts.push(address.street2);
  }

  const cityLine = [address.city, address.state, address.zip]
    .filter(Boolean)
    .join(", ");

  if (cityLine) {
    parts.push(cityLine);
  }

  if (
    address.country &&
    address.country !== "United States" &&
    address.country !== "USA"
  ) {
    parts.push(address.country);
  }

  return parts;
}

export function getGivingHistoryRows(donor: Donor | null) {
  return (donor?.activities ?? []).filter(
    (activity) => activity.type === "gift",
  );
}

export function noGiftDateLabel(donor: Donor) {
  return donor.has_gift_history === false ? "No gifts yet" : "—";
}

export function emptyGivingTitle(donor: Donor) {
  if (donor.is_anonymous) {
    return "Gifts aren’t shown for anonymous partners";
  }

  return donor.has_gift_history === false
    ? "No gifts yet"
    : "No giving history available";
}
