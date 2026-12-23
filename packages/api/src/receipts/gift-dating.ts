export const GIFT_METHODS = [
  "card",
  "ach",
  "check",
  "cash",
  "securities",
  "in_kind",
  "church_remittance",
] as const;

export type GiftMethod = (typeof GIFT_METHODS)[number];

type RuleBasis = "postmark" | "mailing_attestation" | "received" | "settlement";

export type DeliveryBasis = RuleBasis | "source_recorded";

export const US_GIFT_DATING_RULES: Readonly<
  Record<
    | Exclude<GiftMethod, "securities">
    | "settled_by_provider"
    | "private_carrier",
    readonly RuleBasis[]
  >
> = {
  card: ["settlement"],
  ach: ["settlement"],
  settled_by_provider: ["settlement"],
  check: ["postmark", "mailing_attestation", "received"],
  church_remittance: ["postmark", "mailing_attestation", "received"],
  cash: ["received"],
  in_kind: ["received"],
  private_carrier: ["received"],
};

export const US_GIFT_DATING_POLICY = {
  identity: "us-gift-dating",
  version: 1,
  digest: "fd0922a60791c7eaaa415578aeeb67a416da067024ffd6b41cd4d2b843df2fb6",
} as const;

interface DateEvidence {
  date: string;
  ref: string | null;
}

export interface CoreGiftDatingInput {
  origin: "core";
  issuer_country_code: string | null;
  issuer_tax_time_zone: string | null;
  gift_method: GiftMethod | null;
  private_carrier?: boolean;
  settlement?: { at: string; ref: string | null };
  postmark?: DateEvidence;
  mailing_attestation?: { date: string; ref: string };
  received?: DateEvidence;
}

export interface RecordedOutsideGiftDatingInput {
  origin: "recorded_outside_asym";
  source: { date: string; ref: string };
}

export type GiftDatingInput =
  | CoreGiftDatingInput
  | RecordedOutsideGiftDatingInput;

export type GiftDatingBlockedReason =
  | "dating_policy_missing"
  | "issuer_tax_time_zone_missing"
  | "issuer_tax_time_zone_invalid"
  | "gift_method_not_supported"
  | "payment_time_unknown"
  | "received_date_missing"
  | "evidence_invalid";

export interface GiftDatingSourcePins {
  policy: typeof US_GIFT_DATING_POLICY | null;
  time_zone: string | null;
  evidence_ref: string | null;
}

export type GiftDating =
  | {
      status: "resolved";
      gift_date: string;
      delivery_basis: DeliveryBasis;
      tax_year: number;
      source_pins: GiftDatingSourcePins;
    }
  | { status: "blocked"; reason_code: GiftDatingBlockedReason };

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/u;

const blocked = (reason_code: GiftDatingBlockedReason): GiftDating => ({
  status: "blocked",
  reason_code,
});

function isCalendarDate(value: string) {
  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    CALENDAR_DATE.test(value) &&
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().startsWith(value)
  );
}

function resolved(
  gift_date: string,
  delivery_basis: DeliveryBasis,
  source_pins: GiftDatingSourcePins,
): GiftDating {
  return isCalendarDate(gift_date)
    ? {
        status: "resolved",
        gift_date,
        delivery_basis,
        tax_year: Number(gift_date.slice(0, 4)),
        source_pins,
      }
    : blocked("evidence_invalid");
}

function civilDateFormat(timeZone: string) {
  if (!/^[A-Za-z]/u.test(timeZone)) {
    return null;
  }

  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return null;
  }
}

function civilDate(at: string, format: Intl.DateTimeFormat) {
  const instant = new Date(at);

  if (
    !INSTANT.test(at) ||
    !isCalendarDate(at.slice(0, 10)) ||
    Number.isNaN(instant.getTime())
  ) {
    return "";
  }

  const parts = format.formatToParts(instant);

  return (["year", "month", "day"] as const)
    .map((type) => parts.find((part) => part.type === type)?.value ?? "")
    .join("-");
}

function basesFor(input: CoreGiftDatingInput) {
  if (input.gift_method === "securities") {
    return null;
  }

  const bases =
    US_GIFT_DATING_RULES[input.gift_method ?? "settled_by_provider"];

  return input.private_carrier && bases.includes("received")
    ? US_GIFT_DATING_RULES.private_carrier
    : bases;
}

export function resolveGiftDating(input: GiftDatingInput): GiftDating {
  if (input.origin === "recorded_outside_asym") {
    return resolved(input.source.date, "source_recorded", {
      policy: null,
      time_zone: null,
      evidence_ref: input.source.ref,
    });
  }

  if (input.issuer_country_code !== "US") {
    return blocked("dating_policy_missing");
  }

  const time_zone = input.issuer_tax_time_zone;

  if (time_zone === null) {
    return blocked("issuer_tax_time_zone_missing");
  }

  const format = civilDateFormat(time_zone);

  if (format === null) {
    return blocked("issuer_tax_time_zone_invalid");
  }

  const bases = basesFor(input);

  if (bases === null) {
    return blocked("gift_method_not_supported");
  }

  for (const basis of bases) {
    const evidence =
      basis === "settlement"
        ? input.settlement && {
            date: civilDate(input.settlement.at, format),
            ref: input.settlement.ref,
          }
        : input[basis];

    if (evidence) {
      return resolved(evidence.date, basis, {
        policy: US_GIFT_DATING_POLICY,
        time_zone,
        evidence_ref: evidence.ref,
      });
    }
  }

  return blocked(
    bases.includes("settlement")
      ? "payment_time_unknown"
      : "received_date_missing",
  );
}
