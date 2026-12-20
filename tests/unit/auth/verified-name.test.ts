import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const TA = "00000000-0000-0000-0000-000000000001";

const mocks = vi.hoisted(() => ({ createClient: vi.fn() }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The verified-name contract covers constructor failure, public client options and fresh construction per lookup, all before transport can observe a request.
vi.mock("@supabase/supabase-js", () => ({
  createClient: mocks.createClient,
}));

const {
  isLegacyPlatformHost,
  lookUpVerifiedName,
  lookUpVerifiedNameSurfaces,
  refuseInactiveCustomHost,
  SURFACE_ADMISSION,
  VERIFIED_NAME_TIMEOUT_MS,
} = await import("../../../packages/auth/verified-name");

type Answer = { data: unknown; error: unknown };

function row(
  overrides: {
    tenant_id?: string;
    generation?: number | string;
    is_home?: boolean | string;
    surfaces?: string | (string | number)[];
    state?: string | number;
  } = {},
) {
  return {
    tenant_id: TA,
    site_id: null,
    generation: 7,
    surfaces: ["website", "donor_account", "staff", "missionary"],
    state: "active",
    is_home: true,
    ...overrides,
  };
}

interface LookupCall {
  fn: string;
  args: unknown;
  signal?: AbortSignal;
}

function fakeClient(answer: Answer | (() => Promise<Answer>)) {
  const calls: LookupCall[] = [];

  const client = {
    rpc(fn: string, args: unknown) {
      const call: LookupCall = {
        fn,
        args,
      };

      calls.push(call);

      return {
        abortSignal(signal: AbortSignal) {
          call.signal = signal;

          return "data" in answer ? Promise.resolve(answer) : answer();
        },
      };
    },
  };

  return { client, calls };
}

function answering(data: unknown) {
  return fakeClient({ data, error: null }).client;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
  mocks.createClient.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the per-surface admission constant", () => {
  it("admits staff on a ready or active home, missionary and donor_account on an active home, and website on any active name", () => {
    expect(SURFACE_ADMISSION).toEqual({
      staff: { states: ["ready", "active"], home: true },
      missionary: { states: ["active"], home: true },
      donor_account: { states: ["active"], home: true },
      website: { states: ["active"], home: false },
    });
    expect(VERIFIED_NAME_TIMEOUT_MS).toBe(3000);
  });
});

describe("lookUpVerifiedName: admitted", () => {
  it.each([
    ["staff", "active"],
    ["missionary", "active"],
    ["staff", "ready"],
  ] as const)(
    "admits %s on a %s home with the organization and generation",
    async (surface, state) => {
      await expect(
        lookUpVerifiedName(
          "give-hope-demo.localhost:25060",
          surface,
          answering([row({ state })]),
        ),
      ).resolves.toEqual({ kind: "admitted", tenantId: TA, generation: 7 });
    },
  );

  it("asks for exactly the stamped host, port kept, through the one function", async () => {
    const { client, calls } = fakeClient({ data: [row()], error: null });
    await lookUpVerifiedName("give-hope-demo.localhost:25060", "staff", client);
    expect(calls).toHaveLength(1);
    const call1 = calls[0];
    assert.isDefined(call1);
    expect(call1.fn).toBe("resolve_verified_host");
    const call2 = calls[0];
    assert.isDefined(call2);
    expect(call2.args).toEqual({
      p_host: "give-hope-demo.localhost:25060",
    });
    const call3 = calls[0];
    assert.isDefined(call3);
    expect(call3.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("lookUpVerifiedName: refused, with the first reason that applies", () => {
  it.each([
    ["no row", "staff", [], "unknown"],
    [
      "a ready home, missionary",
      "missionary",
      [row({ state: "ready" })],
      "not_ready",
    ],
    [
      "an active name that is not home",
      "staff",
      [row({ is_home: false })],
      "not_home",
    ],
    [
      "a home without the surface",
      "missionary",
      [row({ surfaces: ["website", "donor_account", "staff"] })],
      "not_for_surface",
    ],
    [
      "ready, not home and without the surface: not_ready first",
      "missionary",
      [row({ state: "ready", is_home: false, surfaces: ["website"] })],
      "not_ready",
    ],
    [
      "active, not home and without the surface: not_home before not_for_surface",
      "staff",
      [row({ is_home: false, surfaces: ["website"] })],
      "not_home",
    ],
  ] as const)("%s", async (_label, surface, data, reason) => {
    await expect(
      lookUpVerifiedName("n2-second.localhost:25060", surface, answering(data)),
    ).resolves.toEqual({ kind: "refused", reason });
  });
});

describe("lookUpVerifiedName: unavailable", () => {
  it.each([
    ["an error answer", { data: null, error: { message: "boom" } }],
    ["a non-array", { data: row(), error: null }],
    ["two rows", { data: [row(), row()], error: null }],
    [
      "an upper-case tenant id",
      {
        data: [row({ tenant_id: "00000000-0000-0000-0000-00000000000A" })],
        error: null,
      },
    ],
    [
      "a tenant id that is not a UUID",
      { data: [row({ tenant_id: "tenant-a" })], error: null },
    ],
    ["a zero generation", { data: [row({ generation: 0 })], error: null }],
    ["a negative generation", { data: [row({ generation: -1 })], error: null }],
    [
      "a fractional generation",
      { data: [row({ generation: 1.5 })], error: null },
    ],
    ["a string generation", { data: [row({ generation: "7" })], error: null }],
    [
      "an unsafe generation",
      { data: [row({ generation: 2 ** 53 })], error: null },
    ],
    ["a string is_home", { data: [row({ is_home: "true" })], error: null }],
    [
      "surfaces not an array",
      { data: [row({ surfaces: "staff" })], error: null },
    ],
    [
      "surfaces not strings",
      { data: [row({ surfaces: ["staff", 1] })], error: null },
    ],
    [
      "a state that is not a string",
      { data: [row({ state: 1 })], error: null },
    ],
    ["a row that is not an object", { data: [null], error: null }],
  ])("on %s", async (_label, answer) => {
    await expect(
      lookUpVerifiedName("x.localhost", "staff", fakeClient(answer).client),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("on a thrown call and on a rejected call", async () => {
    const throwing = {
      rpc(): never {
        throw new Error("socket");
      },
    };

    await expect(
      lookUpVerifiedName("x.localhost", "staff", throwing),
    ).resolves.toEqual({ kind: "unavailable" });
    await expect(
      lookUpVerifiedName(
        "x.localhost",
        "staff",
        fakeClient(() => Promise.reject(new Error("reset"))).client,
      ),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("when no answer comes within three seconds, and aborts the call", async () => {
    vi.useFakeTimers();
    const { client, calls } = fakeClient(() => new Promise<Answer>(() => {}));
    const pending = lookUpVerifiedName("x.localhost", "staff", client);
    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS - 1);
    let settled = false;

    const observed = pending.then((result) => {
      settled = true;

      return result;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(observed).resolves.toEqual({ kind: "unavailable" });
    const call4 = calls[0];
    assert.isDefined(call4);
    assert.isDefined(call4.signal);
    expect(call4.signal.aborted).toBe(true);
  });

  it.each([
    ["the URL", { url: undefined, key: "publishable-key" }],
    ["the key", { url: "https://example.supabase.co", key: undefined }],
  ])("when %s is missing, without making a client", async (_label, config) => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", config.url);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", config.key);
    await expect(lookUpVerifiedName("x.localhost", "staff")).resolves.toEqual({
      kind: "unavailable",
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("when making the client throws", async () => {
    mocks.createClient.mockImplementation(() => {
      throw new Error("bad url");
    });
    await expect(lookUpVerifiedName("x.localhost", "staff")).resolves.toEqual({
      kind: "unavailable",
    });
  });
});

describe("the lookup client", () => {
  it("is made only when a lookup runs, from the public configuration, with no session and no person's token", async () => {
    expect(mocks.createClient).not.toHaveBeenCalled();
    mocks.createClient.mockReturnValue(answering([row()]));
    await expect(
      lookUpVerifiedName("give-hope-demo.localhost:25060", "missionary"),
    ).resolves.toEqual({ kind: "admitted", tenantId: TA, generation: 7 });
    expect(mocks.createClient).toHaveBeenCalledExactlyOnceWith(
      "https://example.supabase.co",
      "publishable-key",
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
  });

  it("is made again for every lookup: nothing is cached across requests", async () => {
    mocks.createClient
      .mockReturnValueOnce(answering([row()]))
      .mockReturnValueOnce(
        answering([row({ tenant_id: "00000000-0000-0000-0000-000000000002" })]),
      );
    await expect(
      lookUpVerifiedName("n.localhost", "staff"),
    ).resolves.toMatchObject({ tenantId: TA });
    await expect(
      lookUpVerifiedName("n.localhost", "staff"),
    ).resolves.toMatchObject({
      tenantId: "00000000-0000-0000-0000-000000000002",
    });
    expect(mocks.createClient).toHaveBeenCalledTimes(2);
  });
});

const TB = "00000000-0000-0000-0000-000000000002";

describe("lookUpVerifiedNameSurfaces: donor_account and website in one lookup", () => {
  it.each([
    [
      "home-a (active home, all four surfaces)",
      [row({ tenant_id: TA })],
      {
        donor_account: { kind: "admitted", tenantId: TA, generation: 7 },
        website: { kind: "admitted", tenantId: TA, generation: 7 },
      },
    ],
    [
      "home-b (active home, all four surfaces)",
      [row({ tenant_id: TB })],
      {
        donor_account: { kind: "admitted", tenantId: TB, generation: 7 },
        website: { kind: "admitted", tenantId: TB, generation: 7 },
      },
    ],
    [
      "site-a (active, website only, not home: not_home precedes not_for_surface)",
      [row({ tenant_id: TA, is_home: false, surfaces: ["website"] })],
      {
        donor_account: { kind: "refused", reason: "not_home" },
        website: { kind: "admitted", tenantId: TA, generation: 7 },
      },
    ],
    [
      "second-a (active, website and donor_account, not home)",
      [
        row({
          tenant_id: TA,
          is_home: false,
          surfaces: ["website", "donor_account"],
        }),
      ],
      {
        donor_account: { kind: "refused", reason: "not_home" },
        website: { kind: "admitted", tenantId: TA, generation: 7 },
      },
    ],
    [
      "active home without donor_account (website only): not_for_surface",
      [row({ tenant_id: TA, is_home: true, surfaces: ["website"] })],
      {
        donor_account: { kind: "refused", reason: "not_for_surface" },
        website: { kind: "admitted", tenantId: TA, generation: 7 },
      },
    ],
    [
      "bare-b (active home, donor_account only)",
      [row({ tenant_id: TB, is_home: true, surfaces: ["donor_account"] })],
      {
        donor_account: { kind: "admitted", tenantId: TB, generation: 7 },
        website: { kind: "refused", reason: "not_for_surface" },
      },
    ],
    [
      "ready-b (ready home, all four surfaces)",
      [row({ tenant_id: TB, state: "ready" })],
      {
        donor_account: { kind: "refused", reason: "not_ready" },
        website: { kind: "refused", reason: "not_ready" },
      },
    ],
    [
      "no row: unknown for both",
      [],
      {
        donor_account: { kind: "refused", reason: "unknown" },
        website: { kind: "refused", reason: "unknown" },
      },
    ],
  ])(
    "answers both donor surfaces from one rpc call on %s",
    async (_label, data, expectedDecisions) => {
      const { client, calls } = fakeClient({ data, error: null });
      await expect(
        lookUpVerifiedNameSurfaces(
          "give-hope-demo.localhost:25160",
          ["donor_account", "website"],
          client,
        ),
      ).resolves.toEqual({ kind: "resolved", decisions: expectedDecisions });
      expect(calls).toHaveLength(1);
      const call5 = calls[0];
      assert.isDefined(call5);
      expect(call5.fn).toBe("resolve_verified_host");
      const call6 = calls[0];
      assert.isDefined(call6);
      expect(call6.args).toEqual({
        p_host: "give-hope-demo.localhost:25160",
      });
      const call7 = calls[0];
      assert.isDefined(call7);
      expect(call7.signal).toBeInstanceOf(AbortSignal);
    },
  );

  it.each([
    ["an error answer", { data: null, error: { message: "boom" } }],
    ["a non-array", { data: row(), error: null }],
    ["two rows", { data: [row(), row()], error: null }],
    [
      "an upper-case tenant id",
      {
        data: [row({ tenant_id: "00000000-0000-0000-0000-00000000000A" })],
        error: null,
      },
    ],
    ["a zero generation", { data: [row({ generation: 0 })], error: null }],
    ["a string is_home", { data: [row({ is_home: "true" })], error: null }],
    [
      "surfaces not strings",
      { data: [row({ surfaces: ["website", 1] })], error: null },
    ],
    [
      "a state that is not a string",
      { data: [row({ state: 1 })], error: null },
    ],
    ["a null row", { data: [null], error: null }],
  ])("returns unavailable for both surfaces on %s", async (_label, answer) => {
    const { client, calls } = fakeClient(answer);
    await expect(
      lookUpVerifiedNameSurfaces(
        "x.localhost",
        ["donor_account", "website"],
        client,
      ),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(calls).toHaveLength(1);
  });

  it("returns unavailable on thrown, rejected, missing-config, client-throw and timed-out calls", async () => {
    const throwing = {
      rpc(): never {
        throw new Error("socket");
      },
    };

    await expect(
      lookUpVerifiedNameSurfaces(
        "x.localhost",
        ["donor_account", "website"],
        throwing,
      ),
    ).resolves.toEqual({ kind: "unavailable" });

    await expect(
      lookUpVerifiedNameSurfaces(
        "x.localhost",
        ["donor_account", "website"],
        fakeClient(() => Promise.reject(new Error("reset"))).client,
      ),
    ).resolves.toEqual({ kind: "unavailable" });

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    await expect(
      lookUpVerifiedNameSurfaces("x.localhost", ["donor_account", "website"]),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(mocks.createClient).not.toHaveBeenCalled();

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    mocks.createClient.mockImplementation(() => {
      throw new Error("bad url");
    });
    await expect(
      lookUpVerifiedNameSurfaces("x.localhost", ["donor_account", "website"]),
    ).resolves.toEqual({ kind: "unavailable" });

    vi.useFakeTimers();
    const { client, calls } = fakeClient(() => new Promise<Answer>(() => {}));

    const pending = lookUpVerifiedNameSurfaces(
      "x.localhost",
      ["donor_account", "website"],
      client,
    );

    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({ kind: "unavailable" });
    const call8 = calls[0];
    assert.isDefined(call8);
    assert.isDefined(call8.signal);
    expect(call8.signal.aborted).toBe(true);
  });
});

describe("G1: isLegacyPlatformHost (now isCoreName, N5 part 2) exempts loopback, Core suffixes and exact configured names only", () => {
  const customEnv = {
    OPERATIONS_NAMES: "ops-custom.example.org,ops-port.example.net:443",
    VERCEL_URL: "preview-123.custom-vercel.org",
    VERCEL_BRANCH_URL: "https://branch-456.custom-vercel.org/path",
    VERCEL_PROJECT_PRODUCTION_URL: "prod-core.custom-core.org:443",
  };

  it.each([
    ["IPv4 loopback 127.0.0.1", "127.0.0.1", true],
    ["IPv4 loopback with port", "127.0.0.1:3000", true],
    ["IPv4 loopback upper 127/8", "127.255.255.254", true],
    ["IPv4 unspecified 0.0.0.0", "0.0.0.0", true],
    ["IPv4 unspecified with port", "0.0.0.0:3000", true],
    ["IPv6 loopback bare ::1", "::1", true],
    ["IPv6 loopback bracketed [::1]", "[::1]", true],
    ["IPv6 loopback bracketed with port", "[::1]:3000", true],
    ["IPv6 loopback expanded", "0:0:0:0:0:0:0:1", true],
    ["DNS name starting with 127 label", "127.example.org", false],
    ["DNS name starting with 127.0.0.1", "127.0.0.1.example.org", false],
    ["DNS name starting with 0.0.0.0", "0.0.0.0.example.org", false],
    ["invalid IPv4 octet > 255", "127.0.0.256", false],
    ["non-loopback IPv4", "128.0.0.1", false],
    ["non-loopback IPv6 ::2", "::2", false],
    ["trailing junk after bracketed ::1", "[::1]evil", false],
    ["suffix localhost exact", "localhost", true],
    ["suffix localhost subdomain", "demo.localhost:3000", false],
    ["suffix localhost partial label", "notlocalhost", false],
    ["suffix localhost embedded", "localhost.example.org", false],
    ["suffix asymmetric.al exact", "asymmetric.al", true],
    ["suffix asymmetric.al subdomain", "app.asymmetric.al", true],
    ["suffix asymmetric.al partial", "notasymmetric.al", false],
    ["suffix asymmetric.al embedded", "a.asymmetric.al.example.org", false],
    ["suffix asymmetrical.org exact", "asymmetrical.org", true],
    ["suffix asymmetrical.org subdomain", "ops.asymmetrical.org", true],
    ["suffix asymmetrical.org partial", "notasymmetrical.org", false],
    [
      "suffix asymmetrical.org embedded",
      "a.asymmetrical.org.example.org",
      false,
    ],
    ["suffix vercel.app exact", "vercel.app", false],
    ["suffix vercel.app subdomain", "core.vercel.app", false],
    ["suffix vercel.app partial", "myvercel.app", false],
    ["suffix vercel.app embedded", "x.vercel.app.example.org", false],
    ["suffix test exact", "test", false],
    ["suffix test subdomain", "app.test", false],
    ["suffix test partial", "contest", false],
    ["suffix test embedded", "app.test.example.org", false],
    ["suffix example exact", "example", false],
    ["suffix example subdomain", "app.example", false],
    ["suffix example partial", "myexample", false],
    ["suffix example embedded", "app.example.org", false],
    ["suffix invalid exact", "invalid", false],
    ["suffix invalid subdomain", "app.invalid", false],
    ["suffix invalid partial", "notinvalid", false],
    ["suffix invalid embedded", "app.invalid.example.org", false],
    ["suffix local exact", "local", false],
    ["suffix local subdomain", "app.local", false],
    ["suffix local partial", "notlocal", false],
    ["suffix local embedded", "app.local.example.org", false],
    ["suffix internal exact", "internal", false],
    ["suffix internal subdomain", "app.internal", false],
    ["suffix internal partial", "notinternal", false],
    ["suffix internal embedded", "app.internal.example.org", false],
    ["suffix arpa exact", "arpa", false],
    ["suffix arpa subdomain", "in-addr.arpa", false],
    ["suffix arpa partial", "notarpa", false],
    ["suffix arpa embedded", "in-addr.arpa.example.org", false],
    ["OPERATIONS_NAMES exact", "ops-custom.example.org", true],
    ["OPERATIONS_NAMES with port", "ops-port.example.net", true],
    ["OPERATIONS_NAMES subdomain refused", "sub.ops-custom.example.org", false],
    [
      "OPERATIONS_NAMES embedded refused",
      "ops-custom.example.org.evil.net",
      false,
    ],
    ["VERCEL_URL exact", "preview-123.custom-vercel.org", true],
    [
      "VERCEL_URL subdomain refused",
      "sub.preview-123.custom-vercel.org",
      false,
    ],
    ["VERCEL_BRANCH_URL exact", "branch-456.custom-vercel.org", true],
    [
      "VERCEL_BRANCH_URL subdomain refused",
      "sub.branch-456.custom-vercel.org",
      false,
    ],
    ["VERCEL_PROJECT_PRODUCTION_URL exact", "prod-core.custom-core.org", true],
    [
      "VERCEL_PROJECT_PRODUCTION_URL subdomain refused",
      "sub.prod-core.custom-core.org",
      false,
    ],
  ] as const)("%s (%s) -> %s", (_label, host, expected) => {
    expect(isLegacyPlatformHost(host, customEnv)).toBe(expected);
  });

  it("refuses an attached non-active custom name like 127.example.org with 404 no-store", async () => {
    const { NextRequest } = await import("next/server");

    const req = new NextRequest("https://127.example.org/about", {
      headers: { host: "127.example.org" },
    });

    const res = await refuseInactiveCustomHost(
      req,
      customEnv,
      answering([row({ state: "claimed", is_home: false })]),
    );

    expect(res?.status).toBe(404);
    expect(res?.headers.get("cache-control")).toBe("no-store");
  });

  it("P1: strips trailing dot and port before testing any exemption including loopback addresses", async () => {
    const cases = [
      ["127.0.0.1.", true],
      ["127.0.0.1.:3000", true],
      ["0.0.0.0.", true],
      ["localhost.", true],
      ["LOCALHOST.:3000", true],
      ["127.0.0.1.example.org", false],
      ["127.example.org.", false],
    ] as const;

    for (const [host, expected] of cases) {
      expect(isLegacyPlatformHost(host, customEnv), host).toBe(expected);
    }

    const { NextRequest } = await import("next/server");

    const req = new NextRequest("http://127.0.0.1/about", {
      headers: { host: "127.0.0.1." },
    });

    const res = await refuseInactiveCustomHost(req, customEnv, answering([]));
    expect(res).toBeNull();
  });
});
