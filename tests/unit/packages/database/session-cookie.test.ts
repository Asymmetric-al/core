import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { requestCarriesSupabaseSession } from "../../../../packages/api/src/shared/request-session-client";
import {
  SESSION_CACHE_CONTROL,
  isSessionCookieName,
  sessionCookieClears,
  sessionCookieClient,
  sessionCookiePolicy,
  sessionCookiePolicyForRequest,
} from "../../../../packages/database/session-cookie";
import type { SessionCookieWrite } from "../../../../packages/database/session-cookie";
import {
  createClient as createRequestClient,
  readSessionSignal,
} from "../../../../packages/database/supabase/server";
import {
  collectBrowserClientViolationsFromSource,
  collectTypeScriptFiles,
} from "../../../../scripts/verify/data-boundary-check.mjs";

interface CookieWrite {
  name: string;
  value: string;
  options?: SessionCookieWrite["options"];
}

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  sets: new Array<CookieWrite>(),
  host: "admin.ministry.org",
  proto: "https",
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Exercise real SSR writes against changing host and protocol headers, recording each cookie and its attributes without Next's server action store.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => Array.from(h.jar, ([name, value]) => ({ name, value })),
    set: (
      name: string,
      value: string,
      options?: SessionCookieWrite["options"],
    ) => {
      h.sets.push({ name, value, options });

      if (value) {
        h.jar.set(name, value);
      } else {
        h.jar.delete(name);
      }
    },
  }),
  headers: async () =>
    new Headers({
      host: h.host,
      "x-forwarded-proto": h.proto,
    }),
}));

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const REF = "abcdefghijklmnopqrst";

const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

assert.isDefined(projectUrl);

const ENV_REF = new URL(projectUrl).hostname.split(".")[0];

const USER_ID = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const EMAIL = "owner@example.test";
const FOUR_HUNDRED_DAYS = 400 * 24 * 60 * 60;

const now = () => Math.floor(Date.now() / 1000);

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const jwt = (sessionId: string, sub = USER_ID) =>
  [
    part({ alg: "HS256", typ: "JWT" }),
    part({
      sub,
      email: EMAIL,
      aud: "authenticated",
      role: "authenticated",
      session_id: sessionId,
      iat: now(),
      exp: now() + 3600,
    }),
    "c2ln",
  ].join(".");

const USER = {
  id: USER_ID,
  aud: "authenticated",
  role: "authenticated",
  email: EMAIL,
  app_metadata: { provider: "email" },
  user_metadata: { note: "n".repeat(4000) },
  created_at: "2026-11-01T00:00:00Z",
};

function providerFetch(): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);

    if (url.includes("/auth/v1/user")) {
      return Response.json(USER);
    }

    if (url.includes("/auth/v1/logout")) {
      return new Response(null, { status: 204 });
    }

    return new Response("{}", { status: 404 });
  });
}

function policyFor(origin: string, env: Record<string, string> = {}) {
  const address = new URL(origin);

  const policy = sessionCookiePolicy(
    { protocol: address.protocol, host: address.host },
    { url: PROJECT, env },
  );

  if (!policy) {
    throw new Error("no policy");
  }

  return policy;
}

function serverClientAt(origin: string, jar = new Map<string, string>()) {
  const policy = policyFor(origin);
  const writes: SessionCookieWrite[][] = [];
  const headers: Record<string, string>[] = [];

  const session = sessionCookieClient(policy, {
    getAll: () => Array.from(jar, ([name, value]) => ({ name, value })),
    setAll: (cookies, cacheHeaders) => {
      writes.push(cookies);
      headers.push(cacheHeaders);

      for (const cookie of cookies) {
        if (cookie.value && cookie.options.maxAge !== 0) {
          jar.set(cookie.name, cookie.value);
        } else {
          jar.delete(cookie.name);
        }
      }
    },
  });

  const client = createServerClient<Database>(PROJECT, "fixture-anon-key", {
    ...session.options,
    global: { fetch: providerFetch() },
  });

  return { client, policy, writes, headers, jar, settle: session.settle };
}

