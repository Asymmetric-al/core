import { ownCookieName, ownCookieRoute } from "@asym/auth/account-cookies";
import type { CoreCookieName } from "@asym/auth/account-cookies";
import { safeNextParam } from "@asym/auth/demo-login";
import { isDonorAccountZoneSet } from "@asym/auth/donor-account-zone";
import {
  isOrganizationNameRequest,
  organizationNameRefusalResponse,
} from "@asym/auth/organization-name";
import {
  admitPublicRequest,
  isPublicReleaseAdmissionOn,
} from "@asym/auth/release-admission";
import { readAccountTenantState } from "@asym/auth/request-headers";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import { rpcArgs } from "@asym/database/types";
import { isPublicSiteScreen } from "@asym/lib/cms/public-page";
import {
  CHECKOUT_FUND_QUERY_PARAMS,
  CHECKOUT_WORKER_QUERY_PARAMS,
  parseCheckoutAmountCents,
  readCheckoutTarget,
} from "@asym/lib/payments/checkout-designations";
import { z } from "zod";

import { isGuestGivingOpen } from "../donate/guest/giving-open";
import { readOrganizationAccountSite } from "../identity/protected-links";

import { ownDonorOrigin } from "./donor-account-origin";
import { doorwayResponse } from "./doorway-page";

import {
  CANONICAL_UUID,
  coreDonorOrigin,
  homeReturnUrl,
  publicPath,
  readVerifiedWebsite,
  publicReturnUrl,
} from "../cms/public/website-links";

export {
  coreDonorOrigin,
  publicReturnUrl,
  readWebsiteSiteId,
  servedReturnUrl,
  websiteAccountHref,
  websiteHomeName,
} from "../cms/public/website-links";

export type { WebsiteAccountDestination } from "../cms/public/website-links";

export const ENTRY_SITE_COOKIE = "asym-entry-site" satisfies CoreCookieName;
const ENTRY_GIFT_COOKIE = "asym-entry-gift" satisfies CoreCookieName;

const ENTRY_SECONDS = 60 * 60;
const VERSION = "v1";

const DESTINATIONS = new Map<string, string>([
  ["login", "/login"],
  ["portal", "/donor-dashboard"],
  ["claim", "/auth/claim"],
  ["checkout", "/checkout"],
]);

const handOffRowSchema = z.object({
  tenant_id: z.string().regex(CANONICAL_UUID),
  host_admitted: z.boolean(),
});

const GIFT_TARGET_KEYS = [
  ...CHECKOUT_WORKER_QUERY_PARAMS,
  ...CHECKOUT_FUND_QUERY_PARAMS,
];

export interface EntrySite {
  readonly siteId: string;
  readonly tenantId: string;
}

export type EntrySiteLookup =
  | { readonly kind: "found"; readonly site: EntrySite }
  | { readonly kind: "none" }
  | { readonly kind: "unavailable" };

type ReturnPage = "admitted" | "refused" | "unavailable";

type Check =
  | { kind: "bound"; tenantId: string; returnPage: ReturnPage }
  | { kind: "refused" }
  | { kind: "unavailable" };

async function readReturnPage(
  target: URL,
  tenantId: string,
  client: NonNullable<ReturnType<typeof createAnonymousClient>>,
): Promise<ReturnPage> {
  const path = publicPath(target);

  if (isPublicSiteScreen(path)) {
    return path !== "/checkout" || isGuestGivingOpen() ? "admitted" : "refused";
  }

  if (!isPublicReleaseAdmissionOn()) {
    return "refused";
  }

  const page = await admitPublicRequest(target.host, path, client);

  return page.kind === "admitted" && page.tenantId !== tenantId
    ? "refused"
    : page.kind;
}

async function checkHandOff(
  siteId: string,
  target: URL | null,
): Promise<Check> {
  try {
    const client = createAnonymousClient();

    if (!client) {
      return { kind: "unavailable" };
    }

    const { data, error } = await client.rpc(
      "check_website_hand_off",
      rpcArgs("check_website_hand_off", {
        p_site_id: siteId,
        p_host: target?.host ?? null,
      }),
    );

    if (error || !Array.isArray(data)) {
      return { kind: "unavailable" };
    }

    if (data.length === 0) {
      return { kind: "refused" };
    }

    if (data.length !== 1) {
      return { kind: "unavailable" };
    }

    const parsedRow = handOffRowSchema.safeParse(data[0]);

    if (!parsedRow.success) {
      return { kind: "unavailable" };
    }

    return {
      kind: "bound",
      tenantId: parsedRow.data.tenant_id,
      returnPage:
        target !== null && parsedRow.data.host_admitted
          ? await readReturnPage(target, parsedRow.data.tenant_id, client)
          : "refused",
    };
  } catch {
    return { kind: "unavailable" };
  }
}

function coreRedirect(
  location: string,
  cookies: readonly string[] = [],
): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });

  for (const cookie of cookies) {
    headers.append("set-cookie", cookie);
  }

  return new Response(null, { status: 303, headers });
}

