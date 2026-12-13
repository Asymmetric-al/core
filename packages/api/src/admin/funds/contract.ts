import { NextResponse } from "next/server";
import { z } from "zod";

import { logApiError } from "../../shared/http-errors";

export const ORGANIZATION_FUNDS_CAPABILITY = "contributions.manage_settings";

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EDGE_WHITESPACE_AND_ZERO_WIDTH =
  /^[ \t\n\r\u000B\f\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF\u200B-\u200D\u2060]+|[ \t\n\r\u000B\f\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF\u200B-\u200D\u2060]+$/g;

const FORBIDDEN_CHARS = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

const ZERO_WIDTH_CHARS = /[\u200B\u200C\u2060\uFEFF]|\u200D/g;

export const FUND_VISIBILITIES = [
  "listed",
  "direct_link_only",
  "hidden",
] as const;

export const FUND_RESTRICTION_CLASSES = [
  "unrestricted",
  "purpose_restricted",
] as const;

export type FundVisibility = (typeof FUND_VISIBILITIES)[number];

export type FundRestrictionClass = (typeof FUND_RESTRICTION_CLASSES)[number];

export interface OrganizationFundRpcError {
  code?: string;
  message: string;
}

export interface OrganizationFundSessionClient {
  from(table: "funds"): {
    select(columns: string): {
      eq(
        column: string,
        value: string,
      ): {
        eq(
          column: string,
          value: string,
        ): {
          is(
            column: string,
            value: null,
          ): {
            order(
              column: string,
              options: { ascending: boolean; nullsFirst?: boolean },
            ): {
              order(
                column: string,
                options: { ascending: boolean; nullsFirst?: boolean },
              ): PromiseLike<{
                data: unknown;
                error: OrganizationFundRpcError | null;
              }>;
            };
          };
        };
      };
    };
  };
  rpc(
    fn:
      | "create_organization_fund"
      | "update_organization_fund"
      | "set_organization_fund_visibility"
      | "set_organization_fund_shortcuts"
      | "pin_organization_fund"
      | "close_organization_fund",
    args: Record<string, unknown>,
  ): Promise<{
    data: unknown;
    error: OrganizationFundRpcError | null;
  }>;
}

export function normalizeFundText(
  value: string | null | undefined,
): { ok: true; value: string | null } | { ok: false } {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }

  const trimmed = value.replaceAll(EDGE_WHITESPACE_AND_ZERO_WIDTH, "");

  if (FORBIDDEN_CHARS.test(value) || FORBIDDEN_CHARS.test(trimmed)) {
    return { ok: false };
  }

  return { ok: true, value: trimmed === "" ? null : trimmed };
}

export function visibleLength(text: string): number {
  return [...text.replaceAll(ZERO_WIDTH_CHARS, "")].length;
}

export function isValidName(
  value: string,
): { ok: true; text: string } | { ok: false } {
  const norm = normalizeFundText(value);

  if (!norm.ok || norm.value === null) {
    return { ok: false };
  }

  const len = [...norm.value].length;

  if (visibleLength(norm.value) < 1 || len < 1 || len > 160) {
    return { ok: false };
  }

  return { ok: true, text: norm.value };
}

export function isValidOptionalNote(
  value: string | null | undefined,
): { ok: true; text: string | null } | { ok: false } {
  const norm = normalizeFundText(value);

  if (!norm.ok) {
    return { ok: false };
  }

  if (norm.value !== null && [...norm.value].length > 500) {
    return { ok: false };
  }

  return { ok: true, text: norm.value };
}

export function isValidRequiredReason(
  value: string | null | undefined,
): { ok: true; text: string } | { ok: false } {
  const norm = normalizeFundText(value);

  if (!norm.ok || norm.value === null) {
    return { ok: false };
  }

  const len = [...norm.value].length;

  if (visibleLength(norm.value) < 3 || len < 3 || len > 500) {
    return { ok: false };
  }

  return { ok: true, text: norm.value };
}

export const createOrganizationFundBodySchema = z.object({
  legalEntityId: z.string().regex(UUID_PATTERN).nullish(),
  name: z.string(),
  restrictionClass: z.enum(FUND_RESTRICTION_CLASSES).optional(),
  publicVisibility: z.enum(FUND_VISIBILITIES).optional(),
  publicNote: z.string().nullish(),
});

export const updateOrganizationFundBodySchema = z
  .object({
    name: z.string().optional(),
    publicNote: z.string().nullable().optional(),
    restrictionClass: z.enum(FUND_RESTRICTION_CLASSES).optional(),
  })
  .refine(
    (body) =>
      body.name !== undefined ||
      body.publicNote !== undefined ||
      body.restrictionClass !== undefined,
    { message: "At least one fund field must be provided." },
  );

export const visibilityBodySchema = z.object({
  publicVisibility: z.enum(FUND_VISIBILITIES),
  reason: z.string().nullish(),
});

export const closeFundBodySchema = z.object({
  reason: z.string(),
});

export const shortcutsBodySchema = z.object({
  fundIds: z
    .array(z.string().regex(UUID_PATTERN))
    .max(6, "At most 6 active organization-level funds may be pinned."),
});

export const pinFundBodySchema = z.object({
  fundId: z.string().regex(UUID_PATTERN),
});

export async function extractFundId(routeContext?: {
  params?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<string> {
  const params = routeContext?.params ? await routeContext.params : undefined;
  const raw = params?.fundId;

  return typeof raw === "string" ? raw.trim() : "";
}

export function mapRpcErrorStatus(code: string | undefined): number {
  if (code === "42501") {
    return 403;
  }

  if (code === "P0002") {
    return 404;
  }

  if (code === "22023" || code === "22P02") {
    return 400;
  }

  if (
    code === "40001" ||
    code === "23505" ||
    code === "23514" ||
    code === "55000"
  ) {
    return 409;
  }

  return 500;
}

const RAW_PG_DIAGNOSTIC_PATTERN =
  /\b(?:violates|relation|constraint|column|schema|row-level security|syntax error|duplicate key)\b|Key \(/i;

function safeFundRpcMessage(
  error: OrganizationFundRpcError,
  status: number,
  fallbackMessage: string,
): string {
  if (status >= 500) {
    logApiError("admin.funds.rpc", error);

    return fallbackMessage;
  }

  if (error.code === "42501") {
    return "You do not have permission to perform this action.";
  }

  if (error.code === "P0002") {
    return "Fund not found.";
  }

  if (error.code === "22P02") {
    return "Invalid request.";
  }

  if (
    error.code === "23505" ||
    error.code === "40001" ||
    error.code === "55000"
  ) {
    return "Conflict with an existing record.";
  }

  if (
    (error.code === "23514" || error.code === "22023") &&
    error.message &&
    !RAW_PG_DIAGNOSTIC_PATTERN.test(error.message)
  ) {
    return error.message;
  }

  return status === 400
    ? "Invalid request."
    : status === 409
      ? "Conflict with an existing record."
      : fallbackMessage;
}

export function rpcErrorResponse(
  error: OrganizationFundRpcError,
  fallbackMessage: string,
  requestId: string,
): NextResponse {
  const status = mapRpcErrorStatus(error.code);

  const response = NextResponse.json(
    {
      error: safeFundRpcMessage(error, status, fallbackMessage),
      requestId,
    },
    { status },
  );

  response.headers.set("Cache-Control", "no-store");

  return response;
}

export function noStoreJson(body: unknown, status = 200): NextResponse {
  const response = NextResponse.json(body, { status });
  response.headers.set("Cache-Control", "no-store");

  return response;
}
