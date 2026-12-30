import {
  buildTenantPrefix,
  withTenantAddress,
} from "@asym/auth/tenant-address";
import { withAppBasePath } from "@asym/database/app-base-path";
import type { StaffSubrole } from "@asym/database/types";

import { coreSurfaceOrigin } from "./core-surface-origin";

interface AddressedAssignment {
  readonly tenantId: string;
  readonly staffRole?: StaffSubrole | null | undefined;
}

export function adminPageAddresses(
  { tenantId, staffRole }: AddressedAssignment,
  origin = coreSurfaceOrigin("admin"),
): ((path: string) => string) | null {
  if (origin === null) {
    return null;
  }

  const prefix = buildTenantPrefix(tenantId, staffRole ?? null);

  return (path) =>
    `${origin}${withAppBasePath(withTenantAddress(prefix, path))}`;
}
