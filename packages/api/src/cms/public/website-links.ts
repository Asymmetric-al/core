import "server-only";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import {
  coreHostText,
  isCoreDevelopmentHost,
  isCoreName,
} from "@asym/auth/core-names";
import { isSessionRootPath } from "@asym/auth/organization-name";
import {
  isPublicReleaseAdmissionOn,
  withinPublicReadDeadline,
} from "@asym/auth/release-admission";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import {
  DONOR_ROOT_STATIC_FILES,
  isPublicSiteScreen,
  isReservedPublicPageSlug,
} from "@asym/lib/cms/public-page";
import { z } from "zod";

const MAX_RETURN_LENGTH = budgetLimit("public.returnAddressCharacters");

export const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const VISIBLE_ASCII = /^[\u0021-\u007E]+$/;

const DNS_NAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const ACCOUNT_DESTINATIONS: Record<WebsiteAccountDestination, string> = {
  login: "/login",
  portal: "/donor-dashboard",
  claim: "/auth/claim",
};

const returnUrlInputSchema = z.string().max(MAX_RETURN_LENGTH);

const verifiedHostRowSchema = z.object({
  tenant_id: z.string().optional(),
  site_id: z.string().regex(CANONICAL_UUID),
  surfaces: z.array(z.string()),
  state: z.string(),
});

const LOCAL_CORE_DONOR_ORIGIN = "http://localhost:3000";

type Env = Record<string, string | undefined>;

export type WebsiteAccountDestination = "login" | "portal" | "claim";

function isRefusedPublicPath(pathname: string): boolean {
  if (isSessionRootPath(pathname)) {
    return true;
  }

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return true;
  }

  if (pathname === "/_next" || pathname.startsWith("/_next/")) {
    return true;
  }

  const slug = pathname.slice(1);

  if (
    DONOR_ROOT_STATIC_FILES.some((name) => name === slug.replace(/\/$/, ""))
  ) {
    return true;
  }

  if (
    slug !== "" &&
    isReservedPublicPageSlug(slug) &&
    !isPublicSiteScreen(pathname.replace(/\/$/, ""))
  ) {
    return true;
  }

  return /\.(?:rsc|segments?)(?:\/|$)/.test(pathname);
}

export function publicReturnUrl(raw: string | null | undefined): string | null {
  const parsedRaw = returnUrlInputSchema.safeParse(raw);

  if (!parsedRaw.success) {
    return null;
  }

  const candidate = parsedRaw.data;

  if (
    !VISIBLE_ASCII.test(candidate) ||
    candidate.includes("\\") ||
    candidate.includes("#")
  ) {
    return null;
  }

  if (!candidate.startsWith("https://")) {
    return null;
  }

  const rest = candidate.slice("https://".length);
  const slash = rest.indexOf("/");

  if (slash <= 0) {
    return null;
  }

  const host = rest.slice(0, slash);

  if (!DNS_NAME.test(host) || host.length > 253) {
    return null;
  }

  const pathAndQuery = rest.slice(slash);
  const query = pathAndQuery.indexOf("?");
  const pathname = query === -1 ? pathAndQuery : pathAndQuery.slice(0, query);

  if (pathname.includes("//") || pathname.includes("%")) {
    return null;
  }

  if (
    pathname.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }

  if (isRefusedPublicPath(pathname)) {
    return null;
  }

  let parsed: URL;

  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (
    parsed.href !== candidate ||
    parsed.protocol !== "https:" ||
    parsed.host !== host ||
    parsed.pathname !== pathname ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return null;
  }

  return candidate;
}

export const publicPath = (target: URL) =>
  target.pathname.replace(/\/$/, "") || "/";

export function servedReturnUrl(raw: string | null): string | null {
  const returnUrl = publicReturnUrl(raw);

  return returnUrl &&
    (isPublicReleaseAdmissionOn() ||
      isPublicSiteScreen(publicPath(new URL(returnUrl))))
    ? returnUrl
    : null;
}

export const homeReturnUrl = (name: string | undefined) =>
  name !== undefined && DNS_NAME.test(name)
    ? publicReturnUrl(`https://${name}/`)
    : null;

export const websiteHomeName = (host: string): string | null =>
  isPublicReleaseAdmissionOn() && homeReturnUrl(host) ? host : null;

function configuredDonorAddress(env: Env): string | null {
  const configured = [env.NEXT_PUBLIC_DONOR_URL, env.DONOR_APP_URL]
    .map((value) => value?.trim() ?? "")
    .find((value) => value !== "");

  if (configured) {
    return configured;
  }

  const production = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();

  if (production) {
    return `https://${production}`;
  }

  return env.NODE_ENV === "development" ? LOCAL_CORE_DONOR_ORIGIN : null;
}

export function coreDonorOrigin(env: Env = process.env): string | null {
  const address = configuredDonorAddress(env);

  if (!address) {
    return null;
  }

  let url: URL;

  try {
    url = new URL(address);
  } catch {
    return null;
  }

  if (url.username !== "" || url.password !== "") {
    return null;
  }

  const host = coreHostText(url.host);

  const secure =
    url.protocol === "https:" ||
    (url.protocol === "http:" && isCoreDevelopmentHost(host));

  if (!secure || !isCoreName(url.host, env)) {
    return null;
  }

  return url.origin;
}

export function websiteAccountHref(input: {
  host: string;
  siteId: string | null;
  to: WebsiteAccountDestination;
  returnUrl?: string | null;
  home?: string | null;
  env?: Env;
}): string | null {
  const env = input.env ?? process.env;

  if (isCoreName(input.host, env)) {
    return ACCOUNT_DESTINATIONS[input.to];
  }

  const siteId = input.siteId?.toLowerCase() ?? "";

  if (!CANONICAL_UUID.test(siteId)) {
    return null;
  }

  const origin = coreDonorOrigin(env);

  if (!origin) {
    return null;
  }

  const params = new URLSearchParams({ site: siteId, to: input.to });
  const returnUrl = publicReturnUrl(input.returnUrl);

  if (returnUrl) {
    params.set("return", returnUrl);
  } else if (input.home) {
    params.set("home", input.home);
  }

  return `${origin}/auth/hand-off?${params.toString()}`;
}

export async function readVerifiedWebsite(host: string): Promise<{
  siteId: string;
  tenantId: string | undefined;
} | null> {
  if (!host) {
    return null;
  }

  try {
    const client = createAnonymousClient();

    if (!client) {
      return null;
    }

    const answer = await withinPublicReadDeadline((signal) =>
      client.rpc("resolve_verified_host", { p_host: host }).abortSignal(signal),
    );

    if (!answer) {
      return null;
    }

    const { data, error } = answer;

    if (error || !Array.isArray(data) || data.length !== 1) {
      return null;
    }

    const parsedRow = verifiedHostRowSchema.safeParse(data[0]);

    if (
      !parsedRow.success ||
      parsedRow.data.state !== "active" ||
      !parsedRow.data.surfaces.includes("website")
    ) {
      return null;
    }

    return {
      siteId: parsedRow.data.site_id,
      tenantId: parsedRow.data.tenant_id,
    };
  } catch {
    return null;
  }
}

export async function readWebsiteSiteId(host: string): Promise<string | null> {
  return (await readVerifiedWebsite(host))?.siteId ?? null;
}
