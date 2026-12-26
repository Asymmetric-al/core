import { assert, describe, expect, it } from "vitest";

import {
  parseAuthorizeRequest,
  parseRevokeRequest,
  parseTokenRequest,
} from "../../../../../packages/api/src/agent-access/requests";
import {
  makeSecret,
  secretDigest,
} from "../../../../../packages/api/src/agent-access/secrets";

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CLIENT = "https://claude.ai/oauth/claude-code-client-metadata";
const RESOURCE = "https://www.hope.org/api/mcp";

type Fields = Record<string, string | undefined>;

function encoded(fields: Fields): string {
  return new URLSearchParams(
    Object.entries(fields).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  ).toString();
}

const authorize = {
  response_type: "code",
  client_id: CLIENT,
  redirect_uri: "http://127.0.0.1:5000/callback",
  code_challenge: CHALLENGE,
  code_challenge_method: "S256",
  resource: RESOURCE,
  scope: "accounting.view",
  state: "a state",
} satisfies Fields;

const code = makeSecret("code");
const refresh = makeSecret("refresh");
const access = makeSecret("access");

const exchange = {
  grant_type: "authorization_code",
  code: code.value,
  client_id: CLIENT,
  redirect_uri: "http://127.0.0.1:5000/callback",
  code_verifier: VERIFIER,
  resource: RESOURCE,
} satisfies Fields;

const renewal = {
  grant_type: "refresh_token",
  refresh_token: refresh.value,
  client_id: CLIENT,
  resource: RESOURCE,
} satisfies Fields;

function post(body: BodyInit, headers: Record<string, string> = {}): Request {
  return new Request("https://admin.example/oauth/token", {
    method: "POST",
    body,
    duplex: "half",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
  } as RequestInit);
}

describe("a request to authorize", () => {
  it("is read into checked values", () => {
    expect(parseAuthorizeRequest(`?${encoded(authorize)}`)).toEqual({
      ok: true,
      asked: {
        clientId: CLIENT,
        redirectUri: "http://127.0.0.1:5000/callback",
        challenge: CHALLENGE,
        host: "www.hope.org",
        capabilities: ["accounting.view"],
        state: "a state",
      },
    });
  });

  it.each([
    ["no response type", { response_type: undefined }, "invalid_request"],
    ["implicit", { response_type: "token" }, "unsupported_response_type"],
    ["no program", { client_id: undefined }, "invalid_request"],
    ["an unknown program", { client_id: "somebody" }, "invalid_client"],
    ["a program over http", { client_id: "http://a.org/x" }, "invalid_client"],
    ["no redirect", { redirect_uri: undefined }, "invalid_request"],
    ["an app's scheme", { redirect_uri: "cursor://a/b" }, "invalid_request"],
    ["no challenge", { code_challenge: undefined }, "invalid_request"],
    ["a wrong challenge", { code_challenge: "abc" }, "invalid_request"],
    ["no method", { code_challenge_method: undefined }, "invalid_request"],
    ["plain", { code_challenge_method: "plain" }, "invalid_request"],
    ["no resource", { resource: undefined }, "invalid_target"],
    ["a wrong resource", { resource: "https://a.org:1/" }, "invalid_target"],
    ["an unknown scope", { scope: "accounting.all" }, "invalid_scope"],
    ["a scope named by every object", { scope: "toString" }, "invalid_scope"],
    ["two spaces", { scope: "accounting.view  a" }, "invalid_scope"],
    ["a long state", { state: "s".repeat(1025) }, "invalid_request"],
    ["a control sign in the state", { state: "a\u0000b" }, "invalid_request"],
  ])("is refused with %s", (_name, change, error) => {
    expect(parseAuthorizeRequest(encoded({ ...authorize, ...change }))).toEqual(
      { ok: false, error },
    );
  });

  it.each(Object.entries(authorize))(
    "is refused when %s comes twice",
    (name, value) => {
      const twice = `${encoded(authorize)}&${encoded({ [name]: value })}`;

      expect(parseAuthorizeRequest(twice)).toEqual({
        ok: false,
        error: "invalid_request",
      });
    },
  );

  it("is refused above 8 KB", () => {
    const long = encoded({ ...authorize, other: "x".repeat(8192) });

    expect(parseAuthorizeRequest(long)).toEqual({
      ok: false,
      error: "invalid_request",
    });
  });

  it("takes a state of 1,024 characters", () => {
    const state = "s".repeat(1024);

    expect(
      parseAuthorizeRequest(encoded({ ...authorize, state })),
    ).toMatchObject({ ok: true, asked: { state } });
  });

  it("holds asym to the addresses it is known by", () => {
    const asym = { ...authorize, client_id: "asym" };

    expect(parseAuthorizeRequest(encoded(asym)).ok).toBe(true);
    expect(
      parseAuthorizeRequest(
        encoded({ ...asym, redirect_uri: "https://a.example/callback" }),
      ),
    ).toEqual({ ok: false, error: "invalid_request" });
  });

  it.each([
    ["nothing", undefined, []],
    ["an empty scope", "", []],
    ["offline_access alone", "offline_access", []],
    [
      "offline_access too",
      "accounting.view offline_access",
      ["accounting.view"],
    ],
    ["a name twice", "accounting.view accounting.view", ["accounting.view"]],
  ])("asks for rights: %s", (_name, scope, capabilities) => {
    const parsed = parseAuthorizeRequest(encoded({ ...authorize, scope }));

    assert(parsed.ok);
    expect(parsed.asked.capabilities).toEqual(capabilities);
  });

  it("may leave out the state, and unknown fields don't matter", () => {
    const parsed = parseAuthorizeRequest(
      encoded({ ...authorize, state: undefined, prompt: "consent" }),
    );

    assert(parsed.ok);
    expect(parsed.asked.state).toBeNull();
  });
});