beforeEach(() => {
  h.jar.clear();
  h.sets.length = 0;
  h.host = "admin.ministry.org";
  h.proto = "https";
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AL-2671 N6 PR 1, invariant 2: the session cookie's name and Secure follow the address", () => {
  it.each([
    ["https://give.ministry.org", {}],
    ["https://localhost:3000", {}],
    ["http://localhost:3000", { VERCEL_ENV: "preview" }],
    ["http://192.168.1.20:3000", {}],
    ["http://admin.example.test", {}],
    ["http://127.0.0.2:3000", {}],
    ["http://localhost.ministry.org", {}],
  ])(
    "names the session __Host-sb-<ref>-auth-token and marks it Secure at %s (%o)",
    (origin, env) => {
      expect(policyFor(origin, env)).toEqual({
        secure: true,
        name: `__Host-sb-${REF}-auth-token`,
        verifierName: `__Host-sb-${REF}-auth-token-code-verifier`,
        signalName: "__Host-asym-session",
      });
    },
  );

  it.each([
    "http://localhost:3000",
    "http://donor.localhost:25410",
    "http://127.0.0.1:3001",
    "http://[::1]:3002",
    "http://admin.localhost",
  ])("keeps the plain name and no Secure on loopback HTTP at %s", (origin) => {
    expect(policyFor(origin)).toEqual({
      secure: false,
      name: `sb-${REF}-auth-token`,
      verifierName: `sb-${REF}-auth-token-code-verifier`,
      signalName: "asym-session",
    });
  });

  it("names the session's mark without the product on an organization's own donor address, and there alone", () => {
    const zone = { DONOR_ACCOUNT_ZONE: "donor.asymmetric.al" };

    const markAt = (origin: string, env: Record<string, string>) =>
      policyFor(origin, env).signalName;

    expect(markAt("https://hope.donor.asymmetric.al", zone)).toBe(
      "__Host-session-mark",
    );
    expect(markAt("https://HOPE.donor.asymmetric.al.", zone)).toBe(
      "__Host-session-mark",
    );
    expect(
      markAt("http://hope.donor.localhost:3000", {
        DONOR_ACCOUNT_ZONE: "donor.localhost:3000",
      }),
    ).toBe("session-mark");

    for (const [origin, env] of [
      ["https://donor.asymmetric.al", zone],
      ["https://admin.asymmetric.al", zone],
      ["https://hopedonor.asymmetric.al", zone],
      ["https://hope.donor.asymmetric.al", {}],
    ] as const) {
      expect(markAt(origin, env)).toBe("__Host-asym-session");
    }
  });

  it("lowercases the host in ASCII and drops the port before it decides", () => {
    const at = (host: string) =>
      sessionCookiePolicy(
        { protocol: "http:", host },
        { url: PROJECT, env: {} },
      )?.secure;

    expect(at("LOCALHOST:3000")).toBe(false);
    expect(at("Admin.LocalHost:25411")).toBe(false);
    expect(at("[::1]")).toBe(false);
    expect(at("127.0.0.1")).toBe(false);
    expect(at("LOCALHOSTİ.example")).toBe(true);
    expect(at("")).toBe(true);
  });

  it("reads the request's own address: a forwarded https makes it Secure, and the host header wins over the URL", () => {
    vi.stubEnv("VERCEL_ENV", "");

    const plain = sessionCookiePolicyForRequest(
      new Request("http://localhost:3000/api/x"),
    );

    expect(plain?.secure).toBe(false);

    const forwarded = sessionCookiePolicyForRequest(
      new Request("http://localhost:3000/api/x", {
        headers: { "x-forwarded-proto": "https" },
      }),
    );

    expect(forwarded?.secure).toBe(true);

    const named = sessionCookiePolicyForRequest(
      new Request("http://localhost:3000/api/x", {
        headers: { host: "give.ministry.org" },
      }),
    );

    expect(named?.name).toBe(`__Host-sb-${ENV_REF}-auth-token`);
  });
});

