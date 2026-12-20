import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  BasePayload,
  buildConfig,
  JWT_AUTH_VERSION,
  JWTAuthentication,
  jwtSign,
} from "../../../apps/admin/node_modules/payload/dist/index.js";

import { buildEncryptionKeyring } from "../../../apps/admin/node_modules/payload/dist/auth/crypto.js";
import { postgresAdapter } from "../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";

const secret = "public-v4-compatibility-test-secret";

const userFields = {
  id: 1,
  collection: "cms-users",
  email: "compatibility@example.invalid",
};

function previousFormatToken(authVersion?: number) {
  type Header = { alg: string; typ: string; authVersion?: number };

  type Claims = typeof userFields & { iat: number; exp: number };

  const encode = (value: Header | Claims) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");

  const now = Math.floor(Date.now() / 1000);

  const header: Header = {
    alg: "HS256",
    typ: "JWT",
  };

  if (authVersion !== undefined) {
    header.authVersion = authVersion;
  }

  const signingInput = `${encode(header)}.${encode({
    ...userFields,
    iat: now,
    exp: now + 60,
  })}`;

  const signature = createHmac("sha256", secret)
    .update(signingInput)
    .digest("base64url");

  return `${signingInput}.${signature}`;
}

async function authenticationFixture(disableLocalStrategy = false) {
  const payload = new BasePayload();
  payload.config = await buildConfig({
    secret,
    db: postgresAdapter({ pool: {} }),
    admin: { user: "cms-users" },
    auth: { jwtOrder: ["Bearer"] },
    cookiePrefix: "payload",
    csrf: [],
    collections: [
      {
        slug: "cms-users",
        fields: [],
        auth: {
          depth: 0,
          disableLocalStrategy,
          useSessions: false,
          verify: false,
        },
      },
    ],
  });

  const collection = payload.config.collections.find(
    ({ slug }) => slug === "cms-users",
  );

  if (!collection) {
    throw new Error("Missing cms-users collection");
  }

  payload.collections = { "cms-users": { config: collection } };
  const keyring = buildEncryptionKeyring([secret]);
  keyring.active.legacyKey = secret;
  payload.encryptionKeyring = keyring;

  const findByID = vi
    .spyOn(payload, "findByID")
    .mockImplementation(async () => ({ ...userFields }));

  const authenticate = (token: string) =>
    JWTAuthentication({
      payload,
      headers: new Headers({
        Authorization: `Bearer ${token}`,
        DisableAutologin: "true",
      }),
    });

  return { authenticate, findByID };
}

describe("public Payload JWT compatibility", () => {
  it("rejects a correctly signed legacy token before reading an identity", async () => {
    const fixture = await authenticationFixture();
    await expect(fixture.authenticate(previousFormatToken())).resolves.toEqual({
      user: null,
    });
    expect(fixture.findByID).not.toHaveBeenCalled();
  });

  it("rejects an unsupported protected authentication version", async () => {
    const fixture = await authenticationFixture();
    await expect(
      fixture.authenticate(previousFormatToken(JWT_AUTH_VERSION + 1)),
    ).resolves.toEqual({ user: null });
    expect(fixture.findByID).not.toHaveBeenCalled();
  });

  it("authenticates the public SDK token when a local strategy is enabled", async () => {
    const fixture = await authenticationFixture();

    const { token } = await jwtSign({
      fieldsToSign: userFields,
      secret,
      tokenExpiration: 60,
    });

    const encodedHeader = token.split(".")[0];

    if (!encodedHeader) {
      throw new Error("The SDK returned an empty JWT header");
    }

    const header: unknown = JSON.parse(
      Buffer.from(encodedHeader, "base64url").toString("utf-8"),
    );

    expect(header).toEqual(
      expect.objectContaining({ authVersion: JWT_AUTH_VERSION }),
    );
    await expect(fixture.authenticate(token)).resolves.toEqual({
      user: { ...userFields, _strategy: "local-jwt" },
    });
    expect(fixture.findByID).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 1, collection: "cms-users" }),
    );
  });

  it("keeps even a current JWT from bypassing Core's disabled local strategy", async () => {
    const fixture = await authenticationFixture(true);

    const { token } = await jwtSign({
      fieldsToSign: userFields,
      secret,
      tokenExpiration: 60,
    });

    await expect(fixture.authenticate(token)).resolves.toEqual({ user: null });
    expect(fixture.findByID).not.toHaveBeenCalled();
  });
});
