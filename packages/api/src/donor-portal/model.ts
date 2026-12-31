import { custodyImagePath } from "@asym/database/media-address";
import { z } from "zod";

import { isSupportedCurrency, minorUnitExponent } from "../money";

import type {
  LineBasedGiftLine,
  PostedEffectiveLineForTenant,
} from "../shared/line-based-gifts";
import type { Json, JsonObject } from "@asym/database/types";

const SETTLED_DONATION_STATUSES = new Set([
  "completed",
  "succeeded",
  "success",
]);

const FAILED_DONATION_STATUSES = new Set(["failed"]);
const REFUNDED_DONATION_STATUSES = new Set(["refunded"]);

export type JsonRecord = JsonObject;

export type DonorPortalProfileRow = {
  id: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
  display_name: string | null;
  phone: string | null;
  avatar_url: string | null;
};

export type DonorPortalDonorRow = {
  id: string;
  tenant_id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  preferred_contact: string | null;
  avatar_url: string | null;
  location: string | null;
  status: string | null;
  giving_preferences: JsonRecord | null;
  total_given: number | null;
  first_gift_date: string | null;
  last_gift_date: string | null;
  last_gift_amount: number | null;
  gift_count: number | null;
  frequency: string | null;
  joined_date: string | null;
  receipt_email_frequency: string | null;
  default_update_frequency: string | null;
  preferred_language: string | null;
  do_not_contact: boolean | null;
  do_not_email: boolean | null;
  news_opt_out?: boolean;
  has_active_pledge: boolean | null;
  stripe_customer_configured?: boolean;
  address?: Json;
};

export type DonorPortalDonationRow = {
  id: string;
  amount: number;
  /** Cents returned by refunds; a partly refunded gift stays settled. */
  refund_amount?: number | null;
  currency: string | null;
  status: string | null;
  donation_type: string | null;
  payment_method: string | null;
  is_recurring: boolean | null;
  recurring_interval: string | null;
  gift_date: string | null;
  created_at: string | null;
  completed_at: string | null;
  processed_at: string | null;
  stripe_payment_intent_id?: string | null;
  stripe_charge_id?: string | null;
  fund: { id: string; name: string | null } | null;
  missionary: DonorPortalWorkerRow | null;
  intake_format?: string | null;
  staged_gift?: { status: string | null; gift_date?: string | null } | null;
  lines?: LineBasedGiftLine[];
};

export type DonorPortalWorkerRow = {
  id: string;
  worker_public_name: string | null;
  worker_public_profile?: { photo_url: string | null } | null;
};

export type DonorPortalPledgeRow = {
  id: string;
  amount: number;
  currency: string | null;
  frequency: string | null;
  status: string | null;
  start_date: string | null;
  end_date: string | null;
  next_payment_date: string | null;
  next_charge_at: string | null;
  stripe_subscription_id?: string | null;
  stripe_payment_method_id?: string | null;
  has_stripe_subscription?: boolean;
  payment_method: string | null;
  total_paid: number | null;
  total_expected: number | null;
  payments_completed: number | null;
  payments_remaining: number | null;
  fund: { id: string; name: string | null } | null;
  missionary: DonorPortalWorkerRow | null;
};

export type DonorPortalFeedPreferencesRow = {
  show_org_posts: boolean | null;
  show_missionary_posts: boolean | null;
  follow_org: boolean | null;
  email_org_posts: boolean | null;
  email_missionary_posts: boolean | null;
  push_org_posts: boolean | null;
  push_missionary_posts: boolean | null;
};

export type DonorPortalSnapshot = {
  profile: {
    id: string;
    displayName: string;
    firstName: string | null;
    lastName: string | null;
    fullName: string | null;
    email: string | null;
    phone: string | null;
    avatarUrl: string | null;
  };
  donor: {
    id: string;
    name: string | null;
    status: string;
    joinedDate: string | null;
    preferredContact: string;
    receiptEmailFrequency: string;
    defaultUpdateFrequency: string | null;
    preferredLanguage: string;
    doNotContact: boolean;
    doNotEmail: boolean;
    newsOptOut: boolean;
    givingPreferences: JsonRecord;
    stripeCustomerConfigured: boolean;
    address: DonorPortalAddress | null;
  };
  summary: {
    yearToDateCents: number | null;
    yearToDateByCurrency: DonorPortalCurrencyTotal[];
    lifetimeGivenCents: number;
    giftCount: number;
    activeRecurringGiftCount: number;
    supportedDesignationCount: number;
    receiptCount: number;
    statementYears: number[];
    latestImpactLabel: string | null;
  };
  donations: DonorPortalDonation[];
  /**
   * False when only the newest gifts were loaded, so totals over `donations`
   * can miss older gifts. Absent means the list is complete.
   */
  donationsComplete?: boolean;
  donationsCutDay?: string;
  recurringGifts: DonorPortalRecurringGift[];
  /**
   * False when only the newest recurring gifts were loaded, so a total over
   * them can miss an older active gift. Absent means the list is complete.
   */
  recurringGiftsComplete?: boolean;
  paymentMethods: DonorPortalPaymentMethod[];
  feedPreferences: {
    showOrgPosts: boolean;
    showMissionaryPosts: boolean;
    followOrg: boolean;
    emailOrgPosts: boolean;
    emailMissionaryPosts: boolean;
    pushOrgPosts: boolean;
    pushMissionaryPosts: boolean;
  };
};

