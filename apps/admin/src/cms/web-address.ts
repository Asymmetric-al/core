import { budgetLimit } from "@asym/lib/cms/capacity-profile";

export function normalizeWebAddressSegment(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, budgetLimit("page.addressPartCharacters"));
}
