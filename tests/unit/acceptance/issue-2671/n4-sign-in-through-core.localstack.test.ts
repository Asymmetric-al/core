import { readColumn, readInteger } from "../../../fixtures/pg-results";
import { randomInt, randomUUID } from "node:crypto";

import { Client } from "pg";
import { z } from "zod";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import type * as ServerClient from "../../../../packages/database/supabase/server";

const API = process.env.N4_SIGN_IN_IT_URL ?? "";
const ANON = process.env.N4_SIGN_IN_IT_ANON_KEY ?? "";
const SERVICE = process.env.N4_SIGN_IN_IT_SERVICE_KEY ?? "";
const DB_URL = process.env.N4_SIGN_IN_IT_DATABASE_URL ?? "";
const MAIL_URL = process.env.N4_SIGN_IN_IT_MAIL_URL ?? "";

const REQUIRED =
  process.env.N4_SIGN_IN_IT_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

const READY = Boolean(API && ANON && SERVICE && DB_URL && MAIL_URL);

test.runIf(REQUIRED && !READY)(
  "the local-supabase job supplies N4_SIGN_IN_IT_* (fails, never skips)",
  () => expect(READY).toBe(true),
);

const jar = vi.hoisted(() => ({ current: new Map<string, string>() }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Sign-in and recovery need a fresh cookie jar per browser outside a Next request.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () => Array.from(jar.current, ([name, value]) => ({ name, value })),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (!value || options?.maxAge === 0) {
        jar.current.delete(name);
      } else {
        jar.current.set(name, value);
      }
    },
  }),
}));

type Handler = (request: Request) => Promise<Response>;

const PASSWORD = "n4 first sign-in phrase";
const NEW_PASSWORD = "n4 second sign-in phrase";
const WRONG = "n4 not the phrase";

const nonce = () => randomUUID().slice(0, 8);
const address = () => `198.18.${randomInt(0, 256)}.${randomInt(1, 255)}`;
const addressToLimit = () => `198.18.${randomInt(0, 256)}.255`;

