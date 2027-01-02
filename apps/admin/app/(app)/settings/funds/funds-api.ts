import {
  deductibilityAnswerSchema,
  deductibilityDefaultSchema,
} from "@asym/api/receipts/deductibility";
import type {
  DeductibilityAnswer,
  DeductibilityDefault,
} from "@asym/api/receipts/deductibility";
import {
  deductibilityDefaultsSchema,
  savedDeductibilityAnswerSchema,
  savedDeductibilityDefaultSchema,
} from "@asym/api/receipts/deductibility-answers";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import {
  readRoute,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";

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

const fundKindSchema = z.enum([
  "organization",
  "missionary",
  "project",
  "campaign",
  "other",
]);

const fundSchema = z.object({
  id: z.string(),
  name: z.string(),
  legal_entity_id: z.string().nullish(),
  fund_kind: fundKindSchema,
  public_visibility: visibilitySchema,
  restriction_class: restrictionClassSchema.nullable(),
  public_note: z.string().nullable(),
  is_active: z.boolean(),
  shortcut_rank: z.number().nullable(),
  currency: z.string(),
  deductibility_policy: z.string().nullable(),
  goods_services_fmv: z.number().nullable(),
  quid_pro_quo: z.string().nullable(),
  in_kind_description: z.string().nullable(),
  fund_code: z.string(),
  fund_code_fixed: z.boolean(),
});

const listSchema = z.object({ funds: z.array(fundSchema) });

export type OrganizationFund = z.infer<typeof fundSchema>;

export type FundKind = z.infer<typeof fundKindSchema>;

export type FundVisibility = z.infer<typeof visibilitySchema>;

export type FundRestrictionClass = z.infer<typeof restrictionClassSchema>;

export function fundLabel(fund: OrganizationFund): string {
  return fund.fund_kind === "missionary"
    ? `${fund.name} (${fund.fund_code})`
    : fund.name;
}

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
  | { fundCode: string }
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

export function setOrganizationFundCode(fundId: string, fundCode: string) {
  return sendMutation(`${BASE}/${encodeURIComponent(fundId)}`, {
    method: "PATCH",
    body: { fundCode },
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

export function fundAnswer(fund: OrganizationFund): DeductibilityAnswer | null {
  const columns = [
    ["deductibility_policy", fund.deductibility_policy],
    ["goods_services_fmv", fund.goods_services_fmv],
    ["quid_pro_quo", fund.quid_pro_quo],
    ["in_kind_description", fund.in_kind_description],
  ] as const;

  return (
    deductibilityAnswerSchema.safeParse(
      Object.fromEntries(columns.filter(([, value]) => value !== null)),
    ).data ?? null
  );
}

const SAVE_REFUSED = { refused: "The answer couldn’t be saved." };

type AnswerBody =
  | { answer: DeductibilityAnswer | null; reason: string }
  | {
      legalEntityId: string | null;
      policy: DeductibilityDefault | null;
      reason: string;
    };

const answerRequest = (method: "POST" | "PUT", body: AnswerBody) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export async function setFundDeductibility(
  fundId: string,
  answer: DeductibilityAnswer | null,
  reason: string,
): Promise<void> {
  await writeRoute(
    () =>
      ownApiFetch(
        `${BASE}/${encodeURIComponent(fundId)}/deductibility`,
        answerRequest("POST", { answer, reason }),
      ),
    savedDeductibilityAnswerSchema,
    SAVE_REFUSED,
  );
}

export async function loadDeductibilityDefaults(signal?: AbortSignal) {
  return await readRoute(
    () => ownApiFetch(`${BASE}/deductibility-defaults`, { signal }),
    deductibilityDefaultsSchema,
    {
      refused: "The defaults couldn’t be read.",
      unread: unreadAnswer("The defaults"),
    },
  );
}

export async function setDeductibilityDefault(
  legalEntityId: string | null,
  answer: DeductibilityAnswer | null,
  reason: string,
): Promise<void> {
  const policy = answer
    ? deductibilityDefaultSchema.parse(answer.deductibility_policy)
    : null;

  await writeRoute(
    () =>
      ownApiFetch(
        `${BASE}/deductibility-defaults`,
        answerRequest("PUT", { legalEntityId, policy, reason }),
      ),
    savedDeductibilityDefaultSchema,
    SAVE_REFUSED,
  );
}
