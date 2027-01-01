import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

export function createDonor(overrides: Partial<Donor>): Donor {
  return {
    id: "donor-1",
    name: "Default Donor",
    initials: "DD",
    type: "Person",
    status: "Active",
    total_given: null,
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
    is_anonymous: false,
    own_partner: true,
    can_edit: true,
    ...overrides,
  };
}

export function createPartner(
  id: string,
  name: string,
  overrides: Partial<Donor>,
): Donor {
  return createDonor({
    id,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    total_given: null,
    email: `${id}@example.test`,
    location: "Fixture City",
    joined_date: "2026-01-01T12:00:00Z",
    ...overrides,
  });
}

export const partner = createPartner("unset-a", "Avery Stone", {
  initials: "AS",
  tags: ["monthly"],
});
