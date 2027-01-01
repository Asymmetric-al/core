import type {
  SupportAddressObstacle,
  SupportAddressReview,
} from "@asym/api/admin/support-hub/address-setup-answers";

import type { OpenAddressDetails } from "./address-steps";

export type OpenReview = Extract<SupportAddressReview, { allowed: true }>;

export const testInUse = ({ unmet }: OpenReview) => ({
  isUnused: unmet.some(({ outcome }) => outcome === "test_unused"),
  lost:
    unmet
      .flatMap((obstacle) =>
        obstacle.outcome === "route_unproved" ? [obstacle] : [],
      )
      .at(0) ?? null,
});

function knowsTest(
  route: OpenAddressDetails["route"],
  obstacle: SupportAddressObstacle,
) {
  if (obstacle.outcome === "route_unproved") {
    return route?.state === obstacle.state && route.reason === obstacle.reason;
  }

  return obstacle.outcome !== "test_unused" || route?.state === "proved";
}

export const isBehind = (
  { route, setup }: OpenAddressDetails,
  { setup: reviewed, unmet }: OpenReview,
) =>
  setup.revision < reviewed.revision ||
  !unmet.every((obstacle) => knowsTest(route, obstacle));
