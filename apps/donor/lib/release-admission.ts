import { frontNotFound } from "@asym/auth/front";
import { anonymousPassThrough } from "@asym/auth/middleware";
import { anonymousRequest } from "@asym/auth/organization-name";
import {
  admitPublicRequest,
  isPublicReleaseAdmissionOn,
} from "@asym/auth/release-admission";
import {
  PAGE_SCOPE_HEADERS,
  ROLE_CLASS_HEADER,
} from "@asym/auth/request-headers";
import { verifiedNameUnavailable } from "@asym/auth/verified-name";
import { NextResponse } from "next/server";

import { isCodeOwnedPath, SITE_NOT_FOUND_ROUTE } from "./route-policy";

import type { ResolvedDonorPath } from "./route-policy";
import type { NextRequest } from "next/server";

export { isPublicReleaseAdmissionOn };

async function siteNotFound(
  request: NextRequest,
  host: string,
  resolved: ResolvedDonorPath,
): Promise<NextResponse> {
  if (
    resolved.transport !== "none" ||
    (request.method !== "GET" && request.method !== "HEAD")
  ) {
    return frontNotFound();
  }
  const status = await admitPublicRequest(host, null);
  if (status.kind === "unavailable") return verifiedNameUnavailable();
  if (status.kind === "refused") return frontNotFound();
  const headers = new Headers(anonymousRequest(request).headers);
  headers.delete(ROLE_CLASS_HEADER);
  for (const name of PAGE_SCOPE_HEADERS) headers.delete(name);
  return NextResponse.rewrite(new URL(SITE_NOT_FOUND_ROUTE, request.url), {
    headers: { "cache-control": "no-store", "X-Robots-Tag": "noindex" },
    request: { headers },
  });
}

export async function admitOnOrganizationName(
  request: NextRequest,
  host: string,
  resolved: ResolvedDonorPath,
  forwardNameTenant: boolean,
): Promise<NextResponse> {
  const { pathname } = resolved;
  const codeOwned = isCodeOwnedPath(pathname);
  const admission = await admitPublicRequest(host, codeOwned ? null : pathname);
  if (admission.kind === "unavailable") return verifiedNameUnavailable();
  if (admission.kind === "refused") {
    return codeOwned ? frontNotFound() : siteNotFound(request, host, resolved);
  }
  const response = await anonymousPassThrough(request, pathname, "donor", {
    ...(forwardNameTenant ? { nameTenantId: admission.tenantId } : {}),
    ...(admission.releaseId ? { releaseId: admission.releaseId } : {}),
  });
  if (admission.listed === false) {
    response.headers.set("X-Robots-Tag", "noindex");
  }
  return response;
}