describe("AL-2671 N6 PR 1, invariant 1: one module sets every session cookie's attributes", () => {
  it("writes the session HttpOnly, Secure, Path=/, SameSite=Lax and host-only under the active name over HTTPS; its chunks inherit the name, and each write says private, no-cache, no-store, must-revalidate, max-age=0", async () => {
    const { client, writes, headers, policy } = serverClientAt(
      "https://admin.ministry.org",
    );

    await client.auth.setSession({
      access_token: jwt("s-1"),
      refresh_token: "refresh-1",
    });
    const written = writes.flat();

    const session = written.filter((cookie) =>
      cookie.name.startsWith(policy.name),
    );

    expect(session.map((cookie) => cookie.name)).toEqual([
      `${policy.name}.0`,
      `${policy.name}.1`,
    ]);

    for (const cookie of session) {
      expect(cookie.options).toEqual({
        path: "/",
        sameSite: "lax",
        httpOnly: true,
        secure: true,
        maxAge: FOUR_HUNDRED_DAYS,
      });
    }

    expect(headers.at(-1)?.["Cache-Control"]).toBe(SESSION_CACHE_CONTROL);
    expect(SESSION_CACHE_CONTROL).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
  });

  it("strips a Domain and overrides Path, SameSite, HttpOnly and Secure on whatever the library hands it", async () => {
    const policy = policyFor("https://admin.ministry.org");
    const seen: SessionCookieWrite[] = [];

    const session = sessionCookieClient(policy, {
      getAll: () => [],
      setAll: (cookies) => {
        seen.push(...cookies);
      },
    });

    const write = [
      {
        name: `${policy.name}.0`,
        value: "base64-e30",
        options: {
          domain: "ministry.org",
          path: "/donor",
          sameSite: "none",
          httpOnly: false,
          secure: false,
          maxAge: 5,
        },
      },
    ];

    await session.options.cookies.setAll(write, {});
    expect(seen[0]).toEqual({
      name: `${policy.name}.0`,
      value: "base64-e30",
      options: {
        path: "/",
        sameSite: "lax",
        httpOnly: true,
        secure: true,
        maxAge: 5,
      },
    });
    expect(session.options.cookieOptions).toEqual({
      name: policy.name,
      path: "/",
      sameSite: "lax",
      httpOnly: true,
      secure: true,
    });
  });

  it("omits Secure and the prefix on loopback HTTP and keeps the rest", async () => {
    const { client, writes, policy } = serverClientAt("http://localhost:3000");
    await client.auth.setSession({
      access_token: jwt("s-1"),
      refresh_token: "refresh-1",
    });

    const session = writes
      .flat()
      .filter((cookie) => cookie.name.startsWith(policy.name));

    expect(session.length).toBeGreaterThan(0);

    for (const cookie of session) {
      expect(cookie.name.startsWith("__Host-")).toBe(false);
      expect(cookie.options).toMatchObject({
        path: "/",
        sameSite: "lax",
        httpOnly: true,
        secure: false,
      });
    }
  });

  it("signing out clears every chunk and the tab signal with the same attributes and Max-Age=0", async () => {
    const { client, writes, policy } = serverClientAt(
      "https://admin.ministry.org",
    );

    await client.auth.setSession({
      access_token: jwt("s-1"),
      refresh_token: "refresh-1",
    });
    writes.length = 0;
    await client.auth.signOut({ scope: "local" });
    const cleared = writes.flat();
    expect(cleared.map((cookie) => cookie.name).sort()).toEqual(
      [`${policy.name}.0`, `${policy.name}.1`, policy.signalName].sort(),
    );

    for (const cookie of cleared) {
      expect(cookie.value).toBe("");
      expect(cookie.options).toMatchObject({
        path: "/",
        sameSite: "lax",
        secure: true,
        maxAge: 0,
      });
    }
  });
});

