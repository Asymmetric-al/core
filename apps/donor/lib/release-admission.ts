import { frontNotFound } from "@asym/auth/front";
import { anonymousPassThrough } from "@asym/auth/middleware";
import {
  admitPublicRequest,
  isPublicReleaseAdmissionOn,
} from "@asym/auth/release-admission";
import { verifiedNameUnavailable } from "@asym/auth/verified-name";

import { isCodeOwnedPath } from "./route-policy";

import type { NextRequest, NextResponse } from "next/server";

export { isPublicReleaseAdmissionOn };

export async function admitOnOrganizationName(
  request: NextRequest,
  host: string,
  pathname: string,
  forwardNameTenant: boolean,
): Promise<NextResponse> {
  const admission = await admitPublicRequest(
    host,
    isCodeOwnedPath(pathname) ? null : pathname,
  );
  if (admission.kind === "unavailable") return verifiedNameUnavailable();
  if (admission.kind === "refused") return frontNotFound();
  const response = await anonymousPassThrough(request, pathname, "donor", {
    ...(forwardNameTenant ? { nameTenantId: admission.tenantId } : {}),
    ...(admission.releaseId ? { releaseId: admission.releaseId } : {}),
  });
  if (admission.listed === false) {
    response.headers.set("X-Robots-Tag", "noindex");
  }
  return response;
}
