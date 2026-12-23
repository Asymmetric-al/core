import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  GIFT_METHODS,
  US_GIFT_DATING_POLICY,
  US_GIFT_DATING_RULES,
  resolveGiftDating,
} from "../../../../../packages/api/src/receipts/gift-dating";
import type { CoreGiftDatingInput } from "../../../../../packages/api/src/receipts/gift-dating";

import { SETTLEMENT_CASES, SOURCE_DATE_CASES } from "./gift-dating-cases";

const gift = (
  input: Partial<CoreGiftDatingInput> &
    Pick<CoreGiftDatingInput, "gift_method">,
): CoreGiftDatingInput => ({
  origin: "core",
  issuer_country_code: "US",
  issuer_tax_time_zone: "America/New_York",
  ...input,
});

const blocked = (reason_code: string) => ({ status: "blocked", reason_code });

describe("the gift dating resolver", () => {
  describe.each(["card", "ach", null] as const)(
    "a %s gift dates by settlement in the issuer's time zone",
    (gift_method) => {
      it.each(SETTLEMENT_CASES)("$name", (example) => {
        expect(
          resolveGiftDating(
            gift({
              gift_method,
              issuer_tax_time_zone: example.time_zone,
              settlement: { at: example.settled_at, ref: "evt_1" },
            }),
          ),
        ).toStrictEqual({
          status: "resolved",
          gift_date: example.gift_date,
          delivery_basis: "settlement",
          tax_year: example.tax_year,
          source_pins: {
            policy: US_GIFT_DATING_POLICY,
            time_zone: example.time_zone,
            evidence_ref: "evt_1",
          },
        });
      });
    },
  );

  it.each([
    [
      "check",
      { postmark: { date: "2025-12-30", ref: "scan-1" } },
      "2025-12-30",
      "postmark",
      2025,
    ],
    [
      "check",
      { postmark: { date: "2026-01-02", ref: null } },
      "2026-01-02",
      "postmark",
      2026,
    ],
    [
      "check",
      { mailing_attestation: { date: "2025-12-31", ref: "attestation-1" } },
      "2025-12-31",
      "mailing_attestation",
      2025,
    ],
    ["check", {}, "2026-01-03", "received", 2026],
    [
      "church_remittance",
      { postmark: { date: "2025-12-30", ref: null } },
      "2025-12-30",
      "postmark",
      2025,
    ],
    ["church_remittance", {}, "2026-01-03", "received", 2026],
    ["cash", {}, "2026-01-03", "received", 2026],
    ["in_kind", {}, "2026-01-03", "received", 2026],
  ] as const)(
    "a %s gift with %j and received on 3 January dates %s by %s",
    (gift_method, evidence, gift_date, delivery_basis, tax_year) => {
      expect(
        resolveGiftDating(
          gift({
            gift_method,
            received: { date: "2026-01-03", ref: null },
            ...evidence,
          }),
        ),
      ).toMatchObject({
        status: "resolved",
        gift_date,
        delivery_basis,
        tax_year,
      });
    },
  );

  it("a postmark wins over an attested mailing date", () => {
    expect(
      resolveGiftDating(
        gift({
          gift_method: "check",
          postmark: { date: "2026-01-02", ref: null },
          mailing_attestation: { date: "2025-12-31", ref: "attestation-1" },
        }),
      ),
    ).toMatchObject({ gift_date: "2026-01-02", delivery_basis: "postmark" });
  });

  it("a check brought by a private carrier dates by the day it arrived, whatever was noted about posting it", () => {
    expect(
      resolveGiftDating(
        gift({
          gift_method: "check",
          private_carrier: true,
          postmark: { date: "2025-12-30", ref: null },
          mailing_attestation: { date: "2025-12-30", ref: "attestation-1" },
          received: { date: "2026-01-03", ref: null },
        }),
      ),
    ).toMatchObject({
      gift_date: "2026-01-03",
      delivery_basis: "received",
      tax_year: 2026,
    });
  });

  it("cash never takes a postmark", () => {
    expect(
      resolveGiftDating(
        gift({
          gift_method: "cash",
          postmark: { date: "2025-12-30", ref: null },
          received: { date: "2026-01-03", ref: null },
        }),
      ),
    ).toMatchObject({ gift_date: "2026-01-03", delivery_basis: "received" });
  });

  it.each(SOURCE_DATE_CASES)(
    "a gift recorded outside Asym keeps its source's date $source_date and claims no rule or time zone",
    ({ source_date, tax_year }) => {
      expect(
        resolveGiftDating({
          origin: "recorded_outside_asym",
          source: { date: source_date, ref: "old-system:g-1" },
        }),
      ).toStrictEqual({
        status: "resolved",
        gift_date: source_date,
        delivery_basis: "source_recorded",
        tax_year,
        source_pins: {
          policy: null,
          time_zone: null,
          evidence_ref: "old-system:g-1",
        },
      });
    },
  );

  const settled = {
    gift_method: "card",
    settlement: { at: "2026-01-01T04:00:00Z", ref: "evt_1" },
  } as const;

  it.each([
    [{ issuer_country_code: "CA" }, "dating_policy_missing"],
    [{ issuer_country_code: null }, "dating_policy_missing"],
    [{ issuer_tax_time_zone: null }, "issuer_tax_time_zone_missing"],
    [{ issuer_tax_time_zone: "Mars/Olympus" }, "issuer_tax_time_zone_invalid"],
    [{ issuer_tax_time_zone: "+05:00" }, "issuer_tax_time_zone_invalid"],
    [{ settlement: undefined }, "payment_time_unknown"],
    [{ settlement: { at: "soon", ref: null } }, "evidence_invalid"],
    [
      { settlement: { at: "2026-01-01T04:00:00", ref: null } },
      "evidence_invalid",
    ],
    [
      { settlement: { at: "2026-02-30T04:00:00Z", ref: null } },
      "evidence_invalid",
    ],
    [
      { settlement: { at: "2027-02-29T23:30:00-05:00", ref: null } },
      "evidence_invalid",
    ],
    [
      { settlement: { at: "2026-04-31T12:00:00+13:00", ref: null } },
      "evidence_invalid",
    ],
    [{ gift_method: "securities" }, "gift_method_not_supported"],
    [{ gift_method: "cash" }, "received_date_missing"],
    [{ gift_method: "check" }, "received_date_missing"],
    [
      { gift_method: "check", postmark: { date: "2026-02-30", ref: null } },
      "evidence_invalid",
    ],
    [
      { gift_method: "cash", received: { date: "03/01/2026", ref: null } },
      "evidence_invalid",
    ],
  ] as const)("refuses to guess: %j is blocked as %s", (change, reason) => {
    expect(resolveGiftDating(gift({ ...settled, ...change }))).toStrictEqual(
      blocked(reason),
    );
  });

  it.each([
    ["2026-01-01T00:30:00+14:00", "2025-12-31"],
    ["2025-12-31T23:30:00-05:00", "2025-12-31"],
    ["2028-02-29T23:59:59.999-05:00", "2028-02-29"],
  ])("dates a real time with its own offset: %s", (at, gift_date) => {
    expect(
      resolveGiftDating(gift({ ...settled, settlement: { at, ref: "evt_1" } })),
    ).toMatchObject({ status: "resolved", gift_date });
  });

  it("blocks a gift whose source gave no real calendar date", () => {
    expect(
      resolveGiftDating({
        origin: "recorded_outside_asym",
        source: { date: "2024-13-01", ref: "old-system:g-1" },
      }),
    ).toStrictEqual(blocked("evidence_invalid"));
  });

  it("answers every tender without evidence as blocked and never throws", () => {
    for (const gift_method of [...GIFT_METHODS, null]) {
      expect(resolveGiftDating(gift({ gift_method })).status).toBe("blocked");
    }
  });

  it("reads no clock", () => {
    const clock = vi.fn<() => never>(() => {
      throw new Error("the resolver read the clock");
    });

    class DateWithoutClock extends Date {
      constructor(value?: Date | number | string) {
        super(value ?? clock());
      }

      static override now() {
        return clock();
      }
    }

    vi.stubGlobal("Date", DateWithoutClock);

    try {
      expect(resolveGiftDating(gift(settled)).status).toBe("resolved");
      expect(clock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("pins the digest of the rules it applies, so a changed rule needs a new version", () => {
    expect(US_GIFT_DATING_POLICY).toStrictEqual({
      identity: "us-gift-dating",
      version: 1,
      digest: createHash("sha256")
        .update(JSON.stringify(US_GIFT_DATING_RULES))
        .digest("hex"),
    });
  });
});
