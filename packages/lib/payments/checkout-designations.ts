import {
  PERMANENT_PUBLIC_PAGE_SEGMENTS,
  sanitizePublicCmsHref,
} from "../cms/public-page";

type CheckoutHrefInput = {
  amount?: number | string | null;
  frequency?: string | null;
  fundId?: string | null;
  missionaryId?: string | null;
  workerId?: string | null;
};

export type CheckoutSearchParams = Record<
  string,
  string | string[] | undefined
>;

export type CheckoutTarget =
  | { kind: "fund"; id: string }
  | { kind: "missionary"; id: string };

export type CoreAddressReferences = {
  workerIds: string[];
  fundIds: string[];
};

export type CoreAddressCandidate = CoreAddressReferences & {
  host: string | null;
  pathname: string | null;
  segments: string[];
  internalPagePaths: string[];
  unreadable: boolean;
};

export type CoreLinkTargets = CoreAddressReferences & {
  pagePaths: string[];
  unreadable: boolean;
};

export type ExtractCoreAddressOptions = {
  ownHosts?: ReadonlySet<string>;
};

export const CORE_SHARED_HOSTS = Object.freeze([
  "asymmetric.al",
  "www.asymmetric.al",
  "admin.asymmetric.al",
  "donor.asymmetric.al",
  "missionary.asymmetric.al",
]);

export const CHECKOUT_WORKER_QUERY_PARAMS = [
  "missionary_id",
  "workerId",
] as const;

export const CHECKOUT_FUND_QUERY_PARAMS = ["fund_id"] as const;

export const CORE_WORKER_QUERY_PARAMS = [
  ...CHECKOUT_WORKER_QUERY_PARAMS,
  "missionaryId",
  "worker_id",
  "assignmentId",
  "assignment_id",
  "ministry_assignment_id",
] as const;

export const CORE_FUND_QUERY_PARAMS = [
  ...CHECKOUT_FUND_QUERY_PARAMS,
  "fundId",
] as const;

const WORKER_PARAM_SET = new Set(
  CORE_WORKER_QUERY_PARAMS.map((key) => key.toLowerCase()),
);

const FUND_PARAM_SET = new Set(
  CORE_FUND_QUERY_PARAMS.map((key) => key.toLowerCase()),
);

const LOCALE_SEGMENT_RE = /^[a-z]{2}(?:-[a-z0-9]{2,8})?$/i;
const APP_BASE_PREFIX_SET = new Set(["admin", "missionary"]);
const SAFE_PAGE_SEGMENT_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const NON_PAGE_FIRST_SEGMENTS: ReadonlySet<string> = new Set(
  PERMANENT_PUBLIC_PAGE_SEGMENTS.filter((segment) => segment !== "home"),
);

const RELATIVE_BASE = "https://core-relative.invalid";
const LINK_TAB_OR_NEWLINE_RE = /[\t\n\r]+/g;
const LINK_SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const PLAIN_AUTHORITY_RE = /^[A-Za-z0-9.-]+(?::([0-9]{1,5}))?$/;

type LinkForm = "relative" | "absolute" | "skip" | "unreadable";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isStringValue(
  value: number | string | null | undefined,
): value is string {
  return typeof value === "string";
}

function isNumberValue(
  value: number | string | null | undefined,
): value is number {
  return typeof value === "number";
}

function stripLinkControls(href: string): string {
  const withoutTabsOrNewlines = href.replaceAll(LINK_TAB_OR_NEWLINE_RE, "");
  let start = 0;
  let end = withoutTabsOrNewlines.length;

  while (
    start < end &&
    (withoutTabsOrNewlines.codePointAt(start) ?? 0x21) <= 0x20
  ) {
    start += 1;
  }

  while (
    end > start &&
    (withoutTabsOrNewlines.codePointAt(end - 1) ?? 0x21) <= 0x20
  ) {
    end -= 1;
  }

  return withoutTabsOrNewlines.slice(start, end);
}

const trimToNull = (value: string | null | undefined): string | null => {
  if (!isStringValue(value)) {
    return null;
  }

  const trimmed = value.trim();

  return trimmed.length > 0 ? trimmed : null;
};

const firstTrimmed = (value: string | string[] | undefined): string | null =>
  trimToNull(Array.isArray(value) ? value[0] : value);

const normalizeUuid = (value: string | null | undefined): string | null => {
  const trimmed = trimToNull(value);

  return trimmed && UUID.test(trimmed) ? trimmed.toLowerCase() : null;
};

const safeDecodeSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

export function normalizeCoreHost(
  rawHost: string | null | undefined,
): string | null {
  const trimmed = trimToNull(rawHost);

  if (!trimmed || trimmed.length > 300) {
    return null;
  }

  const normalized = trimmed.toLowerCase().replace(/\.?(?::[0-9]+)?$/, "");

  return normalized.length > 0 ? normalized : null;
}

export function readCheckoutTarget(
  params: CheckoutSearchParams,
): CheckoutTarget | null {
  for (const key of CHECKOUT_WORKER_QUERY_PARAMS) {
    const raw = firstTrimmed(params[key]);

    if (raw !== null) {
      const id = normalizeUuid(raw);

      if (id) {
        return { kind: "missionary", id };
      }

      break;
    }
  }

  for (const key of CHECKOUT_FUND_QUERY_PARAMS) {
    const raw = firstTrimmed(params[key]);

    if (raw !== null) {
      const id = normalizeUuid(raw);

      if (id) {
        return { kind: "fund", id };
      }

      break;
    }
  }

  return null;
}

function collectPathSegmentRefs(
  segments: readonly string[],
  workerIds: Set<string>,
  fundIds: Set<string>,
) {
  if (segments.length < 2) {
    return;
  }

  const head = segments[0]?.toLowerCase() ?? "";
  const second = segments[1] ?? "";

  if (head === "workers" || head === "missionaries") {
    const id = normalizeUuid(second);

    if (id) {
      workerIds.add(id);
    }

    return;
  }

  if (head === "funds" || head === "projects") {
    const id = normalizeUuid(second);

    if (id) {
      fundIds.add(id);
    }

    return;
  }

  if (head === "care" && second.toLowerCase() === "directory") {
    const id = normalizeUuid(segments[2]);

    if (id) {
      workerIds.add(id);
    }

    return;
  }

  if (head === "api" && second.toLowerCase() === "missionaries") {
    const id = normalizeUuid(segments[2]);

    if (id) {
      workerIds.add(id);
    }

    return;
  }

  if (
    head === "api" &&
    second.toLowerCase() === "admin" &&
    segments[2]?.toLowerCase() === "workers"
  ) {
    const id = normalizeUuid(segments[3]);

    if (id) {
      workerIds.add(id);
    }

    return;
  }

  if (
    head === "api" &&
    second.toLowerCase() === "admin" &&
    segments[2]?.toLowerCase() === "member-care" &&
    segments[3]?.toLowerCase() === "directory"
  ) {
    const id = normalizeUuid(segments[4]);

    if (id) {
      workerIds.add(id);
    }
  }
}

function collectPathSegmentRefsWithPrefixes(
  segments: readonly string[],
  workerIds: Set<string>,
  fundIds: Set<string>,
) {
  collectPathSegmentRefs(segments, workerIds, fundIds);
  const firstLower = segments[0]?.toLowerCase() ?? "";
  const secondLower = segments[1]?.toLowerCase() ?? "";

  if (LOCALE_SEGMENT_RE.test(firstLower) && segments.length >= 2) {
    const rest = segments.slice(1);
    collectPathSegmentRefs(rest, workerIds, fundIds);

    if (APP_BASE_PREFIX_SET.has(secondLower) && rest.length >= 2) {
      collectPathSegmentRefs(rest.slice(1), workerIds, fundIds);
    }
  }

  if (APP_BASE_PREFIX_SET.has(firstLower) && segments.length >= 2) {
    const rest = segments.slice(1);
    collectPathSegmentRefs(rest, workerIds, fundIds);

    if (LOCALE_SEGMENT_RE.test(secondLower) && rest.length >= 2) {
      collectPathSegmentRefs(rest.slice(1), workerIds, fundIds);
    }
  }
}

function readInternalPagePath(active: readonly string[]): string | null {
  if (active.length === 0) {
    return "/";
  }

  if (active.length === 1 && active[0] === "home") {
    return "/";
  }

  if (active.length > 10) {
    return null;
  }

  const first = active[0] ?? "";

  if (first === "home" || NON_PAGE_FIRST_SEGMENTS.has(first)) {
    return null;
  }

  if ((first === "give" || first === "missionaries") && active.length > 1) {
    return null;
  }

  for (const seg of active) {
    if (seg.length < 1 || seg.length > 80 || !SAFE_PAGE_SEGMENT_RE.test(seg)) {
      return null;
    }
  }

  const joined = `/${active.join("/")}`;

  return joined.length <= 201 ? joined : null;
}