describe.skipIf(!READY)(
  "AL-2671 N4 PR 1: sign-in through Core against the installed provider (local stack)",
  () => {
    let signIn: Handler;
    let changePassword: Handler;
    let signInAccountKey: (email: string) => string;
    let createClient: typeof ServerClient.createClient;
    let db: Client;
    const created: string[] = [];

    beforeAll(async () => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", API);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ANON);
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
      ({ POST: signIn } =
        await import("../../../../packages/api/src/auth/sign-in"));
      ({ POST: changePassword } =
        await import("../../../../packages/api/src/auth/password"));
      ({ signInAccountKey } =
        await import("../../../../packages/api/src/auth/sign-in-answers"));
      ({ createClient } =
        await import("../../../../packages/database/supabase/server"));
      db = new Client({ connectionString: DB_URL });
      await db.connect();
    });

    beforeEach(async () => {
      await db.query(
        `SELECT pg_catalog.pg_sleep_until(edge.at)
           FROM (SELECT pg_catalog.date_bin('15 minutes', pg_catalog.now(), TIMESTAMPTZ '2000-01-01 00:00:00+00') + INTERVAL '15 minutes' AS at) AS edge
          WHERE edge.at - pg_catalog.now() <= INTERVAL '10 seconds'`,
      );
    });

    const service = {
      apikey: SERVICE,
      Authorization: `Bearer ${SERVICE}`,
      "Content-Type": "application/json",
    };

    async function adminCreate(email: string, confirmed = true) {
      const response = await fetch(`${API}/auth/v1/admin/users`, {
        method: "POST",
        headers: service,
        body: JSON.stringify({
          email,
          password: PASSWORD,
          email_confirm: confirmed,
        }),
      });

      expect(response.status, "create a login").toBe(200);

      const { id } = z
        .looseObject({ id: z.string() })
        .parse(await response.json());

      created.push(id);

      return id;
    }

    async function adminDelete(id: string) {
      await fetch(`${API}/auth/v1/admin/users/${id}`, {
        method: "DELETE",
        headers: service,
      });
    }

    afterAll(async () => {
      for (const id of created) {
        await adminDelete(id);
      }

      await db?.end();
      vi.unstubAllEnvs();
    });

    function post(handler: Handler, path: string, body: unknown, from: string) {
      return handler(
        new Request(`http://localhost:3000${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": from,
          },
          body: JSON.stringify(body),
        }),
      );
    }

    async function inFreshBrowser<T>(work: () => Promise<T>): Promise<T> {
      const previous = jar.current;
      jar.current = new Map();

      try {
        return await work();
      } finally {
        jar.current = previous;
      }
    }

    async function answer(response: Response) {
      return { status: response.status, body: await response.text() };
    }

    const tryPassword = (email: string, password: string, from = address()) =>
      inFreshBrowser(
        async () =>
          await answer(
            await post(signIn, "/api/auth/sign-in", { email, password }, from),
          ),
      );

    async function liveSessions(userId: string) {
      const { rows } = await db.query(
        "SELECT count(*)::int AS n FROM auth.sessions WHERE user_id = $1",
        [userId],
      );

      return readInteger(readColumn(rows[0], "n"));
    }

    async function countingPasswordGrants<T>(
      work: () => Promise<T>,
    ): Promise<{ result: T; grants: number }> {
      const realFetch = globalThis.fetch;
      let grants = 0;
      vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);

        if (
          url.includes("/auth/v1/token") &&
          url.includes("grant_type=password")
        ) {
          grants += 1;
        }

        return realFetch(input, init);
      });

      try {
        return { result: await work(), grants };
      } finally {
        vi.stubGlobal("fetch", realFetch);
      }
    }

    it("keys an account by the installed provider's own normalisation: it folds ASCII case, and it refuses an address with a non-ASCII capital, which then answers as an unknown one", async () => {
      const spelled = `N4-Mixed-${nonce()}@Example.TEST`;

      const create = await fetch(`${API}/auth/v1/admin/users`, {
        method: "POST",
        headers: service,
        body: JSON.stringify({
          email: spelled,
          password: PASSWORD,
          email_confirm: true,
        }),
      });

      expect(create.status).toBe(200);

      const stored = z
        .looseObject({ id: z.string(), email: z.string() })
        .parse(await create.json());

      created.push(stored.id);
      expect(stored.email).toBe(spelled.toLowerCase());

      for (const variant of [
        spelled,
        spelled.toLowerCase(),
        spelled.toUpperCase(),
      ]) {
        expect((await tryPassword(variant, PASSWORD)).status, variant).toBe(
          200,
        );
        expect(signInAccountKey(variant), variant).toBe(stored.email);
      }

      const accented = `n4-École-${nonce()}@example.test`;

      const refused = await fetch(`${API}/auth/v1/admin/users`, {
        method: "POST",
        headers: service,
        body: JSON.stringify({
          email: accented,
          password: PASSWORD,
          email_confirm: true,
        }),
      });

      expect(refused.status).toBe(400);

      const unknown = await tryPassword(
        `n4-nobody-${nonce()}@example.test`,
        PASSWORD,
      );

      await expect(
        tryPassword(accented.toUpperCase(), PASSWORD),
      ).resolves.toEqual(unknown);
      expect(signInAccountKey(accented.toUpperCase())).toBe(
        accented.toLowerCase(),
      );
    });

    it("pins that the installed provider folds a dotted capital I spelling onto an ASCII login, and answers that spelling as an unknown address without asking the provider", async () => {
      const login = `n4-ix-${nonce()}@example.test`;
      await adminCreate(login);
      const dotted = login.replace("ix", "\u0130x");

      const direct = await fetch(`${API}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: ANON, "Content-Type": "application/json" },
        body: JSON.stringify({ email: dotted, password: PASSWORD }),
      });

      expect(direct.status).toBe(200);

      const unknown = await tryPassword(
        `n4-nobody-${nonce()}@example.test`,
        PASSWORD,
      );

      const { result, grants } = await countingPasswordGrants(() =>
        tryPassword(dotted, PASSWORD),
      );

      expect(result).toEqual(unknown);
      expect(grants).toBe(0);
    });

    it("answers an unknown address, a wrong password, an unconfirmed address and a limited account alike", async () => {
      const known = `n4-known-${nonce()}@example.test`;
      const unconfirmed = `n4-unconfirmed-${nonce()}@example.test`;
      const limited = `n4-limited-${nonce()}@example.test`;
      await adminCreate(known);
      await adminCreate(unconfirmed, false);
      await adminCreate(limited);

      for (let i = 0; i < 10; i += 1) {
        expect(
          (await tryPassword(limited, WRONG)).status,
          `guess ${i + 1}`,
        ).toBe(401);
      }

      const unknown = await tryPassword(
        `n4-nobody-${nonce()}@example.test`,
        WRONG,
      );

      expect(unknown.status).toBe(401);
      await expect(tryPassword(known, WRONG)).resolves.toEqual(unknown);
      await expect(tryPassword(unconfirmed, PASSWORD)).resolves.toEqual(
        unknown,
      );
      await expect(tryPassword(limited, PASSWORD)).resolves.toEqual(unknown);
      expect(unknown.body).not.toMatch(
        /invalid login credentials|not confirmed/i,
      );
    });

    it("limits one account from every address after ten refused passwords from several, while another account signs in from those same addresses", async () => {
      const target = `n4-target-${nonce()}@example.test`;
      const other = `n4-other-${nonce()}@example.test`;
      await adminCreate(target);
      await adminCreate(other);
      const addresses = [address(), address(), address()];

      for (let i = 0; i < 10; i += 1) {
        expect(
          (await tryPassword(target, WRONG, addresses[i % 3])).status,
          `guess ${i + 1}`,
        ).toBe(401);
      }

      expect((await tryPassword(target, PASSWORD, address())).status).toBe(401);

      for (const from of addresses) {
        expect((await tryPassword(other, PASSWORD, from)).status, from).toBe(
          200,
        );
      }
    });

    it("limits one address after thirty refused passwords across accounts, while the same account signs in from another address", async () => {
      const person = `n4-person-${nonce()}@example.test`;
      await adminCreate(person);
      const noisy = addressToLimit();

      for (let i = 0; i < 30; i += 1) {
        expect(
          (await tryPassword(`n4-guess-${nonce()}@example.test`, WRONG, noisy))
            .status,
          `guess ${i + 1}`,
        ).toBe(401);
      }

      expect((await tryPassword(person, PASSWORD, noisy)).status).toBe(401);
      expect((await tryPassword(person, PASSWORD, address())).status).toBe(200);
    });

    it("never sends more than ten guesses at one account to the provider, however many arrive at once", async () => {
      const target = `n4-burst-${nonce()}@example.test`;
      await adminCreate(target);
      jar.current = new Map();

      const { result, grants } = await countingPasswordGrants(() =>
        Promise.all(
          Array.from({ length: 20 }, () =>
            post(
              signIn,
              "/api/auth/sign-in",
              { email: target, password: WRONG },
              address(),
            ).then((response) => response.status),
          ),
        ),
      );

      expect(result.every((status) => status === 401)).toBe(true);
      expect(grants).toBeLessThanOrEqual(10);
      expect((await tryPassword(target, PASSWORD)).status).toBe(401);
    });

    it("never sends more than thirty guesses from one address to the provider, however many arrive at once", async () => {
      const noisy = addressToLimit();

      const { result, grants } = await countingPasswordGrants(() =>
        Promise.all(
          Array.from({ length: 40 }, () =>
            post(
              signIn,
              "/api/auth/sign-in",
              {
                email: `n4-burst-guess-${nonce()}@example.test`,
                password: WRONG,
              },
              noisy,
            ).then((response) => response.status),
          ),
        ),
      );

      expect(result.every((status) => status === 401)).toBe(true);
      expect(grants).toBeLessThanOrEqual(30);
    });

    it("never sends more than ten current-password guesses for one account to the provider, however many arrive at once", async () => {
      const email = `n4-burst-change-${nonce()}@example.test`;
      await adminCreate(email);
      jar.current = new Map();
      expect(
        (
          await post(
            signIn,
            "/api/auth/sign-in",
            { email, password: PASSWORD },
            address(),
          )
        ).status,
      ).toBe(200);

      const { result, grants } = await countingPasswordGrants(() =>
        Promise.all(
          Array.from({ length: 20 }, () =>
            post(
              changePassword,
              "/api/auth/password",
              { currentPassword: WRONG, newPassword: NEW_PASSWORD },
              address(),
            ).then((response) => response.status),
          ),
        ),
      );

      expect(result.every((status) => status === 403 || status === 429)).toBe(
        true,
      );
      expect(grants).toBeLessThanOrEqual(10);
    });

    it("refuses each of the limiter's six functions to a signed-out and to a signed-in caller of the Data API (N4 closing round, J6; reserve and settle since the review of pull request 2875)", async () => {
      const email = `n4-rpc-${nonce()}@example.test`;
      await adminCreate(email);

      const grant = await fetch(`${API}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: ANON, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: PASSWORD }),
      });

      expect(grant.status).toBe(200);

      const { access_token: signedIn } = z
        .looseObject({ access_token: z.string() })
        .parse(await grant.json());

      const calls = [
        [
          "take_sign_in_attempt",
          { p_account: "a@example.test", p_address: "198.18.0.1" },
        ],
        [
          "release_sign_in_attempt",
          {
            p_account: "a@example.test",
            p_address: "198.18.0.1",
            p_window: new Date().toISOString(),
            p_cleared: true,
          },
        ],
        [
          "reserve_sign_in_attempt",
          { p_account: "a@example.test", p_address: "198.18.0.1" },
        ],
        [
          "settle_sign_in_attempt",
          {
            p_account: "a@example.test",
            p_address: "198.18.0.1",
            p_window: new Date().toISOString(),
            p_outcome: "accepted",
          },
        ],
        ["clear_sign_in_account", { p_account: "a@example.test" }],
        ["trim_sign_in_windows", {}],
      ] as const;

      for (const [caller, bearer, refused] of [
        ["signed out", ANON, 401],
        ["signed in", signedIn, 403],
      ] as const) {
        for (const [name, body] of calls) {
          const response = await fetch(`${API}/rest/v1/rpc/${name}`, {
            method: "POST",
            headers: {
              apikey: ANON,
              Authorization: `Bearer ${bearer}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          });

          const refusal = z
            .looseObject({ code: z.string().optional() })
            .parse(await response.json());

          expect([response.status, refusal.code], `${caller}: ${name}`).toEqual(
            [refused, "42501"],
          );
        }
      }
    });

    it("changes a password only by the right current one, and the check leaves no extra live session", async () => {
      const email = `n4-change-${nonce()}@example.test`;
      const userId = await adminCreate(email);
      const from = address();
      jar.current = new Map();
      expect(
        (
          await post(
            signIn,
            "/api/auth/sign-in",
            { email, password: PASSWORD },
            from,
          )
        ).status,
      ).toBe(200);
      const before = await liveSessions(userId);

      const wrong = await post(
        changePassword,
        "/api/auth/password",
        { currentPassword: WRONG, newPassword: NEW_PASSWORD },
        from,
      );

      expect(wrong.status).toBe(403);
      await expect(liveSessions(userId)).resolves.toBe(before);
      expect((await tryPassword(email, PASSWORD)).status).toBe(200);
      const withAnotherBrowser = await liveSessions(userId);

      const right = await post(
        changePassword,
        "/api/auth/password",
        { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
        from,
      );

      expect(right.status).toBe(200);
      expect(withAnotherBrowser).toBe(before + 1);
      await expect(liveSessions(userId)).resolves.toBe(1);
      expect((await tryPassword(email, PASSWORD)).status).toBe(401);
      expect((await tryPassword(email, NEW_PASSWORD)).status).toBe(200);
    });

    it("leaves no extra live session when the provider refuses the new password", async () => {
      const email = `n4-refused-save-${nonce()}@example.test`;
      const userId = await adminCreate(email);
      jar.current = new Map();
      expect(
        (
          await post(
            signIn,
            "/api/auth/sign-in",
            { email, password: PASSWORD },
            address(),
          )
        ).status,
      ).toBe(200);
      const before = await liveSessions(userId);

      const refused = await post(
        changePassword,
        "/api/auth/password",
        { currentPassword: PASSWORD, newPassword: "n4".repeat(50) },
        address(),
      );

      expect(refused.status).toBe(422);
      await expect(liveSessions(userId)).resolves.toBe(before);
      expect((await tryPassword(email, PASSWORD)).status).toBe(200);
    });

    it("refuses a recovery token that the provider did not sign", async () => {
      const email = `n4-forged-${nonce()}@example.test`;
      const userId = await adminCreate(email);
      const now = Math.floor(Date.now() / 1000);

      const part = (value: unknown) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");

      const forged = [
        part({ alg: "HS256", typ: "JWT" }),
        part({
          sub: userId,
          email,
          aud: "authenticated",
          role: "authenticated",
          exp: now + 3600,
          amr: [{ method: "recovery", timestamp: now }],
        }),
        Buffer.from("not the provider's signature").toString("base64url"),
      ].join(".");

      const ref = new URL(API).hostname.split(".")[0];
      jar.current = new Map([
        [
          `sb-${ref}-auth-token`,
          `base64-${Buffer.from(
            JSON.stringify({
              access_token: forged,
              refresh_token: "forged-refresh",
              token_type: "bearer",
              expires_in: 3600,
              expires_at: now + 3600,
              user: { id: userId, email },
            }),
          ).toString("base64url")}`,
        ],
      ]);

      const response = await post(
        changePassword,
        "/api/auth/password",
        { newPassword: NEW_PASSWORD },
        address(),
      );

      expect([401, 403]).toContain(response.status);
      expect((await tryPassword(email, PASSWORD)).status).toBe(200);
    });

    async function recoveryLink(email: string): Promise<string> {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const search = await fetch(
          `${MAIL_URL}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
        );

        const { messages } = z
          .looseObject({
            messages: z.array(z.looseObject({ ID: z.string() })).nullish(),
          })
          .parse(await search.json());

        const id = messages?.[0]?.ID;

        if (id) {
          const message = z
            .looseObject({
              HTML: z.string().nullish(),
              Text: z.string().nullish(),
            })
            .parse(
              await (await fetch(`${MAIL_URL}/api/v1/message/${id}`)).json(),
            );

          const href =
            /https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/.exec(
              `${message.HTML ?? ""}\n${message.Text ?? ""}`,
            )?.[0];

          if (href) {
            return href.replaceAll("&amp;", "&");
          }
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 500);
        });
      }

      throw new Error(
        `no recovery mail reached the local catcher for ${email}`,
      );
    }

    it("saves a new password without the current one only on a recovery session, which a limited account still reaches", async () => {
      const email = `n4-recover-${nonce()}@example.test`;
      await adminCreate(email);

      for (let i = 0; i < 10; i += 1) {
        expect((await tryPassword(email, WRONG)).status, `guess ${i + 1}`).toBe(
          401,
        );
      }

      expect((await tryPassword(email, PASSWORD)).status).toBe(401);

      jar.current = new Map();
      const supabase = await createClient(null);

      const requested = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: "http://localhost:3000/forgot-password/callback",
      });

      expect(requested.error).toBeNull();

      const followed = await fetch(await recoveryLink(email), {
        redirect: "manual",
      });

      const code = new URL(
        followed.headers.get("location") ?? "",
      ).searchParams.get("code");

      expect(code).toBeTruthy();
      expect(
        (await supabase.auth.exchangeCodeForSession(z.string().parse(code)))
          .error,
      ).toBeNull();

      const saved = await post(
        changePassword,
        "/api/auth/password",
        { newPassword: NEW_PASSWORD },
        address(),
      );

      expect(saved.status).toBe(200);

      const again = await post(
        changePassword,
        "/api/auth/password",
        { newPassword: "n4 third sign-in phrase" },
        address(),
      );

      expect(again.status).toBe(403);

      const provider = await fetch(`${API}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: ANON, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: NEW_PASSWORD }),
      });

      expect(provider.status).toBe(200);

      const ordinary = `n4-ordinary-${nonce()}@example.test`;
      await adminCreate(ordinary);
      jar.current = new Map();
      expect(
        (
          await post(
            signIn,
            "/api/auth/sign-in",
            { email: ordinary, password: PASSWORD },
            address(),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await post(
            changePassword,
            "/api/auth/password",
            { newPassword: NEW_PASSWORD },
            address(),
          )
        ).status,
      ).toBe(403);
    });
  },
);