export type DonorPortalCurrencyTotal = {
  currency: string;
  amountCents: number;
  amount: number;
};

export type DonorPostedGiftLine = PostedEffectiveLineForTenant & {
  refundedAmountCents?: number;
  given_amount_cents?: number;
  fee_cover_given_cents?: number;
  fund_name?: string | null;
  worker_public_name?: string | null;
};

export type DonorPortalDonation = {
  id: string;
  date: string;
  dateKind?: "started";
  amountCents: number;
  amount: number;
  /** Refunded so far, in cents and dollars; 0 when nothing was returned. */
  refundedAmountCents: number;
  refundedAmount: number;
  /** Posted dispute losses in minor units, net of reinstatements. */
  reversedAmountCents?: number;
  currency: string;
  status:
    | "Paid"
    | "Received"
    | "Processing"
    | "Failed"
    | "Refunded"
    | "Voided"
    | "Reversed";
  type: "Recurring" | "One-Time";
  method: string;
  statementYear: number | null;
  designation: {
    id: string | null;
    name: string;
    type: "missionary" | "fund" | "general";
    avatarUrl: string | null;
  };
  /** The missionary the gift supports, when it supports one. */
  missionary: DonorPortalGiftMissionary | null;
  /** The fund it was designated to, when it has one. */
  fund: DonorPortalGiftFund | null;
  purposes?: DonorPortalGiftPurpose[];
  feeCoverCents?: number;
  isAnonymous?: true;
  receiptFile?: DonorPortalReceiptFile;
};

export type DonorPortalGiftPurpose = {
  id: string | null;
  name: string;
  type: "missionary" | "fund" | "general";
  amountCents: number | null;
  keptCents?: number;
};

export type DonorPortalReceiptFile =
  | { state: "ready"; url: string }
  | { state: "pending" }
  | { state: "reissuing" }
  | { state: "unavailable" }
  | { state: "not_due" };

export type DonorPortalGiftMissionary = {
  id: string;
  name: string;
  avatarUrl: string | null;
};

export type DonorPortalGiftFund = {
  id: string;
  name: string;
};

export type DonorPortalRecurringGift = {
  id: string;
  amountCents: number;
  amount: number;
  currency: string;
  frequency: string;
  status: string;
  startedAt: string | null;
  endsAt: string | null;
  nextChargeAt: string | null;
  stripeSubscriptionId: string | null;
  paymentMethodLabel: string;
  totalPaidCents: number;
  totalExpectedCents: number;
  paymentsCompleted: number;
  paymentsRemaining: number | null;
  designation: DonorPortalDonation["designation"];
  missionary: DonorPortalGiftMissionary | null;
  fund: DonorPortalGiftFund | null;
};

export type DonorPortalPaymentMethod = {
  id: string;
  label: string;
  source: "stripe_subscription" | "pledge" | "donation_history";
  stripeManaged: boolean;
  recurringGiftIds: string[];
};

function minorToMajor(amountMinor: number, currency: string): number {
  const exponent = isSupportedCurrency(currency)
    ? minorUnitExponent(currency)
    : 2;

  return Math.round(amountMinor) / 10 ** exponent;
}

function normalizeCurrency(currency: string | null | undefined): string {
  return (currency || "usd").toUpperCase();
}

function trimmedText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();

  return trimmed || null;
}

function displayNameFromParts(row: {
  display_name?: string | null;
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
}) {
  const direct = trimmedText(row.display_name) ?? trimmedText(row.full_name);

  if (direct) {
    return direct;
  }

  const parts = [row.first_name, row.last_name].flatMap((part) => {
    const text = trimmedText(part);

    return text === null ? [] : [text];
  });

  return parts.join(" ");
}

function workerPublicName(worker: DonorPortalWorkerRow): string {
  return worker.worker_public_name?.trim() ?? "";
}

type DonorGiftLine = Pick<
  DonorPostedGiftLine,
  "fund_id" | "fund_name" | "missionary_id" | "worker_public_name"
>;

type GivenLines = {
  lines: { line: DonorGiftLine; cents: number | null; keptCents?: number }[];
  feeCoverCents: number;
};