describe("a request for tokens", () => {
  it("exchanges a code and never hands on the raw values", async () => {
    const parsed = await parseTokenRequest(post(encoded(exchange)));

    expect(parsed).toEqual({
      ok: true,
      asked: {
        grant: "code",
        digest: code.digest,
        clientId: CLIENT,
        redirectUri: "http://127.0.0.1:5000/callback",
        challenge: CHALLENGE,
        host: "www.hope.org",
      },
      shown: { kind: "code", digest: code.digest },
    });
    expect(JSON.stringify(parsed)).not.toContain(code.value);
    expect(JSON.stringify(parsed)).not.toContain(VERIFIER);
  });

  it("renews with a refresh token", async () => {
    await expect(parseTokenRequest(post(encoded(renewal)))).resolves.toEqual({
      ok: true,
      asked: {
        grant: "refresh",
        digest: refresh.digest,
        clientId: CLIENT,
        host: "www.hope.org",
        capabilities: [],
      },
      shown: { kind: "refresh", digest: refresh.digest },
    });
  });

  it.each([
    ["no grant type", exchange, { grant_type: undefined }, "invalid_request"],
    [
      "client credentials",
      exchange,
      { grant_type: "client_credentials" },
      "unsupported_grant_type",
    ],
    [
      "password",
      exchange,
      { grant_type: "password" },
      "unsupported_grant_type",
    ],
    ["no code", exchange, { code: undefined }, "invalid_request"],
    ["a foreign code", exchange, { code: "abc" }, "invalid_grant"],
    ["no program", exchange, { client_id: undefined }, "invalid_request"],
    ["a wrong program", exchange, { client_id: "abc" }, "invalid_client"],
    ["no redirect", exchange, { redirect_uri: undefined }, "invalid_request"],
    [
      "a redirect with a zero byte",
      exchange,
      { redirect_uri: "http://127.0.0.1:5000/callback\u0000" },
      "invalid_request",
    ],
    ["no verifier", exchange, { code_verifier: undefined }, "invalid_request"],
    ["a short verifier", exchange, { code_verifier: "abc" }, "invalid_request"],
    ["no resource", exchange, { resource: undefined }, "invalid_target"],
    ["a secret", exchange, { client_secret: "abc" }, "invalid_client"],
    ["a signed proof", exchange, { client_assertion: "abc" }, "invalid_client"],
    ["no token", renewal, { refresh_token: undefined }, "invalid_request"],
    [
      "an access token",
      renewal,
      { refresh_token: access.value },
      "invalid_grant",
    ],
    ["no resource", renewal, { resource: undefined }, "invalid_target"],
    ["an unknown scope", renewal, { scope: "all" }, "invalid_scope"],
  ])("is refused with %s", async (_name, fields, change, error) => {
    await expect(
      parseTokenRequest(post(encoded({ ...fields, ...change }))),
    ).resolves.toMatchObject({ ok: false, error });
  });

  it("still names a shown code or refresh token when something else is wrong", async () => {
    const wrong = [
      { resource: "https://a.org:1/" },
      { resource: undefined },
      { client_id: "abc" },
      { client_secret: "abc" },
    ];

    for (const change of wrong) {
      await expect(
        parseTokenRequest(post(encoded({ ...renewal, ...change }))),
      ).resolves.toMatchObject({
        ok: false,
        shown: { kind: "refresh", digest: refresh.digest },
      });
      await expect(
        parseTokenRequest(post(encoded({ ...exchange, ...change }))),
      ).resolves.toMatchObject({
        ok: false,
        shown: { kind: "code", digest: code.digest },
      });
    }

    await expect(
      parseTokenRequest(
        post(`${encoded(renewal)}&${encoded({ resource: RESOURCE })}`),
      ),
    ).resolves.toEqual({
      ok: false,
      error: "invalid_request",
      shown: { kind: "refresh", digest: refresh.digest },
    });
  });

  it.each([
    [
      "a refresh token without a grant type",
      encoded({ ...renewal, grant_type: undefined }),
      "invalid_request",
      { kind: "refresh", digest: refresh.digest },
    ],
    [
      "a code without a grant type",
      encoded({ ...exchange, grant_type: undefined }),
      "invalid_request",
      { kind: "code", digest: code.digest },
    ],
    [
      "a refresh token with the grant type twice",
      `${encoded(renewal)}&grant_type=refresh_token`,
      "invalid_request",
      { kind: "refresh", digest: refresh.digest },
    ],
    [
      "a refresh token with two grant types",
      `${encoded(renewal)}&grant_type=authorization_code`,
      "invalid_request",
      { kind: "refresh", digest: refresh.digest },
    ],
    [
      "a refresh token with a grant type in capitals",
      encoded({ ...renewal, grant_type: "Refresh_Token" }),
      "unsupported_grant_type",
      { kind: "refresh", digest: refresh.digest },
    ],
    [
      "a refresh token sent as a code",
      encoded({ ...renewal, grant_type: "authorization_code" }),
      "invalid_request",
      { kind: "refresh", digest: refresh.digest },
    ],
    [
      "a code sent as a refresh token",
      encoded({ ...exchange, grant_type: "refresh_token" }),
      "invalid_request",
      { kind: "code", digest: code.digest },
    ],
    [
      "the same refresh token twice",
      `${encoded(renewal)}&${encoded({ refresh_token: refresh.value })}`,
      "invalid_request",
      { kind: "refresh", digest: refresh.digest },
    ],
    [
      "the same code twice",
      `${encoded(exchange)}&${encoded({ code: code.value })}`,
      "invalid_request",
      { kind: "code", digest: code.digest },
    ],
  ])("refuses and names %s", async (_name, body, error, shown) => {
    await expect(parseTokenRequest(post(body))).resolves.toEqual({
      ok: false,
      error,
      shown,
    });
  });

  it("goes by the grant type when a code and a refresh token are shown", async () => {
    const both = { code: code.value, refresh_token: refresh.value };

    await expect(
      parseTokenRequest(post(encoded({ ...exchange, ...both }))),
    ).resolves.toMatchObject({ ok: true, shown: { kind: "code" } });
    await expect(
      parseTokenRequest(post(encoded({ ...renewal, ...both }))),
    ).resolves.toMatchObject({ ok: true, shown: { kind: "refresh" } });
    await expect(
      parseTokenRequest(
        post(encoded({ ...exchange, ...both, grant_type: undefined })),
      ),
    ).resolves.toMatchObject({ ok: false, shown: null });
  });

  it("names no token when two are shown", async () => {
    const two = `${encoded(renewal)}&${encoded({ refresh_token: makeSecret("refresh").value })}`;

    await expect(parseTokenRequest(post(two))).resolves.toEqual({
      ok: false,
      error: "invalid_request",
      shown: null,
    });
  });

  it.each(
    [exchange, renewal].flatMap((fields) =>
      Object.entries(fields).map(
        ([name, value]) => [fields.grant_type, name, value, fields] as const,
      ),
    ),
  )(
    "is refused for %s when %s comes twice",
    async (_grant, name, value, fields) => {
      const twice = `${encoded(fields)}&${encoded({ [name]: value })}`;

      await expect(parseTokenRequest(post(twice))).resolves.toMatchObject({
        ok: false,
        error: "invalid_request",
      });
    },
  );

  it.each(["application/json", "multipart/form-data", "text/plain", ""])(
    "is refused as %s",
    async (type) => {
      await expect(
        parseTokenRequest(post(encoded(renewal), { "content-type": type })),
      ).resolves.toEqual({ ok: false, error: "invalid_request", shown: null });
    },
  );

  it("takes the form with a charset", async () => {
    const type = "Application/X-WWW-Form-Urlencoded; charset=UTF-8";

    const parsed = await parseTokenRequest(
      post(encoded(renewal), { "content-type": type }),
    );

    expect(parsed.ok).toBe(true);
  });

  it("is refused when compressed or with a password in the header", async () => {
    await expect(
      parseTokenRequest(post(encoded(renewal), { "content-encoding": "gzip" })),
    ).resolves.toMatchObject({ ok: false, error: "invalid_request" });
    await expect(
      parseTokenRequest(
        post(encoded(renewal), { authorization: "Basic YTpi" }),
      ),
    ).resolves.toEqual({
      ok: false,
      error: "invalid_client",
      shown: { kind: "refresh", digest: refresh.digest },
    });
  });

  it("stops reading above 8 KB, whatever the length header says", async () => {
    let sent = 0;

    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1024;
        controller.enqueue(new Uint8Array(1024).fill(97));

        if (sent > 1024 * 1024) {
          controller.close();
        }
      },
    });

    await expect(
      parseTokenRequest(post(endless, { "content-length": "10" })),
    ).resolves.toEqual({ ok: false, error: "invalid_request", shown: null });
    expect(sent).toBeLessThan(16 * 1024);
  });

  it("takes a body of 8,192 bytes and not one more", async () => {
    const start = `${encoded(renewal)}&other=`;

    await expect(
      parseTokenRequest(post(start.padEnd(8192, "x"))),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      parseTokenRequest(post(start.padEnd(8193, "x"))),
    ).resolves.toEqual({ ok: false, error: "invalid_request", shown: null });
  });

  it("refuses a body that breaks off", async () => {
    let pulls = 0;

    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;

        if (pulls === 1) {
          controller.enqueue(new TextEncoder().encode(encoded(renewal)));
        } else {
          controller.error(new Error("The connection broke off."));
        }
      },
    });

    await expect(parseTokenRequest(post(broken))).resolves.toEqual({
      ok: false,
      error: "invalid_request",
      shown: null,
    });
  });

  it("throws when Core has read the body before", async () => {
    const request = post(encoded(renewal));
    await request.text();

    await expect(parseTokenRequest(request)).rejects.toThrow(TypeError);
  });

  it("answers a request without a body", async () => {
    const empty = new Request("https://admin.example/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });

    await expect(parseTokenRequest(empty)).resolves.toEqual({
      ok: false,
      error: "invalid_request",
      shown: null,
    });
  });
});

