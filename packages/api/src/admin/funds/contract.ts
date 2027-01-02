import { FUND_CODE_PATTERN, FUND_CODE_RULE } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { mapFundAndTaxErrorStatus } from "../shared/database-error-status";
import { logApiError } from "../../shared/http-errors";

export { mapFundAndTaxErrorStatus as mapRpcErrorStatus } from "../shared/database-error-status";

export const ORGANIZATION_FUNDS_CAPABILITY = "contributions.manage_settings";

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EDGE_WHITESPACE_AND_ZERO_WIDTH =
  /^[\s\u200B-\u200D\u2060]+|[\s\u200B-\u200D\u2060]+$/g;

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

export interface OrganizationFundRpcError {
  code?: string;
  message: string;
  hint?: string | null;
}

export const FUND_PAYS_PROCESSING_FEES = "fund_pays_processing_fees";

function codePointLength(value: string): number {
  let count = 0;

  for (let index = 0; index < value.length;) {
    const codePoint = value.codePointAt(index);
    count += 1;
    index += codePoint !== undefined && codePoint > 0xff_ff ? 2 : 1;
  }

  return count;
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
  return codePointLength(text.replaceAll(ZERO_WIDTH_CHARS, ""));
}

export function isValidName(
  value: string,
): { ok: true; text: string } | { ok: false } {
  const norm = normalizeFundText(value);

  if (!norm.ok || norm.value === null) {
    return { ok: false };
  }

  const len = codePointLength(norm.value);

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

  if (norm.value !== null && codePointLength(norm.value) > 500) {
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

  const len = codePointLength(norm.value);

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

export const setOrganizationFundCodeBodySchema = z.strictObject({
  fundCode: z.string().regex(FUND_CODE_PATTERN, FUND_CODE_RULE),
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
    { error: "At least one fund field must be provided." },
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

  if (raw === undefined || Array.isArray(raw)) {
    return "";
  }

  return raw.trim();
}

const RAW_PG_DIAGNOSTIC_PATTERN =
  /\b(?:violates|relation|constraint|column|schema|row-level security|syntax error|duplicate key)\b|Key \(/i;

const paysProcessingFees = ({ code, hint }: OrganizationFundRpcError) =>
  code === "23514" && hint === FUND_PAYS_PROCESSING_FEES;

function safeFundRpcMessage(
  error: OrganizationFundRpcError,
  status: number,
  fallbackMessage: string,
): string {
  if (status >= 500) {
    logApiError("admin.funds.rpc", error);

    return fallbackMessage;
  }

  if (paysProcessingFees(error)) {
    return error.message;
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

  if (status === 400) {
    return "Invalid request.";
  }

  if (status === 409) {
    return "Conflict with an existing record.";
  }

  return fallbackMessage;
}

export function rpcErrorResponse(
  error: OrganizationFundRpcError,
  fallbackMessage: string,
  requestId: string,
): NextResponse {
  const status = mapFundAndTaxErrorStatus(error.code);

  const refusal = {
    error: safeFundRpcMessage(error, status, fallbackMessage),
    requestId,
  };

  const response = NextResponse.json(
    paysProcessingFees(error)
      ? { ...refusal, reason: FUND_PAYS_PROCESSING_FEES }
      : refusal,
    { status },
  );

  response.headers.set("Cache-Control", "no-store");

  return response;
}

export function noStoreJson<T>(body: T, status = 200): NextResponse<T> {
  const response = NextResponse.json(body, { status });
  response.headers.set("Cache-Control", "no-store");

  return response;
}
