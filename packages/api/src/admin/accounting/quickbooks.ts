import { z } from "zod";

import { ProviderRequestError } from "./provider";
import type {
  AccountingProvider,
  ProviderCompany,
  ProviderCredentials,
} from "./provider";

const AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";

const TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";

const API_ORIGINS = {
  production: "https://quickbooks.api.intuit.com",
  sandbox: "https://sandbox-quickbooks.api.intuit.com",
};

const SCOPES = ["com.intuit.quickbooks.accounting"];

const TIMEOUT_MS = 10_000;

const secondsSchema = z.number().int().positive();

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  token_type: z.string().regex(/^bearer$/iu),
  expires_in: secondsSchema,
  x_refresh_token_expires_in: secondsSchema,
  x_refresh_token_hard_expires_in: secondsSchema
    .nullish()
    .transform((seconds) => seconds ?? null),
});

const companySchema = z.object({
  CompanyInfo: z.object({
    CompanyName: z.string().trim().min(1),
    Country: z.string().trim().min(1).nullish(),
  }),
});

const preferencesSchema = z.object({
  Preferences: z.object({
    CurrencyPrefs: z
      .object({
        HomeCurrency: z
          .object({ value: z.string().regex(/^[A-Z]{3}$/u) })
          .nullish(),
      })
      .nullish(),
  }),
});

async function answerOf<Schema extends z.ZodType>(
  step: "exchange" | "company",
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

export function createQuickBooksProvider({
  clientId,
  clientSecret,
  environment,
  redirectUri,
  request = fetch,
  now = () => Date.now(),
}: {
  clientId: string;
  clientSecret: string;
  environment: "production" | "sandbox";
  redirectUri: string;
  request?: typeof fetch;
  now?: () => number;
}): AccountingProvider {
  const send = async (url: string, init: RequestInit) =>
    await request(url, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  return {
    provider: "quickbooks_online",
    environment,
    clientId,
    scopes: SCOPES,

    authorizationUrl(state) {
      const url = new URL(AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: clientId,
        response_type: "code",
        scope: SCOPES.join(" "),
        redirect_uri: redirectUri,
        state,
      }).toString();

      return url.toString();
    },

    async exchange(code): Promise<ProviderCredentials> {
      const askedAt = now();

      const answer = await answerOf(
        "exchange",
        tokenSchema,
        async () =>
          await send(TOKEN_URL, {
            method: "POST",
            headers: {
              Accept: "application/json",
              Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
              "Content-Type": "application/x-www-form-urlencoded",
              "x-include-refresh-token-hard-expires-in": "true",
            },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              code,
              redirect_uri: redirectUri,
            }).toString(),
          }),
      );

      const after = (seconds: number) => new Date(askedAt + seconds * 1000);

      return {
        accessToken: answer.access_token,
        refreshToken: answer.refresh_token,
        accessExpiresAt: after(answer.expires_in),
        refreshExpiresAt: after(answer.x_refresh_token_expires_in),
        refreshHardExpiresAt:
          answer.x_refresh_token_hard_expires_in === null
            ? null
            : after(answer.x_refresh_token_hard_expires_in),
      };
    },

    async readCompany({ accessToken }, companyId): Promise<ProviderCompany> {
      const company = `${API_ORIGINS[environment]}/v3/company/${encodeURIComponent(companyId)}`;

      const read = async <Schema extends z.ZodType>(
        path: string,
        schema: Schema,
      ) =>
        await answerOf(
          "company",
          schema,
          async () =>
            await send(`${company}/${path}`, {
              headers: {
                Accept: "application/json",
                Authorization: `Bearer ${accessToken}`,
              },
            }),
        );

      const [{ CompanyInfo: info }, { Preferences: preferences }] =
        await Promise.all([
          read(`companyinfo/${encodeURIComponent(companyId)}`, companySchema),
          read("preferences", preferencesSchema),
        ]);

      return {
        id: companyId,
        name: info.CompanyName,
        country: info.Country ?? null,
        currency: preferences.CurrencyPrefs?.HomeCurrency?.value ?? null,
      };
    },
  };
}