function intakeGivenLines(donation: DonorPortalDonationRow): GivenLines {
  const given: GivenLines = { lines: [], feeCoverCents: 0 };

  for (const line of donation.lines ?? []) {
    if (line.is_fee_cover) {
      given.feeCoverCents += line.amount;
    } else {
      given.lines.push({ line, cents: line.amount });
    }
  }

  return given;
}

function postedGivenLines(lines: DonorPostedGiftLine[]): GivenLines {
  return {
    lines: lines.map((line) => ({
      line,
      cents: line.given_amount_cents ?? null,
      keptCents: Math.max(0, line.effective_amount_cents),
    })),
    feeCoverCents: lines[0]?.fee_cover_given_cents ?? 0,
  };
}

function givenCents({ lines, feeCoverCents }: GivenLines): number {
  return lines.reduce((sum, { cents }) => sum + (cents ?? 0), feeCoverCents);
}

function linesWithMoney({ lines }: GivenLines) {
  const withMoney = lines.filter(({ cents }) => cents !== 0);

  return withMoney.length > 0 ? withMoney : lines;
}

const NO_DESIGNATION: DonorPortalDonation["designation"] = {
  id: null,
  name: "No designation",
  type: "general",
  avatarUrl: null,
};

function lineDesignation(
  line: DonorGiftLine | undefined,
): DonorPortalDonation["designation"] | null {
  if (line?.missionary_id) {
    return {
      id: line.missionary_id,
      name: line.worker_public_name?.trim() || "Missionary support",
      type: "missionary",
      avatarUrl: null,
    };
  }

  if (line?.fund_id) {
    return {
      id: line.fund_id,
      name: line.fund_name?.trim() || "Designated fund",
      type: "fund",
      avatarUrl: null,
    };
  }

  return null;
}

type GiftPurposes = Pick<
  DonorPortalDonation,
  "designation" | "missionary" | "fund" | "purposes" | "feeCoverCents"
>;

function giftPurposes(
  given: GivenLines,
  giftCents: number,
  single: GiftPurposes,
): GiftPurposes {
  const purposes = linesWithMoney(given).map(({ line, cents, keptCents }) => {
    const { id, name, type } = lineDesignation(line) ?? NO_DESIGNATION;

    return {
      id,
      name,
      type,
      amountCents: cents,
      ...(keptCents !== undefined && { keptCents }),
    };
  });

  const count = new Set(
    purposes.map(({ id, name, type }) => JSON.stringify([type, id, name])),
  ).size;

  const totalCents = purposes.reduce(
    (sum, purpose) => sum + (purpose.amountCents ?? Number.NaN),
    given.feeCoverCents,
  );

  if (count < 2) {
    return count === 1 && given.feeCoverCents > 0 && totalCents === giftCents
      ? { ...single, purposes, feeCoverCents: given.feeCoverCents }
      : single;
  }

  const split = {
    designation: { ...NO_DESIGNATION, name: `${count} purposes` },
    missionary: null,
    fund: null,
  };

  if (totalCents !== giftCents) {
    return {
      ...split,
      purposes: purposes.map(({ id, name, type }) => ({
        id,
        name,
        type,
        amountCents: null,
      })),
    };
  }

  return {
    ...split,
    purposes,
    ...(given.feeCoverCents > 0 && { feeCoverCents: given.feeCoverCents }),
  };
}

function designationFromDonation(
  donation: DonorPortalDonationRow,
  line: DonorGiftLine | undefined,
): DonorPortalDonation["designation"] {
  const named = lineDesignation(line);

  if (named) {
    return named;
  }

  if (donation.fund) {
    return {
      id: donation.fund.id,
      name: donation.fund.name || "Designated fund",
      type: "fund",
      avatarUrl: null,
    };
  }

  if (donation.missionary) {
    return {
      id: donation.missionary.id,
      name: workerPublicName(donation.missionary) || "Missionary support",
      type: "missionary",
      avatarUrl: custodyImagePath(
        donation.missionary.worker_public_profile?.photo_url,
      ),
    };
  }

  return NO_DESIGNATION;
}

type GiftTargetRow = {
  fund: DonorPortalDonationRow["fund"];
  missionary: DonorPortalDonationRow["missionary"];
};

function giftMissionary(row: GiftTargetRow): DonorPortalGiftMissionary | null {
  if (!row.missionary) {
    return null;
  }

  const name = workerPublicName(row.missionary);

  return {
    id: row.missionary.id,
    // Without a public name, the fund says more than a generic label.
    name: name || row.fund?.name || "Missionary support",
    avatarUrl: custodyImagePath(
      row.missionary.worker_public_profile?.photo_url,
    ),
  };
}

function lineMissionary(
  line: DonorGiftLine | undefined,
): DonorPortalGiftMissionary | null {
  if (!line?.missionary_id) {
    return null;
  }

  return {
    id: line.missionary_id,
    name: line.worker_public_name?.trim() || "Missionary support",
    avatarUrl: null,
  };
}

