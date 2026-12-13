import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

export const ORGANIZATION_FUNDS_QUERY_PREFIX = [
  "admin",
  "organization-funds",
] as const;

export const ORGANIZATION_FUNDS_LIST_QUERY_KEY = [
  ...ORGANIZATION_FUNDS_QUERY_PREFIX,
  "list",
] as const;

const BASE = "/api/admin/organization-funds";

const visibilitySchema = z.enum(["listed", "direct_link_only", "hidden"]);
const restrictionClassSchema = z.enum(["unrestricted", "purpose_restricted"]);

const fundSchema = z.object({
  id: z.string(),
  name: z.string(),
  public_visibility: visibilitySchema,
  restriction_class: restrictionClassSchema,
  public_note: z.string().nullable(),
  is_active: z.boolean(),
  shortcut_rank: z.number().nullable(),
});

const listSchema = z.object({ funds: z.array(fundSchema) });

export type OrganizationFund = z.infer<typeof fundSchema>;

export type FundVisibility = z.infer<typeof visibilitySchema>;

export type FundRestrictionClass = z.infer<typeof restrictionClassSchema>;

export const UNAVAILABLE_TEXT =
  "Funds can\u2019t be loaded or changed right now. Try again.";

export class FundsRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "FundsRequestError";
  }
}

export function isNoAccessError(error: unknown): boolean {
  return error instanceof FundsRequestError && error.status === 403;
}

export function errorText(error: unknown): string {
  return error instanceof FundsRequestError ? error.message : UNAVAILABLE_TEXT;
}

async function send(
  path: string,
  init: {
    method: "GET" | "POST" | "PUT" | "PATCH";
    body?: unknown;
    signal?: AbortSignal;
  },
): Promise<unknown> {
  const response = await ownApiFetch(path, {
    method: init.method,
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(init.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init.signal,
  });

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const refusal = z.object({ error: z.string() }).safeParse(payload);
    throw new FundsRequestError(
      response.status,
      refusal.success && response.status < 500
        ? refusal.data.error
        : UNAVAILABLE_TEXT,
    );
  }

  return payload;
}

export async function loadOrganizationFunds(
  signal?: AbortSignal,
): Promise<OrganizationFund[]> {
  const parsed = listSchema.safeParse(
    await send(BASE, { method: "GET", signal }),
  );

  if (!parsed.success) {
    throw new FundsRequestError(500, UNAVAILABLE_TEXT);
  }

  return parsed.data.funds;
}

export function createOrganizationFund(input: {
  name: string;
  restrictionClass: FundRestrictionClass;
  publicVisibility: FundVisibility;
  publicNote: string | null;
}) {
  return send(BASE, { method: "POST", body: input });
}

export function updateOrganizationFund(
  fundId: string,
  input: {
    name: string;
    restrictionClass: FundRestrictionClass;
    publicNote: string | null;
  },
) {
  return send(`${BASE}/${encodeURIComponent(fundId)}`, {
    method: "PATCH",
    body: input,
  });
}

export function setOrganizationFundVisibility(
  fundId: string,
  input: { publicVisibility: FundVisibility; reason?: string },
) {
  return send(`${BASE}/${encodeURIComponent(fundId)}/visibility`, {
    method: "POST",
    body: input,
  });
}

export function closeOrganizationFund(fundId: string, reason: string) {
  return send(`${BASE}/${encodeURIComponent(fundId)}/close`, {
    method: "POST",
    body: { reason },
  });
}

export function setOrganizationFundShortcuts(fundIds: string[]) {
  return send(`${BASE}/shortcuts`, { method: "PUT", body: { fundIds } });
}
