import { allowUnitLoopback } from "../../setup/unit-network.mjs";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import {
  afterAll,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { isString } from "../helpers/workflow-values";

const STUB = fileURLToPath(
  new URL("../../e2e/fixtures/supabase-stub.mjs", import.meta.url),
);

const fixtures = z
  .object({
    tenants: z.object({
      demo: z.string(),
      foreign: z.string(),
      second: z.string(),
    }),
    people: z.object({
      twoTenants: z.object({ userId: z.string() }),
      missionary: z.object({ userId: z.string() }),
    }),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../e2e/fixtures/tenant-people.json", import.meta.url),
        "utf-8",
      ),
    ),
  );

const sessionSchema = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
});

const { demo: DEMO, foreign: FOREIGN } = fixtures.tenants;
const TWO_TENANTS = fixtures.people.twoTenants.userId;
const MISSIONARY = fixtures.people.missionary.userId;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let stub: ChildProcess | undefined;
let base = "";

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });

  assert(address !== null && !isString(address));

  return address.port;
}

beforeAll(async () => {
  const port = await freePort();

  const child = spawn(process.execPath, [STUB], {
    env: { ...process.env, SUPABASE_STUB_PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });

  stub = child;
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      if (String(chunk).includes("listening")) {
        resolve();
      }
    });
    child.once("exit", (code) => reject(new Error(`stub exited ${code}`)));
  });
  base = `http://127.0.0.1:${port}`;
});

beforeEach(() => {
  allowUnitLoopback(base);
});

afterAll(async () => {
  if (stub && stub.exitCode === null) {
    stub.kill("SIGTERM");
    await once(stub, "exit");
  }
});

function claimsOf(token: string) {
  const entry = token.split(".")[1];
  assert.isDefined(entry);

  return z
    .object({ session_id: z.string() })
    .parse(JSON.parse(Buffer.from(entry, "base64url").toString("utf-8")));
}

function unsignedToken(claims: {
  sub: string;
  exp: number;
  aud: string;
  role: string;
}): string {
  const segments = [{ alg: "HS256", typ: "JWT" }, claims].map((part) =>
    Buffer.from(JSON.stringify(part)).toString("base64url"),
  );

  return [...segments, "stub-not-a-real-signature"].join(".");
}

async function checkStaffSession(
  token: string,
  tenant: string | null,
  touch?: boolean,
) {
  const response = await fetch(`${base}/rest/v1/rpc/check_staff_session`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(
      touch === undefined
        ? { p_tenant_id: tenant }
        : { p_tenant_id: tenant, p_touch: touch },
    ),
  });

  const reply: unknown = await response.json();

  return { status: response.status, body: reply };
}

async function control(
  path: string,
  body?: { at?: string; advanceMs?: number },
) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const reply: unknown = await response.json();

  return { status: response.status, body: reply };
}

function activeSession(sessionId: string) {
  return z.strictObject({
    status: z.literal(200),
    body: z.strictObject({
      state: z.literal("active"),
      user_id: z.literal(TWO_TENANTS),
      session_id: z.literal(sessionId),
      proof: z.null(),
      idle_ends_at: z.string(),
      ends_at: z.string(),
      checked_at: z.string(),
    }),
  });
}

