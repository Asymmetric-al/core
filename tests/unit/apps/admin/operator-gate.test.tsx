// @vitest-environment node

import { OperatorAreaClient } from "../../../../apps/admin/app/(operator)/operator/operator-area-client";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { redirect } from "next/navigation";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

interface OperatorState {
  headers: Headers;
  user: {
    id: string;
    factors?: { id: string; factor_type: string; status: string }[];
  } | null;
  list: { data: unknown; error: { code: string; message: string } | null };
  clientError: Error | null;
  clients: number;
  scopes: (string | null)[];
  rpcCalls: string[];
  order: string[];
}

const state = vi.hoisted((): OperatorState => ({
  headers: new Headers(),
  user: null,
  list: {
    data: true,
    error: null,
  },
  clientError: null,
  clients: 0,
  scopes: [],
  rpcCalls: [],
  order: [],
}));

let unexpected: Error | undefined;

function sessionCookies() {
  return [
    {
      name: "__Host-sb-127-auth-token",
      value: JSON.stringify({
        access_token: "offline-user",
        refresh_token: "offline-refresh",
        expires_at: 4_102_444_800,
      }),
    },
  ];
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Operator admission must read headers only after connection and stop before opening the cookie store for a scoped request. Vitest has no request store.
vi.mock("next/headers", () => ({
  cookies: async () => {
    if (state.clientError !== null) {
      throw state.clientError;
    }

    state.clients += 1;

    return {
      getAll: () => (state.user === null ? [] : sessionCookies()),
      get: () => undefined,
    };
  },
  headers: async () => {
    state.order.push("headers");

    return state.headers;
  },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Record connection before the first admission read without a running Next server or prerender pass.
vi.mock("next/server", () => ({
  connection: async () => {
    state.order.push("connection");
  },
}));

const page =
  await import("../../../../apps/admin/app/(operator)/operator/page");

const { readOperatorAdmission } =
  await import("../../../../packages/auth/operator-area-server");

const OPS = "ops.example:3130";
const TENANT = "00000000-0000-0000-0000-000000000001";
const ROUTE_DIR = "apps/admin/app/(operator)";

const read = (file: string) =>
  readFileSync(path.join(process.cwd(), file), "utf-8");

function filesUnder(dir: string): string[] {
  const absolute = path.join(process.cwd(), dir);

  if (!existsSync(absolute)) {
    return [];
  }

  return readdirSync(absolute, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(process.cwd(), path.join(entry.parentPath, entry.name)),
    );
}

function admittedHeaders(extra: Record<string, string> = {}) {
  return new Headers({ host: OPS, ...extra });
}

async function expectRefused() {
  await expect(page.default()).rejects.toMatchObject({
    digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    message: "NEXT_HTTP_ERROR_FALLBACK;404",
  });
  expect(state.order.filter((step) => step === "connection")).toHaveLength(1);
  await expect(page.generateMetadata()).resolves.toEqual({});
}

beforeEach(() => {
  state.headers = admittedHeaders();
  state.user = { id: "00000000-0000-4000-8000-0000000000a1" };
  state.list = { data: true, error: null };
  state.clientError = null;
  state.clients = 0;
  state.scopes = [];
  state.rpcCalls = [];
  state.order = [];
  vi.stubEnv("OPERATIONS_NAMES", OPS);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      let request: Request;

      try {
        request = new Request(input, init);
      } catch (error) {
        unexpected = new Error("Malformed operator request", { cause: error });
        throw unexpected;
      }

      const { url, method } = request;
      const project = "http://127.0.0.1:54321";
      state.scopes.push(
        request.headers.get("x-asym-tenant"),
        request.headers.get("x-asym-assignment"),
      );

      if (method === "GET" && url === `${project}/auth/v1/user` && state.user) {
        return Response.json(state.user);
      }

      if (
        method === "POST" &&
        url === `${project}/rest/v1/rpc/caller_is_platform_operator`
      ) {
        state.rpcCalls.push("caller_is_platform_operator");

        if (state.list.error) {
          return Response.json(state.list.error, { status: 403 });
        }

        return Response.json(state.list.data);
      }

      unexpected = new Error(`Unexpected request: ${method} ${url}`);

      throw unexpected;
    },
  );

  vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

describe("AL-2675 WP2c part 2a, T3: the operator page's own check", () => {
  it("blocks (instant = false), caches nothing and has no loading boundary or Mission Control shell", () => {
    expect(page.instant).toBe(false);
    const source = read(`${ROUTE_DIR}/operator/page.tsx`);
    expect(source).toMatch(/^export const instant = false;$/m);
    const files = filesUnder(ROUTE_DIR);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/["']use cache/);
      expect(text, file).not.toMatch(
        /mc-shell|MCProvider|DocumentScopeProvider|TenantLink/,
      );
      expect(path.basename(file), file).not.toMatch(/^loading\./);
    }

    expect(filesUnder("apps/admin/app/(app)/operator")).toEqual([]);
  });

  it("reads the request once per render through React cache() and rethrows Next.js control flow first", () => {
    const source = read("packages/auth/operator-area-server.ts");
    expect(source).toContain("= cache(");
    expect(source).toMatch(/catch \((\w+)\) \{\s*unstable_rethrow\(\1\);/);
  });

  it("waits for the request (connection()) before it reads headers or the session, so no prefetch or prerender reaches Supabase", async () => {
    await readOperatorAdmission();
    expect(state.order.slice(0, 2)).toEqual(["connection", "headers"]);
  });

  it("admits a listed operator: the title, the heading and the client, and asks for no tenant", async () => {
    await expect(page.generateMetadata()).resolves.toEqual({
      title: "Operator area",
    });
    const html = renderToStaticMarkup(await page.default());
    expect(html).toMatch(/<h1[^>]*>Operator area<\/h1>/);
    const loadingClient = renderToStaticMarkup(<OperatorAreaClient />);
    expect(loadingClient).toContain('aria-busy="true"');
    expect(html).toContain(loadingClient);
    expect(state.scopes.length).toBeGreaterThan(0);
    expect(state.scopes.every((scope) => scope === null)).toBe(true);
    expect(state.rpcCalls).toContain("caller_is_platform_operator");
  });

  it.each([
    "x-asym-tenant",
    "x-asym-assignment",
    "x-asym-address-prefix",
    "x-asym-tenant-rewrite",
    "x-asym-name-tenant",
    "x-asym-name-generation",
    "x-asym-scope-generation",
  ])(
    "refuses with notFound() when the request carries the page scope header %s, before any session read",
    async (header) => {
      state.headers = admittedHeaders({ [header]: TENANT });
      await expectRefused();
      expect(state.clients).toBe(0);
    },
  );

  it.each([
    "x-asym-front-stamp",
    "x-asym-front-origin",
    "x-asym-front-anything",
  ])(
    "refuses with notFound() when the request carries %s, before any session read",
    async (header) => {
      state.headers = admittedHeaders({ [header]: "x" });
      await expectRefused();
      expect(state.clients).toBe(0);
    },
  );

  it.each([
    ["an unlisted host", { host: "unlisted.example" }],
    ["a forwarded host that differs", { host: OPS, "x-forwarded-host": "x" }],
    ["no host", {}],
  ])(
    "refuses with notFound() for %s, before any session read",
    async (_label, entries) => {
      state.headers = new Headers(entries);
      await expectRefused();
      expect(state.clients).toBe(0);
    },
  );

  it("refuses with notFound() while OPERATIONS_NAMES is unset", async () => {
    vi.stubEnv("OPERATIONS_NAMES", "");
    await expectRefused();
    expect(state.clients).toBe(0);
  });

  it("refuses with notFound() when there is no signed-in person", async () => {
    state.user = null;
    await expectRefused();
    expect(state.rpcCalls).not.toContain("caller_is_platform_operator");
  });

  it.each([
    ["false", { data: false, error: null }],
    ["null", { data: null, error: null }],
    ["a string", { data: "true", error: null }],
    ["a number", { data: 1, error: null }],
    ["an error", { data: null, error: { code: "42501", message: "x" } }],
  ])(
    "refuses with notFound() when the list answers %s",
    async (_label, answer) => {
      state.list = answer;
      await expectRefused();
      expect(state.rpcCalls).toContain("caller_is_platform_operator");
    },
  );

  it("B6: refuses with notFound() a person who is not on the list though their session passed a second factor", async () => {
    state.user = {
      id: "00000000-0000-4000-8000-0000000000b2",
      factors: [{ id: "f1", factor_type: "totp", status: "verified" }],
    };
    state.list = { data: false, error: null };
    await expectRefused();
    expect(state.rpcCalls).toContain("caller_is_platform_operator");
  });

  it("refuses with notFound() when the session client cannot be made", async () => {
    state.clientError = new Error("Supabase client misconfigured");
    await expectRefused();
    expect(state.rpcCalls).toEqual([]);
  });

  it("lets Next.js control flow thrown by a request read pass through", async () => {
    let signal: unknown;

    try {
      redirect("/login");
    } catch (error) {
      signal = error;
    }

    assert.instanceOf(signal, Error);
    state.clientError = signal;
    await expect(readOperatorAdmission()).rejects.toBe(signal);
  });
});
