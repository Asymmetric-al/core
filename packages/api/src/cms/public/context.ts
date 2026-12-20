export type PublicRequestContext = {
  operationalTenantId: string;
  cmsTenantId: string | number;
  siteId: string | null;
};

export type PublicRequestResolution =
  | { status: "resolved"; context: PublicRequestContext }
  | { status: "site-not-found" };

export function isResolvedPublicRequest(
  resolution: PublicRequestResolution,
): resolution is { status: "resolved"; context: PublicRequestContext } {
  return resolution.status === "resolved";
}
