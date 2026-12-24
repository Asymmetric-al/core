import { describe, expect, it, vi } from "vitest";

import { ProviderRequestError } from "../../../../../packages/api/src/admin/accounting/provider";
import { createXeroProvider } from "../../../../../packages/api/src/admin/accounting/xero";

const REDIRECT = "https://admin.example.test/callback";
const NOW = Date.parse("2026-12-24T10:00:00Z");
const LOGIN = "1a2b3c4d-0000-4000-8000-000000000001";
const EVENT = "1a2b3c4d-0000-4000-8000-000000000002";
const HOPE = "1a2b3c4d-0000-4000-8000-00000000000a";
const PEACE = "1a2b3c4d-0000-4000-8000-00000000000b";
const LINK = "1a2b3c4d-0000-4000-8000-0000000000f1";

const CLAIMS = {
  iss: "https://identity.xero.com",
  client_id: "CLIENT",
  xero_userid: LOGIN,
  authentication_event_id: EVENT,
  nbf: NOW / 1000,
  scope: ["accounting.settings.read", "offline_access"],
};

const tokenOf = (
  claims: Record<string, number | string | string[] | undefined>,
) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;

const TOKENS = {
  access_token: "access-secret",
  refresh_token: "refresh-secret",
  token_type: "Bearer",
  expires_in: 1800,
};

const credentialsWith = (accessToken: string) => ({
  accessToken,
  refreshToken: "refresh-secret",
  accessExpiresAt: new Date(NOW),
  refreshExpiresAt: new Date(NOW),
  refreshHardExpiresAt: null,
});

function xero(
  answer: (request: Request) => Response | Promise<Response>,
  environment: "production" | "sandbox" = "production",
) {
  const request = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) =>
      await answer(new Request(input, init)),
  );

  return {
    request,
    provider: createXeroProvider({
      clientId: "client",
      clientSecret: "client-secret",
      environment,
      redirectUri: REDIRECT,
      request,
      now: () => NOW,
    }),
  };
}

const connection = (tenantId: string, extra = {}) => ({
  id: LINK,
  tenantId,
  tenantType: "ORGANISATION",
  tenantName: null,
  ...extra,
});

const organisation = (extra = {}) => ({
  Organisations: [
    {
      Name: " Hope Mission ",
      CountryCode: "NZ",
      BaseCurrency: "NZD",
      IsDemoCompany: false,
      ...extra,
    },
  ],
});

