import {
  coreHostText,
  isCoreDevelopmentHost,
  isCoreName,
} from "@asym/auth/core-names";
import {
  isOrganizationNameRequest,
  isSessionRootPath,
  organizationNameRefusalResponse,
} from "@asym/auth/organization-name";
import { createAnonymousClient } from "@asym/database/supabase/server";
import { rpcArgs } from "@asym/database/types";
import {
  isReservedPublicPageSlug,
  publicPageFirstSegment,
} from "@asym/lib/cms/public-page";
import {
  CHECKOUT_FUND_QUERY_PARAMS,
  CHECKOUT_WORKER_QUERY_PARAMS,
  parseCheckoutAmountCents,
  readCheckoutTarget,
} from "@asym/lib/payments/checkout-designations";

export const ENTRY_SITE_COOKIE = "asym-entry-site";

const ENTRY_SECONDS = 60 * 60;
const VERSION = "v1";
const MAX_RETURN_LENGTH = 2048;

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const VISIBLE_ASCII = /^[\u0021-\u007E]+$/;

const DNS_NAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const WEBSITE_PAGES: ReadonlySet<string> = new Set([
  "checkout",
  "cookies",
  "help",
  "privacy",
  "terms",
]);

const DESTINATIONS: Readonly<Record<string, string>> = {
  login: "/login",
  portal: "/donor-dashboard",
  claim: "/auth/claim",
  checkout: "/checkout",
};

const GIFT_TARGET_KEYS = [
  ...CHECKOUT_WORKER_QUERY_PARAMS,
  ...CHECKOUT_FUND_QUERY_PARAMS,
];

const LOCAL_CORE_DONOR_ORIGIN = "http://localhost:3000";

type Env = Record<string, string | undefined>;

export type WebsiteAccountDestination = "login" | "portal" | "claim";

export interface EntrySite {
  readonly siteId: string;
  readonly tenantId: string;
}

type Check =
  | { kind: "bound"; tenantId: string; hostAdmitted: boolean }
  | { kind: "refused" }
  | { kind: "unavailable" };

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
    slug !== "" &&
    isReservedPublicPageSlug(slug) &&
    !WEBSITE_PAGES.has(publicPageFirstSegment(slug))
  ) {
    return true;
  }

  return /\.(?:rsc|segments?)(?:\/|$)/.test(pathname);
}

export function publicReturnUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length > MAX_RETURN_LENGTH) {
    return null;
  }

  if (!VISIBLE_ASCII.test(raw) || raw.includes("\\") || raw.includes("#")) {
    return null;
  }

  if (!raw.startsWith("https://")) {
    return null;
  }

  const rest = raw.slice("https://".length);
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
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (
    parsed.href !== raw ||
    parsed.protocol !== "https:" ||
    parsed.host !== host ||
    parsed.pathname !== pathname ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return null;
  }

  return raw;
}

async function checkHandOff(
  siteId: string,
  host: string | null,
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
        p_host: host,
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

    const row = data[0] as { tenant_id?: unknown; host_admitted?: unknown };

    if (
      typeof row.tenant_id !== "string" ||
      !CANONICAL_UUID.test(row.tenant_id) ||
      typeof row.host_admitted !== "boolean"
    ) {
      return { kind: "unavailable" };
    }

    return {
      kind: "bound",
      tenantId: row.tenant_id,
      hostAdmitted: row.host_admitted,
    };
  } catch {
    return { kind: "unavailable" };
  }
}

function coreRedirect(location: string, cookie?: string): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });

  if (cookie) {
    headers.append("set-cookie", cookie);
  }

  return new Response(null, { status: 303, headers });
}

function entryCookieValue(siteId: string, returnUrl: string | null): string {
  return `${VERSION}.${siteId}.${Buffer.from(returnUrl ?? "").toString("base64url")}`;
}

function entryCookie(value: string): string {
  return `${ENTRY_SITE_COOKIE}=${value}; Path=/; Max-Age=${ENTRY_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

function readCookieValue(request: Request): string | null {
  const found = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${ENTRY_SITE_COOKIE}=`));

  if (found.length !== 1) {
    return null;
  }

  return found[0]!.slice(ENTRY_SITE_COOKIE.length + 1);
}

