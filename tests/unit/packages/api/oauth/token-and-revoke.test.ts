import { createHash } from "node:crypto";
import { inspect } from "node:util";

import type { Json } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { POST as revoke } from "../../../../../packages/api/src/oauth/revoke";
import { POST as token } from "../../../../../packages/api/src/oauth/token";
import {
  ACCESS,
  CHALLENGE,
  CLIENT,
  CODE,
  CORE,
  REDIRECT,
  REFRESH,
  codeForm,
  posted,
  refreshForm,
} from "./program-requests";
import type { FormFields } from "./program-requests";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-agents-key");
});

type Reply = { status?: number; body: unknown } | Error;

const digest = (value: string) =>
  `\\x${createHash("sha256").update(value).digest("hex")}`;

const NOTHING = {
  p_client_id: null,
  p_address: null,
  p_access_digest: null,
};

const answered = z.object({
  access_token: z.string(),
  token_type: z.string(),
  expires_in: z.number(),
  refresh_token: z.string(),
  scope: z.string(),
});

const issued = (seconds: number): Reply => ({
  body: {
    outcome: "issued",
    scope: ["accounting.view"],
    access_expires_at: new Date(Date.now() + seconds * 1000).toISOString(),
  },
});

const refusal = (reason: string): Reply => ({
  body: { outcome: "agent_refused", reason },
});

const fails = (code: string): Reply => ({
  status: 500,
  body: { code, message: `failed with ${REFRESH}`, details: CODE, hint: "" },
});

const PAUSED = {
  status: 503,
  retryAfter: "5",
  body: {
    error: "temporarily_unavailable",
    error_description:
      "This connection can't be used right now. Try again later.",
  },
};

const OFF = {
  status: 503,
  retryAfter: "3600",
  body: {
    error: "temporarily_unavailable",
    error_description: "Agent connections are switched off. Try again later.",
  },
};

const said = async (answer: Response) => ({
  status: answer.status,
  retryAfter: answer.headers.get("retry-after"),
  body: z.unknown().parse(await answer.json()),
});