function entryCookieValue(siteId: string, returnUrl: string | null): string {
  return `${VERSION}.${siteId}.${Buffer.from(returnUrl ?? "").toString("base64url")}`;
}

function entryCookie(name: string, value: string, seconds: number): string {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
}

export const endEntryGift = () => entryCookie(ENTRY_GIFT_COOKIE, "", 0);

export function readCookieValue(request: Request, name: string): string | null {
  const found = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));

  const [entry] = found;

  if (found.length !== 1 || entry === undefined) {
    return null;
  }

  return entry.slice(name.length + 1);
}

function readBinding(
  request: Request,
): { siteId: string; returnUrl: string | null } | null {
  const value = readCookieValue(
    request,
    ownCookieName(request, ENTRY_SITE_COOKIE),
  );

  if (!value) {
    return null;
  }

  const parts = value.split(".");
  const [version, siteId, encoded] = parts;

  if (
    parts.length !== 3 ||
    version !== VERSION ||
    siteId === undefined ||
    !CANONICAL_UUID.test(siteId) ||
    encoded === undefined
  ) {
    return null;
  }

  if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
    return null;
  }

  const decoded = Buffer.from(encoded, "base64url").toString("utf-8");

  return {
    siteId,
    returnUrl: decoded === "" ? null : publicReturnUrl(decoded),
  };
}

function isForeignTo(request: Request, tenantId: string): boolean {
  const account = readAccountTenantState(request.headers);

  return (
    account.kind === "invalid" ||
    (account.kind === "valid" && account.tenantId !== tenantId)
  );
}

const leavesSharedAddress = (request: Request) =>
  isDonorAccountZoneSet() &&
  readAccountTenantState(request.headers).kind === "absent";

const tryAgainResponse = (href: string) =>
  doorwayResponse(
    {
      title: "We can’t continue right now",
      message: "Try again in a few minutes.",
      link: { href, label: "Try again" },
    },
    { status: 503 },
  );

async function lookUpEntrySite(request: Request): Promise<EntrySiteLookup> {
  const binding = readBinding(request);

  if (!binding) {
    return { kind: "none" };
  }

  const check = await checkHandOff(binding.siteId, null);

  if (check.kind === "unavailable") {
    return check;
  }

  return check.kind === "bound" && !isForeignTo(request, check.tenantId)
    ? {
        kind: "found",
        site: { siteId: binding.siteId, tenantId: check.tenantId },
      }
    : { kind: "none" };
}

export async function lookUpRegistrationSite(
  request: Request,
): Promise<EntrySiteLookup> {
  const entry = await lookUpEntrySite(request);
  const account = readAccountTenantState(request.headers);

  if (entry.kind === "found" || account.kind !== "valid") {
    return entry;
  }

  const { tenantId } = account;

  try {
    const siteId = await readOrganizationAccountSite(tenantId);

    return siteId === null
      ? entry
      : { kind: "found", site: { siteId, tenantId } };
  } catch {
    console.error("[auth] registration_site_unavailable");

    return { kind: "unavailable" };
  }
}

const siteOf = (lookup: EntrySiteLookup): EntrySite | null =>
  lookup.kind === "found" ? lookup.site : null;

export const readEntrySite = async (
  request: Request,
): Promise<EntrySite | null> => siteOf(await lookUpEntrySite(request));

export const readRegistrationSite = async (
  request: Request,
): Promise<EntrySite | null> => siteOf(await lookUpRegistrationSite(request));

type Binding = { siteId: string; returnUrl: string | null };

const giftTarget = (params: URLSearchParams) =>
  readCheckoutTarget(
    Object.fromEntries(
      GIFT_TARGET_KEYS.map((key) => [key, params.getAll(key)]),
    ),
  );

function checkoutTerms(params: URLSearchParams): URLSearchParams {
  const gift = new URLSearchParams();
  const target = giftTarget(params);

  if (target) {
    gift.set(target.kind === "fund" ? "fund_id" : "missionary_id", target.id);
  }

  const cents = parseCheckoutAmountCents(params.get("amount")?.trim());

  if (cents !== null) {
    gift.set("amount", (cents / 100).toFixed(2));
  }

  if (params.get("frequency")?.trim().toLowerCase() === "monthly") {
    gift.set("frequency", "monthly");
  }

  const coverFees = params.get("coverFees")?.trim();

  if (coverFees === "1" || coverFees === "0") {
    gift.set("coverFees", coverFees);
  }

  if (params.get("anonymous")?.trim() === "1") {
    gift.set("anonymous", "1");
  }

  return gift;
}

function checkoutDestination(
  params: URLSearchParams,
  binding: Binding | null,
): string {
  const gift = checkoutTerms(params);

  if (binding) {
    gift.set("sourceSiteId", binding.siteId);

    if (binding.returnUrl) {
      gift.set("return", binding.returnUrl);
    }
  }

  return `/checkout?${gift.toString()}`;
}

