import { DonorCommitment } from "@asym/api/donate/recurring-contract";

export function parseMonthlyGifts(rows: unknown[]) {
  return DonorCommitment.array().parse(rows);
}

export function monthlyGiftAnchor(groupId: string) {
  return `monthly-gift-${groupId}`;
}
