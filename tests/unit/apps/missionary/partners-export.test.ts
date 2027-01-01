import { describe, expect, it } from "vitest";

import {
  partnersCsvFilename,
  partnersHaveExportValues,
  partnersToCsv,
} from "../../../../apps/missionary/app/donors/partners-export";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const donor = (overrides: Partial<Donor>): Donor => ({
  id: "d1",
  name: "Grace Community Church",
  initials: "GC",
  type: "Church",
  status: "Active",
  total_given: null,
  last_gift_date: "2026-01-30T00:00:00.000Z",
  last_gift_amount: null,
  frequency: "Monthly",
  email: "office@grace.example",
  phone: "+1 555 0100",
  preferred_contact: "email",
  location: "Portland, OR",
  address: {
    street: "1 Main St",
    city: "Portland",
    state: "OR",
    zip: "97201",
  },
  joined_date: "2024-03-01",
  tags: ["monthly-partner"],
  score: 80,
  activities: [],
  recurring_donations: [],
  has_active_pledge: true,
  is_anonymous: false,
  own_partner: true,
  can_edit: true,
  ...overrides,
});

describe("partnersToCsv", () => {
  it("exports only the columns the field-policy manifest marks exportable", () => {
    const csv = partnersToCsv([
      donor({ avatar_url: "https://cdn.example.test/grace.png" }),
    ]);

    const [header, row] = csv.trim().split("\r\n");
    expect(header).toBe('"Avatar URL"');
    expect(row).toBe('"https://cdn.example.test/grace.png"');

    for (const withheld of [
      "Grace Community Church",
      "office@grace.example",
      "555 0100",
      "1 Main St",
      "monthly-partner",
      "Monthly",
    ]) {
      expect(csv).not.toContain(withheld);
    }
  });

  it("quotes commas, quotes and line breaks", () => {
    const csv = partnersToCsv([
      donor({ avatar_url: 'https://cdn.example.test/a,"b"\nc.png' }),
    ]);

    expect(csv).toContain('"https://cdn.example.test/a,""b""\nc.png"');
  });

  it.each([
    '=HYPERLINK("http://x")',
    " =1+1",
    "\u00A0=1+1",
    "+1+1",
    "-1+1",
    "+(1+1)",
    "\n=1+1",
    "@me",
  ])("neutralises formula-shaped partner data %j", (avatarUrl) => {
    const csv = partnersToCsv([donor({ avatar_url: avatarUrl })]);
    expect(csv).toContain(`"'${avatarUrl.replaceAll('"', '""')}"`);
  });

  it("keeps anonymous partners anonymous", () => {
    const csv = partnersToCsv([
      donor({
        name: "Anonymous partner",
        email: "",
        phone: "",
        avatar_url: undefined,
        is_anonymous: true,
      }),
    ]);

    expect(csv.trim().split("\r\n")).toEqual(['"Avatar URL"', '""']);
  });

  it("names the file by date", () => {
    expect(partnersCsvFilename(new Date(2026, 10, 10))).toBe(
      "partners-2026-11-10.csv",
    );
  });

  it("finds an exportable value only when a partner has an avatar URL", () => {
    expect(partnersHaveExportValues([])).toBe(false);
    expect(
      partnersHaveExportValues([
        donor({ avatar_url: undefined }),
        donor({ avatar_url: undefined, is_anonymous: true }),
      ]),
    ).toBe(false);
    expect(
      partnersHaveExportValues([
        donor({ avatar_url: undefined }),
        donor({ avatar_url: "https://cdn.example.test/grace.png" }),
      ]),
    ).toBe(true);
  });
});
