import type { VerifiedDonorCommitmentRow } from "@asym/api/donate/recurring-contract";
import { formatPledgeDate } from "@asym/api/donor-portal/pledge-view";

export type Detail = VerifiedDonorCommitmentRow;

export const listFormat = new Intl.ListFormat("en-US");

export function money(gift: Detail, cents: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: gift.currency,
  }).format(cents / 100);
}

export function giftDay(date: string) {
  return formatPledgeDate(date, "en-US");
}

export function todayIn(timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value;

  return `${part("year")}-${part("month")}-${part("day")}`;
}
