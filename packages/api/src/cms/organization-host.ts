import { requestScopeOf } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import {
  admitPublicRequest,
  isPublicReleaseAdmissionOn,
} from "@asym/auth/release-admission";
import { z } from "zod";
import { givableOrganizationFunds } from "../donate/guest/giving-accepted";
import type { PublicOrganizationFund } from "../donate/public-organization-funds";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../shared/request-session-client";

const organizationWebsiteHostRowSchema = z.object({
  host: z.string(),
});

const CANONICAL_WEBSITE_HOST =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

export type OrganizationWebsite =
  | { readonly state: "live"; readonly host: string }
  | { readonly state: "none" }
  | { readonly state: "unread" };

const UNREAD: OrganizationWebsite = { state: "unread" };

export async function readOrganizationWebsite(
  request: Request,
  auth: AuthenticatedContext,
): Promise<OrganizationWebsite> {
  if (!requestCarriesSupabaseSession(request)) {
    return UNREAD;
  }

  const scope = requestScopeOf(auth);

  if (!scope) {
    return UNREAD;
  }

  try {
    const client = await createRequestSessionClient(request, scope);
    const { data, error } = await client.rpc("organization_website_host");

    if (error || !Array.isArray(data) || data.length > 1) {
      return UNREAD;
    }

    if (data.length === 0) {
      return { state: "none" };
    }

    const parsedHost = organizationWebsiteHostRowSchema.safeParse(data[0]);

    if (!parsedHost.success) {
      return UNREAD;
    }

    const host = parsedHost.data.host.trim().toLowerCase();

    return host.length <= 253 && CANONICAL_WEBSITE_HOST.test(host)
      ? { state: "live", host }
      : { state: "none" };
  } catch {
    return UNREAD;
  }
}

export async function readOrganizationWebsiteHost(
  request: Request,
  auth: AuthenticatedContext,
): Promise<string | null> {
  const website = await readOrganizationWebsite(request, auth);

  return website.state === "live" ? website.host : null;
}

export async function readOrganizationGivingHost(
  request: Request,
  auth: AuthenticatedContext,
  deps: {
    readHost?: typeof readOrganizationWebsiteHost;
    isPublicReleasesOn?: () => boolean;
    admitHome?: (
      host: string,
    ) => Promise<
      | { readonly kind: "admitted"; readonly releaseId: string | null }
      | { readonly kind: "refused" }
      | { readonly kind: "unavailable" }
    >;
    readFunds?: (host: string) => Promise<readonly PublicOrganizationFund[]>;
  } = {},
): Promise<string | null> {
  if (!(deps.isPublicReleasesOn ?? isPublicReleaseAdmissionOn)()) {
    return null;
  }

  const host = await (deps.readHost ?? readOrganizationWebsiteHost)(
    request,
    auth,
  );

  if (!host) {
    return null;
  }

  try {
    const admission = await (
      deps.admitHome ?? ((asked: string) => admitPublicRequest(asked, "/"))
    )(host);

    if (admission.kind !== "admitted" || !admission.releaseId) {
      return null;
    }

    const funds = await (deps.readFunds ?? givableOrganizationFunds)(host);

    return funds.length > 0 ? host : null;
  } catch {
    return null;
  }
}