function lineFund(line: DonorGiftLine | undefined): DonorPortalGiftFund | null {
  if (!line?.fund_id) {
    return null;
  }

  return {
    id: line.fund_id,
    name: line.fund_name?.trim() || "Designated fund",
  };
}

function giftFund(row: GiftTargetRow): DonorPortalGiftFund | null {
  if (!row.fund) {
    return null;
  }

  return { id: row.fund.id, name: row.fund.name || "Designated fund" };
}

function donationPurposes(
  donation: DonorPortalDonationRow,
  postedLines: DonorPostedGiftLine[] | undefined,
  giftCents: number,
): GiftPurposes {
  const given = postedLines
    ? postedGivenLines(postedLines)
    : intakeGivenLines(donation);

  const line =
    (donation.lines ?? []).length > 0 ||
    (donation.intake_format === "line_based" && given.feeCoverCents > 0)
      ? linesWithMoney(given)[0]?.line
      : undefined;

  return giftPurposes(given, giftCents, {
    designation: designationFromDonation(donation, line),
    missionary: lineMissionary(line) ?? giftMissionary(donation),
    fund: lineFund(line) ?? giftFund(donation),
  });
}

function givenPurposes(given: GivenLines, giftCents: number): GiftPurposes {
  const line = linesWithMoney(given)[0]?.line;

  return giftPurposes(given, giftCents, {
    designation: lineDesignation(line) ?? NO_DESIGNATION,
    missionary: lineMissionary(line),
    fund: lineFund(line),
  });
}

function postedPurposes(
  lines: DonorPostedGiftLine[],
  giftCents: number,
): GiftPurposes {
  return givenPurposes(postedGivenLines(lines), giftCents);
}

export type ShownGiftPurposes = {
  label: string;
  purposes: { name: string; amountCents: number | null }[];
  feeCoverCents: number;
};

export function shownGiftPurposes(gift: {
  lines: (DonorGiftLine & { given_amount_cents: number })[];
  feeCoverCents: number;
  amountCents: number;
}): ShownGiftPurposes {
  const shown = givenPurposes(
    {
      lines: gift.lines.map((line) => ({
        line,
        cents: line.given_amount_cents,
      })),
      feeCoverCents: gift.feeCoverCents,
    },
    gift.amountCents,
  );

  return {
    label: shown.designation.name,
    purposes: (shown.purposes ?? []).map(({ name, amountCents }) => ({
      name,
      amountCents,
    })),
    feeCoverCents: shown.feeCoverCents ?? 0,
  };
}

function designationFromPledge(
  pledge: DonorPortalPledgeRow,
): DonorPortalRecurringGift["designation"] {
  if (pledge.fund) {
    return {
      id: pledge.fund.id,
      name: pledge.fund.name || "Designated fund",
      type: "fund",
      avatarUrl: null,
    };
  }

  if (pledge.missionary) {
    return {
      id: pledge.missionary.id,
      name: workerPublicName(pledge.missionary) || "Missionary support",
      type: "missionary",
      avatarUrl: custodyImagePath(
        pledge.missionary.worker_public_profile?.photo_url,
      ),
    };
  }

  return {
    id: null,
    name: "No designation",
    type: "general",
    avatarUrl: null,
  };
}

function donationStatus(
  donation: DonorPortalDonationRow,
): DonorPortalDonation["status"] {
  const normalized = donation.status?.toLowerCase() ?? "";

  if (
    donation.intake_format === "line_based" &&
    donation.staged_gift?.status === "refunded"
  ) {
    return "Refunded";
  }

  if (
    donation.intake_format === "line_based" &&
    donation.staged_gift?.status === "voided"
  ) {
    return "Reversed";
  }

  if (
    donation.intake_format === "line_based" &&
    normalized === "completed" &&
    donation.staged_gift?.status !== "posted"
  ) {
    return "Received";
  }

  if (SETTLED_DONATION_STATUSES.has(normalized)) {
    return "Paid";
  }

  if (FAILED_DONATION_STATUSES.has(normalized)) {
    return "Failed";
  }

  if (REFUNDED_DONATION_STATUSES.has(normalized)) {
    return "Refunded";
  }

  return "Processing";
}

function donationType(
  donation: DonorPortalDonationRow,
): DonorPortalDonation["type"] {
  const type = donation.donation_type?.toLowerCase() ?? "";

  if (
    donation.is_recurring ||
    type.includes("recurring") ||
    donation.recurring_interval
  ) {
    return "Recurring";
  }

  return "One-Time";
}

