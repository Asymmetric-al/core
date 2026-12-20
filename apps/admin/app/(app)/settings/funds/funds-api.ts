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
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "FundsRequestError";
    this.status = status;
  }
}

export function isNoAccessError(cause: unknown): boolean {
  return cause instanceof FundsRequestError && cause.status === 403;
}

export function errorText(cause: unknown): string {
  return cause instanceof FundsRequestError ? cause.message : UNAVAILABLE_TEXT;
}

type FundsRequestBody =
  | {
      name: string;
      restrictionClass: FundRestrictionClass;
      publicVisibility: FundVisibility;
      publicNote: string | null;
    }
  | {
      name: string;
      restrictionClass: FundRestrictionClass;
      publicNote: string | null;
    }
  | { publicVisibility: FundVisibility; reason?: string }
  | { reason: string }
  | { fundIds: string[] };

async function sendRequest(
  path: string,
  init: {
    method: "GET" | "POST" | "PUT" | "PATCH";
    body?: FundsRequestBody;
    signal?: AbortSignal;
  },
): Promise<Response> {
  const headers: HeadersInit =
    init.body === undefined
      ? { Accept: "application/json" }
      : { Accept: "application/json", "Content-Type": "application/json" };

  return await ownApiFetch(path, {
    method: init.method,
    credentials: "same-origin",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init.signal,
  });
}

async function throwRefusalError(response: Response): Promise<never> {
  const payload: unknown = await response.json().catch(() => null);
  const refusal = z.object({ error: z.string() }).safeParse(payload);
  throw new FundsRequestError(
    response.status,
    refusal.success && response.status < 500
      ? refusal.data.error
      : UNAVAILABLE_TEXT,
  );
}

async function sendMutation(
  path: string,
  init: {
    method: "POST" | "PUT" | "PATCH";
    body?: FundsRequestBody;
    signal?: AbortSignal;
  },
): Promise<void> {
  const response = await sendRequest(path, init);

  if (!response.ok) {
    await throwRefusalError(response);
  }
}

export async function loadOrganizationFunds(
  signal?: AbortSignal,
): Promise<OrganizationFund[]> {
  const response = await sendRequest(BASE, { method: "GET", signal });

  if (!response.ok) {
    await throwRefusalError(response);
  }

  const parsed = listSchema.safeParse(await response.json().catch(() => null));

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
  return sendMutation(BASE, { method: "POST", body: input });
}

export function updateOrganizationFund(
  fundId: string,
  input: {
    name: string;
    restrictionClass: FundRestrictionClass;
    publicNote: string | null;
  },
) {
  return sendMutation(`${BASE}/${encodeURIComponent(fundId)}`, {
    method: "PATCH",
    body: input,
  });
}

export function setOrganizationFundVisibility(
  fundId: string,
  input: { publicVisibility: FundVisibility; reason?: string },
) {
  return sendMutation(`${BASE}/${encodeURIComponent(fundId)}/visibility`, {
    method: "POST",
    body: input,
  });
}

export function closeOrganizationFund(fundId: string, reason: string) {
  return sendMutation(`${BASE}/${encodeURIComponent(fundId)}/close`, {
    method: "POST",
    body: { reason },
  });
}

export function setOrganizationFundShortcuts(fundIds: string[]) {
  return sendMutation(`${BASE}/shortcuts`, {
    method: "PUT",
    body: { fundIds },
  });
}
