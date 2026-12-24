import { randomBytes, randomUUID } from "node:crypto";

import { createXeroProvider } from "../../../../packages/api/src/admin/accounting/xero";

export const XERO_CLIENT_ID = "FAKEXEROCLIENT";

const CLIENT_SECRET = "fake-xero-secret-never-stored";

export const XERO_REDIRECT_URI =
  "https://admin.example.test/api/admin/accounting/connection/xero/callback";

interface Organization {
  name: string;
  country?: string;
  currency?: string;
  demo?: boolean;
  type?: "ORGANISATION" | "PRACTICE";
}

interface Allowed {
  event: string;
  login: string;
}

type XeroTrouble =
  | "lost_answer"
  | "refuses_code"
  | "no_connections"
  | "organization_down"
  | "unreadable";

export function createFakeXero(
  environment: "production" | "sandbox" = "production",
) {
  const organizations = new Map<string, Organization>();

  const connections = new Map<
    string,
    { id: string; event: string; login: string; tenant: string }
  >();

  const codes = new Map<string, Allowed>();
  const tokens = new Map<string, Allowed>();
  const secrets = new Set<string>([CLIENT_SECRET]);
  const calls: string[] = [];
  let trouble: XeroTrouble | null = null;
  let issuedSeconds = Math.floor(Date.now() / 1000) - 120;

  const secret = (kind: string) => {
    const value = `${kind}-${randomBytes(18).toString("hex")}`;
    secrets.add(value);

    return value;
  };

  const tokenFor = ({ event, login }: Allowed) => {
    const token = [
      { alg: "RS256" },
      {
        iss: "https://identity.xero.com",
        client_id: XERO_CLIENT_ID,
        xero_userid: login,
        authentication_event_id: event,
        nbf: issuedSeconds,
        scope: ["accounting.settings.read", "offline_access"],
      },
      secret("signature"),
    ]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .join(".");

    secrets.add(token);

    return token;
  };

  const exchange = (request: Request, body: URLSearchParams) => {
    const code = body.get("code") ?? "";
    const allowed = codes.get(code);
    codes.delete(code);

    if (trouble === "lost_answer") {
      throw new TypeError("fetch failed");
    }

    if (
      trouble === "refuses_code" ||
      !allowed ||
      body.get("grant_type") !== "authorization_code" ||
      body.get("redirect_uri") !== XERO_REDIRECT_URI ||
      request.headers.get("authorization") !==
        `Basic ${Buffer.from(`${XERO_CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`
    ) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }

    if (trouble === "unreadable") {
      return new Response("<html>Sorry</html>");
    }

    for (const [token, { login }] of tokens) {
      if (login === allowed.login) {
        tokens.delete(token);
      }
    }

    issuedSeconds += 1;
    const token = tokenFor(allowed);
    tokens.set(token, allowed);

    return Response.json({
      access_token: token,
      refresh_token: secret("refresh"),
      token_type: "Bearer",
      expires_in: 1800,
      scope: "offline_access accounting.settings.read",
    });
  };

  const listConnections = ({ login }: Allowed, event: string | null) =>
    trouble === "no_connections"
      ? new Response(null, { status: 503 })
      : Response.json(
          [...connections.values()].flatMap((connection) =>
            connection.login === login &&
            (event === null || connection.event === event)
              ? [
                  {
                    id: connection.id,
                    authEventId: connection.event,
                    tenantId: connection.tenant,
                    tenantType:
                      organizations.get(connection.tenant)?.type ??
                      "ORGANISATION",
                    tenantName: null,
                  },
                ]
              : [],
          ),
        );

  const readOrganisation = ({ login }: Allowed, tenant: string) => {
    const found = organizations.get(tenant);

    if (trouble === "organization_down") {
      return new Response(null, { status: 503 });
    }

    return found &&
      found.type !== "PRACTICE" &&
      connections.has(`${login} ${tenant}`)
      ? Response.json({
          Organisations: [
            {
              Name: found.name,
              CountryCode: found.country ?? "NZ",
              BaseCurrency: found.currency ?? "NZD",
              IsDemoCompany: found.demo ?? environment === "sandbox",
            },
          ],
        })
      : new Response(null, { status: 403 });
  };

  const request: typeof fetch = async (input, init) => {
    const asked = new Request(input, init);
    const url = new URL(asked.url);
    calls.push(`${asked.method} ${url.host}${url.pathname}`);

    if (url.host === "identity.xero.com") {
      return exchange(asked, new URLSearchParams(await asked.text()));
    }

    if (url.host !== "api.xero.com" || asked.method !== "GET") {
      throw new Error(`Unexpected call to ${url.host}`);
    }

    const allowed = tokens.get(
      asked.headers.get("authorization")?.replace("Bearer ", "") ?? "",
    );

    if (!allowed) {
      return new Response(null, { status: 401 });
    }

    return url.pathname === "/connections"
      ? listConnections(allowed, url.searchParams.get("authEventId"))
      : readOrganisation(allowed, asked.headers.get("xero-tenant-id") ?? "");
  };

  return {
    calls,
    secrets,
    organizations,
    provider: createXeroProvider({
      clientId: XERO_CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      environment,
      redirectUri: XERO_REDIRECT_URI,
      request,
    }),
    addLogin() {
      const login = randomUUID();
      secrets.add(login);

      return login;
    },
    addOrganization(organization: Organization) {
      const tenant = randomUUID();
      organizations.set(tenant, organization);

      return tenant;
    },
    allow(authorizationUrl: string, login: string, tenants: string[]) {
      const state = new URL(authorizationUrl).searchParams.get("state") ?? "";
      const event = randomUUID();
      const code = secret("code");
      secrets.add(state);
      codes.set(code, { event, login });

      for (const tenant of tenants) {
        const key = `${login} ${tenant}`;
        const id = connections.get(key)?.id ?? randomUUID();
        connections.set(key, { id, event, login, tenant });
      }

      return { state, code };
    },
    takeAway(login: string, tenant: string) {
      connections.delete(`${login} ${tenant}`);
    },
    connectionId: (login: string, tenant: string) =>
      connections.get(`${login} ${tenant}`)?.id,
    breakWith(next: XeroTrouble | null) {
      trouble = next;
    },
  };
}

export type FakeXero = ReturnType<typeof createFakeXero>;
