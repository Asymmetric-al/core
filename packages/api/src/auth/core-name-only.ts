import {
  isOrganizationNameRequest,
  organizationNameRefusal,
} from "@asym/auth/organization-name";
import { readNameTenantState } from "@asym/auth/request-headers";

import type { NextResponse } from "next/server";

export function refuseUnlessCoreName(request: Request): NextResponse | null {
  if (isOrganizationNameRequest(request)) {
    return organizationNameRefusal();
  }

  const name = readNameTenantState(request.headers);

  return name.kind === "valid" || name.kind === "invalid"
    ? organizationNameRefusal()
    : null;
}
