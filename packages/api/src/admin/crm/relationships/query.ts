import { z } from "zod";

import type {
  CrmRelationshipDomain,
  CrmRelationshipSortDirection,
  CrmRelationshipSortField,
} from "@asym/database/types";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export const SUPPORTED_CRM_RELATIONSHIP_DOMAINS = [
  "people",
  "organizations",
  "churches",
  "unknown",
  "households",
  "pledges",
  "activity",
] as const satisfies readonly CrmRelationshipDomain[];

export const SUPPORTED_CRM_RELATIONSHIP_SORT_FIELDS = [
  "updatedAt",
  "lastActivityAt",
  "displayName",
  "domain",
  "status",
  "commitmentAmountCents",
] as const satisfies readonly CrmRelationshipSortField[];

export interface CrmRelationshipCursor {
  offset: number;
}

export interface AdminCrmRelationshipsParams {
  limit: number;
  search: string | null;
  domains: CrmRelationshipDomain[];
  sort: {
    field: CrmRelationshipSortField;
    direction: CrmRelationshipSortDirection;
  };
  cursor: CrmRelationshipCursor | null;
}

function isRelationshipDomain(value: string): value is CrmRelationshipDomain {
  const domains: readonly string[] = SUPPORTED_CRM_RELATIONSHIP_DOMAINS;

  return domains.includes(value);
}

function isRelationshipSortField(
  value: string,
): value is CrmRelationshipSortField {
  const fields: readonly string[] = SUPPORTED_CRM_RELATIONSHIP_SORT_FIELDS;

  return fields.includes(value);
}

function parseLimit(value: string | null) {
  const parsed = Number.parseInt(value || "", 10);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_LIMIT;
  }

  return Math.min(parsed, MAX_LIMIT);
}

function parseDomains(values: string[]): CrmRelationshipDomain[] {
  const domains = new Set<CrmRelationshipDomain>();

  for (const value of values) {
    for (const part of value.split(",")) {
      const trimmed = part.trim();

      if (isRelationshipDomain(trimmed)) {
        domains.add(trimmed);
      }
    }
  }

  return [...domains];
}

function parseSort(
  fieldValue: string | null,
  directionValue: string | null,
): AdminCrmRelationshipsParams["sort"] {
  if (!fieldValue || !isRelationshipSortField(fieldValue)) {
    return {
      field: "updatedAt",
      direction: "desc",
    };
  }

  return {
    field: fieldValue,
    direction: directionValue === "asc" ? "asc" : "desc",
  };
}

const MAX_OFFSET = 2_147_483_647;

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
    .replaceAll(/[=]+$/g, "");
}

const crmRelationshipCursorSchema = z.object({
  offset: z.number().int().min(0).max(MAX_OFFSET),
});

export function encodeCrmRelationshipCursor(cursor: CrmRelationshipCursor) {
  return encodeBase64Url(JSON.stringify(cursor));
}

export function decodeCrmRelationshipCursor(
  value: string | null | undefined,
): CrmRelationshipCursor | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = crmRelationshipCursorSchema.safeParse(
      JSON.parse(decodeBase64Url(value)),
    );

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function parseAdminCrmRelationshipsParams(
  searchParams: URLSearchParams,
): AdminCrmRelationshipsParams {
  return {
    limit: parseLimit(searchParams.get("limit")),
    search: searchParams.get("q")?.trim() || null,
    domains: parseDomains(searchParams.getAll("domain")),
    sort: parseSort(searchParams.get("sort"), searchParams.get("dir")),
    cursor: decodeCrmRelationshipCursor(searchParams.get("after")),
  };
}

export const adminCrmRelationshipsQueryConfig = {
  defaultLimit: DEFAULT_LIMIT,
  maxLimit: MAX_LIMIT,
  supportedDomains: SUPPORTED_CRM_RELATIONSHIP_DOMAINS,
  supportedSortFields: SUPPORTED_CRM_RELATIONSHIP_SORT_FIELDS,
} as const;