describe("AL-2671 N6 PR 1, invariant 2: every matcher and clearer takes the name from the module", () => {
  it("accepts the active name and its .N chunks, and refuses an unprefixed sb-* name, another project's name and the verifier when __Host- applies", () => {
    const policy = policyFor("https://admin.ministry.org");
    expect(isSessionCookieName(policy, policy.name)).toBe(true);
    expect(isSessionCookieName(policy, `${policy.name}.0`)).toBe(true);
    expect(isSessionCookieName(policy, `${policy.name}.12`)).toBe(true);
    expect(isSessionCookieName(policy, `sb-${REF}-auth-token`)).toBe(false);
    expect(isSessionCookieName(policy, `sb-${REF}-auth-token.0`)).toBe(false);
    expect(isSessionCookieName(policy, "__Host-sb-other-auth-token")).toBe(
      false,
    );
    expect(isSessionCookieName(policy, policy.verifierName)).toBe(false);
    expect(isSessionCookieName(policy, `${policy.name}.x`)).toBe(false);
  });

  it("clears the active chunks and the signal with Secure, Path=/ and Max-Age=0, and an unprefixed session left from before the rename", () => {
    const policy = policyFor("https://admin.ministry.org");

    const clears = sessionCookieClears(policy, [
      `${policy.name}.0`,
      `${policy.name}.1`,
      policy.signalName,
      `sb-${REF}-auth-token`,
      `sb-${REF}-auth-token-code-verifier`,
      "asym_landing",
    ]);

    expect(clears.map((cookie) => cookie.name).sort()).toEqual(
      [
        `${policy.name}.0`,
        `${policy.name}.1`,
        policy.signalName,
        `sb-${REF}-auth-token`,
        `sb-${REF}-auth-token-code-verifier`,
      ].sort(),
    );

    for (const cookie of clears) {
      expect(cookie.value).toBe("");
      expect(cookie.options).toMatchObject({
        path: "/",
        secure: true,
        maxAge: 0,
      });
    }
  });

  it("a request over HTTPS carrying only an unprefixed sb-* session is not a session; the active name or its chunk is", () => {
    const at = (url: string, cookie: string) =>
      requestCarriesSupabaseSession(new Request(url, { headers: { cookie } }));

    vi.stubEnv("VERCEL_ENV", "");
    expect(
      at(
        "https://admin.ministry.org/api/x",
        `sb-${ENV_REF}-auth-token=base64-e30`,
      ),
    ).toBe(false);
    expect(
      at(
        "https://admin.ministry.org/api/x",
        `__Host-sb-${ENV_REF}-auth-token.0=base64-e30`,
      ),
    ).toBe(true);
    expect(
      at(
        "https://admin.ministry.org/api/x",
        `__Host-sb-${ENV_REF}-auth-token-code-verifier=v`,
      ),
    ).toBe(false);
    expect(
      at("http://localhost:3000/api/x", `sb-${ENV_REF}-auth-token=base64-e30`),
    ).toBe(true);
  });
});