describe("Xero as an accounting provider", () => {
  it("sends the person to Xero with the two scopes alone, and no secret", () => {
    const { provider } = xero(() => Response.json({}));
    const url = new URL(provider.authorizationUrl("the-state"));
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://login.xero.com/identity/connect/authorize",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "client",
      response_type: "code",
      scope: "offline_access accounting.settings.read",
      redirect_uri: REDIRECT,
      state: "the-state",
    });
  });

  it("exchanges the code once, in the body, and keeps when each credential ends", async () => {
    const { provider, request } = xero(() => Response.json(TOKENS));
    await expect(provider.exchange("one-code")).resolves.toEqual({
      accessToken: "access-secret",
      refreshToken: "refresh-secret",
      accessExpiresAt: new Date("2026-12-24T10:30:00Z"),
      refreshExpiresAt: new Date("2027-02-22T10:00:00Z"),
      refreshHardExpiresAt: null,
    });
    expect(request).toHaveBeenCalledOnce();

    const [url, init] = request.mock.calls[0] ?? [];
    const sent = new Request(url ?? "", init);
    expect(sent.url).toBe("https://identity.xero.com/connect/token");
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

  it("reads who signed in, and in which sign-in, from the access token", () => {
    const { provider } = xero(() => Response.json({}));
    expect(
      provider.readLogin(
        credentialsWith(
          tokenOf({ ...CLAIMS, xero_userid: LOGIN.toUpperCase() }),
        ),
      ),
    ).toEqual({ id: LOGIN, eventId: EVENT, issuedAt: new Date(NOW) });
  });

  it.each([
    ["is no token", "access-secret"],
    ["holds no claims", "a.b.c"],
    ["comes from someone else", tokenOf({ ...CLAIMS, iss: "https://x.test" })],
    ["is for another app", tokenOf({ ...CLAIMS, client_id: "other" })],
    ["names no login", tokenOf({ ...CLAIMS, xero_userid: undefined })],
    [
      "names no sign-in",
      tokenOf({ ...CLAIMS, authentication_event_id: undefined }),
    ],
    ["doesn't say when it was issued", tokenOf({ ...CLAIMS, nbf: undefined })],
    [
      "was issued more than five minutes ago",
      tokenOf({ ...CLAIMS, nbf: NOW / 1000 - 301 }),
    ],
    [
      "is issued more than five minutes ahead",
      tokenOf({ ...CLAIMS, nbf: NOW / 1000 + 301 }),
    ],
    [
      "lacks the right to stay signed in",
      tokenOf({ ...CLAIMS, scope: ["accounting.settings.read"] }),
    ],
  ])(
    "refuses an access token that %s, without repeating it",
    (_label, token) => {
      const { provider } = xero(() => Response.json({}));

      const read = () => provider.readLogin(credentialsWith(token));

      expect(read).toThrow(ProviderRequestError);
      expect(read).not.toThrow(token);
    },
  );

  it("reads exactly the organizations of the sign-in, and which IDs the login reaches in all", async () => {
    const { provider, request } = xero((asked) => {
      const url = new URL(asked.url);

      if (url.pathname !== "/connections") {
        return Response.json(organisation());
      }

      return Response.json(
        url.searchParams.has("authEventId")
          ? [
              connection(HOPE.toUpperCase()),
              connection(PEACE, { tenantType: "PRACTICE" }),
            ]
          : [connection(HOPE), connection(PEACE)],
      );
    });

    await expect(
      provider.readOrganizations(credentialsWith("access-secret"), {
        id: LOGIN,
        eventId: EVENT,
        issuedAt: new Date(NOW),
      }),
    ).resolves.toEqual({
      organizations: [
        {
          id: HOPE,
          connectionId: LINK,
          name: "Hope Mission",
          country: "NZ",
          currency: "NZD",
        },
      ],
      reachableIds: [HOPE, PEACE],
    });

    const sent = request.mock.calls.map(([url, init]) => {
      const asked = new Request(url, init);
      expect(asked.method).toBe("GET");
      expect(asked.headers.get("authorization")).toBe("Bearer access-secret");

      return [asked.url, asked.headers.get("xero-tenant-id")];
    });

    expect(sent).toEqual([
      [`https://api.xero.com/connections?authEventId=${EVENT}`, null],
      ["https://api.xero.com/connections", null],
      ["https://api.xero.com/api.xro/2.0/Organisation", HOPE],
    ]);
  });

  it.each([
    ["production", true, 0],
    ["production", false, 1],
    ["sandbox", true, 1],
    ["sandbox", false, 0],
  ] as const)(
    "in %s, with a demo company %s, offers %i",
    async (environment, demo, offered) => {
      const { provider } = xero(
        (asked) =>
          Response.json(
            asked.url.includes("/connections")
              ? [connection(HOPE)]
              : organisation({ IsDemoCompany: demo }),
          ),
        environment,
      );

      const read = await provider.readOrganizations(
        credentialsWith("access-secret"),
        { id: LOGIN, eventId: EVENT, issuedAt: new Date(NOW) },
      );

      expect(read === "too_many" ? read : read.organizations).toHaveLength(
        offered,
      );
    },
  );

  it("doesn't guess a country or a currency that Xero didn't give", async () => {
    const { provider } = xero((asked) =>
      Response.json(
        asked.url.includes("/connections")
          ? [connection(HOPE)]
          : organisation({ CountryCode: undefined, BaseCurrency: undefined }),
      ),
    );

    await expect(
      provider.readOrganizations(credentialsWith("access-secret"), {
        id: LOGIN,
        eventId: EVENT,
        issuedAt: new Date(NOW),
      }),
    ).resolves.toMatchObject({
      organizations: [{ country: null, currency: null }],
    });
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
  ])(
    "fails without repeating what was sent when Xero %s",
    async (_label, answer) => {
      const { provider } = xero(answer);

      const failures: unknown[] = await Promise.all(
        [
          provider.exchange("one-code"),
          provider.readOrganizations(credentialsWith("access-secret"), {
            id: LOGIN,
            eventId: EVENT,
            issuedAt: new Date(NOW),
          }),
        ].map(async (asked) => {
          try {
            return await asked;
          } catch (error) {
            return error;
          }
        }),
      );

      for (const failure of failures) {
        if (!(failure instanceof ProviderRequestError)) {
          throw new TypeError("Expected the provider's own error");
        }

        expect(
          `${failure.message} ${failure.stack} ${JSON.stringify(failure)}`,
        ).not.toMatch(/one-code|access-secret|refresh-secret|client-secret/u);
        expect(failure.cause).toBeUndefined();
      }
    },
  );
});
