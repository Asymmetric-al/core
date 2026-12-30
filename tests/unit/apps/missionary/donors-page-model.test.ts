import { describe, expect, it } from "vitest";

import { ANONYMOUS_DONOR_LABEL } from "../../../../packages/api/src/missionary-portal/redaction";

import {
  createDefaultDonorsFilters,
  formatDonorAddress,
  getDonorCallHref,
  getDonorCallUnavailableReason,
  getDonorEmailHref,
  getDonorEmailUnavailableReason,
  hasDonorsActiveFilters,
  nextPartnerLinkStep,
  toPartnerSafeDonor,
  ANONYMOUS_DONOR_LABEL as PARTNER_ANONYMOUS_DONOR_LABEL,
} from "../../../../apps/missionary/app/donors/donors-page-model";

import type {
  Activity,
  RecurringDonation,
} from "../../../../apps/missionary/app/donors/donor-types";
import { createDonor } from "./partner-rows";

function createRecurringDonation(
  overrides: Partial<RecurringDonation>,
): RecurringDonation {
  return {
    id: "recurring-1",
    amount: 0,
    currency: "USD",
    frequency: "Monthly",
    status: "active",
    start_date: "2026-01-01T00:00:00.000Z",
    total_paid: 0,
    total_expected: 0,
    payments_completed: 0,
    payments_remaining: 0,
    ...overrides,
  };
}

function createActivity(overrides: Partial<Activity>): Activity {
  return {
    id: "activity-1",
    type: "note",
    date: "2026-01-01T00:00:00.000Z",
    title: "Activity",
    currency: null,
    ...overrides,
  };
}

describe("donors page model helpers", () => {
  it("represents the cleared filter state used by Clear All", () => {
    const filters = createDefaultDonorsFilters();

    expect(filters).toEqual({
      searchTerm: "",
      pledgeFilter: "All",
    });
    expect(hasDonorsActiveFilters(filters)).toBe(false);
    expect(
      hasDonorsActiveFilters({
        ...filters,
        pledgeFilter: "Active",
      }),
    ).toBe(true);
    expect(
      hasDonorsActiveFilters({
        ...filters,
        searchTerm: "   ",
      }),
    ).toBe(false);
  });

  it("formats addresses while preserving existing country suppression", () => {
    expect(
      formatDonorAddress({
        street: "123 Main St",
        street2: "Suite 4",
        city: "Denver",
        state: "CO",
        zip: "80202",
        country: "USA",
      }),
    ).toEqual(["123 Main St", "Suite 4", "Denver, CO, 80202"]);

    expect(
      formatDonorAddress({
        city: "Toronto",
        state: "ON",
        country: "Canada",
      }),
    ).toEqual(["Toronto, ON", "Canada"]);

    expect(formatDonorAddress({ country: "United States" })).toEqual([]);
  });

  it("keeps the Partners anonymous label aligned with the server redaction SSOT", () => {
    expect(PARTNER_ANONYMOUS_DONOR_LABEL).toBe(ANONYMOUS_DONOR_LABEL);
  });

  it("strips leaked identity from an anonymous partner row while preserving support stats", () => {
    const poisoned = createDonor({
      name: "Jane Secret",
      initials: "JS",
      email: "jane@secret.test",
      phone: "555-0199",
      mobile: "555-0111",
      work_phone: "555-0222",
      avatar_url: "https://cdn.example/jane.jpg",
      location: "Denver, CO",
      address: { street: "123 Hidden St", city: "Denver" },
      work_address: { street: "9 Office Rd" },
      website: "https://janesecret.test",
      organization: "Secret Org",
      title: "Director",
      notes: "Do not share",
      tags: ["vip"],
      spouse: "Hidden Spouse",
      birthday: "1980-04-02",
      anniversary: "2005-06-18",
      activities: [createActivity({ title: "Called Jane at home" })],
      is_anonymous: true,
      recurring_donations: [createRecurringDonation({ amount: 100 })],
      total_given: 500,
      status: "Active",
      has_active_pledge: true,
    });

    const safe = toPartnerSafeDonor(poisoned);

    expect(safe.name).toBe(ANONYMOUS_DONOR_LABEL);
    expect(safe.initials).toBe("AP");
    expect(safe.email).toBe("");
    expect(safe.phone).toBe("");
    expect(safe.mobile).toBeUndefined();
    expect(safe.work_phone).toBeUndefined();
    expect(safe.avatar_url).toBeUndefined();
    expect(safe.location).toBe("");
    expect(safe.address).toEqual({});
    expect(safe.work_address).toBeUndefined();
    expect(safe.website).toBeUndefined();
    expect(safe.organization).toBeUndefined();
    expect(safe.title).toBeUndefined();
    expect(safe.notes).toBeUndefined();
    expect(safe.spouse).toBeUndefined();
    expect(safe.birthday).toBeUndefined();
    expect(safe.anniversary).toBeUndefined();
    expect(safe.tags).toEqual([]);
    expect(safe.activities).toEqual([]);
    expect(safe.recurring_donations).toEqual([]);
    expect(safe.total_given).toBe(500);
    expect(safe.status).toBe("Active");
    expect(safe.has_active_pledge).toBe(true);
    expect(safe.is_anonymous).toBe(true);
    expect(getDonorCallHref(poisoned)).toBeNull();
    expect(getDonorCallHref(safe)).toBeNull();
    expect(getDonorEmailHref(poisoned)).toBeNull();
    expect(getDonorEmailHref(safe)).toBeNull();
  });

  it("leaves named partners unchanged", () => {
    const named = createDonor({
      name: "Ada Lovelace",
      email: "ada@example.com",
      phone: "555-0100",
    });

    expect(toPartnerSafeDonor(named)).toEqual(named);
    expect(getDonorCallHref(named)).toBe("tel:555-0100");
    expect(getDonorEmailHref(named)).toBe("mailto:ada@example.com");
  });

  it("builds tel and mailto hrefs only when a phone or email is present", () => {
    expect(
      getDonorCallHref(
        createDonor({
          phone: "555-0100",
          mobile: "555-0199",
        }),
      ),
    ).toBe("tel:555-0100");
    expect(
      getDonorCallHref(
        createDonor({
          phone: "",
          mobile: "555-0199",
        }),
      ),
    ).toBe("tel:555-0199");
    expect(
      getDonorCallHref(
        createDonor({
          phone: "  ",
          mobile: undefined,
        }),
      ),
    ).toBeNull();
    expect(getDonorEmailHref(createDonor({ email: "ada@example.com" }))).toBe(
      "mailto:ada@example.com",
    );
    expect(getDonorEmailHref(createDonor({ email: "" }))).toBeNull();
    expect(getDonorEmailHref(createDonor({ email: "   " }))).toBeNull();
  });

  it("explains why Call or Email can't be used, and only then", () => {
    expect(
      getDonorCallUnavailableReason(createDonor({ phone: "555-0100" })),
    ).toBeNull();
    expect(
      getDonorCallUnavailableReason(
        createDonor({ phone: " ", mobile: undefined }),
      ),
    ).toBe("No phone number on file");
    expect(
      getDonorCallUnavailableReason(
        createDonor({ phone: "555-0100", is_anonymous: true }),
      ),
    ).toBe("Anonymous partners can’t be called");

    expect(
      getDonorEmailUnavailableReason(createDonor({ email: "ada@example.com" })),
    ).toBeNull();
    expect(getDonorEmailUnavailableReason(createDonor({ email: "  " }))).toBe(
      "No email address on file",
    );
    expect(
      getDonorEmailUnavailableReason(
        createDonor({ email: "ada@example.com", is_anonymous: true }),
      ),
    ).toBe("Anonymous partners can’t be emailed");
  });

  it("offers no link against a partner's wish not to be contacted", () => {
    const reachable = { email: "ada@example.com", phone: "555-0100" };

    const noContact = createDonor({
      ...reachable,
      contact_wish: "no_contact",
    });

    const noEmail = createDonor({ ...reachable, contact_wish: "no_email" });

    expect(getDonorCallHref(noContact)).toBeNull();
    expect(getDonorEmailHref(noContact)).toBeNull();
    expect(getDonorCallUnavailableReason(noContact)).toBe(
      "This partner asked not to be contacted",
    );
    expect(getDonorEmailUnavailableReason(noContact)).toBe(
      "This partner asked not to be contacted",
    );

    expect(getDonorCallHref(noEmail)).toBe("tel:555-0100");
    expect(getDonorCallUnavailableReason(noEmail)).toBeNull();
    expect(getDonorEmailHref(noEmail)).toBeNull();
    expect(getDonorEmailUnavailableReason(noEmail)).toBe(
      "This partner asked not to be emailed",
    );
  });

  it("drops the wish and the right to edit from an anonymous partner", () => {
    expect(
      toPartnerSafeDonor(
        createDonor({
          is_anonymous: true,
          can_edit: true,
          contact_wish: "no_contact",
        }),
      ),
    ).toMatchObject({ can_edit: false, contact_wish: null });
  });
});

