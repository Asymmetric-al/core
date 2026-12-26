import { pauseStanding } from "@asym/api/donate/recurring-contract";
import type {
  DonorCommitmentRow,
  VerifiedDonorCommitmentRow,
} from "@asym/api/donate/recurring-contract";
import type {
  DonorPortalDonation,
  DonorPortalGiftMissionary,
  DonorPortalSnapshot,
  DonorWallet,
} from "@asym/database/hooks";

import { makeDisplayDate } from "@/lib/dates";
import {
  formatGiftMoney,
  giftCurrencyTotals,
  isSettledGift,
  originalGiftUnits,
  settledGiftCents,
} from "@/lib/gift-status";
import { monthlyGiftAnchor } from "@/lib/monthly-gifts";

/** Something the donor should fix, with how to fix it. */
export type OverviewAlert = {
  id: string;
  title: string;
  detail?: string;
  href?: string;
  action?: string;
};

const ACTIVE = new Set(["active", "processing", "trialing"]);

/** A failed gift older than this is history, not a problem to raise. */
const FAILED_WINDOW_DAYS = 45;

const SHORT_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

const NAMES = new Intl.ListFormat("en-US");

const MONTH = new Intl.DateTimeFormat("en-US", { month: "long" });

const CARD_BRAND_NAMES = new Map<string, string>([
  ["visa", "Visa"],
  ["mastercard", "Mastercard"],
  ["amex", "American Express"],
  ["discover", "Discover"],
]);

function brandName(brand: string) {
  return (
    CARD_BRAND_NAMES.get(brand.toLowerCase()) ??
    brand.charAt(0).toUpperCase() + brand.slice(1)
  );
}

function recipientName(gift: {
  missionary: DonorPortalGiftMissionary | null;
  designation: { name: string };
}) {
  return gift.missionary?.name ?? gift.designation.name;
}

function verifiedGifts(gifts: DonorCommitmentRow[]) {
  return gifts.filter(
    (gift): gift is VerifiedDonorCommitmentRow => gift.unverified !== true,
  );
}

function monthlyRecipients(gift: VerifiedDonorCommitmentRow) {
  const labels = gift.lines
    .filter((line) => !line.is_fee_cover)
    .map((line) => line.label);

  return NAMES.format(new Set(labels));
}

function continues(gift: DonorCommitmentRow) {
  return gift.status === "active" || gift.status === "past_due";
}

const ENDED = new Set<DonorCommitmentRow["status"]>([
  "cancelled",
  "not_started",
]);

export function hasLiveMonthlyGift(gifts: DonorCommitmentRow[] = []) {
  return gifts.some((gift) => !ENDED.has(gift.status));
}

type CardFace = {
  brand: string | null;
  last4: string | null;
  expMonth: number | null | undefined;
  expYear: number | null | undefined;
};

function cardExpiry({ brand, last4, expMonth, expYear }: CardFace, now: Date) {
  const month = expMonth ?? 0;
  const year = expYear ?? 0;

  if (month === 0 || year === 0) {
    return null;
  }

  const thisMonth = now.getFullYear() * 12 + now.getMonth();
  const expires = year * 12 + (month - 1);

  if (expires > thisMonth + 1) {
    return null;
  }

  const name = brand ? brandName(brand) : "card";
  const card = last4 ? `${name} ending in ${last4}` : name;
  const expired = expires < thisMonth;

  return {
    title: expired ? "Your card has expired" : "Your card expires soon",
    when: expired
      ? `Your ${card} has expired.`
      : `Your ${card} expires at the end of ${MONTH.format(new Date(year, month - 1, 1))}.`,
  };
}

function monthlyCard(gift: VerifiedDonorCommitmentRow): CardFace | null {
  if (gift.card_change === "pending" || gift.card_change === "uncertain") {
    return null;
  }

  return {
    brand: gift.pm_brand,
    last4: gift.pm_last4,
    expMonth: gift.pm_exp_month,
    expYear: gift.pm_exp_year,
  };
}

