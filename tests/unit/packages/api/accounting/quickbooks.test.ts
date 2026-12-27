import { describe, expect, it, vi } from "vitest";

import { ProviderRequestError } from "../../../../../packages/api/src/admin/accounting/provider";
import { createQuickBooksProvider } from "../../../../../packages/api/src/admin/accounting/quickbooks";

const REDIRECT = "https://admin.example.test/callback";
const NOW = Date.parse("2026-12-24T10:00:00Z");

const TOKENS = {
  access_token: "access-secret",
  refresh_token: "refresh-secret",
  token_type: "bearer",
  expires_in: 3600,
  x_refresh_token_expires_in: 8_726_400,
  x_refresh_token_hard_expires_in: 157_680_000,
};

const COMPANY = { CompanyInfo: { CompanyName: " Quiet Org ", Country: "US" } };

const PREFERENCES = {
  Preferences: { CurrencyPrefs: { HomeCurrency: { value: "USD" } } },
};

function quickBooks(
  answer: (url: string) => Response | Promise<Response>,
  environment: "production" | "sandbox" = "production",
) {
  const request = vi.fn(
    async (input: RequestInfo | URL, _init?: RequestInit) =>
      await answer(new Request(input).url),
  );

  return {
    request,
    provider: createQuickBooksProvider({
      clientId: "client",
      clientSecret: "client-secret",
      environment,
      redirectUri: REDIRECT,
      request,
      now: () => NOW,
    }),
  };
}

const read = (url: string) =>
  Response.json(url.endsWith("/preferences") ? PREFERENCES : COMPANY);

const credentials = {
  accessToken: "access-secret",
  refreshToken: "refresh-secret",
  accessExpiresAt: new Date(NOW),
  refreshExpiresAt: new Date(NOW),
  refreshHardExpiresAt: null,
};

describe("QuickBooks Online as an accounting provider", () => {
  it("sends the person to Intuit with the accounting scope alone, and no secret", () => {
    const { provider } = quickBooks(read);
    const url = new URL(provider.authorizationUrl("the-state"));
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://appcenter.intuit.com/connect/oauth2",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "client",
      response_type: "code",
      scope: "com.intuit.quickbooks.accounting",
      redirect_uri: REDIRECT,
      state: "the-state",
    });
  });

  it("exchanges the code once, in the body, and keeps when each credential ends", async () => {
    const { provider, request } = quickBooks(() => Response.json(TOKENS));
    await expect(provider.exchange("one-code")).resolves.toEqual({
      accessToken: "access-secret",
      refreshToken: "refresh-secret",
      accessExpiresAt: new Date(NOW + 3_600_000),
      refreshExpiresAt: new Date(NOW + 8_726_400_000),
      refreshHardExpiresAt: new Date(NOW + 157_680_000_000),
    });
    expect(request).toHaveBeenCalledOnce();

    const [url, init] = request.mock.calls[0] ?? [];
    const sent = new Request(url ?? "", init);
    expect(sent.url).toBe(
      "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
    );
    expect(sent.headers.get("authorization")).toBe(
      `Basic ${btoa("client:client-secret")}`,
    );
    expect(Object.fromEntries(new URLSearchParams(await sent.text()))).toEqual({
      grant_type: "authorization_code",
      code: "one-code",
      redirect_uri: REDIRECT,
    });
    expect(init?.redirect).toBe("error");
    expect(init?.cache).toBe("no-store");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ["production", "https://quickbooks.api.intuit.com"],
    ["sandbox", "https://sandbox-quickbooks.api.intuit.com"],
  ] as const)(
    "reads exactly the returned company from the %s address",
    async (environment, origin) => {
      const { provider, request } = quickBooks(read, environment);
      await expect(
        provider.readCompany(credentials, "9130347"),
      ).resolves.toEqual({
        id: "9130347",
        name: "Quiet Org",
        country: "US",
        currency: "USD",
      });
      expect(request.mock.calls.map(([url]) => url)).toEqual([
        `${origin}/v3/company/9130347/companyinfo/9130347`,
        `${origin}/v3/company/9130347/preferences`,
      ]);
    },
  );

  it("doesn't guess a country or a currency that QuickBooks didn't give", async () => {
    const { provider } = quickBooks((url) =>
      Response.json(
        url.endsWith("/preferences")
          ? { Preferences: {} }
          : { CompanyInfo: { CompanyName: "Quiet Org" } },
      ),
    );

    await expect(
      provider.readCompany(credentials, "9130347"),
    ).resolves.toMatchObject({ country: null, currency: null });
  });

  it.each([
    [
      "can't be reached",
      () => Promise.reject(new TypeError("one-code access-secret")),
    ],
    [
      "refuses",
      () => Response.json({ error: "one-code access-secret" }, { status: 400 }),
    ],
    ["answers with a page", () => new Response("<p>access-secret</p>")],
    [
      "leaves out when a credential ends",
      () => Response.json({ ...TOKENS, expires_in: undefined }),
    ],
  ])(
    "fails without repeating what was sent when Intuit %s",
    async (_label, answer) => {
      const { provider, request } = quickBooks(answer);

      const failure: unknown = await provider
        .exchange("one-code")
        .catch((error: unknown) => error);

      if (!(failure instanceof ProviderRequestError)) {
        throw new TypeError("Expected the provider's own error");
      }

      expect(
        `${failure.message} ${failure.stack} ${JSON.stringify(failure)}`,
      ).not.toMatch(/one-code|access-secret|refresh-secret|client-secret/u);
      expect(failure.cause).toBeUndefined();
      expect(request).toHaveBeenCalledOnce();
    },
  );
});
