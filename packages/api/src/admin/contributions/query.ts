import { z } from "zod";

import {
  decodeBase64Url,
  encodeBase64Url,
  getNormalizedValues,
  parseLimit,
} from "../shared/list-query";
import { ApiHttpError } from "../../shared/api-http-error";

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
  "unavailable",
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
  const fields: readonly string[] = SUPPORTED_SORT_FIELDS;

  return fields.includes(value);
}

function isReceiptStatus(value: string): value is ContributionReceiptStatus {
  const statuses: readonly string[] = SUPPORTED_RECEIPT_STATUSES;

  return statuses.includes(value);
}

function parseReceiptStatuses(values: string[]): ContributionReceiptStatus[] {
  const known = values.filter(isReceiptStatus);

  if (known.length !== values.length) {
    throw new ApiHttpError(
      400,
      "That receipt status is not one this list can filter by.",
      undefined,
      "INVALID_RECEIPT_STATUS",
    );
  }

  return known;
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

const cursorValueSchemaByField: Record<
  ContributionSortField,
  z.ZodType<ContributionCursor["value"]>
> = {
  amount: z
    .number()
    .refine(
      (value) =>
        Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0),
    ),
  giftDate: z.string().refine((value) => isCalendarDay(value, DATE_PATTERN)),
  createdAt: z
    .string()
    .refine((value) => isCalendarDay(value, TIMESTAMP_PATTERN))
    .nullable(),
  status: z.string().refine(isStoredText).nullable(),
  paymentMethod: z.string().refine(isStoredText).nullable(),
  source: z.string().refine(isStoredText).nullable(),
};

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

  const cursorSchema = z.object({
    id: z.string().regex(UUID_PATTERN),
    field: z.literal(sort.field),
    direction: z.literal(sort.direction),
    value: cursorValueSchemaByField[sort.field],
  });

  const decoded = cursorSchema.safeParse(parsed);

  if (!decoded.success) {
    return null;
  }

  return decoded.data;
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
      receiptStatuses: parseReceiptStatuses(
        getNormalizedValues(searchParams, "receiptStatus"),
      ),
      anonymousOnly: parseBoolean(searchParams.get("anonymousOnly")),
      dateFrom: searchParams.get("dateFrom")?.trim() || null,
      dateTo: searchParams.get("dateTo")?.trim() || null,
      amountMin: parseNumber(searchParams.get("amountMin")),
      amountMax: parseNumber(searchParams.get("amountMax")),
    },
  };
}
