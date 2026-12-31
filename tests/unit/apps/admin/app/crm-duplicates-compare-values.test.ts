import { describe, expect, it } from "vitest";
import {
  compareAddresses,
  compareEmails,
  compareNames,
  comparePhoneSets,
  compareSimpleValues,
  compareTotalsByCurrency,
  compareWebsites,
  comparisonStatusLabel,
  foldSearchText,
  isDifferenceStatus,
  normalizePhoneKey,
  normalizeWebsite,
} from "../../../../../apps/admin/app/(app)/crm/duplicates/compare-values";

describe("compare-values pure comparison rules", () => {
  it("folds names like private.crm_folded_text while keeping accents distinct", () => {
    expect(foldSearchText("  MARIA   Lopez  ")).toBe("maria lopez");
    expect(foldSearchText("Maria\u200B\u00A0Lopez")).toBe("maria lopez");
    expect(foldSearchText("José")).toBe("josé");
    expect(foldSearchText("JOSE")).toBe("jose");

    expect(compareNames("Maria Lopez", "Maria Lopez")).toBe("matches");
    expect(compareNames("Maria Lopez", "MARIA   LOPEZ")).toBe(
      "same_written_differently",
    );
    expect(compareNames("José Garcia", "JOSE GARCIA")).toBe("differs");
    expect(compareNames("Maria Lopez", null)).toBe("one_sided");
    expect(compareNames("   ", null)).toBe("empty");
  });

  it("compares emails case-insensitively", () => {
    expect(compareEmails("a@example.test", "a@example.test")).toBe("matches");
    expect(compareEmails("A@Example.Test", "a@example.test")).toBe(
      "same_written_differently",
    );
    expect(compareEmails("a@example.test", "b@example.test")).toBe("differs");
    expect(compareEmails(null, "b@example.test")).toBe("one_sided");
    expect(compareEmails(null, "  ")).toBe("empty");
  });

  it("compares websites ignoring http(s)://, www., and a trailing slash", () => {
    expect(normalizeWebsite("HTTPS://WWW.Example.Org/")).toBe("example.org");
    expect(normalizeWebsite("http://example.org/about/")).toBe(
      "example.org/about",
    );

    expect(compareWebsites("https://example.org", "https://example.org")).toBe(
      "matches",
    );
    expect(
      compareWebsites("https://www.example.org/", "http://example.org"),
    ).toBe("same_written_differently");
    expect(
      compareWebsites("https://example.org/a", "https://example.org/b"),
    ).toBe("differs");
    expect(compareWebsites("https://example.org", null)).toBe("one_sided");
    expect(compareWebsites(null, null)).toBe("empty");
  });

  it("compares postal addresses line by line ignoring capitals and repeated spaces", () => {
    expect(
      compareAddresses(
        {
          street: "10 Oak St",
          street2: "Suite 200",
          city: "Austin",
          state: "TX",
          zip: "78701",
          country: null,
        },
        {
          street: "10 Oak St",
          street2: "Suite 200",
          city: "Austin",
          state: "TX",
          zip: "78701",
          country: null,
        },
      ),
    ).toBe("matches");

    expect(
      compareAddresses(
        {
          street: "10   Oak  St",
          street2: null,
          city: "Austin",
          state: "TX",
          zip: "78701",
          country: null,
        },
        {
          street: "10 oak st",
          street2: null,
          city: "AUSTIN",
          state: "tx",
          zip: "78701",
          country: null,
        },
      ),
    ).toBe("same_written_differently");

    expect(
      compareAddresses(
        {
          street: "10 Oak St",
          street2: "Apt 4B",
          city: "Austin",
          state: "TX",
          zip: "78701",
          country: null,
        },
        {
          street: "10 Oak St",
          street2: null,
          city: "Austin",
          state: "TX",
          zip: "78701",
          country: null,
        },
      ),
    ).toBe("differs");

    expect(
      compareAddresses(
        {
          street: "10 Oak St",
          street2: null,
          city: "Austin",
          state: "TX",
          zip: "78701",
          country: null,
        },
        null,
      ),
    ).toBe("one_sided");

    expect(compareAddresses(null, null)).toBe("empty");
  });

  it("compares all phone numbers across Phone, Mobile, and Work using normalizePhone rules", () => {
    expect(normalizePhoneKey("(555) 234-5678")).toBe("+15552345678");
    expect(normalizePhoneKey("+1 555-234-5678")).toBe("+15552345678");
    expect(normalizePhoneKey("555-234-5678 ext 9")).toBe("+55523456789");
    expect(normalizePhoneKey("   ")).toBeNull();

    const empty = comparePhoneSets(
      { phone: null, mobile: null, workPhone: null },
      { phone: null, mobile: null, workPhone: null },
    );

    expect(empty.status).toBe("empty");

    const oneSided = comparePhoneSets(
      { phone: "+1-555-010-1234", mobile: null, workPhone: null },
      { phone: null, mobile: null, workPhone: null },
    );

    expect(oneSided.status).toBe("one_sided");

    const exact = comparePhoneSets(
      { phone: "+1-555-010-1234", mobile: null, workPhone: null },
      { phone: "+1-555-010-1234", mobile: null, workPhone: null },
    );

    expect(exact.status).toBe("matches");
    expect(exact.left[0]?.shared).toBe(true);
    expect(exact.right[0]?.shared).toBe(true);

    const sameAcrossKinds = comparePhoneSets(
      { phone: null, mobile: "(555) 234-5678", workPhone: null },
      { phone: null, mobile: null, workPhone: "+1-555-234-5678" },
    );

    expect(sameAcrossKinds.status).toBe("same_written_differently");
    expect(sameAcrossKinds.sharedCount).toBe(1);
    expect(sameAcrossKinds.left).toEqual([
      {
        kind: "Mobile",
        value: "(555) 234-5678",
        normalized: "+15552345678",
        shared: true,
      },
    ]);
    expect(sameAcrossKinds.right).toEqual([
      {
        kind: "Work",
        value: "+1-555-234-5678",
        normalized: "+15552345678",
        shared: true,
      },
    ]);

    const sharedPlusExtra = comparePhoneSets(
      { phone: "555-234-5678", mobile: "555-999-0000", workPhone: null },
      { phone: null, mobile: null, workPhone: "+1 555 234 5678" },
    );

    expect(sharedPlusExtra.status).toBe("shared_phone");
    expect(sharedPlusExtra.sharedCount).toBe(1);
    expect(sharedPlusExtra.left.map((item) => item.shared)).toEqual([
      true,
      false,
    ]);
    expect(sharedPlusExtra.right.map((item) => item.shared)).toEqual([true]);

    const disjoint = comparePhoneSets(
      { phone: "555-234-5678", mobile: null, workPhone: null },
      { phone: "555-234-5678 ext 4", mobile: null, workPhone: null },
    );

    expect(disjoint.status).toBe("differs");
    expect(disjoint.sharedCount).toBe(0);
  });

  it("compares simple values and currency totals including same currency with different amounts", () => {
    expect(compareSimpleValues(null, null)).toBe("empty");
    expect(compareSimpleValues("person", null)).toBe("one_sided");
    expect(compareSimpleValues("person", "person")).toBe("matches");
    expect(compareSimpleValues("person", "org")).toBe("differs");

    expect(compareTotalsByCurrency([], [])).toBe("empty");
    expect(
      compareTotalsByCurrency([{ currency: "USD", lifetimeCents: 5000 }], []),
    ).toBe("one_sided");
    expect(
      compareTotalsByCurrency(
        [{ currency: "USD", lifetimeCents: 5000 }],
        [{ currency: "usd", lifetimeCents: 5000 }],
      ),
    ).toBe("matches");
    expect(
      compareTotalsByCurrency(
        [{ currency: "USD", lifetimeCents: 5000 }],
        [{ currency: "USD", lifetimeCents: 12_000 }],
      ),
    ).toBe("differs");
  });

  it("treats a total without a currency as USD", () => {
    expect(
      compareTotalsByCurrency(
        [{ lifetimeCents: 1234 }],
        [{ currency: "USD", lifetimeCents: 1234 }],
      ),
    ).toBe("matches");
    expect(
      compareTotalsByCurrency(
        [{ currency: null, lifetimeCents: 1234 }],
        [{ currency: "CAD", lifetimeCents: 1234 }],
      ),
    ).toBe("differs");
  });

  it("maps statuses to exact badge labels and Only differences visibility", () => {
    expect(comparisonStatusLabel("differs")).toBe("Differs");
    expect(comparisonStatusLabel("shared_phone", 1)).toBe(
      "One number in common",
    );
    expect(comparisonStatusLabel("one_sided")).toBe("Only one has it");
    expect(comparisonStatusLabel("same_written_differently")).toBe(
      "Same, written differently",
    );
    expect(comparisonStatusLabel("matches")).toBe("Matches");
    expect(comparisonStatusLabel("empty")).toBe("Not filled in");

    expect(isDifferenceStatus("differs")).toBe(true);
    expect(isDifferenceStatus("shared_phone")).toBe(true);
    expect(isDifferenceStatus("one_sided")).toBe(true);
    expect(isDifferenceStatus("same_written_differently")).toBe(false);
    expect(isDifferenceStatus("matches")).toBe(false);
    expect(isDifferenceStatus("empty")).toBe(false);
  });

  it.each([
    {
      reason: "same_phone",
      actual: () =>
        comparePhoneSets(
          { phone: null, mobile: "(555) 234-5678", workPhone: null },
          { phone: "555-888-1111", mobile: null, workPhone: "+1 555-234-5678" },
        ).status,
      expected: "shared_phone",
    },
    {
      reason: "same_email",
      actual: () => compareEmails("Maria@Example.Org", "maria@example.org"),
      expected: "same_written_differently",
    },
    {
      reason: "same_name",
      actual: () => compareNames("Maria  Lopez", "MARIA LOPEZ"),
      expected: "same_written_differently",
    },
    {
      reason: "similar_name",
      actual: () => compareNames("M. Lopez", "Maria Lopez"),
      expected: "differs",
    },
    {
      reason: "same_address",
      actual: () =>
        compareAddresses(
          {
            street: "120  Main St",
            street2: null,
            city: "Austin",
            state: "TX",
            zip: "78701",
            country: null,
          },
          {
            street: "120 main st",
            street2: null,
            city: "AUSTIN",
            state: "tx",
            zip: "78701",
            country: null,
          },
        ),
      expected: "same_written_differently",
    },
  ])(
    "agrees with search reason $reason without contradicting the row badge",
    ({ actual, expected }) => {
      expect(actual()).toBe(expected);
    },
  );
});