function monthlyAlerts(gifts: VerifiedDonorCommitmentRow[], now: Date) {
  const alerts: OverviewAlert[] = [];

  for (const gift of gifts) {
    if (!continues(gift)) {
      continue;
    }

    const card = monthlyCard(gift);
    const expiry = card ? cardExpiry(card, now) : null;
    const name = `${formatGiftMoney(gift.amount_cents, gift.currency)} monthly gift to ${monthlyRecipients(gift)}`;

    const link = {
      id: `monthly-${gift.group_id}`,
      href: `/donor-dashboard/pledges#${monthlyGiftAnchor(gift.group_id)}`,
      action: "View this gift",
    };

    if (gift.status === "past_due") {
      const failed = gift.invoice_status === "payment_failed";

      const problem = failed
        ? `A payment for your ${name} failed.`
        : `We haven’t confirmed the latest payment for your ${name}.`;

      alerts.push({
        ...link,
        title: failed
          ? "A monthly payment failed"
          : "A monthly gift needs attention",
        detail: expiry ? `${problem} ${expiry.when}` : problem,
      });
    } else if (expiry) {
      alerts.push({
        ...link,
        title: expiry.title,
        detail: `${expiry.when} It pays your ${name}.`,
      });
    }
  }

  return alerts;
}

function sameCard(a: CardFace, b: CardFace) {
  return (
    a.last4 === b.last4 &&
    a.expMonth === b.expMonth &&
    a.expYear === b.expYear &&
    a.brand?.toLowerCase() === b.brand?.toLowerCase()
  );
}

/**
 * Problems first: a recent gift that didn't go through and a saved card
 * that has expired or expires this month or next.
 */
export function overviewAlerts({
  snapshot,
  monthlyGifts = [],
  wallet,
  now,
}: {
  snapshot: DonorPortalSnapshot | undefined;
  monthlyGifts?: DonorCommitmentRow[];
  wallet: DonorWallet | undefined;
  now: Date;
}): OverviewAlert[] {
  if (!snapshot) {
    return [];
  }

  const alerts: OverviewAlert[] = [];

  const since = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - FAILED_WINDOW_DAYS,
  ).getTime();

  const donations = [...(snapshot.donations ?? [])].sort((a, b) =>
    b.date.localeCompare(a.date),
  );

  for (const gift of donations) {
    if (gift.status !== "Failed") {
      continue;
    }

    if (!gift.date || makeDisplayDate(gift.date).getTime() < since) {
      break;
    }

    const name = recipientName(gift);
    const day = SHORT_DAY.format(makeDisplayDate(gift.date));

    const when =
      gift.dateKind === "started" ? `, started ${day},` : ` on ${day}`;

    // A separate paid gift does not establish that this charge recovered.
    // The alert clears when this gift's own status changes or it ages out.
    const failedAlert: OverviewAlert = {
      id: `failed-${gift.id}`,
      title: "A gift didn’t go through",
      detail: `Your ${formatGiftMoney(originalGiftUnits(gift), gift.currency)} gift to ${name}${when} didn’t go through. Check your card or choose another way to pay.`,
    };

    if (wallet?.status === "linked" || wallet?.status === "not_linked") {
      failedAlert.href = "/donor-dashboard/wallet";
      failedAlert.action =
        wallet.status === "linked"
          ? "Update payment method"
          : "Go to payment methods";
    }

    alerts.push(failedAlert);
    break;
  }

  const verified = verifiedGifts(monthlyGifts);
  alerts.push(...monthlyAlerts(verified, now));

  if (wallet?.status === "linked") {
    const monthlyCards = verified.filter(continues).map(monthlyCard);

    for (const method of wallet.methods) {
      const gifts = method.recurringGiftIds.length;
      const expiry = method.kind === "card" ? cardExpiry(method, now) : null;

      if (!expiry) {
        continue;
      }

      if (
        gifts === 0 &&
        (!method.isDefault ||
          monthlyCards.some((card) => card && sameCard(card, method)))
      ) {
        continue;
      }

      const uses =
        gifts > 0
          ? `Our records link it to ${gifts} recurring ${gifts === 1 ? "gift" : "gifts"}.`
          : "It’s your default payment method.";

      alerts.push({
        id: `expiring-${method.id}`,
        title: expiry.title,
        detail: `${expiry.when} ${uses}`,
        href: "/donor-dashboard/wallet",
        action: "Update card",
      });
    }
  }

  return alerts;
}

