import { afterEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "http://localhost:3030";

const COMPLETE = {
  SKIP_ENV_VALIDATION: "",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
  NEXT_PUBLIC_APP_URL: ORIGIN,
  VERCEL: "",
  VERCEL_ENV: "",
  VERCEL_TARGET_ENV: "",
  QUICKBOOKS_CONNECT_ENABLED: "true",
  QUICKBOOKS_ENVIRONMENT: "sandbox",
  QUICKBOOKS_CLIENT_ID: "client",
  QUICKBOOKS_CLIENT_SECRET: "client-secret",
  XERO_CONNECT_ENABLED: "",
  XERO_ENVIRONMENT: "",
  XERO_CLIENT_ID: "",
  XERO_CLIENT_SECRET: "",
  ACCOUNTING_CREDENTIAL_KEY: "k".repeat(32),
};

async function outsideBooks(
  overrides: Record<string, string> = {},
  origin = ORIGIN,
) {
  vi.resetModules();

  for (const [name, value] of Object.entries({ ...COMPLETE, ...overrides })) {
    vi.stubEnv(name, value);
  }

  const { outsideBooksFor } =
    await import("../../../../../packages/api/src/admin/accounting/connection-setup");

  return outsideBooksFor(
    new Request(`${origin}/api/admin/accounting/connection`, {
      headers: { host: new URL(origin).host },
    }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("whether this deployment can reach QuickBooks Online", () => {
  it("can when the switch, the app and the key are all there, and returns to its own address", async () => {
    const outside = await outsideBooks();
    expect(outside?.providers).toHaveLength(1);

    const [provider] = outside?.providers ?? [];
    expect(provider).toMatchObject({
      provider: "quickbooks_online",
      environment: "sandbox",
      clientId: "client",
    });

    const url = new URL(provider?.authorizationUrl("s") ?? "");
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${ORIGIN}/api/admin/accounting/connection/quickbooks/callback`,
    );
  });

  it.each([
    "QUICKBOOKS_CONNECT_ENABLED",
    "QUICKBOOKS_ENVIRONMENT",
    "QUICKBOOKS_CLIENT_ID",
    "QUICKBOOKS_CLIENT_SECRET",
    "ACCOUNTING_CREDENTIAL_KEY",
    "NEXT_PUBLIC_APP_URL",
  ])("can't without %s", async (name) => {
    await expect(outsideBooks({ [name]: "" })).resolves.toBeNull();
  });

  it.each(["", "1"])(
    "can't while the switch is off, also where the settings aren't checked (%s)",
    async (skipped) => {
      await expect(
        outsideBooks({
          QUICKBOOKS_CONNECT_ENABLED: "false",
          SKIP_ENV_VALIDATION: skipped,
        }),
      ).resolves.toBeNull();
    },
  );

  it("can't from an address Intuit wouldn't return to", async () => {
    await expect(outsideBooks({}, "http://localhost:3999")).resolves.toBeNull();
  });
});

const XERO = {
  QUICKBOOKS_CONNECT_ENABLED: "",
  XERO_CONNECT_ENABLED: "true",
  XERO_ENVIRONMENT: "production",
  XERO_CLIENT_ID: "xero-client",
  XERO_CLIENT_SECRET: "xero-secret",
};

describe("whether this deployment can reach Xero", () => {
  it("can on its own, and returns to Xero's own address", async () => {
    const outside = await outsideBooks(XERO);
    expect(outside?.providers).toHaveLength(1);

    const [provider] = outside?.providers ?? [];
    expect(provider).toMatchObject({
      provider: "xero",
      environment: "production",
      clientId: "xero-client",
    });

    const url = new URL(provider?.authorizationUrl("s") ?? "");
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${ORIGIN}/api/admin/accounting/connection/xero/callback`,
    );
  });

  it("can beside QuickBooks Online", async () => {
    const outside = await outsideBooks({
      ...XERO,
      QUICKBOOKS_CONNECT_ENABLED: "true",
    });

    expect(outside?.providers.map(({ provider }) => provider)).toEqual([
      "quickbooks_online",
      "xero",
    ]);
  });

  it.each([
    "XERO_CONNECT_ENABLED",
    "XERO_ENVIRONMENT",
    "XERO_CLIENT_ID",
    "XERO_CLIENT_SECRET",
    "ACCOUNTING_CREDENTIAL_KEY",
  ])("can't without %s", async (name) => {
    await expect(outsideBooks({ ...XERO, [name]: "" })).resolves.toBeNull();
  });
});
