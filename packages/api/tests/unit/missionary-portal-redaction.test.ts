import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ANONYMOUS_DONOR_LABEL,
  isAnonymousToRecipient,
  isAnonymousToPublic,
  projectPublicDonorDisplayName,
  redactDonorRelationshipForMissionary,
  redactGiftForMissionary,
  redactTaskDonorForMissionary,
} from "../../src/missionary-portal/redaction";
import type { RecipientAnonymitySignal } from "../../src/missionary-portal/redaction";

const manifestSchema = z.object({
  exports: z.record(z.string(), z.string()),
});

/**
 * TDD — missionary/public redaction (DONOR_ANONYMITY_GUEST_GIVING_SPEC §7.2/§7.3).
 * SECURITY invariant: a redacted payload contains ZERO donor identifiers
 * (name/email/phone/avatar/location). Named ONLY when the donor consented
 * (i.e. is not anonymous to that surface).
 */

describe("isAnonymousToRecipient — signal resolution (D-18, AL-2678 WP5 part 2-r2s: every call passes the required restrictedParty fact, false for a donor whose Parties are all standard or sensitive)", () => {
  it("unknown_offline gifts are always anonymous", () => {
    expect(
      isAnonymousToRecipient({
        donorIdentityStatus: "unknown_offline",
        restrictedParty: false,
      }),
    ).toBe(true);
  });

  it("a per-gift flag overrides the donor default", () => {
    expect(
      isAnonymousToRecipient({
        giftAnonymousToRecipient: true,
        givingPreferences: { defaultAnonymousToRecipient: false },
        restrictedParty: false,
      }),
    ).toBe(true);
    expect(
      isAnonymousToRecipient({
        giftAnonymousToRecipient: false,
        givingPreferences: { defaultAnonymousToRecipient: true },
        restrictedParty: false,
      }),
    ).toBe(false);
  });

  it("falls back to the donor-level default", () => {
    expect(
      isAnonymousToRecipient({
        givingPreferences: { defaultAnonymousToRecipient: true },
        restrictedParty: false,
      }),
    ).toBe(true);
  });

  it("fails closed to anonymous when the recipient default is absent", () => {
    expect(isAnonymousToRecipient({ restrictedParty: false })).toBe(true);
    expect(
      isAnonymousToRecipient({
        givingPreferences: null,
        restrictedParty: false,
      }),
    ).toBe(true);
    expect(
      isAnonymousToRecipient({ givingPreferences: {}, restrictedParty: false }),
    ).toBe(true);
    expect(
      isAnonymousToRecipient({
        givingPreferences: { defaultAnonymousToRecipient: null },
        restrictedParty: false,
      }),
    ).toBe(true);
  });

  it("shows a named donor only with explicit recipient consent", () => {
    expect(
      isAnonymousToRecipient({
        givingPreferences: { defaultAnonymousToRecipient: false },
        restrictedParty: false,
      }),
    ).toBe(false);
  });
});

describe("AL-2678 WP5 part 2-r2s: a donor whose Party, or a Party of the same login, is not standard or sensitive is anonymous to every recipient; anything but false hides", () => {
  const notFalse: [string, unknown][] = [
    ["true", true],
    ["null", null],
    ["undefined", undefined],
    ['the string "false"', "false"],
    ["0", 0],
  ];

  it.each(notFalse)(
    "restrictedParty %s hides a donor who chose to be named",
    (_label, restrictedParty) => {
      expect(
        isAnonymousToRecipient({
          givingPreferences: { defaultAnonymousToRecipient: false },
          restrictedParty,
        }),
      ).toBe(true);
    },
  );

  it.each(notFalse)(
    "restrictedParty %s hides a gift whose own flag says named",
    (_label, restrictedParty) => {
      expect(
        isAnonymousToRecipient({
          giftAnonymousToRecipient: false,
          givingPreferences: { defaultAnonymousToRecipient: false },
          restrictedParty,
        }),
      ).toBe(true);
    },
  );

  it("a signal without the key hides", () => {
    const signal: RecipientAnonymitySignal = {
      givingPreferences: { defaultAnonymousToRecipient: false },
      restrictedParty: undefined,
    };

    Reflect.deleteProperty(signal, "restrictedParty");

    expect("restrictedParty" in signal).toBe(false);
    expect(isAnonymousToRecipient(signal)).toBe(true);
  });

  it("only false with an explicit false preference shows", () => {
    expect(
      isAnonymousToRecipient({
        givingPreferences: { defaultAnonymousToRecipient: false },
        restrictedParty: false,
      }),
    ).toBe(false);
    expect(
      isAnonymousToRecipient({
        givingPreferences: { defaultAnonymousToRecipient: true },
        restrictedParty: false,
      }),
    ).toBe(true);
    expect(
      isAnonymousToRecipient({ givingPreferences: {}, restrictedParty: false }),
    ).toBe(true);
  });

  it("the public signal is unchanged: it takes no restrictedParty", () => {
    expect(
      isAnonymousToPublic({
        givingPreferences: { defaultAnonymousToPublic: false },
      }),
    ).toBe(false);
  });
});