describe("AL-2671 N6 PR 1, invariant 5: the tab signal", () => {
  it("is written with the session, readable by script, holds no token, no user id and no address, and stays the same across a refresh (D-18, fix round 1, R3: tied to the session, never computable from the person)", async () => {
    const { client, writes, policy, jar } = serverClientAt(
      "https://admin.ministry.org",
    );

    const access = jwt("s-1");
    await client.auth.setSession({
      access_token: access,
      refresh_token: "refresh-1",
    });
    const signal = writes.flat().find((c) => c.name === policy.signalName);
    expect(signal?.options).toEqual({
      path: "/",
      sameSite: "lax",
      httpOnly: false,
      secure: true,
      maxAge: FOUR_HUNDRED_DAYS,
    });
    assert.isDefined(signal);
    const value = signal.value;
    expect(value).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(value).not.toBe(
      createHash("sha256")
        .update(`asym-session-signal:${USER_ID}`)
        .digest("base64url")
        .slice(0, 22),
    );

    for (const secret of [USER_ID, EMAIL, "refresh-1", ...access.split(".")]) {
      expect(value).not.toContain(secret);
    }

    writes.length = 0;
    const again = serverClientAt("https://admin.ministry.org", jar);
    await again.client.auth.setSession({
      access_token: jwt("s-1"),
      refresh_token: "refresh-2",
    });
    expect(
      again.writes.flat().some((cookie) => cookie.name === policy.signalName),
    ).toBe(false);
  });

  it("settling a request with no session clears a stale signal, and with a session and no signal writes it", async () => {
    const policy = policyFor("https://admin.ministry.org");

    const stale = serverClientAt(
      "https://admin.ministry.org",
      new Map([[policy.signalName, "stale"]]),
    );

    await stale.settle();
    expect(stale.writes.flat()).toEqual([
      {
        name: policy.signalName,
        value: "",
        options: {
          path: "/",
          sameSite: "lax",
          httpOnly: false,
          secure: true,
          maxAge: 0,
        },
      },
    ]);
    expect(stale.headers.at(-1)?.["Cache-Control"]).toBe(SESSION_CACHE_CONTROL);

    const held = serverClientAt("https://admin.ministry.org");
    await held.client.auth.setSession({
      access_token: jwt("s-1"),
      refresh_token: "refresh-1",
    });
    held.jar.delete(policy.signalName);
    const later = serverClientAt("https://admin.ministry.org", held.jar);
    await later.settle();
    expect(later.writes.flat().map((cookie) => cookie.name)).toEqual([
      policy.signalName,
    ]);

    const quiet = serverClientAt("https://admin.ministry.org");
    await quiet.settle();
    expect(quiet.writes).toEqual([]);
  });
});

describe("AL-2671 N6 PR 1 fix round 1, R3: the tab signal is tied to the session, not the person", () => {
  async function signalOfSignIn(sessionId: string, origin: string) {
    const { client, writes, policy } = serverClientAt(origin);
    await client.auth.setSession({
      access_token: jwt(sessionId),
      refresh_token: `refresh-${sessionId}`,
    });

    return writes.flat().find((c) => c.name === policy.signalName)?.value;
  }

  it("two sign-ins of one person give two different signals", async () => {
    const first = await signalOfSignIn("s-1", "https://admin.ministry.org");
    const second = await signalOfSignIn("s-2", "https://admin.ministry.org");
    expect(first).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first).not.toBe(second);
  });

  it("the server reads the signal the module writes for the request's own session, so the page can compare like with like", async () => {
    const client = await createRequestClient(null, { fetch: providerFetch() });
    await client.auth.setSession({
      access_token: jwt("s-7"),
      refresh_token: "refresh-7",
    });

    const written = h.sets.find((cookie) =>
      cookie.name.endsWith("asym-session"),
    );

    expect(written?.value).toMatch(/^[A-Za-z0-9_-]{22}$/);
    await expect(readSessionSignal()).resolves.toBe(written?.value);
  });

  it("the server reads no signal for a request with no session", async () => {
    await expect(readSessionSignal()).resolves.toBeNull();
  });
});

describe("AL-2671 N6 PR 1, invariant 1: the request's own server client", () => {
  it("names and marks the session from the request's host and forwarded protocol", async () => {
    vi.stubEnv("VERCEL_ENV", "");
    const fetch = providerFetch();
    const client = await createRequestClient(null, { fetch });
    await client.auth.setSession({
      access_token: jwt("s-1"),
      refresh_token: "refresh-1",
    });
    const names = h.sets.map((cookie) => cookie.name);
    expect(names).toContain(`__Host-sb-${ENV_REF}-auth-token.0`);
    expect(names).toContain("__Host-asym-session");

    for (const cookie of h.sets.filter((c) => c.name.includes("auth-token"))) {
      expect(cookie.options).toMatchObject({
        path: "/",
        sameSite: "lax",
        httpOnly: true,
        secure: true,
      });
    }

    h.sets.length = 0;
    h.jar.clear();
    h.host = "localhost:3000";
    h.proto = "http";
    const local = await createRequestClient(null, { fetch });
    await local.auth.setSession({
      access_token: jwt("s-1"),
      refresh_token: "refresh-1",
    });
    expect(h.sets.map((cookie) => cookie.name)).toContain(
      `sb-${ENV_REF}-auth-token.0`,
    );
  });
});