describe("a request to end a connection", () => {
  it.each([
    ["access", access],
    ["refresh", refresh],
  ] as const)(
    "takes an %s token, whatever the hint says",
    async (_kind, made) => {
      await expect(
        parseRevokeRequest(
          post(
            encoded({
              token: made.value,
              client_id: CLIENT,
              token_type_hint: "nonsense",
            }),
          ),
        ),
      ).resolves.toEqual({
        ok: true,
        asked: { digest: made.digest, clientId: CLIENT },
      });
    },
  );

  it("answers a token it can't know like any unknown one", async () => {
    for (const token of ["abc", code.value]) {
      await expect(
        parseRevokeRequest(post(encoded({ token, client_id: CLIENT }))),
      ).resolves.toEqual({
        ok: true,
        asked: { digest: null, clientId: CLIENT },
      });
    }
  });

  it.each([
    ["no token", { client_id: CLIENT }, "invalid_request"],
    ["no program", { token: access.value }, "invalid_request"],
    [
      "a wrong program",
      { token: access.value, client_id: "a" },
      "invalid_client",
    ],
    [
      "a secret",
      { token: access.value, client_id: CLIENT, client_secret: "a" },
      "invalid_client",
    ],
  ])("is refused with %s", async (_name, fields, error) => {
    await expect(parseRevokeRequest(post(encoded(fields)))).resolves.toEqual({
      ok: false,
      error,
    });
  });

  it.each([
    ["the token", `token=${access.value}`],
    ["a secret", "client_secret=a&client_secret=b"],
  ])("is refused when %s comes twice", async (_name, more) => {
    const once = encoded({ token: access.value, client_id: CLIENT });

    await expect(parseRevokeRequest(post(`${once}&${more}`))).resolves.toEqual({
      ok: false,
      error: "invalid_request",
    });
  });
});

describe("the digest that leaves this module", () => {
  it("is the one a stored row holds", () => {
    expect(secretDigest("refresh", refresh.value)).toEqual(refresh.digest);
  });
});