function calendarDay(now: Date) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function hasPassedGiftDate(gifts: DonorCommitmentRow[], now: Date) {
  const today = calendarDay(now);

  return verifiedGifts(gifts).some(
    (gift) =>
      continues(gift) && gift.next_date !== null && gift.next_date < today,
  );
}

export function nextScheduledGift(
  snapshot: DonorPortalSnapshot | undefined,
  now: Date,
  monthlyGifts: DonorCommitmentRow[] = [],
) {
  const today = calendarDay(now);
  const upcoming: { amount: string; name: string; date: string }[] = [];

  for (const gift of snapshot?.recurringGifts ?? []) {
    const chargeAt = gift.nextChargeAt ?? "";

    if (
      ACTIVE.has(gift.status.toLowerCase()) &&
      chargeAt.length > 0 &&
      chargeAt.slice(0, 10) >= today
    ) {
      upcoming.push({
        amount: formatGiftMoney(originalGiftUnits(gift), gift.currency),
        name: recipientName(gift),
        date: chargeAt,
      });
    }
  }

  for (const gift of verifiedGifts(monthlyGifts)) {
    if (continues(gift) && gift.next_date && gift.next_date >= today) {
      upcoming.push({
        amount: formatGiftMoney(gift.amount_cents, gift.currency),
        name: monthlyRecipients(gift),
        date: gift.next_date,
      });
    }
  }

  upcoming.sort((a, b) =>
    a.date.slice(0, 10).localeCompare(b.date.slice(0, 10)),
  );

  return upcoming[0] ?? null;
}

export function noNextGiftNote(
  snapshot: DonorPortalSnapshot | undefined,
  monthlyGifts: DonorCommitmentRow[] = [],
) {
  const statuses = (snapshot?.recurringGifts ?? []).map((gift) =>
    gift.status.toLowerCase(),
  );

  const olderGiving = statuses.some((status) => ACTIVE.has(status));
  const continuing = monthlyGifts.filter(continues);
  const known = verifiedGifts(continuing);
  const starting = monthlyGifts.filter((gift) => gift.status === "pending");

  if (
    verifiedGifts(starting).some(
      (gift) => gift.invoice_status === "payment_failed",
    )
  ) {
    return olderGiving || continuing.length > 0
      ? "The first payment of one of your recurring gifts failed."
      : "The first payment of your monthly gift failed.";
  }

  if (
    !olderGiving &&
    starting.length === 0 &&
    known.length > 0 &&
    known.length === continuing.length &&
    known.every((gift) => !gift.next_date && pauseStanding(gift.pause) !== null)
  ) {
    const open = known
      .filter((gift) => pauseStanding(gift.pause) === "unconfirmed")
      .map((gift) => gift.pause?.state);

    if (open.includes("changed")) {
      return "Your monthly gift was changed at the payment provider. The organization can tell you whether it will be charged.";
    }

    return open.length > 0
      ? "We couldn’t confirm whether your monthly gift is paused. The organization can tell you whether it will be charged."
      : "Your recurring gifts are paused.";
  }

  if (olderGiving || continuing.length > 0) {
    return "Your next gift date isn’t set yet.";
  }

  if (starting.length > 0) {
    return "The first payment of your monthly gift is pending.";
  }

  if (statuses.includes("paused")) {
    return "Your recurring gifts are paused.";
  }

  return "Set up a monthly gift on any missionary’s page.";
}

export function noNextGift(
  snapshot: DonorPortalSnapshot | undefined,
  monthlyGifts: DonorCommitmentRow[] = [],
) {
  const stopping = monthlyGifts.filter(
    (gift) => gift.status === "stop_pending",
  );

  if (stopping.some((gift) => gift.stop_failed)) {
    return {
      value: "Stop failed",
      note: "We couldn’t confirm the stop. Payments may continue.",
    };
  }

  if (stopping.length > 0) {
    return { value: "Stop pending", note: "Payments may continue." };
  }

  const continuing = monthlyGifts.filter(continues);

  if (continuing.length > 0 && verifiedGifts(continuing).length === 0) {
    return {
      value: "Date hidden",
      note: "Your monthly gift’s details stay hidden until it is verified.",
    };
  }

  return {
    value: "None scheduled",
    note: noNextGiftNote(snapshot, monthlyGifts),
  };
}