function giftTerms(path: string | null | undefined): URLSearchParams | null {
  const next = safeNextParam(path ?? null);

  if (next === null) {
    return null;
  }

  const { pathname, searchParams } = new URL(next, "http://localhost");

  return pathname === "/checkout" && giftTarget(searchParams)
    ? searchParams
    : null;
}

export function keepEntryGift(next: string | undefined): string | null {
  const terms = giftTerms(next);

  return terms
    ? entryCookie(
        ENTRY_GIFT_COOKIE,
        Buffer.from(checkoutDestination(terms, null)).toString("base64url"),
        ENTRY_SECONDS,
      )
    : null;
}

function readEntryGift(request: Request): URLSearchParams | null {
  const value = readCookieValue(
    request,
    ownCookieName(request, ENTRY_GIFT_COOKIE),
  );

  return giftTerms(value && Buffer.from(value, "base64url").toString("utf-8"));
}

export function entryGiftCheckout(request: Request): string | null {
  const terms = readEntryGift(request);

  return terms && checkoutDestination(terms, readBinding(request));
}

export async function readEntryGiving(
  request: Request,
): Promise<{ host: string; href: string } | null> {
  const binding = readBinding(request);

  if (!binding?.returnUrl) {
    return null;
  }

  const terms = readEntryGift(request);

  const target = terms
    ? new URL(checkoutDestination(terms, null), binding.returnUrl)
    : new URL(binding.returnUrl);

  const check = await checkHandOff(binding.siteId, target);

  return check.kind === "bound" &&
    check.returnPage === "admitted" &&
    !isForeignTo(request, check.tenantId)
    ? { host: target.host, href: target.href }
    : null;
}

async function handOff(request: Request): Promise<Response> {
  if (isOrganizationNameRequest(request)) {
    return organizationNameRefusalResponse();
  }

  const { search, searchParams: params } = new URL(request.url);
  const to = params.get("to") ?? "login";
  const path = DESTINATIONS.get(to) ?? "/login";

  const destination = (binding: Binding | null) =>
    path === "/checkout" ? checkoutDestination(params, binding) : path;

  const sites = params.getAll("site");
  const [firstSite] = sites;

  const siteId =
    sites.length === 1 && firstSite !== undefined
      ? firstSite.toLowerCase()
      : "";

  const unbound = () =>
    to === "claim"
      ? organizationNameRefusalResponse()
      : coreRedirect(destination(null));

  if (!CANONICAL_UUID.test(siteId)) {
    return unbound();
  }

  const returns = params.getAll("return");
  const homes = returns.length === 0 ? params.getAll("home") : [];

  const wayBack =
    returns.length === 1
      ? publicReturnUrl(returns[0])
      : homeReturnUrl(homes.length === 1 ? homes[0] : undefined);

  const check = await checkHandOff(siteId, wayBack ? new URL(wayBack) : null);
  const leaves = leavesSharedAddress(request);

  if (leaves && check.kind === "unavailable") {
    return tryAgainResponse(`/auth/hand-off${search}`);
  }

  if (check.kind !== "bound" || isForeignTo(request, check.tenantId)) {
    return unbound();
  }

  if (leaves) {
    const origin = await ownDonorOrigin(check.tenantId);

    return origin === null
      ? tryAgainResponse(`/auth/hand-off${search}`)
      : coreRedirect(`${origin}/auth/hand-off${search}`);
  }

  if (returns.length > 0 && check.returnPage !== "admitted") {
    const unchecked = check.returnPage === "unavailable";

    const retry =
      path === "/checkout" ? checkoutTerms(params) : new URLSearchParams();

    retry.set("site", siteId);
    retry.set("to", DESTINATIONS.has(to) ? to : "login");

    return doorwayResponse(
      {
        title: unchecked
          ? "We couldn’t check the return link"
          : "The return link isn’t available",
        message: unchecked
          ? "Reload this page to try again, or continue without a link back to the organization’s website."
          : "You can continue here without a link back to the organization’s website.",
        link: { href: `/auth/hand-off?${retry.toString()}`, label: "Continue" },
      },
      { status: unchecked ? 503 : 400 },
    );
  }

  const returnUrl = check.returnPage === "admitted" ? wayBack : null;

  return coreRedirect(destination({ siteId, returnUrl }), [
    entryCookie(
      ENTRY_SITE_COOKIE,
      entryCookieValue(siteId, returnUrl),
      ENTRY_SECONDS,
    ),
    endEntryGift(),
  ]);
}

export const handOffGET = ownCookieRoute(handOff);

export async function readWebsiteAccount(host: string): Promise<{
  siteId: string;
  accountOrigin: string | null;
} | null> {
  const website = await readVerifiedWebsite(host);

  if (!website) {
    return null;
  }

  const { siteId, tenantId } = website;

  try {
    if (!isDonorAccountZoneSet()) {
      return { siteId, accountOrigin: coreDonorOrigin() };
    }

    const accountOrigin =
      tenantId && CANONICAL_UUID.test(tenantId)
        ? await ownDonorOrigin(tenantId)
        : null;

    return { siteId, accountOrigin };
  } catch {
    return null;
  }
}
