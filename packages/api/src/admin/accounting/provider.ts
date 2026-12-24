import type { z } from "zod";

export interface ProviderCredentials {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  refreshHardExpiresAt: Date | null;
}

export interface ProviderCompany {
  id: string;
  name: string;
  country: string | null;
  currency: string | null;
}

export interface ProviderOrganization extends ProviderCompany {
  connectionId: string;
}

export interface ProviderLogin {
  id: string;
  eventId: string;
  issuedAt: Date;
}

export interface ProviderOrganizations {
  organizations: readonly ProviderOrganization[];
  reachableIds: readonly string[];
}

interface ProviderSignIn {
  readonly environment: "production" | "sandbox";
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly authorizationUrl: (state: string) => string;
  readonly exchange: (code: string) => Promise<ProviderCredentials>;
}

export interface OneCompanyProvider extends ProviderSignIn {
  readonly provider: "quickbooks_online";
  readonly readCompany: (
    credentials: ProviderCredentials,
    companyId: string,
  ) => Promise<ProviderCompany>;
}

export interface OrganizationsProvider extends ProviderSignIn {
  readonly provider: "xero";
  readonly readLogin: (credentials: ProviderCredentials) => ProviderLogin;
  readonly readOrganizations: (
    credentials: ProviderCredentials,
    login: ProviderLogin,
  ) => Promise<ProviderOrganizations | "too_many">;
}

export type AccountingProvider = OneCompanyProvider | OrganizationsProvider;

export const MOST_ORGANIZATIONS = 10;

type ProviderStep = "exchange" | "company";

const TIMEOUT_MS = 10_000;

export class ProviderRequestError extends Error {
  readonly code: string;

  constructor(step: ProviderStep, detail: string) {
    super("The accounting provider did not answer as expected.");
    this.name = "ProviderRequestError";
    this.code = `ACCOUNTING_PROVIDER_${step}_${detail}`.toUpperCase();
  }
}

export const providerRequest =
  (request: typeof fetch) => async (url: string, init: RequestInit) =>
    await request(url, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

export async function answerOf<Schema extends z.ZodType>(
  step: ProviderStep,
  schema: Schema,
  send: () => Promise<Response>,
): Promise<z.infer<Schema>> {
  let response: Response;

  try {
    response = await send();
  } catch {
    throw new ProviderRequestError(step, "unreachable");
  }

  if (!response.ok) {
    throw new ProviderRequestError(step, String(response.status));
  }

  const answer = schema.safeParse(await response.json().catch(() => null));

  if (!answer.success) {
    throw new ProviderRequestError(step, "unreadable");
  }

  return answer.data;
}