describe("AL-2898: the paths a program calls with its code and tokens", () => {
  const calls: [name: string, args: Record<string, Json>][] = [];
  const written: unknown[] = [];
  let reply: Reply = refusal("credential");

  beforeEach(() => {
    calls.splice(0);
    written.splice(0);
    reply = refusal("credential");
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", CORE);

    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...line) => {
        written.push(line);
      });
    }

    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const args = z
        .record(z.string(), z.json())
        .parse(await new Request(url, init).json());

      calls.push([String(url).split("/rpc/")[1] ?? "", args]);

      if (reply instanceof Error) {
        throw reply;
      }

      return Response.json(reply.body, { status: reply.status ?? 200 });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    const text = inspect(written, { depth: Infinity });

    for (const secret of [CODE, ACCESS, REFRESH]) {
      if (text.includes(secret) || text.includes(digest(secret))) {
        throw new Error("a secret or its digest was written to the log");
      }
    }
  });

  const ask = async (fields: FormFields, headers = {}) =>
    await token(posted("/oauth/token", fields, { headers }));

  it.each([
    [
      "a code",
      codeForm,
      "exchange_agent_code",
      {
        p_code_digest: digest(CODE),
        p_client_id: CLIENT,
        p_redirect_uri: REDIRECT,
        p_challenge: CHALLENGE,
        p_address: "give.example",
      },
      "p_refresh_digest",
    ],
    [
      "a refresh token",
      refreshForm,
      "exchange_agent_refresh",
      {
        p_refresh_digest: digest(REFRESH),
        p_client_id: CLIENT,
        p_address: "give.example",
      },
      "p_new_refresh_digest",
    ],
  ])(
    "gives new tokens for %s and keeps only their digests",
    async (_what, form, name, args, newRefresh) => {
      reply = issued(1800);
      const answer = await ask(form);
      expect(answer.status).toBe(200);
      expect(answer.headers.get("cache-control")).toBe("no-store");
      expect(answer.headers.get("pragma")).toBe("no-cache");
      const given = answered.parse(await answer.json());
      expect(given).toMatchObject({
        token_type: "Bearer",
        scope: "accounting.view",
      });
      expect(given.access_token).toMatch(/^asyma_[\w-]{43}$/);
      expect(given.refresh_token).toMatch(/^asymr_[\w-]{43}$/);
      expect(given.expires_in).toBeGreaterThan(1790);
      expect(given.expires_in).toBeLessThanOrEqual(1800);
      expect(calls).toEqual([
        [
          name,
          {
            ...args,
            p_access_digest: digest(given.access_token),
            [newRefresh]: digest(given.refresh_token),
          },
        ],
      ]);
    },
  );

  it.each<[string, Reply, object]>([
    [
      "a connection that is over",
      refusal("credential"),
      {
        status: 400,
        retryAfter: null,
        body: {
          error: "invalid_grant",
          error_description:
            "This connection is no longer valid. Connect again.",
        },
      },
    ],
    [
      "an agent without a usable right",
      refusal("right"),
      {
        status: 400,
        retryAfter: null,
        body: {
          error: "invalid_scope",
          error_description: "This agent can't use any of its rights now.",
        },
      },
    ],
    [
      "too many tries",
      {
        body: { outcome: "wait", because: "limit", retry_after_seconds: 1234 },
      },
      {
        status: 429,
        retryAfter: "1234",
        body: {
          error: "temporarily_unavailable",
          error_description:
            "Too many tries for this connection. Try again later.",
        },
      },
    ],
    [
      "a suspended organization",
      {
        body: { outcome: "wait", because: "paused", retry_after_seconds: 3600 },
      },
      { ...PAUSED, retryAfter: "3600" },
    ],
    ["a lock that was not free", fails("55P03"), PAUSED],
    ["a database that ran out of time", fails("57014"), PAUSED],
    ["a deadlock", fails("40P01"), PAUSED],
    ["an error of the database", fails("42501"), PAUSED],
    ["an answer nobody knows", { body: { outcome: REFRESH } }, PAUSED],
    ["no answer", new Error(`lost ${REFRESH}`), PAUSED],
  ])("answers %s", async (_what, given, expected) => {
    reply = given;

    for (const form of [codeForm, refreshForm]) {
      const answer = await ask(form);
      expect(answer.headers.get("cache-control")).toBe("no-store");
      await expect(said(answer)).resolves.toEqual(expected);
    }
  });

  it.each<[string, FormFields, Record<string, string>, number, string, object]>(
    [
      [
        "a client secret beside a refresh token",
        { ...refreshForm, client_secret: "x" },
        {},
        401,
        "invalid_client",
        { p_refresh_digest: digest(REFRESH), p_new_refresh_digest: null },
      ],
      [
        "an Authorization header",
        refreshForm,
        { authorization: "Basic eA==" },
        401,
        "invalid_client",
        { p_refresh_digest: digest(REFRESH), p_new_refresh_digest: null },
      ],
      [
        "a resource that is no address",
        { ...refreshForm, resource: "give.example" },
        {},
        400,
        "invalid_target",
        { p_refresh_digest: digest(REFRESH), p_new_refresh_digest: null },
      ],
      [
        "a code without its verifier",
        { ...codeForm, code_verifier: undefined },
        {},
        400,
        "invalid_request",
        {
          p_code_digest: digest(CODE),
          p_redirect_uri: null,
          p_challenge: null,
          p_refresh_digest: null,
        },
      ],
      [
        "a grant type nobody has",
        { ...codeForm, grant_type: "password" },
        {},
        400,
        "unsupported_grant_type",
        {
          p_code_digest: digest(CODE),
          p_redirect_uri: null,
          p_challenge: null,
          p_refresh_digest: null,
        },
      ],
    ],
  )(
    "has the database judge what is shown beside %s, and says what is wrong",
    async (_what, form, headers, status, error, args) => {
      const answer = await ask(form, headers);
      expect(answer.status).toBe(status);
      await expect(answer.json()).resolves.toMatchObject({ error });
      expect(calls.map(([, given]) => given)).toEqual([
        { ...NOTHING, ...args },
      ]);
      reply = fails("55P03");
      await expect(said(await ask(form, headers))).resolves.toEqual(PAUSED);
    },
  );

  it("asks nobody when nothing is shown", async () => {
    const answer = await ask({ ...codeForm, code: "guess" });
    expect(answer.status).toBe(400);
    await expect(answer.json()).resolves.toMatchObject({
      error: "invalid_grant",
    });
    expect(calls).toEqual([]);
  });

  it.each([
    ["not set", {}],
    ["false", { AGENT_CONNECTIONS_ENABLED: "false" }],
    ["1", { AGENT_CONNECTIONS_ENABLED: "1" }],
    ["on without Core's address", { NEXT_PUBLIC_APP_URL: "" }],
    ["on while served under paths", { CORE_SERVE_UNDER_PATHS: "1" }],
  ])(
    "issues nothing while the setting is %s, and still ends what is used twice",
    async (how, environment) => {
      if (how === "not set") {
        vi.stubEnv("AGENT_CONNECTIONS_ENABLED", undefined);
      }

      for (const [name, value] of Object.entries(environment)) {
        vi.stubEnv(name, value);
      }

      await expect(said(await ask(codeForm))).resolves.toEqual(OFF);
      await expect(said(await ask(refreshForm))).resolves.toEqual(OFF);
      await expect(
        said(await ask({ ...refreshForm, client_secret: "x" })),
      ).resolves.toEqual(OFF);
      expect(calls).toEqual([
        [
          "exchange_agent_code",
          {
            p_code_digest: digest(CODE),
            p_client_id: CLIENT,
            p_redirect_uri: REDIRECT,
            p_challenge: CHALLENGE,
            p_address: "give.example",
            p_access_digest: null,
            p_refresh_digest: null,
          },
        ],
        [
          "exchange_agent_refresh",
          {
            p_refresh_digest: digest(REFRESH),
            p_client_id: CLIENT,
            p_address: "give.example",
            p_access_digest: null,
            p_new_refresh_digest: null,
          },
        ],
        [
          "exchange_agent_refresh",
          {
            ...NOTHING,
            p_refresh_digest: digest(REFRESH),
            p_new_refresh_digest: null,
          },
        ],
      ]);
    },
  );

  describe("revoke", () => {
    const end = async (fields: FormFields, headers = {}) =>
      await revoke(posted("/oauth/revoke", fields, { headers }));

    beforeEach(() => {
      reply = { body: { outcome: "done" } };
    });

    it.each([ACCESS, REFRESH])(
      "ends the connection of a token, also while the setting is off",
      async (shown) => {
        for (const setting of ["true", "false"]) {
          vi.stubEnv("AGENT_CONNECTIONS_ENABLED", setting);
          const answer = await end({ token: shown, client_id: CLIENT });
          expect(answer.status).toBe(200);
          await expect(answer.text()).resolves.toBe("");
        }

        const call = [
          "end_agent_connection_by_token",
          { p_digest: digest(shown), p_client_id: CLIENT },
        ];

        expect(calls).toEqual([call, call]);
      },
    );

    it("says done for something that was never a token, and asks nobody", async () => {
      const answer = await end({ token: "guess", client_id: CLIENT });
      expect(answer.status).toBe(200);
      expect(calls).toEqual([]);
    });

    it("never says done when nothing has ended", async () => {
      for (const failure of [
        fails("55P03"),
        fails("57014"),
        fails("40P01"),
        fails("42501"),
        { body: { outcome: "issued" } },
        new Error("lost"),
      ]) {
        reply = failure;
        const answer = await end({ token: REFRESH, client_id: CLIENT });
        await expect(said(answer)).resolves.toEqual(PAUSED);
      }
    });

    it("refuses a client secret and a missing program", async () => {
      const secret = await end({
        token: REFRESH,
        client_id: CLIENT,
        client_secret: "x",
      });

      expect(secret.status).toBe(401);
      const nobody = await end({ token: REFRESH });
      expect(nobody.status).toBe(400);
      expect(calls).toEqual([]);
    });
  });

  it("answers no organization's own name", async () => {
    for (const [path, post] of [
      ["/oauth/token", token],
      ["/oauth/revoke", revoke],
    ] as const) {
      const answer = await post(
        posted(path, refreshForm, { origin: "https://give.example" }),
      );

      expect(answer.status).toBe(404);
    }

    expect(calls).toEqual([]);
  });

  it("gives a program the same answer with and without a person's session", async () => {
    const plain = await said(await ask(refreshForm));

    const withCookie = await said(
      await ask(refreshForm, { cookie: "__Host-core-staff=somebody" }),
    );

    expect(withCookie).toEqual(plain);

    const [first, second] = calls.map(([name, args]) => [
      name,
      { ...args, p_access_digest: "new", p_new_refresh_digest: "new" },
    ]);

    expect(second).toEqual(first);
  });
});
