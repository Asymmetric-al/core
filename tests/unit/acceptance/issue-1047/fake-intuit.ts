import { randomBytes, randomUUID } from "node:crypto";

import { createQuickBooksProvider } from "../../../../packages/api/src/admin/accounting/quickbooks";

export const CLIENT_ID = "fake-client";

export const CLIENT_SECRET = "fake-client-secret-never-stored";

export const REDIRECT_URI =
  "https://admin.example.test/api/admin/accounting/connection/quickbooks/callback";

interface Company {
  name: string;
  country?: string;
  currency?: string;
}

type Trouble = "lost_answer" | "refuses_code" | "company_down" | "unreadable";

export function createFakeIntuit(
  environment: "production" | "sandbox" = "production",
) {
  const companies = new Map<string, Company>();
  const codes = new Map<string, string>();
  const tokens = new Map<string, string>();
  const secrets = new Set<string>([CLIENT_SECRET]);
  const calls: string[] = [];
  let trouble: Trouble | null = null;

  const secret = (kind: string) => {
    const value = `${kind}-${randomBytes(18).toString("hex")}`;
    secrets.add(value);

    return value;
  };

  const exchange = (request: Request, body: URLSearchParams) => {
    const code = body.get("code") ?? "";
    const realm = codes.get(code);
    codes.delete(code);

    if (trouble === "lost_answer") {
      throw new TypeError("fetch failed");
    }

    if (
      trouble === "refuses_code" ||
      realm === undefined ||
      body.get("grant_type") !== "authorization_code" ||
      body.get("redirect_uri") !== REDIRECT_URI ||
      request.headers.get("authorization") !==
        `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`
    ) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }

    if (trouble === "unreadable") {
      return new Response("<html>Sorry</html>");
    }

    const accessToken = secret("access");
    tokens.set(accessToken, realm);

    return Response.json({
      access_token: accessToken,
      refresh_token: secret("refresh"),
      token_type: "bearer",
      expires_in: 3600,
      x_refresh_token_expires_in: 8_726_400,
      x_refresh_token_hard_expires_in: 157_680_000,
    });
  };

  const readCompany = (request: Request, url: URL) => {
    const [realm = "", resource] = url.pathname.split("/").slice(3);

    const allowed = tokens.get(
      request.headers.get("authorization")?.replace("Bearer ", "") ?? "",
    );

    const company = companies.get(realm);

    if (trouble === "company_down") {
      return new Response(null, { status: 503 });
    }

    if (allowed !== realm || !company) {
      return Response.json({ fault: {} }, { status: 403 });
    }

    return resource === "preferences"
      ? Response.json({
          Preferences: {
            CurrencyPrefs: {
              HomeCurrency: { value: company.currency ?? "USD" },
            },
          },
        })
      : Response.json({
          CompanyInfo: {
            CompanyName: company.name,
            Country: company.country ?? "US",
          },
        });
  };

  const request: typeof fetch = async (input, init) => {
    const asked = new Request(input, init);
    const url = new URL(asked.url);
    calls.push(`${asked.method} ${url.host}${url.pathname}`);

    if (url.host === "oauth.platform.intuit.com") {
      return exchange(asked, new URLSearchParams(await asked.text()));
    }

    const host =
      environment === "production"
        ? "quickbooks.api.intuit.com"
        : "sandbox-quickbooks.api.intuit.com";

    if (url.host !== host) {
      throw new Error(`Unexpected call to ${url.host}`);
    }

    return readCompany(asked, url);
  };

  return {
    calls,
    secrets,
    provider: createQuickBooksProvider({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      environment,
      redirectUri: REDIRECT_URI,
      request,
    }),
    addCompany(company: Company) {
      const realm = String(
        BigInt(`0x${randomUUID().replaceAll("-", "").slice(0, 14)}`),
      ).padStart(16, "9");

      companies.set(realm, company);

      return realm;
    },
    allow(authorizationUrl: string, realm: string) {
      const state = new URL(authorizationUrl).searchParams.get("state") ?? "";
      const code = secret("code");
      secrets.add(state);
      codes.set(code, realm);

      return { state, code, realmId: realm };
    },
    breakWith(next: Trouble | null) {
      trouble = next;
    },
  };
}

export type FakeIntuit = ReturnType<typeof createFakeIntuit>;
