import {
  donorPortalLinkRedirect,
  unassignedDonorRedirect,
} from "@asym/api/auth/donor-portal-admission";
import { getAuthContext, hasAnyContextRole } from "@asym/auth/context";
import { getProtectedAppRedirectPath } from "@asym/auth/redirects";
import {
  readPortalDocumentScope,
  readServerNameTenantState,
} from "@asym/auth/tenant-server";
import { redirect } from "next/navigation";
import { cache, Suspense } from "react";

import { RequestHostMetadata } from "../../request-host-metadata";

const DONOR_ALLOWED_ROLES = ["donor"] as const;

export const readPortalAdmission = cache(async () => {
  const authContext = await getAuthContext(undefined, { roleClass: "donor" });

  const authRedirectPath = getProtectedAppRedirectPath(
    authContext,
    "/login?next=/donor-dashboard",
  );

  if (
    authRedirectPath === "/no-access" &&
    authContext.assignmentDenial === "no_assignment" &&
    !authContext.scopeRefused &&
    (await readServerNameTenantState()).kind === "off"
  ) {
    redirect(await unassignedDonorRedirect());
  }

  if (authRedirectPath) {
    redirect(authRedirectPath);
  }

  if (!hasAnyContextRole(authContext, [...DONOR_ALLOWED_ROLES])) {
    redirect("/no-access");
  }

  const scope = await readPortalDocumentScope(authContext);

  if (!scope) {
    redirect("/no-access");
  }

  const linkRedirect = await donorPortalLinkRedirect(scope);

  if (linkRedirect === "/auth/claim") {
    return { kind: "claim" } as const;
  }

  if (linkRedirect) {
    redirect(linkRedirect);
  }

  return { kind: "admitted", scope } as const;
});

async function LinkedPortalContent({
  children,
}: {
  children: React.ReactNode;
}) {
  const admission = await readPortalAdmission();

  if (admission.kind === "claim") {
    redirect("/auth/claim");
  }

  return await children;
}

export function PortalPage({
  children,
  fallback,
}: {
  children: React.ReactNode;
  fallback: React.ReactElement;
}) {
  return (
    <>
      <RequestHostMetadata />
      <Suspense fallback={fallback}>
        <LinkedPortalContent>{children}</LinkedPortalContent>
      </Suspense>
    </>
  );
}