describe("isAnonymousToPublic — keyed on the public preference", () => {
  it("uses defaultAnonymousToPublic, independent of recipient", () => {
    expect(
      isAnonymousToPublic({
        givingPreferences: { defaultAnonymousToPublic: true },
      }),
    ).toBe(true);
    expect(
      isAnonymousToPublic({
        givingPreferences: {
          defaultAnonymousToRecipient: true,
          defaultAnonymousToPublic: false,
        },
      }),
    ).toBe(false);
  });

  it("unknown_offline always anonymous to public too", () => {
    expect(
      isAnonymousToPublic({ donorIdentityStatus: "unknown_offline" }),
    ).toBe(true);
  });

  it("a per-gift public flag overrides the donor default", () => {
    expect(
      isAnonymousToPublic({
        giftAnonymousToPublic: true,
        givingPreferences: { defaultAnonymousToPublic: false },
      }),
    ).toBe(true);
    expect(
      isAnonymousToPublic({
        giftAnonymousToPublic: false,
        givingPreferences: { defaultAnonymousToPublic: true },
      }),
    ).toBe(false);
  });

  it("fails closed to anonymous when the public default is absent", () => {
    expect(isAnonymousToPublic({})).toBe(true);
    expect(isAnonymousToPublic({ givingPreferences: null })).toBe(true);
    expect(isAnonymousToPublic({ givingPreferences: {} })).toBe(true);
    expect(
      isAnonymousToPublic({
        givingPreferences: { defaultAnonymousToPublic: null },
      }),
    ).toBe(true);
  });

  it("shows a named public donor only with explicit public consent", () => {
    expect(
      isAnonymousToPublic({
        givingPreferences: { defaultAnonymousToPublic: false },
      }),
    ).toBe(false);
  });
});

const donorRel = {
  id: "donor-1",
  displayName: "Ada Lovelace",
  email: "ada@example.com",
  phone: "+1-555-0100",
  preferredContact: "email",
  avatarUrl: "https://cdn/x.png",
  location: "Chiang Mai",
  status: "active",
  totalGivenCents: 50_000,
  lastGiftAt: "2026-07-01",
  lastGiftAmountCents: 10_000,
  giftCount: 5,
  frequency: "monthly",
  tags: ["major-donor"],
  hasActivePledge: true,
};

describe("redactDonorRelationshipForMissionary", () => {
  it("named donor (not anonymous) is unchanged", () => {
    expect(redactDonorRelationshipForMissionary(donorRel, false)).toEqual(
      donorRel,
    );
  });

  it("anonymous donor → Anonymous partner + ZERO identifiers, stats preserved", () => {
    const out = redactDonorRelationshipForMissionary(donorRel, true);
    expect(out.displayName).toBe(ANONYMOUS_DONOR_LABEL);
    expect(out.email).toBeNull();
    expect(out.phone).toBeNull();
    expect(out.avatarUrl).toBeNull();
    expect(out.location).toBeNull();
    expect(out.tags).toEqual([]);
    // Aggregate support stats stay visible (§7.2 allows amount/date/frequency).
    expect(out.totalGivenCents).toBe(50_000);
    expect(out.giftCount).toBe(5);
    expect(out.frequency).toBe("monthly");
    // No raw PII anywhere in the serialized payload.
    const s = JSON.stringify(out);
    expect(s).not.toContain("Ada");
    expect(s).not.toContain("ada@example.com");
    expect(s).not.toContain("555-0100");
    expect(s).not.toContain("Chiang Mai");
    expect(s).not.toContain("major-donor");
  });
});

describe("redactGiftForMissionary", () => {
  it("nulls donorId for an anonymous gift (breaks correlation)", () => {
    expect(
      redactGiftForMissionary({ donorId: "donor-1", amount: 10 }, true),
    ).toEqual({ donorId: null, amount: 10 });
  });

  it("keeps donorId when named", () => {
    expect(
      redactGiftForMissionary({ donorId: "donor-1", amount: 10 }, false),
    ).toEqual({ donorId: "donor-1", amount: 10 });
  });
});

describe("redactTaskDonorForMissionary", () => {
  const donor = {
    id: "donor-1",
    name: "Ada Lovelace",
    email: "ada@example.com",
    avatar_url: "https://cdn/x.png",
  };

  it("anonymous → Anonymous partner, no email/avatar", () => {
    const out = redactTaskDonorForMissionary(donor, true);
    expect(out?.name).toBe(ANONYMOUS_DONOR_LABEL);
    expect(out?.email).toBeNull();
    expect(out?.avatar_url).toBeNull();
    expect(JSON.stringify(out)).not.toContain("ada@example.com");
  });

  it("named → unchanged; null donor → null", () => {
    expect(redactTaskDonorForMissionary(donor, false)).toEqual(donor);
    expect(redactTaskDonorForMissionary(null, true)).toBeNull();
  });
});

describe("AL-2678 WP5 part 2-r2s: the seam the package exports is server-only, as the package's other server seams are", () => {
  it("the export @asym/api/missionary-portal/redaction names this file, whose first line imports server-only", () => {
    const manifest = manifestSchema.parse(
      JSON.parse(
        readFileSync(new URL("../../package.json", import.meta.url), "utf-8"),
      ),
    );

    expect(manifest.exports["./missionary-portal/redaction"]).toBe(
      "./src/missionary-portal/redaction.ts",
    );

    const source = readFileSync(
      new URL("../../src/missionary-portal/redaction.ts", import.meta.url),
      "utf-8",
    );

    expect(source.split("\n")[0]).toBe('import "server-only";');
  });
});

describe("projectPublicDonorDisplayName (§7.3)", () => {
  it("Anonymous partner when anonymous to public, else the name", () => {
    expect(projectPublicDonorDisplayName("Ada", true)).toBe(
      ANONYMOUS_DONOR_LABEL,
    );
    expect(projectPublicDonorDisplayName("Ada", false)).toBe("Ada");
    expect(projectPublicDonorDisplayName(null, false)).toBe(
      ANONYMOUS_DONOR_LABEL,
    );
  });
});
