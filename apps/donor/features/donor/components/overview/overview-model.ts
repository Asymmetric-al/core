import type {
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

/**
 * Problems first: a recent gift that didn't go through and a saved card
 * that has expired or expires this month or next.
 */
export function overviewAlerts({
  snapshot,
  wallet,
  now,
}: {
  snapshot: DonorPortalSnapshot | undefined;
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

    if (makeDisplayDate(gift.date).getTime() < since) {
      break;
    }

    const name = recipientName(gift);

    // A separate paid gift does not establish that this charge recovered.
    // The alert clears when this gift's own status changes or it ages out.
    const failedAlert: OverviewAlert = {
      id: `failed-${gift.id}`,
      title: "A gift didn’t go through",
      detail: `Your ${formatGiftMoney(originalGiftUnits(gift), gift.currency)} gift to ${name} on ${SHORT_DAY.format(makeDisplayDate(gift.date))} didn’t go through. Check your card or choose another way to pay.`,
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

  if (wallet?.status === "linked") {
    const thisMonth = now.getFullYear() * 12 + now.getMonth();

    for (const method of wallet.methods) {
      const expMonth = method.expMonth ?? 0;
      const expYear = method.expYear ?? 0;

      if (method.kind !== "card" || expMonth === 0 || expYear === 0) {
        continue;
      }

      if (!method.isDefault && method.recurringGiftIds.length === 0) {
        continue;
      }

      const expires = expYear * 12 + (expMonth - 1);

      if (expires > thisMonth + 1) {
        continue;
      }

      const card = `${brandName(method.brand)} ending in ${method.last4}`;
      const gifts = method.recurringGiftIds.length;
      const expired = expires < thisMonth;

      const when = expired
        ? `Your ${card} has expired.`
        : `Your ${card} expires at the end of ${MONTH.format(new Date(expYear, expMonth - 1, 1))}.`;

      const uses =
        gifts > 0
          ? `Our records link it to ${gifts} recurring ${gifts === 1 ? "gift" : "gifts"}.`
          : "It’s your default payment method.";

      alerts.push({
        id: `expiring-${method.id}`,
        title: expired ? "Your card has expired" : "Your card expires soon",
        detail: `${when} ${uses}`,
        href: "/donor-dashboard/wallet",
        action: "Update card",
      });
    }
  }

  return alerts;
}

/** The soonest upcoming gift among active recurring gifts. */
export function nextScheduledGift(
  snapshot: DonorPortalSnapshot | undefined,
  now: Date,
) {
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  const upcoming: {
    gift: NonNullable<DonorPortalSnapshot["recurringGifts"]>[number];
    nextChargeAt: string;
  }[] = [];

  for (const gift of snapshot?.recurringGifts ?? []) {
    const chargeAt = gift.nextChargeAt ?? "";

    if (
      ACTIVE.has(gift.status.toLowerCase()) &&
      chargeAt.length > 0 &&
      chargeAt.slice(0, 10) >= today
    ) {
      upcoming.push({ gift, nextChargeAt: chargeAt });
    }
  }

  upcoming.sort((a, b) => a.nextChargeAt.localeCompare(b.nextChargeAt));

  const next = upcoming[0];

  return next
    ? {
        amount: formatGiftMoney(
          originalGiftUnits(next.gift),
          next.gift.currency,
        ),
        name: recipientName(next.gift),
        date: next.nextChargeAt,
      }
    : null;
}

/** Why there's no next gift: a missing date, paused gifts, or no gifts. */
export function noNextGiftNote(snapshot: DonorPortalSnapshot | undefined) {
  const statuses = (snapshot?.recurringGifts ?? []).map((gift) =>
    gift.status.toLowerCase(),
  );

  if (statuses.some((status) => ACTIVE.has(status))) {
    return "Your next gift date isn’t set yet.";
  }

  if (statuses.includes("paused")) {
    return "Your recurring gifts are paused.";
  }

  return "Set up a monthly gift on any missionary’s page.";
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
    donations.some((gift) => makeDisplayDate(gift.date).getFullYear() < year);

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

/** The missionary the donor most recently gave to, for "Give again". */
export function lastSupported(
  snapshot: DonorPortalSnapshot | undefined,
): DonorPortalGiftMissionary | null {
  const latest = [...(snapshot?.donations ?? [])]
    .filter((gift) => isSettledGift(gift.status) && gift.missionary !== null)
    .sort((a, b) => b.date.localeCompare(a.date))[0];

  return latest?.missionary ?? null;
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
      gift.missionary &&
      isSettledGift(gift.status) &&
      makeDisplayDate(gift.date).getFullYear() === year
    ) {
      seen.set(gift.missionary.id, gift.missionary);
    }
  }

  return [...seen.values()];
}
