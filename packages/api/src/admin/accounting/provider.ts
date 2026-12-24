import type { ConnectionProvider } from "./connection-answer";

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

export interface AccountingProvider {
  readonly provider: ConnectionProvider;
  readonly environment: "production" | "sandbox";
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly authorizationUrl: (state: string) => string;
  readonly exchange: (code: string) => Promise<ProviderCredentials>;
  readonly readCompany: (
    credentials: ProviderCredentials,
    companyId: string,
  ) => Promise<ProviderCompany>;
}

export class ProviderRequestError extends Error {
  readonly code: string;

  constructor(step: "exchange" | "company", detail: string) {
    super("The accounting provider did not answer as expected.");
    this.name = "ProviderRequestError";
    this.code = `ACCOUNTING_PROVIDER_${step}_${detail}`.toUpperCase();
  }
}