describe("nextPartnerLinkStep", () => {
  const loaded = { isLoading: false, hasError: false, isFetching: false };

  it("waits while the list is still loading or has failed", () => {
    expect(
      nextPartnerLinkStep("p-9", [], {
        ...loaded,
        isLoading: true,
        hasMore: true,
      }),
    ).toBe("wait");
    expect(
      nextPartnerLinkStep("p-9", [], {
        ...loaded,
        hasError: true,
        hasMore: true,
      }),
    ).toBe("wait");
    expect(
      nextPartnerLinkStep("p-9", ["p-1"], {
        ...loaded,
        hasError: true,
        hasMore: true,
      }),
    ).toBe("wait");
  });

  it("opens a partner who is already loaded", () => {
    expect(
      nextPartnerLinkStep("p-2", ["p-1", "p-2"], { ...loaded, hasMore: true }),
    ).toBe("open");
    expect(
      nextPartnerLinkStep("p-2", ["p-1", "p-2"], {
        ...loaded,
        hasError: true,
        hasMore: true,
      }),
    ).toBe("open");
  });

  it("loads the next page while the partner may still be on it", () => {
    expect(
      nextPartnerLinkStep("p-99", ["p-1"], { ...loaded, hasMore: true }),
    ).toBe("load-more");
    expect(
      nextPartnerLinkStep("p-99", ["p-1"], {
        ...loaded,
        hasMore: true,
        isFetching: true,
      }),
    ).toBe("wait");
  });

  it("reports a partner who isn't in the whole list", () => {
    expect(
      nextPartnerLinkStep("p-99", ["p-1"], { ...loaded, hasMore: false }),
    ).toBe("missing");
  });
});