function readBinding(
  request: Request,
): { siteId: string; returnUrl: string | null } | null {
  const value = readCookieValue(request);

  if (!value) {
    return null;
  }

  const parts = value.split(".");

  if (parts.length !== 3) {
    return null;
  }

  const [version, siteId, encoded] = parts as [string, string, string];

  if (version !== VERSION || !CANONICAL_UUID.test(siteId)) {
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

export async function readEntrySite(
  request: Request,
): Promise<EntrySite | null> {
  const binding = readBinding(request);

  if (!binding) {
    return null;
  }

  const check = await checkHandOff(binding.siteId, null);

  return check.kind === "bound"
    ? { siteId: binding.siteId, tenantId: check.tenantId }
    : null;
}

type Binding = { siteId: string; returnUrl: string | null };

function checkoutDestination(
  params: URLSearchParams,
  binding: Binding | null,
): string {
  const gift = new URLSearchParams();

  const target = readCheckoutTarget(
    Object.fromEntries(
      GIFT_TARGET_KEYS.map((key) => [key, params.getAll(key)]),
    ),
  );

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

  gift.set("coverFees", params.get("coverFees")?.trim() === "1" ? "1" : "0");

  if (binding) {
    gift.set("sourceSiteId", binding.siteId);

    if (binding.returnUrl) {
      gift.set("return", binding.returnUrl);
    }
  }

  return `/checkout?${gift.toString()}`;
}

export async function handOffGET(request: Request): Promise<Response> {
  if (isOrganizationNameRequest(request)) {
    return organizationNameRefusalResponse();
  }

  const params = new URL(request.url).searchParams;
  const to = params.get("to") ?? "login";
  const path = Object.hasOwn(DESTINATIONS, to) ? DESTINATIONS[to]! : "/login";

  const destination = (binding: Binding | null) =>
    path === "/checkout" ? checkoutDestination(params, binding) : path;

  const sites = params.getAll("site");
  const siteId = sites.length === 1 ? sites[0]!.toLowerCase() : "";

  const unbound = () =>
    to === "claim"
      ? organizationNameRefusalResponse()
      : coreRedirect(destination(null));

  if (!CANONICAL_UUID.test(siteId)) {
    return unbound();
  }

  const check = await checkHandOff(siteId, null);

  if (check.kind !== "bound") {
    return unbound();
  }

  const returns = params.getAll("return");

  const returnUrl =
    to !== "claim" && returns.length === 1 ? publicReturnUrl(returns[0]) : null;

  return coreRedirect(
    destination({ siteId, returnUrl }),
    entryCookie(entryCookieValue(siteId, returnUrl)),
  );
}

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
  env?: Env;
}): string | null {
  const env = input.env ?? process.env;

  if (isCoreName(input.host, env)) {
    return DESTINATIONS[input.to]!;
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

  const returnUrl =
    input.to === "claim" ? null : publicReturnUrl(input.returnUrl);

  if (returnUrl) {
    params.set("return", returnUrl);
  }

  return `${origin}/auth/hand-off?${params.toString()}`;
}

type VerifiedHostRow = {
  site_id?: unknown;
  surfaces?: unknown;
  state?: unknown;
};

export async function readWebsiteSiteId(host: string): Promise<string | null> {
  if (!host) {
    return null;
  }

  try {
    const client = createAnonymousClient();

    if (!client) {
      return null;
    }

    const { data, error } = await client.rpc("resolve_verified_host", {
      p_host: host,
    });

    if (error || !Array.isArray(data) || data.length !== 1) {
      return null;
    }

    const row = data[0] as VerifiedHostRow;

    if (
      row.state !== "active" ||
      !Array.isArray(row.surfaces) ||
      !row.surfaces.includes("website") ||
      typeof row.site_id !== "string" ||
      !CANONICAL_UUID.test(row.site_id)
    ) {
      return null;
    }

    return row.site_id;
  } catch {
    return null;
  }
}