function donationDate(
  donation: DonorPortalDonationRow,
  status: DonorPortalDonation["status"],
  isPosted: boolean,
): Pick<DonorPortalDonation, "date" | "dateKind"> {
  const isLineBased = donation.intake_format === "line_based";

  const neverPaid =
    isLineBased && (status === "Processing" || status === "Failed");

  if (donation.gift_date && !(neverPaid && donation.created_at)) {
    const stagedGift = donation.staged_gift;

    const notDatedYet =
      isLineBased &&
      !neverPaid &&
      !isPosted &&
      stagedGift?.status !== "posted" &&
      stagedGift?.gift_date === null;

    return notDatedYet
      ? { date: donation.gift_date, dateKind: "started" }
      : { date: donation.gift_date };
  }

  return donation.created_at
    ? { date: donation.created_at, dateKind: "started" }
    : { date: "" };
}

const PAYMENT_LABELS = new Map<string, string>([
  ["card", "Card"],
  ["ach", "Bank account (ACH)"],
  ["us_bank_account", "Bank account (ACH)"],
  ["bank_transfer", "Bank transfer"],
  ["check", "Check"],
  ["cash", "Cash"],
]);

/** Plain words for how a gift was paid; never a processor's name. */
function paymentLabel(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";

  if (!trimmed) {
    return "Saved payment method";
  }

  return PAYMENT_LABELS.get(trimmed.toLowerCase()) ?? trimmed;
}

function storedReceiptFile(
  files: ReadonlyMap<string, DonorPortalReceiptFile> | undefined,
  postedGiftId: string | undefined,
): { receiptFile?: DonorPortalReceiptFile } {
  const receiptFile = postedGiftId ? files?.get(postedGiftId) : undefined;

  return receiptFile ? { receiptFile } : {};
}

export type DonorPortalAddress = {
  street: string;
  street2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
};

const ADDRESS_KEYS = [
  "street",
  "street2",
  "city",
  "state",
  "zip",
  "country",
] as const;

const donorAddressSchema = z.object({
  street: z.string().catch(""),
  street2: z.string().catch(""),
  city: z.string().catch(""),
  state: z.string().catch(""),
  zip: z.string().catch(""),
  country: z.string().catch(""),
});

/** A stored address (some older rows hold only city/state) for the form. */
export function donorAddressFromRow(
  value: Json | undefined,
): DonorPortalAddress | null {
  const parsed = donorAddressSchema.safeParse(value);

  if (!parsed.success) {
    return null;
  }

  const address = parsed.data;

  return ADDRESS_KEYS.some((key) => address[key]) ? address : null;
}

function importedPostedStatus(
  effectiveCents: number,
  reversedCents: number,
  recordedOutsideAsym: boolean,
): DonorPortalDonation["status"] {
  if (effectiveCents > 0) {
    return "Paid";
  }

  if (reversedCents > 0) {
    return "Reversed";
  }

  return recordedOutsideAsym ? "Voided" : "Refunded";
}

function baseDonationStatus(
  donation: DonorPortalDonationRow,
  postedCents: number | undefined,
  reversedCents: number,
): DonorPortalDonation["status"] {
  if (postedCents === undefined) {
    return donationStatus(donation);
  }

  if (postedCents > 0) {
    return "Paid";
  }

  return reversedCents > 0 ? "Reversed" : "Refunded";
}

export function postedGiftIdsShown(
  donations: readonly DonorPortalDonation[],
  postedGiftLines: readonly PostedEffectiveLineForTenant[],
): string[] {
  const shown = new Set(donations.map((donation) => donation.id));

  return [
    ...new Set(
      postedGiftLines.flatMap((line) =>
        shown.has(line.posted_gift_id) ||
        Boolean(line.donation_id && shown.has(line.donation_id))
          ? [line.posted_gift_id]
          : [],
      ),
    ),
  ];
}

