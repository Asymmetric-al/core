import type { Address, Donor } from "./donor-types";

export type DonorsPageFilterState = {
  searchTerm: string;
  pledgeFilter: string;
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
    can_edit: false,
    contact_wish: null,
    updates_removed: null,
    is_anonymous: true,
  };
}

type PartnerAccess = Pick<Donor, "is_anonymous" | "own_partner" | "can_edit">;

export function getActivityUnavailableReason(
  donor: PartnerAccess,
): string | null {
  if (donor.is_anonymous) {
    return "Activity can’t be logged for anonymous partners";
  }

  if (donor.can_edit !== false) {
    return null;
  }

  return donor.own_partner === false
    ? "Notes, calls and meetings are only for partners on your own list"
    : "Activity can’t be logged for this partner";
}

export function getEditUnavailableReason(donor: PartnerAccess): string | null {
  if (donor.is_anonymous) {
    return "Anonymous partners’ details can’t be edited";
  }

  if (donor.can_edit !== false) {
    return null;
  }

  return donor.own_partner === false
    ? "Only partners on your own list can be edited here"
    : "This partner’s details can’t be edited";
}

export function getContactWishLabel(
  donor: Pick<Donor, "contact_wish" | "is_anonymous">,
): string | null {
  if (donor.is_anonymous || !donor.contact_wish) {
    return null;
  }

  return donor.contact_wish === "no_contact"
    ? "Asked not to be contacted"
    : "Asked not to be emailed";
}

type CallableDonor = Pick<
  Donor,
  "phone" | "mobile" | "is_anonymous" | "contact_wish"
>;

type EmailableDonor = Pick<Donor, "email" | "is_anonymous" | "contact_wish">;

export function getDonorCallHref(donor: CallableDonor): string | null {
  if (donor.is_anonymous || donor.contact_wish === "no_contact") {
    return null;
  }

  const number = donor.phone?.trim() || donor.mobile?.trim();

  if (!number) {
    return null;
  }

  return `tel:${number}`;
}

export function getDonorEmailHref(donor: EmailableDonor): string | null {
  if (donor.is_anonymous || donor.contact_wish) {
    return null;
  }

  const value = donor.email?.trim();

  if (!value) {
    return null;
  }

  return `mailto:${value}`;
}

const NO_CONTACT_REASON = "This partner asked not to be contacted";

export function getDonorCallUnavailableReason(
  donor: CallableDonor,
): string | null {
  if (donor.is_anonymous) {
    return "Anonymous partners can’t be called";
  }

  if (donor.contact_wish === "no_contact") {
    return NO_CONTACT_REASON;
  }

  return getDonorCallHref(donor) ? null : "No phone number on file";
}

export function getDonorEmailUnavailableReason(
  donor: EmailableDonor,
): string | null {
  if (donor.is_anonymous) {
    return "Anonymous partners can’t be emailed";
  }

  if (donor.contact_wish) {
    return donor.contact_wish === "no_contact"
      ? NO_CONTACT_REASON
      : "This partner asked not to be emailed";
  }

  return getDonorEmailHref(donor) ? null : "No email address on file";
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
