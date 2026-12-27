import { z } from "zod";

import {
  MOST_ORGANIZATIONS,
  ProviderRequestError,
  answerOf,
  providerRequest,
} from "./provider";
import type {
  OrganizationsProvider,
  ProviderCredentials,
  ProviderOrganization,
  ProviderOrganizations,
} from "./provider";

const AUTHORIZE_URL = "https://login.xero.com/identity/connect/authorize";

const TOKEN_URL = "https://identity.xero.com/connect/token";

const CONNECTIONS_URL = "https://api.xero.com/connections";

const ORGANISATION_URL = "https://api.xero.com/api.xro/2.0/Organisation";

const SCOPES = ["offline_access", "accounting.settings.read"];

const REFRESH_DAYS = 60;

const CLOCK_DIFFERENCE_MS = 5 * 60_000;

const xeroId = z.guid().toLowerCase();

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  token_type: z.string().regex(/^bearer$/iu),
  expires_in: z.number().int().positive(),
});

const connectionsSchema = z.array(
  z.object({ id: xeroId, tenantId: xeroId, tenantType: z.string() }),
);

const organisationSchema = z.object({
  Organisations: z.tuple([
    z.object({
      Name: z.string().trim().min(1),
      CountryCode: z.string().trim().min(1).nullish(),
      BaseCurrency: z
        .string()
        .regex(/^[A-Z]{3}$/u)
        .nullish(),
      IsDemoCompany: z.boolean(),
    }),
  ]),
});

const claimsSchema = (clientId: string, now: () => number) =>
  z.object({
    iss: z.literal("https://identity.xero.com"),
    client_id: z
      .string()
      .refine((id) => id.toLowerCase() === clientId.toLowerCase()),
    xero_userid: xeroId,
    authentication_event_id: xeroId,
    nbf: z
      .number()
      .int()
      .transform((seconds) => seconds * 1000)
      .refine((at) => Math.abs(at - now()) <= CLOCK_DIFFERENCE_MS),
    scope: z
      .array(z.string())
      .refine((granted) => SCOPES.every((scope) => granted.includes(scope))),
  });

function claimsOf(token: string) {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf-8"),
    );

    return parsed;
  } catch {
    return null;
  }
}

export function createXeroProvider({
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
}): OrganizationsProvider {
  const send = providerRequest(request);
  const claims = claimsSchema(clientId, now);

  const read = async <Schema extends z.ZodType>(
    { accessToken }: ProviderCredentials,
    url: string,
    schema: Schema,
    headers: Record<string, string> = {},
  ) =>
    await answerOf(
      "company",
      schema,
      async () =>
        await send(url, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
            ...headers,
          },
        }),
    );

  return {
    provider: "xero",
    environment,
    clientId,
    scopes: SCOPES,

    authorizationUrl(state) {
      const url = new URL(AUTHORIZE_URL);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: SCOPES.join(" "),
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
            },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              code,
              redirect_uri: redirectUri,
            }).toString(),
          }),
      );

      return {
        accessToken: answer.access_token,
        refreshToken: answer.refresh_token,
        accessExpiresAt: new Date(askedAt + answer.expires_in * 1000),
        refreshExpiresAt: new Date(askedAt + REFRESH_DAYS * 86_400_000),
        refreshHardExpiresAt: null,
      };
    },

    readLogin({ accessToken }) {
      const token = claims.safeParse(claimsOf(accessToken));

      if (!token.success) {
        throw new ProviderRequestError("exchange", "unreadable");
      }

      return {
        id: token.data.xero_userid,
        eventId: token.data.authentication_event_id,
        issuedAt: new Date(token.data.nbf),
      };
    },

    async readOrganizations(
      credentials,
      { eventId },
    ): Promise<ProviderOrganizations | "too_many"> {
      const [allowed, reachable] = await Promise.all([
        read(
          credentials,
          `${CONNECTIONS_URL}?${new URLSearchParams({ authEventId: eventId })}`,
          connectionsSchema,
        ),
        read(credentials, CONNECTIONS_URL, connectionsSchema),
      ]);

      const chosen = allowed.filter(
        ({ tenantType }) => tenantType === "ORGANISATION",
      );

      if (chosen.length > MOST_ORGANIZATIONS) {
        return "too_many";
      }

      const organizations: ProviderOrganization[] = [];

      for (const { id: connectionId, tenantId } of chosen) {
        const {
          Organisations: [found],
        } = await read(credentials, ORGANISATION_URL, organisationSchema, {
          "xero-tenant-id": tenantId,
        });

        if (found.IsDemoCompany === (environment === "sandbox")) {
          organizations.push({
            id: tenantId,
            connectionId,
            name: found.Name,
            country: found.CountryCode ?? null,
            currency: found.BaseCurrency ?? null,
          });
        }
      }

      return {
        organizations,
        reachableIds: reachable.map(({ tenantId }) => tenantId),
      };
    },
  };
}
