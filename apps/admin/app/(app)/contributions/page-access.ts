import type { Capability } from "@asym/auth/context";

export function canChooseOrganizationFunds(
  authenticated: boolean,
  capabilities: readonly Capability[],
) {
  return (
    authenticated &&
    capabilities.includes("admin.reports.view") &&
    capabilities.includes("admin.gifts.manage")
  );
}
