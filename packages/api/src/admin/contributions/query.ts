import { ApiHttpError } from "../../shared/api-http-error";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export const SUPPORTED_SORT_FIELDS = [
  "giftDate",
  "createdAt",
  "amount",
  "status",
  "paymentMethod",
  "source",
] as const;

const SUPPORTED_RECEIPT_STATUSES = [
  "sent",
  "pending",
  "failed",
  "not_sent",
] as const;

export type ContributionSortField = (typeof SUPPORTED_SORT_FIELDS)[number];

export type ContributionSortDirection = "asc" | "desc";

export type ContributionReceiptStatus =
  (typeof SUPPORTED_RECEIPT_STATUSES)[number];

export interface ContributionCursor {
  id: string;
  field: ContributionSortField;
  direction: ContributionSortDirection;
  value: string | number | null;
}

export interface AdminContributionsFilters {
  statuses: string[];
  contributionTypes: string[];
  paymentMethods: string[];
  sources: string[];
  fundIds: string[];
  missionaryIds: string[];
  receiptStatuses: ContributionReceiptStatus[];
  anonymousOnly: boolean;
  dateFrom: string | null;
  dateTo: string | null;
  amountMin: number | null;
  amountMax: number | null;
}

export interface AdminContributionsParams {
  limit: number;
  search: string | null;
  sort: {
    field: ContributionSortField;
    direction: ContributionSortDirection;
  };
  cursor: ContributionCursor | null;
  filters: AdminContributionsFilters;
}

function isSortField(value: string): value is ContributionSortField {
  return (SUPPORTED_SORT_FIELDS as readonly string[]).includes(value);
}

function isReceiptStatus(value: string): value is ContributionReceiptStatus {
  return (SUPPORTED_RECEIPT_STATUSES as readonly string[]).includes(value);
}

function getNormalizedValues(searchParams: URLSearchParams, key: string) {
  return Array.from(
    new Set(
      searchParams
        .getAll(key)
        .flatMap((value) => value.split(","))
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  );
}

function parseLimit(value: string | null) {
  const parsed = Number.parseInt(value || "", 10);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_LIMIT;
  }

  return Math.min(parsed, MAX_LIMIT);
}

function parseNumber(value: string | null) {
  if (!value) {
    return null;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : null;
}

function parseBoolean(value: string | null) {
  return value === "true";
}

function parseSort(
  fieldValue: string | null,
  directionValue: string | null,
): AdminContributionsParams["sort"] {
  if (!fieldValue || !isSortField(fieldValue)) {
    return {
      field: "giftDate",
      direction: "desc",
    };
  }

  return {
    field: fieldValue,
    direction: directionValue === "asc" ? "asc" : "desc",
  };
}

function decodeBase64Url(value: string) {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");

  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    "=",
  );

  return Buffer.from(padded, "base64").toString("utf-8");
}

function encodeBase64Url(value: string) {
  return Buffer.from(value, "utf-8")
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll(/=+$/g, "");
}

export function encodeContributionCursor(cursor: ContributionCursor) {
  return encodeBase64Url(JSON.stringify(cursor));
}

const UUID_PATTERN =
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

const BASE64URL_PATTERN = /^[\w-]+$/;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?[+-](?:0\d|1[0-5]):[0-5]\d$/;

const MAX_TEXT_CURSOR_LENGTH = 255;

function isStoredText(value: string) {
  return value.length <= MAX_TEXT_CURSOR_LENGTH && !value.includes("\u0000");
}

function isCalendarDay(value: string, pattern: RegExp) {
  const match = pattern.exec(value);

  if (!match) {
    return false;
  }

  const [, year = "", month = "", day = ""] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));

  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
}

function isCursorValue(
  field: ContributionSortField,
  value: unknown,
): value is ContributionCursor["value"] {
  switch (field) {
    case "amount": {
      return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0 &&
        !Object.is(value, -0)
      );
    }

    case "giftDate": {
      return typeof value === "string" && isCalendarDay(value, DATE_PATTERN);
    }

    case "createdAt": {
      return (
        value === null ||
        (typeof value === "string" && isCalendarDay(value, TIMESTAMP_PATTERN))
      );
    }

    case "status":
    case "paymentMethod":
    case "source": {
      return (
        value === null || (typeof value === "string" && isStoredText(value))
      );
    }
  }
}

export function decodeContributionCursor(
  value: string,
  sort: AdminContributionsParams["sort"],
): ContributionCursor | null {
  if (!BASE64URL_PATTERN.test(value)) {
    return null;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(decodeBase64Url(value));
  } catch {
    return null;
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("id" in parsed) ||
    !("field" in parsed) ||
    !("direction" in parsed) ||
    !("value" in parsed)
  ) {
    return null;
  }

  const { id, field, direction, value: cursorValue } = parsed;

  if (
    typeof id !== "string" ||
    !UUID_PATTERN.test(id) ||
    field !== sort.field ||
    direction !== sort.direction ||
    !isCursorValue(sort.field, cursorValue)
  ) {
    return null;
  }

  return {
    id,
    field: sort.field,
    direction: sort.direction,
    value: cursorValue,
  };
}

function parseCursor(
  after: string | null,
  sort: AdminContributionsParams["sort"],
) {
  if (!after) {
    return null;
  }

  const cursor = decodeContributionCursor(after, sort);

  if (!cursor) {
    throw new ApiHttpError(
      400,
      "The page cursor does not fit this list.",
      undefined,
      "INVALID_CURSOR",
    );
  }

  return cursor;
}

export function parseAdminContributionsParams(
  searchParams: URLSearchParams,
): AdminContributionsParams {
  const sort = parseSort(searchParams.get("sort"), searchParams.get("dir"));
  const search = searchParams.get("q")?.trim() || null;

  return {
    limit: parseLimit(searchParams.get("limit")),
    search,
    sort,
    cursor: parseCursor(searchParams.get("after"), sort),
    filters: {
      statuses: getNormalizedValues(searchParams, "status"),
      contributionTypes: getNormalizedValues(searchParams, "type"),
      paymentMethods: getNormalizedValues(searchParams, "paymentMethod"),
      sources: getNormalizedValues(searchParams, "source"),
      fundIds: getNormalizedValues(searchParams, "fundId"),
      missionaryIds: getNormalizedValues(searchParams, "missionaryId"),
      receiptStatuses: getNormalizedValues(
        searchParams,
        "receiptStatus",
      ).filter(isReceiptStatus),
      anonymousOnly: parseBoolean(searchParams.get("anonymousOnly")),
      dateFrom: searchParams.get("dateFrom")?.trim() || null,
      dateTo: searchParams.get("dateTo")?.trim() || null,
      amountMin: parseNumber(searchParams.get("amountMin")),
      amountMax: parseNumber(searchParams.get("amountMax")),
    },
  };
}

export const adminContributionQueryConfig = {
  defaultLimit: DEFAULT_LIMIT,
  maxLimit: MAX_LIMIT,
  supportedSortFields: SUPPORTED_SORT_FIELDS,
  supportedReceiptStatuses: SUPPORTED_RECEIPT_STATUSES,
} as const;