async function requestToken(
  grant: "password" | "refresh_token",
  body: { email: string; password: string } | { refresh_token: string },
) {
  const response = await fetch(`${base}/auth/v1/token?grant_type=${grant}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  expect(response.status).toBe(200);

  return sessionSchema.parse(await response.json());
}

function recordingPage() {
  const cookies: { name: string; value: string }[] = [];

  const context = {
    clearCookies: async () => {
      cookies.length = 0;
    },
    addCookies: async (added: { name: string; value: string }[]) => {
      cookies.push(...added);
    },
  };

  return {
    page: { context: () => context },
    context,
    session: () => {
      const cookie = cookies.find((c) => /^sb-.+-auth-token$/.test(c.name));

      if (!cookie) {
        throw new Error("no stub session cookie");
      }

      return sessionSchema.parse(
        JSON.parse(
          Buffer.from(
            cookie.value.replace(/^base64-/, ""),
            "base64url",
          ).toString("utf-8"),
        ),
      );
    },
  };
}

describe("the Supabase stub answers the staff session check as the database does", () => {
  it("a staff person signed in at the stub holds a current session, forbidden only where they are not staff", async () => {
    const session = await requestToken("password", {
      email: `${TWO_TENANTS}@example.test`,
      password: "any",
    });

    const sessionId = claimsOf(session.access_token).session_id;
    expect(sessionId).toMatch(UUID);

    const active = activeSession(sessionId);

    await expect(
      checkStaffSession(session.access_token, null),
    ).resolves.toEqual(expect.schemaMatching(active));
    await expect(
      checkStaffSession(session.access_token, DEMO),
    ).resolves.toEqual(expect.schemaMatching(active));
    await expect(
      checkStaffSession(session.access_token, FOREIGN),
    ).resolves.toEqual({
      status: 200,
      body: { state: "forbidden" },
    });
  });

  it("a person who is staff nowhere is unrestricted, and forbidden when an organization is named", async () => {
    const session = await requestToken("password", {
      email: `${MISSIONARY}@example.test`,
      password: "any",
    });

    await expect(
      checkStaffSession(session.access_token, null),
    ).resolves.toEqual({
      status: 200,
      body: { state: "unrestricted" },
    });
    await expect(
      checkStaffSession(session.access_token, DEMO),
    ).resolves.toEqual({
      status: 200,
      body: { state: "forbidden" },
    });
  });

  it("a token without a session id is expired, as public.check_staff_session answers a null session", async () => {
    const bare = unsignedToken({
      sub: TWO_TENANTS,
      exp: Math.floor(Date.now() / 1000) + 3600,
      aud: "authenticated",
      role: "authenticated",
    });

    await expect(checkStaffSession(bare, null)).resolves.toEqual({
      status: 200,
      body: { state: "expired" },
    });
  });

  it("the sessions the e2e helpers mint, and the stub's refresh of an expired one, are current", async () => {
    vi.stubEnv("E2E_SUPABASE_STUB_URL", base);
    vi.resetModules();

    try {
      const helpers = await import("../../e2e/helpers/web-studio");

      const signedIn = recordingPage();
      await helpers.signInAs(signedIn.page, "admin", "twoTenants", base);
      const minted = signedIn.session().access_token;
      expect(claimsOf(minted).session_id).toMatch(UUID);
      await expect(checkStaffSession(minted, null)).resolves.toEqual(
        expect.schemaMatching(activeSession(claimsOf(minted).session_id)),
      );

      const expired = recordingPage();
      await helpers.addExpiredStubSession(expired.context, base, "twoTenants", {
        refreshable: true,
      });
      expect(claimsOf(expired.session().access_token).session_id).toMatch(UUID);

      const refreshed = await requestToken("refresh_token", {
        refresh_token: expired.session().refresh_token,
      });

      expect(
        (await checkStaffSession(refreshed.access_token, null)).body,
      ).toMatchObject({ state: "active", user_id: TWO_TENANTS });
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("the stub keeps each staff session's last activity, on a clock of its own", () => {
  const T0 = Date.parse("2026-12-05T09:00:00.000Z");
  const MINUTE = 60_000;
  const at = (ms: number) => new Date(T0 + ms).toISOString();
  const advance = (ms: number) => control("/__stub/clock", { advanceMs: ms });

  beforeEach(async () => {
    assert.strictEqual((await control("/__stub/reset")).status, 200);
    assert.deepStrictEqual(await control("/__stub/clock", { at: at(0) }), {
      status: 200,
      body: { now: at(0) },
    });
  });

  afterAll(async () => {
    allowUnitLoopback(base);
    await control("/__stub/reset");
  });

  async function signIn() {
    return (
      await requestToken("password", {
        email: `${TWO_TENANTS}@example.test`,
        password: "any",
      })
    ).access_token;
  }

  it("a check without touch writes nothing and names both deadlines; 60 minutes without one expires it", async () => {
    const session = await signIn();
    expect((await checkStaffSession(session, null, false)).body).toMatchObject({
      state: "active",
      idle_ends_at: at(60 * MINUTE),
      ends_at: at(12 * 60 * MINUTE),
      checked_at: at(0),
    });
    await advance(59 * MINUTE);
    expect((await checkStaffSession(session, null, false)).body).toMatchObject({
      state: "active",
      idle_ends_at: at(60 * MINUTE),
      checked_at: at(59 * MINUTE),
    });
    await advance(MINUTE);
    expect((await checkStaffSession(session, null, false)).body).toEqual({
      state: "expired",
      reason: "time_limit",
    });
    expect((await checkStaffSession(session, null, true)).body).toEqual({
      state: "expired",
      reason: "time_limit",
    });
  });

  it("only a touch with no organization named renews it, and a check that names no touch touches, as the function's default does", async () => {
    const session = await signIn();
    await checkStaffSession(session, null, false);
    await advance(20 * MINUTE);
    expect((await checkStaffSession(session, DEMO, true)).body).toMatchObject({
      state: "active",
      idle_ends_at: at(60 * MINUTE),
    });
    expect((await checkStaffSession(session, null, true)).body).toMatchObject({
      state: "active",
      idle_ends_at: at(80 * MINUTE),
    });
    await advance(20 * MINUTE);
    expect((await checkStaffSession(session, null)).body).toMatchObject({
      state: "active",
      idle_ends_at: at(100 * MINUTE),
    });
  });

  it("ends a session 12 hours after it began, however often it is renewed", async () => {
    const session = await signIn();

    for (let minute = 0; minute <= 700; minute += 50) {
      expect((await checkStaffSession(session, null, true)).body).toMatchObject(
        {
          state: "active",
          ends_at: at(12 * 60 * MINUTE),
        },
      );

      if (minute < 700) {
        await advance(50 * MINUTE);
      }
    }

    await advance(20 * MINUTE);
    expect((await checkStaffSession(session, null, true)).body).toEqual({
      state: "expired",
      reason: "time_limit",
    });
  });

  it("refuses a clock moved backwards or to no time, and its reset returns to the real time", async () => {
    expect((await control("/__stub/clock", { advanceMs: -1 })).status).toBe(
      400,
    );
    expect((await control("/__stub/clock", { at: "no time" })).status).toBe(
      400,
    );
    expect((await control("/__stub/clock", {})).status).toBe(400);
    await control("/__stub/reset");
    const { body } = await advance(0);
    const { now } = z.object({ now: z.string() }).parse(body);
    expect(Math.abs(Date.parse(now) - Date.now())).toBeLessThan(5000);
  });
});