function browserClientMakers(root: string): string[] {
  const relativeFiles = ["apps", "packages"]
    .flatMap((directory) =>
      existsSync(path.join(root, directory))
        ? z
            .array(z.string())
            .parse(collectTypeScriptFiles(path.join(root, directory), root))
        : [],
    )
    .map((file) => path.relative(root, file).split(path.sep).join("/"));

  return relativeFiles
    .filter(
      (file) =>
        collectBrowserClientViolationsFromSource(
          file,
          readFileSync(path.join(root, file), "utf-8"),
        ).length > 0,
    )
    .sort();
}

describe("AL-2671 N6 PR 1, invariant 1: no Supabase client is made outside the module", () => {
  const sources = execFileSync(
    "git",
    ["ls-files", "--", "apps", "packages", ":!**/*.test.*", ":!**/tests/**"],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .split("\n")
    .filter(
      (file) =>
        /\.(ts|tsx|mts|mjs)$/.test(file) && existsSync(path.join(ROOT, file)),
    );

  it("every file that makes a server client takes its cookie options from sessionCookieClient", () => {
    const missing: string[] = [];
    let sites = 0;

    for (const file of sources) {
      const text = readFileSync(path.join(ROOT, file), "utf-8");

      const uses = text
        .split("\n")
        .filter(
          (line) =>
            /\bcreateServerClient\b/.test(line) &&
            !/^\s*import\b|typeof createServerClient|^\s*\*/.test(line),
        ).length;

      if (uses === 0) {
        continue;
      }

      sites += uses;
      const wrapped = (text.match(/\bsessionCookieClient\(/g) ?? []).length;

      if (wrapped < 1) {
        missing.push(file);
      }
    }

    expect(sites).toBeGreaterThanOrEqual(13);
    expect(missing).toEqual([]);
  });

  it("no file under apps or packages makes a browser database client, in any form the data-boundary gate follows (the pin relies on the gate's file walk and its patterns for every form; AL-2671 N6 part 3a)", () => {
    expect(browserClientMakers(ROOT)).toEqual([]);
  });
});

describe("the browser client pin reads every file the data-boundary gate reads (AL-2671 N6 part 3a, fix round)", () => {
  const MAKER = 'export const client = createBrowserClient("url", "key");\n';

  const repository = (
    tracked: Record<string, string>,
    untracked: Record<string, string> = {},
  ) => {
    const root = mkdtempSync(path.join(tmpdir(), "browser-client-pin-"));

    const write = (files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), text);
      }
    };

    write(tracked);
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "-A"], { cwd: root });
    write(untracked);

    return root;
  };

  it.each([".js", ".jsx", ".cts", ".cjs"])(
    "finds a browser database client made in a %s product file",
    (extension) => {
      const file = `apps/admin/lib/maker${extension}`;
      expect(browserClientMakers(repository({ [file]: MAKER }))).toEqual([
        file,
      ]);
    },
  );

  it("finds one made in a product file under a directory named tests", () => {
    const file = "apps/donor/app/tests/page.tsx";
    expect(browserClientMakers(repository({ [file]: MAKER }))).toEqual([file]);
  });

  it("finds one made in a file not yet tracked", () => {
    const file = "packages/lib/maker.ts";
    expect(browserClientMakers(repository({}, { [file]: MAKER }))).toEqual([
      file,
    ]);
  });
});