function extractInternalPagePaths(segments: readonly string[]): string[] {
  const active = segments.map((segment) => segment.toLowerCase());
  const paths = new Set<string>();
  const asWritten = readInternalPagePath(active);

  if (asWritten) {
    paths.add(asWritten);
  }

  if (active.length >= 1 && LOCALE_SEGMENT_RE.test(active[0] ?? "")) {
    const withoutLanguage = readInternalPagePath(active.slice(1));

    if (withoutLanguage) {
      paths.add(withoutLanguage);
    }
  }

  return [...paths].sort();
}

function readLinkForm(link: string): LinkForm {
  const cut = link.search(/[?#]/);
  const head = (cut === -1 ? link : link.slice(0, cut)).replaceAll("\\", "/");
  const scheme = LINK_SCHEME_RE.exec(head)?.[1]?.toLowerCase();
  let rest = head;

  if (scheme !== undefined) {
    rest = head.slice(scheme.length + 1);

    if (scheme === "https" && !rest.startsWith("//")) {
      return "relative";
    }

    if (scheme !== "http" && scheme !== "https") {
      return "skip";
    }
  } else if (!head.startsWith("//")) {
    return "relative";
  }

  const authority = rest.replace(/^\/+/, "").split("/", 1)[0] ?? "";

  if (authority === "") {
    return "skip";
  }

  const plain = PLAIN_AUTHORITY_RE.exec(authority);

  if (!plain || Number(plain[1] ?? "0") > 65_535) {
    return "unreadable";
  }

  return "absolute";
}

export function inspectCoreAddressCandidate(
  href: string | null | undefined,
): CoreAddressCandidate {
  const empty: CoreAddressCandidate = {
    host: null,
    pathname: null,
    segments: [],
    internalPagePaths: [],
    workerIds: [],
    fundIds: [],
    unreadable: false,
  };

  const link = isStringValue(href) ? stripLinkControls(href) : "";

  if (!link || link.startsWith("#")) {
    return empty;
  }

  const form = readLinkForm(link);

  if (form === "skip") {
    return empty;
  }

  if (form === "unreadable") {
    return { ...empty, unreadable: true };
  }

  let parsed: URL;

  try {
    parsed = new URL(link, RELATIVE_BASE);
  } catch {
    return empty;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return empty;
  }

  const host = form === "absolute" ? normalizeCoreHost(parsed.hostname) : null;
  const workerIds = new Set<string>();
  const fundIds = new Set<string>();

  const searchRecord: CheckoutSearchParams = {};

  for (const [key, value] of parsed.searchParams.entries()) {
    const existing = searchRecord[key];

    if (existing === undefined) {
      searchRecord[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      searchRecord[key] = [existing, value];
    }

    const lowerKey = key.toLowerCase();

    if (WORKER_PARAM_SET.has(lowerKey)) {
      for (const token of value.split(",")) {
        const id = normalizeUuid(token);

        if (id) {
          workerIds.add(id);
        }
      }
    }

    if (FUND_PARAM_SET.has(lowerKey)) {
      for (const token of value.split(",")) {
        const id = normalizeUuid(token);

        if (id) {
          fundIds.add(id);
        }
      }
    }
  }

  const checkoutTarget = readCheckoutTarget(searchRecord);

  if (checkoutTarget?.kind === "missionary") {
    workerIds.add(checkoutTarget.id);
  } else if (checkoutTarget?.kind === "fund") {
    fundIds.add(checkoutTarget.id);
  }

  const segments = parsed.pathname
    .split("/")
    .map((segment) => safeDecodeSegment(segment).trim())
    .filter(Boolean);

  collectPathSegmentRefsWithPrefixes(segments, workerIds, fundIds);

  return {
    host,
    pathname: parsed.pathname,
    segments,
    internalPagePaths:
      parsed.pathname === "/index" || parsed.pathname === "/index/"
        ? ["/"]
        : extractInternalPagePaths(segments),
    workerIds: [...workerIds].sort(),
    fundIds: [...fundIds].sort(),
    unreadable: false,
  };
}

export function readPublicLinkAddress(
  value: string | number | null | undefined,
): string | null {
  const href = sanitizePublicCmsHref(value);

  if (href === null || href.startsWith("#")) {
    return href;
  }

  const link = stripLinkControls(href);
  const form = readLinkForm(link);

  if (form === "unreadable") {
    return null;
  }

  let parsed: URL;

  try {
    parsed = new URL(link, RELATIVE_BASE);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return form === "skip" ? href : null;
  }

  if (form === "skip") {
    return null;
  }

  if (form === "absolute") {
    return parsed.href;
  }

  return parsed.origin === RELATIVE_BASE && !parsed.pathname.startsWith("//")
    ? `${parsed.pathname}${parsed.search}${parsed.hash}`
    : null;
}

export function readCoreLinkTargets(
  href: string | null | undefined,
  ownHosts: ReadonlySet<string>,
): CoreLinkTargets {
  const candidate = inspectCoreAddressCandidate(href);

  if (
    candidate.unreadable ||
    (candidate.host !== null && !ownHosts.has(candidate.host))
  ) {
    return {
      pagePaths: [],
      workerIds: [],
      fundIds: [],
      unreadable: candidate.unreadable,
    };
  }

  return {
    pagePaths: candidate.internalPagePaths,
    workerIds: candidate.workerIds,
    fundIds: candidate.fundIds,
    unreadable: false,
  };
}

function readOpenedPageAddress(pathname: string): string {
  const requested = pathname
    .replaceAll(/\/{2,}/g, "/")
    .replace(/(?<=.)\/$/, "");

  if (requested === "/index") {
    return "/";
  }

  const address = requested.split("/").map(safeDecodeSegment).join("/");

  if (address === "/home") {
    return "/";
  }

  return address === "/index" || /\s/.test(address) ? pathname : address;
}

export function readLinkedPageAddress(
  href: string | null | undefined,
  siteHosts: ReadonlySet<string>,
  isKeptAddress: (address: string) => boolean = () => false,
): string | null {
  const { host, pathname, segments, internalPagePaths } =
    inspectCoreAddressCandidate(href);

  return pathname === null ||
    (internalPagePaths.length === 0 &&
      !isKeptAddress(`/${segments.join("/")}`.toLowerCase())) ||
    (host !== null && !siteHosts.has(host))
    ? null
    : readOpenedPageAddress(pathname);
}

export function opensGivingList(
  href: string,
  { siteHosts, pagePath }: { siteHosts: ReadonlySet<string>; pagePath: string },
): boolean {
  const link = stripLinkControls(href);
  const cut = link.indexOf("#");

  if (
    cut === -1 ||
    safeDecodeSegment(link.slice(cut + 1)) !== "support-our-ministry"
  ) {
    return false;
  }

  return (
    (cut === 0 ? pagePath : readLinkedPageAddress(link, siteHosts)) === "/"
  );
}

export function extractCoreAddressReferences(
  href: string | null | undefined,
  options?: ExtractCoreAddressOptions,
): CoreAddressReferences {
  const candidate = inspectCoreAddressCandidate(href);

  if (candidate.host !== null) {
    const ownHosts = options?.ownHosts;

    if (!ownHosts || !ownHosts.has(candidate.host)) {
      return { workerIds: [], fundIds: [] };
    }
  }

  return {
    workerIds: candidate.workerIds,
    fundIds: candidate.fundIds,
  };
}

const appendParam = (
  params: URLSearchParams,
  key: string,
  value: number | string | null | undefined,
) => {
  if (isNumberValue(value)) {
    if (Number.isFinite(value)) {
      params.set(key, String(value));
    }

    return;
  }

  const trimmed = trimToNull(value);

  if (trimmed) {
    params.set(key, trimmed);
  }
};

export function resolveCheckoutFundId(
  fundId: string | null | undefined,
): string | null {
  const trimmed = trimToNull(fundId);

  return trimmed && UUID.test(trimmed) ? trimmed : null;
}

const CHECKOUT_AMOUNT = /^\d{1,8}(\.\d{1,2})?$/;

export function parseCheckoutAmountCents(
  raw: string | null | undefined,
): number | null {
  if (!raw || !CHECKOUT_AMOUNT.test(raw)) {
    return null;
  }

  const cents = Math.round(Number(raw) * 100);

  return cents > 0 ? cents : null;
}

export function buildCheckoutHref({
  amount,
  frequency,
  fundId,
  missionaryId,
  workerId,
}: CheckoutHrefInput): string {
  const params = new URLSearchParams();

  appendParam(params, "workerId", workerId);
  appendParam(params, "missionary_id", missionaryId);
  appendParam(params, "fund_id", resolveCheckoutFundId(fundId));
  appendParam(params, "amount", amount);
  appendParam(params, "frequency", frequency);

  const queryString = params.toString();

  return queryString ? `/checkout?${queryString}` : "/checkout";
}