/**
 * Paid this calendar year, plus what is still processing (not counted).
 * `complete` is false when the portal loaded only the newest gifts and they
 * don't reach back past 1 January, so earlier gifts this year may be missing.
 */
export function givenThisYear(
  snapshot: DonorPortalSnapshot | undefined,
  now: Date,
) {
  if (!snapshot?.donations) {
    return null;
  }

  const year = now.getFullYear();
  const { donations } = snapshot;

  const inYear = donations.filter(
    (gift) => makeDisplayDate(gift.date).getFullYear() === year,
  );

  // The list is newest first by gift date: a gift from an earlier year
  // proves every gift from this year is already in it.
  const complete =
    snapshot.donationsComplete !== false ||
    donations.some(
      (gift) =>
        gift.dateKind !== "started" &&
        makeDisplayDate(gift.date).getFullYear() < year,
    );

  // A partly refunded gift stays Paid; count what the donor still gave, and
  // leave out a gift refunded in full.
  return {
    totals: giftCurrencyTotals(inYear),
    paidCount: inYear.filter((gift) => settledGiftCents(gift) > 0).length,
    complete,
  };
}

export function statementSeasonYear(now: Date): number | null {
  return now.getMonth() <= 3 ? now.getFullYear() - 1 : null;
}

/** Last year's statement, offered January to April (tax season). */
export function statementPromptYear(
  snapshot: DonorPortalSnapshot | undefined,
  now: Date,
): number | null {
  const year = statementSeasonYear(now);

  return year !== null && snapshot?.summary?.statementYears?.includes(year)
    ? year
    : null;
}

/** Checkout for a missionary account the donor gives to. */
export function giveHref(missionaryId: string) {
  return `/checkout?missionary_id=${encodeURIComponent(missionaryId)}`;
}

function giftMissionaries(
  gift: DonorPortalDonation,
): DonorPortalGiftMissionary[] {
  if (gift.purposes) {
    return gift.purposes.flatMap(({ id, name, type }) =>
      type === "missionary" && id !== null
        ? [{ id, name, avatarUrl: null }]
        : [],
    );
  }

  return gift.missionary ? [gift.missionary] : [];
}

/** The missionary the donor most recently gave to, for "Give again". */
export function lastSupported(
  snapshot: DonorPortalSnapshot | undefined,
): DonorPortalGiftMissionary | null {
  const latest = [...(snapshot?.donations ?? [])]
    .filter(
      (gift) => isSettledGift(gift.status) && giftMissionaries(gift).length > 0,
    )
    .sort((a, b) => b.date.localeCompare(a.date))[0];

  return (latest && giftMissionaries(latest)[0]) ?? null;
}

/** The missionaries a donor gives to now (recurring) or gave to this year. */
export function supportedMissionaries(
  snapshot: DonorPortalSnapshot | undefined,
  now: Date,
) {
  const seen = new Map<
    string,
    { id: string; name: string; avatarUrl: string | null }
  >();

  for (const gift of snapshot?.recurringGifts ?? []) {
    if (gift.missionary && gift.status.toLowerCase() === "active") {
      seen.set(gift.missionary.id, gift.missionary);
    }
  }

  const year = now.getFullYear();

  for (const gift of snapshot?.donations ?? []) {
    if (
      isSettledGift(gift.status) &&
      makeDisplayDate(gift.date).getFullYear() === year
    ) {
      for (const missionary of giftMissionaries(gift)) {
        const avatarUrl =
          missionary.avatarUrl ?? seen.get(missionary.id)?.avatarUrl ?? null;

        seen.set(missionary.id, { ...missionary, avatarUrl });
      }
    }
  }

  return [...seen.values()];
}
