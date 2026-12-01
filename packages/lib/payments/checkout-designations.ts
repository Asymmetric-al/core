type CheckoutHrefInput = {
  amount?: number | string | null;
  frequency?: string | null;
  fundId?: string | null;
  missionaryId?: string | null;
  workerId?: string | null;
};

type WorkerCheckoutHrefInput = Omit<CheckoutHrefInput, "missionaryId"> & {
  missionaryId: string;
  workerId: string;
};

export type CheckoutSearchParams = Record<
  string,
  string | string[] | undefined
>;

export type CheckoutTarget =
  { kind: "fund"; id: string } | { kind: "missionary"; id: string };

export type CoreAddressReferences = {
  workerIds: string[];
  fundIds: string[];
};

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
const LOCALE_SEGMENT_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const trimToNull = (value: string | null | undefined): string | null => {
  if (typeof value !== "string") return null;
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

export function readCheckoutTarget(
  params: CheckoutSearchParams,
): CheckoutTarget | null {
  for (const key of CHECKOUT_WORKER_QUERY_PARAMS) {
    const raw = firstTrimmed(params[key]);
    if (raw !== null) {
      const id = normalizeUuid(raw);
      if (id) return { kind: "missionary", id };
      break;
    }
  }
  for (const key of CHECKOUT_FUND_QUERY_PARAMS) {
    const raw = firstTrimmed(params[key]);
    if (raw !== null) {
      const id = normalizeUuid(raw);
      if (id) return { kind: "fund", id };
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
  if (segments.length < 2) return;
  const head = segments[0]?.toLowerCase() ?? "";
  const second = segments[1] ?? "";
  if (head === "workers" || head === "missionaries") {
    const id = normalizeUuid(second);
    if (id) workerIds.add(id);
    return;
  }
  if (head === "funds" || head === "projects") {
    const id = normalizeUuid(second);
    if (id) fundIds.add(id);
    return;
  }
  if (head === "care" && second.toLowerCase() === "directory") {
    const id = normalizeUuid(segments[2]);
    if (id) workerIds.add(id);
    return;
  }
  if (head === "api" && second.toLowerCase() === "missionaries") {
    const id = normalizeUuid(segments[2]);
    if (id) workerIds.add(id);
    return;
  }
  if (
    head === "api" &&
    second.toLowerCase() === "admin" &&
    segments[2]?.toLowerCase() === "workers"
  ) {
    const id = normalizeUuid(segments[3]);
    if (id) workerIds.add(id);
  }
}

export function extractCoreAddressReferences(
  href: string | null | undefined,
): CoreAddressReferences {
  const trimmed = trimToNull(href);
  if (!trimmed || trimmed.startsWith("#")) {
    return { workerIds: [], fundIds: [] };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed, "https://site.local");
  } catch {
    return { workerIds: [], fundIds: [] };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { workerIds: [], fundIds: [] };
  }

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
        if (id) workerIds.add(id);
      }
    }
    if (FUND_PARAM_SET.has(lowerKey)) {
      for (const token of value.split(",")) {
        const id = normalizeUuid(token);
        if (id) fundIds.add(id);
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
    .filter(Boolean)
    .map((segment) => safeDecodeSegment(segment).trim());
  collectPathSegmentRefs(segments, workerIds, fundIds);
  if (segments.length >= 3 && LOCALE_SEGMENT_RE.test(segments[0] ?? "")) {
    collectPathSegmentRefs(segments.slice(1), workerIds, fundIds);
  }

  return {
    workerIds: [...workerIds].sort(),
    fundIds: [...fundIds].sort(),
  };
}

const appendParam = (
  params: URLSearchParams,
  key: string,
  value: number | string | null | undefined,
) => {
  if (typeof value === "number") {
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

export function buildWorkerCheckoutHref(
  input: WorkerCheckoutHrefInput,
): string {
  return buildCheckoutHref(input);
}