export function buildDonorPortalSnapshot(input: {
  profile: DonorPortalProfileRow;
  donor: DonorPortalDonorRow;
  donations: DonorPortalDonationRow[];
  pledges: DonorPortalPledgeRow[];
  feedPreferences: DonorPortalFeedPreferencesRow | null;
  now?: Date;
  lifetime?: { givenCents: number; giftCount: number };
  donationsComplete?: boolean;
  postedGiftLines?: DonorPostedGiftLine[];
  receiptFiles?: ReadonlyMap<string, DonorPortalReceiptFile>;
  currentAvatarUrl?: string | null;
  currentAvatarCleared?: boolean;
  availableStatementYears?: readonly number[];
}): DonorPortalSnapshot {
  const now = input.now ?? new Date();
  const currentYear = now.getUTCFullYear();

  const lineBased = new Set(
    input.donations.flatMap((donation) =>
      donation.intake_format === "line_based" ? [donation.id] : [],
    ),
  );

  const postedByGiftId = new Map<string, DonorPostedGiftLine[]>();

  for (const line of input.postedGiftLines ?? []) {
    const existing = postedByGiftId.get(line.posted_gift_id) ?? [];
    existing.push(line);
    postedByGiftId.set(line.posted_gift_id, existing);
  }

  const postedByDonationId = new Map<
    string,
    { net: number; reversed: number }
  >();

  const postedGiftIdByDonationId = new Map<string, string>();
  const anonymousDonationIds = new Set<string>();
  const importedPostedDonations: DonorPortalDonation[] = [];
  const importedPostedIds = new Set<string>();
  const refundedNonDonationYears = new Set<number>();

  const existingDonationIds = new Set(
    input.donations.map((donation) => donation.id),
  );

  for (const [postedGiftId, lines] of postedByGiftId) {
    const first = lines[0];

    if (!first) {
      continue;
    }

    const designatedCents = lines.reduce(
      (sum, line) => sum + Math.max(0, line.effective_amount_cents),
      0,
    );

    const feeCoverCents = Math.max(0, first.fee_cover_amount_cents ?? 0);

    const effectiveCents =
      first.recorded_outside_asym && designatedCents === 0
        ? 0
        : designatedCents + feeCoverCents;

    const reversedCents = Math.max(0, first.reversed_amount_cents ?? 0);
    const isAnonymous = lines.every((line) => line.is_anonymous);

    if (first.donation_id && existingDonationIds.has(first.donation_id)) {
      postedByDonationId.set(first.donation_id, {
        net: effectiveCents,
        reversed: reversedCents,
      });
      postedGiftIdByDonationId.set(first.donation_id, postedGiftId);

      if (isAnonymous) {
        anonymousDonationIds.add(first.donation_id);
      }

      continue;
    }

    const refundedCents = first.refundedAmountCents ?? 0;

    if (
      effectiveCents <= 0 &&
      !first.recorded_outside_asym &&
      !refundedCents &&
      !reversedCents
    ) {
      if (!first.donation_id) {
        const parsedYear = new Date(first.gift_date).getUTCFullYear();

        if (Number.isFinite(parsedYear)) {
          refundedNonDonationYears.add(parsedYear);
        }
      }

      continue;
    }

    const currency = normalizeCurrency(first.currency);

    const status = importedPostedStatus(
      effectiveCents,
      reversedCents,
      first.recorded_outside_asym,
    );

    const amountCents =
      status === "Voided"
        ? givenCents(postedGivenLines(lines))
        : effectiveCents + refundedCents + reversedCents;

    const importedDonation: DonorPortalDonation = {
      id: postedGiftId,
      date: first.gift_date,
      amountCents,
      amount: minorToMajor(amountCents, currency),
      refundedAmountCents: refundedCents,
      refundedAmount: minorToMajor(refundedCents, currency),
      currency,
      status,
      type: "One-Time",
      method: first.recorded_outside_asym
        ? "Recorded outside Asym"
        : "Saved payment method",
      ...storedReceiptFile(input.receiptFiles, postedGiftId),
      statementYear: new Date(first.gift_date).getUTCFullYear(),
      ...postedPurposes(lines, amountCents),
    };

    if (reversedCents > 0) {
      importedDonation.reversedAmountCents = reversedCents;
    }

    if (isAnonymous) {
      importedDonation.isAnonymous = true;
    }

    importedPostedIds.add(postedGiftId);
    importedPostedDonations.push(importedDonation);
  }

  const baseDonationModels = input.donations.map((donation) => {
    const posted =
      donation.intake_format === "line_based"
        ? postedByDonationId.get(donation.id)
        : undefined;

    const postedCents = posted?.net;
    const reversedCents = posted?.reversed ?? 0;
    const refundCents = Math.max(0, donation.refund_amount ?? 0);

    const amountCents =
      postedCents === undefined
        ? (donation.amount ?? 0)
        : postedCents + refundCents + reversedCents;

    const status = baseDonationStatus(donation, postedCents, reversedCents);
    const dated = donationDate(donation, status, posted !== undefined);
    const receipted = !lineBased.has(donation.id);
    const currency = normalizeCurrency(donation.currency);

    const model: DonorPortalDonation = {
      id: donation.id,
      ...dated,
      amountCents,
      amount: minorToMajor(amountCents, currency),
      refundedAmountCents: refundCents,
      refundedAmount: minorToMajor(refundCents, currency),
      currency,
      status,
      type: donationType(donation),
      method: paymentLabel(donation.payment_method),
      ...storedReceiptFile(
        input.receiptFiles,
        postedGiftIdByDonationId.get(donation.id),
      ),
      statementYear:
        dated.date &&
        (postedGiftIdByDonationId.has(donation.id) ||
          (receipted && (status === "Paid" || status === "Refunded")))
          ? new Date(dated.date).getUTCFullYear()
          : null,
      ...donationPurposes(
        donation,
        postedByGiftId.get(postedGiftIdByDonationId.get(donation.id) ?? ""),
        amountCents,
      ),
    };

    if (reversedCents > 0) {
      model.reversedAmountCents = reversedCents;
    }

    if (anonymousDonationIds.has(donation.id)) {
      model.isAnonymous = true;
    }

    return model;
  });

  let visibleImportedPosted = importedPostedDonations;

  if (input.donationsComplete === false && importedPostedDonations.length > 0) {
    let oldestBaseTime = Number.POSITIVE_INFINITY;

    for (const { gift_date, created_at } of input.donations) {
      const parsed = Date.parse(gift_date ?? created_at ?? "");

      if (Number.isFinite(parsed) && parsed < oldestBaseTime) {
        oldestBaseTime = parsed;
      }
    }

    visibleImportedPosted = Number.isFinite(oldestBaseTime)
      ? importedPostedDonations.filter((gift) => {
          const parsed = Date.parse(gift.date);

          return Number.isFinite(parsed) && parsed >= oldestBaseTime;
        })
      : [];
  }

  const donationModels =
    visibleImportedPosted.length > 0
      ? [...baseDonationModels, ...visibleImportedPosted].sort((left, right) =>
          right.date.localeCompare(left.date),
        )
      : baseDonationModels;

  const recurringGifts = input.pledges.map((pledge) => {
    const amountCents = pledge.amount ?? 0;

    return {
      id: pledge.id,
      amountCents,
      amount: minorToMajor(amountCents, normalizeCurrency(pledge.currency)),
      currency: normalizeCurrency(pledge.currency),
      frequency: pledge.frequency || "monthly",
      status: pledge.status || "active",
      startedAt: pledge.start_date,
      endsAt: pledge.end_date,
      nextChargeAt: pledge.next_charge_at || pledge.next_payment_date,
      stripeSubscriptionId: null,
      paymentMethodLabel: paymentLabel(pledge.payment_method),
      totalPaidCents: pledge.total_paid ?? 0,
      totalExpectedCents: pledge.total_expected ?? 0,
      paymentsCompleted: pledge.payments_completed ?? 0,
      paymentsRemaining: pledge.payments_remaining,
      designation: designationFromPledge(pledge),
      missionary: giftMissionary(pledge),
      fund: giftFund(pledge),
    } satisfies DonorPortalRecurringGift;
  });

  const settledDonations = donationModels.filter(
    (donation) => donation.status === "Paid",
  );

  const settledLegacy = settledDonations.filter(
    (donation) =>
      !lineBased.has(donation.id) && !importedPostedIds.has(donation.id),
  );

  const settledLineBased = settledDonations.filter(
    (donation) =>
      lineBased.has(donation.id) || importedPostedIds.has(donation.id),
  );

  const centsOf = (donations: DonorPortalDonation[]) =>
    donations.reduce(
      (sum, donation) =>
        sum +
        Math.max(
          0,
          donation.amountCents -
            donation.refundedAmountCents -
            (donation.reversedAmountCents ?? 0),
        ),
      0,
    );

  const yearOf = (donation: DonorPortalDonation) =>
    new Date(donation.date).getUTCFullYear();

  const yearToDateTotals = new Map<string, number>();

  for (const donation of settledDonations) {
    if (yearOf(donation) !== currentYear) {
      continue;
    }

    yearToDateTotals.set(
      donation.currency,
      (yearToDateTotals.get(donation.currency) ?? 0) + centsOf([donation]),
    );
  }

  const yearToDateByCurrency = [...yearToDateTotals.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, amountCents]) => ({
      currency,
      amountCents,
      amount: minorToMajor(amountCents, currency),
    }));

  const yearToDateCents =
    yearToDateByCurrency.length > 1
      ? null
      : (yearToDateByCurrency[0]?.amountCents ?? 0);

  const readyPostedReceiptCount = donationModels.filter(
    (donation) =>
      (lineBased.has(donation.id) || importedPostedIds.has(donation.id)) &&
      donation.receiptFile?.state === "ready",
  ).length;

  const activeRecurringGiftCount = recurringGifts.filter((gift) =>
    ["active", "processing", "trialing"].includes(gift.status.toLowerCase()),
  ).length;

  const statementYears = [
    ...new Set([
      ...donationModels.flatMap((gift) => gift.statementYear ?? []),
      ...refundedNonDonationYears,
      ...(input.availableStatementYears ?? []),
    ]),
  ].sort((a, b) => b - a);

  const supportedDesignations = new Set<string>();

  settledDonations.forEach((donation) => {
    for (const { id, name, type } of donation.purposes ?? [
      donation.designation,
    ]) {
      supportedDesignations.add(`${type}:${id ?? name}`);
    }
  });
  recurringGifts.forEach((gift) => {
    supportedDesignations.add(
      `${gift.designation.type}:${gift.designation.id ?? gift.designation.name}`,
    );
  });

  const paymentMethods = new Map<string, DonorPortalPaymentMethod>();
  input.pledges.forEach((pledge, index) => {
    const gift = recurringGifts[index];

    if (!gift) {
      return;
    }

    const isStripeBacked = Boolean(
      pledge.has_stripe_subscription || pledge.stripe_subscription_id,
    );

    const key = isStripeBacked
      ? `stripe:${pledge.id}`
      : `pledge:${gift.paymentMethodLabel}`;

    const existing = paymentMethods.get(key);

    if (existing) {
      existing.recurringGiftIds.push(gift.id);
    } else {
      paymentMethods.set(key, {
        id: key,
        label: gift.paymentMethodLabel,
        source: isStripeBacked ? "stripe_subscription" : "pledge",
        stripeManaged: isStripeBacked,
        recurringGiftIds: [gift.id],
      });
    }
  });
  donationModels.forEach((donation) => {
    const key = `history:${donation.method}`;

    if (!paymentMethods.has(key)) {
      paymentMethods.set(key, {
        id: key,
        label: donation.method,
        source: "donation_history",
        stripeManaged: true,
        recurringGiftIds: [],
      });
    }
  });

  const displayName =
    trimmedText(input.donor.name) ??
    trimmedText(displayNameFromParts(input.profile)) ??
    trimmedText(input.profile.email) ??
    "Donor";

  const donorAvatar =
    input.donor.avatar_url && !custodyImagePath(input.donor.avatar_url)
      ? input.donor.avatar_url
      : null;

  const profileAvatar =
    input.profile.avatar_url && !custodyImagePath(input.profile.avatar_url)
      ? input.profile.avatar_url
      : null;

  const avatarUrl = input.currentAvatarCleared
    ? null
    : (input.currentAvatarUrl ?? donorAvatar ?? profileAvatar ?? null);

  return {
    profile: {
      id: input.profile.id,
      displayName,
      firstName: trimmedText(input.profile.first_name),
      lastName: trimmedText(input.profile.last_name),
      fullName: trimmedText(input.profile.full_name),
      email: trimmedText(input.profile.email) ?? trimmedText(input.donor.email),
      phone: input.profile.phone || input.donor.phone || input.donor.mobile,
      avatarUrl,
    },
    donor: {
      id: input.donor.id,
      name: trimmedText(input.donor.name),
      status: input.donor.status || "active",
      joinedDate: input.donor.joined_date,
      preferredContact: input.donor.preferred_contact || "email",
      receiptEmailFrequency: input.donor.receipt_email_frequency || "monthly",
      defaultUpdateFrequency: input.donor.default_update_frequency,
      preferredLanguage: input.donor.preferred_language || "en",
      doNotContact: Boolean(input.donor.do_not_contact),
      doNotEmail: Boolean(input.donor.do_not_email),
      newsOptOut: input.donor.news_opt_out === true,
      givingPreferences: input.donor.giving_preferences ?? {},
      stripeCustomerConfigured: Boolean(input.donor.stripe_customer_configured),
      address: donorAddressFromRow(input.donor.address),
    },
    summary: {
      yearToDateCents,
      yearToDateByCurrency,
      lifetimeGivenCents:
        input.lifetime?.givenCents ??
        (input.donor.total_given ?? centsOf(settledLegacy)) +
          centsOf(settledLineBased),
      giftCount:
        input.lifetime?.giftCount ??
        (input.donor.gift_count ?? settledLegacy.length) +
          settledLineBased.length,
      activeRecurringGiftCount,
      supportedDesignationCount: supportedDesignations.size,
      receiptCount: settledLegacy.length + readyPostedReceiptCount,
      statementYears,
      latestImpactLabel:
        settledDonations[0]?.designation.name ??
        recurringGifts[0]?.designation.name ??
        null,
    },
    donations: donationModels,
    recurringGifts,
    paymentMethods: [...paymentMethods.values()],
    feedPreferences: {
      showOrgPosts: input.feedPreferences?.show_org_posts ?? true,
      showMissionaryPosts: input.feedPreferences?.show_missionary_posts ?? true,
      followOrg: input.feedPreferences?.follow_org ?? true,
      emailOrgPosts: input.feedPreferences?.email_org_posts ?? true,
      emailMissionaryPosts:
        input.feedPreferences?.email_missionary_posts ?? true,
      pushOrgPosts: input.feedPreferences?.push_org_posts ?? false,
      pushMissionaryPosts:
        input.feedPreferences?.push_missionary_posts ?? false,
    },
  };
}

export function isSettledDonationStatus(status: string | null | undefined) {
  return SETTLED_DONATION_STATUSES.has(status?.toLowerCase() ?? "");
}
