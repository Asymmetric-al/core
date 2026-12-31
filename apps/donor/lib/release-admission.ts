import { readPublicOldAddress } from "@asym/api/cms/public/old-address";
import { donorRedirectSearch } from "@asym/auth/donor-redirect";
import { frontNotFound } from "@asym/auth/front";
import { anonymousPassThrough } from "@asym/auth/middleware";
import { anonymousRequest } from "@asym/auth/organization-name";
import {
  admitPublicRequest,
  isPublicReleaseAdmissionOn,
  signSiteChromeProof,
} from "@asym/auth/release-admission";
import {
  NAME_GENERATION_HEADER,
  PAGE_SCOPE_HEADERS,
  PATHNAME_HEADER,
  ROLE_CLASS_HEADER,
  SITE_CHROME_STAMP_HEADER,
  SITE_ID_HEADER,
} from "@asym/auth/request-headers";
import {
  lookUpVerifiedName,
  verifiedNameUnavailable,
} from "@asym/auth/verified-name";
import { NextResponse } from "next/server";

import {
  isCodeOwnedPath,
  keepsEmptyNotFound,
  SITE_NOT_FOUND_ROUTE,
} from "./route-policy";

import type { ResolvedDonorPath } from "./route-policy";
import type { PublicSiteStanding } from "@asym/auth/release-admission";
import type { NextRequest } from "next/server";

export { isPublicReleaseAdmissionOn } from "@asym/auth/release-admission";

function redirectToPath(
  request: NextRequest,
  path: string,
  cacheControl: string,
) {
  const target = new URL(request.nextUrl.href);
  target.pathname = path;
  target.search = donorRedirectSearch(request);

  return NextResponse.redirect(target, {
    status: 308,
    headers: { "cache-control": cacheControl },
  });
}

export function homeRedirect(request: NextRequest): NextResponse {
  return redirectToPath(request, "/", "no-store");
}

export async function answerHomeAlias(
  request: NextRequest,
  host: string,
): Promise<NextResponse> {
  if (isPublicReleaseAdmissionOn()) {
    const admission = await admitPublicRequest(host, "/");

    if (admission.kind === "unavailable") {
      return verifiedNameUnavailable();
    }

    if (admission.kind === "refused") {
      return frontNotFound();
    }
  } else {
    const name = await lookUpVerifiedName(host, "website");

    if (name.kind === "unavailable") {
      return verifiedNameUnavailable();
    }

    if (name.kind !== "admitted") {
      return frontNotFound();
    }
  }

  return homeRedirect(request);
}

async function siteNotFound(
  request: NextRequest,
  host: string,
  resolved: ResolvedDonorPath,
  site: PublicSiteStanding,
): Promise<NextResponse> {
  if (
    resolved.transport !== "none" ||
    (request.method !== "GET" && request.method !== "HEAD")
  ) {
    return frontNotFound();
  }

  const headers = new Headers(anonymousRequest(request).headers);
  headers.delete(ROLE_CLASS_HEADER);

  for (const name of PAGE_SCOPE_HEADERS) {
    headers.delete(name);
  }

  headers.set(PATHNAME_HEADER, SITE_NOT_FOUND_ROUTE);
  headers.set(SITE_ID_HEADER, site.siteId);
  headers.set(NAME_GENERATION_HEADER, String(site.generation));
  const siteChromeStamp = await signSiteChromeProof(host, SITE_NOT_FOUND_ROUTE);

  if (siteChromeStamp) {
    headers.set(SITE_CHROME_STAMP_HEADER, siteChromeStamp);
  }

  return NextResponse.rewrite(new URL(SITE_NOT_FOUND_ROUTE, request.url), {
    headers: { "cache-control": "no-store", "X-Robots-Tag": "noindex" },
    request: { headers },
  });
}

export async function reservedPathNotFound(
  request: NextRequest,
  host: string | null,
  resolved: ResolvedDonorPath,
): Promise<NextResponse> {
  if (
    !isPublicReleaseAdmissionOn() ||
    !host ||
    keepsEmptyNotFound(resolved.pathname) ||
    resolved.transport !== "none" ||
    (request.method !== "GET" && request.method !== "HEAD")
  ) {
    return frontNotFound();
  }

  const admission = await admitPublicRequest(host, null);

  if (
    admission.kind !== "admitted" ||
    admission.siteId === null ||
    admission.generation === null
  ) {
    return frontNotFound();
  }

  return await siteNotFound(request, host, resolved, {
    siteId: admission.siteId,
    generation: admission.generation,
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

  if (admission.kind === "unavailable") {
    return verifiedNameUnavailable();
  }

  if (admission.kind === "refused") {
    if (!admission.site || codeOwned) {
      return frontNotFound();
    }

    if (
      (request.method === "GET" || request.method === "HEAD") &&
      resolved.transport === "none" &&
      pathname !== "/"
    ) {
      const previous = await readPublicOldAddress(
        host,
        pathname,
        admission.site,
      );

      if (previous.kind === "unavailable") {
        return verifiedNameUnavailable();
      }

      if (previous.kind === "redirect") {
        return redirectToPath(request, previous.path, "private, no-store");
      }
    }

    return await siteNotFound(request, host, resolved, admission.site);
  }

  const siteChromeStamp = await signSiteChromeProof(host, pathname);

  const passThroughOptions: NonNullable<
    Parameters<typeof anonymousPassThrough>[3]
  > = {};

  if (forwardNameTenant) {
    passThroughOptions.nameTenantId = admission.tenantId;
  }

  if (admission.releaseId) {
    passThroughOptions.releaseId = admission.releaseId;
  }

  if (admission.siteId) {
    passThroughOptions.siteId = admission.siteId;
  }

  if (admission.generation !== null) {
    passThroughOptions.nameGeneration = admission.generation;
  }

  if (siteChromeStamp) {
    passThroughOptions.siteChromeStamp = siteChromeStamp;
  }

  const response = await anonymousPassThrough(
    request,
    pathname,
    "donor",
    passThroughOptions,
  );

  if (admission.listed === false) {
    response.headers.set("X-Robots-Tag", "noindex");
  }

  return response;
}
