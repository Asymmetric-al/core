import { isValidElement, Suspense } from "react";
import type { ReactElement, SuspenseProps } from "react";
import type { CheckoutPageClientProps } from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client";
import {
  beforeEach,
  afterEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { resolveAsyncElement } from "../../helpers/resolve-async-element";

const reads = vi.hoisted(() => ({ headers: 0, host: 0, user: 0 }));

const answers = vi.hoisted<{ rows: unknown[]; label: string | null }>(() => ({
  rows: [],
  label: "hope",
}));

const request = vi.hoisted<{
  host: string;
  order: string[];
  ready: Promise<void> | null;
  session: null | { answer?: unknown; throws?: boolean };
}>(() => ({
  host: "give.example.test",
  order: [],
  ready: null,
  session: null,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The streamed checkout needs a request store absent from Vitest. Counting host reads distinguishes the shell from the suspended body.
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [] }),
  headers: async () => {
    reads.headers += 1;

    return new Headers({ host: request.host });
  },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The prerender check must hold connection() unresolved until the test releases it and verify no earlier user read.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {
    request.order.push("connection");
    await request.ready;
  },
}));

const unexpected: string[] = [];
const TENANT = "00000000-0000-4000-8000-000000000001";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const rpc = new Request(input, init);

      if (
        rpc.method === "POST" &&
        new URL(rpc.url).pathname === "/rest/v1/rpc/donor_account_label" &&
        (await rpc.text()) === JSON.stringify({ p_tenant_id: TENANT })
      ) {
        return Response.json(answers.label);
      }

      if (
        rpc.method === "POST" &&
        rpc.url === "http://127.0.0.1:54321/rest/v1/rpc/resolve_verified_host"
      ) {
        reads.host += 1;

        return Response.json(answers.rows);
      }

      unexpected.push(`${rpc.method} ${rpc.url}`);
      throw new Error("Unexpected host lookup");
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The checkout must distinguish a missing session from thrown, refused and unavailable getUser results without a running Auth service.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        reads.user += 1;
        request.order.push("user");

        if (request.session?.throws) {
          throw new TypeError("fetch failed");
        }

        return request.session?.answer ?? { data: { user: null } };
      },
    },
  }),
}));

vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");

const { default: CheckoutPage } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/page");

const { CheckoutPageClient } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client");

type Element = ReactElement<SuspenseProps>;

function suspenseIn(node: unknown): Element | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = suspenseIn(child);

      if (found) {
        return found;
      }
    }

    return null;
  }

  if (!isValidElement<SuspenseProps>(node)) {
    return null;
  }

  if (node.type === Suspense) {
    return node;
  }

  return suspenseIn(node.props.children);
}

async function renderCheckout(boundary: Element | null) {
  assert.isNotNull(boundary);
  const checkout = await resolveAsyncElement(boundary);

  if (
    !isValidElement<CheckoutPageClientProps>(checkout) ||
    checkout.type !== CheckoutPageClient
  ) {
    throw new Error("Expected the checkout client inside Suspense");
  }

  return checkout;
}

const BOUNDARY_MESSAGE = "CheckoutPage must render its own Suspense boundary";
const FUND = "11111111-1111-4111-8111-111111111111";
const SITE = "22222222-2222-4222-8222-222222222222";

describe("AL-2681 part C item zero, item 57: the checkout page streams its request-time reads inside a boundary it owns", () => {
  it("the page awaits nothing itself: it answers at once with a Suspense boundary and a fallback, and has read neither the request nor the database", () => {
    const page: unknown = CheckoutPage({
      searchParams: Promise.resolve({ fund_id: FUND }),
    });

    expect(page).not.toBeInstanceOf(Promise);
    const boundary = suspenseIn(page);
    assert.isNotNull(boundary, BOUNDARY_MESSAGE);
    expect(boundary.props.fallback).toBeTruthy();
    expect(reads).toEqual({ headers: 0, host: 0, user: 0 });
  });

  it("inside the boundary the reads happen, and the checkout gets the link the address carried", async () => {
    const boundary = suspenseIn(
      CheckoutPage({ searchParams: Promise.resolve({ fund_id: FUND }) }),
    );

    expect(boundary, BOUNDARY_MESSAGE).not.toBeNull();

    const rendered = await renderCheckout(boundary);

    expect(rendered.type).toBe(CheckoutPageClient);
    expect(rendered.props.link.target).toEqual({ kind: "fund", id: FUND });
    expect(rendered.props.accountLinks).toBe(false);
    expect(reads.headers).toBe(1);
    expect(reads.host).toBeGreaterThan(0);
  });
});

describe("N5 part 2 invariant 2, test 2 (AL-2671): on an organization's name the checkout page opens no session", () => {
  it("gives checkout, restart and claim links the website's account origin regardless of the carried Site", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    vi.stubEnv("NEXT_PUBLIC_DONOR_URL", "https://donor.asymmetric.al");
    answers.rows = [
      {
        site_id: SITE,
        tenant_id: TENANT,
        surfaces: ["website"],
        state: "active",
      },
    ];
    const before = reads.user;

    try {
      const rendered = await renderCheckout(
        suspenseIn(
          CheckoutPage({
            searchParams: Promise.resolve({
              fund_id: FUND,
              sourceSiteId: FUND,
            }),
          }),
        ),
      );

      expect(rendered.props).toMatchObject({
        siteId: SITE,
        accountOrigin: "https://hope.donor.asymmetric.al",
      });
      expect(reads.user).toBe(before);
    } finally {
      answers.rows = [];
      vi.unstubAllEnvs();
    }
  });

  it("uses the shared hand-off for a missing label but never for a direct restart", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    vi.stubEnv("NEXT_PUBLIC_DONOR_URL", "https://donor.asymmetric.al");
    answers.rows = [
      {
        site_id: SITE,
        tenant_id: TENANT,
        surfaces: ["website"],
        state: "active",
      },
    ];
    answers.label = null;

    try {
      const checkout = async (params: Record<string, string>) =>
        await renderCheckout(
          suspenseIn(CheckoutPage({ searchParams: Promise.resolve(params) })),
        );

      expect((await checkout({ fund_id: FUND })).props.accountOrigin).toBe(
        "https://donor.asymmetric.al",
      );
      expect(
        (await checkout({ restart: SITE })).props.accountOrigin,
      ).toBeNull();
    } finally {
      answers.rows = [];
      answers.label = "hope";
      vi.unstubAllEnvs();
    }
  });

  it("a name that serves a website and the account surface reads no user: zero getUser() calls, the checkout gets no signed-in e-mail, and it is the website's (AL-2671 N5 part 2 PR 2: no organization's name is the home of signed-in pages)", async () => {
    answers.rows = [
      {
        site_id: SITE,
        surfaces: ["website", "donor_account"],
        state: "active",
        is_home: true,
        primary_domain: "give.example.test",
      },
    ];
    const before = reads.user;

    const boundary = suspenseIn(
      CheckoutPage({
        searchParams: Promise.resolve({ fund_id: FUND, sourceSiteId: SITE }),
      }),
    );

    const rendered = await renderCheckout(boundary);

    answers.rows = [];
    expect(rendered.props).not.toHaveProperty("isHome");
    expect(rendered.props.surface).toBe("website");
    expect(rendered.props.siteId).toBe(SITE);
    expect(reads.user - before).toBe(0);
    expect(rendered.props.signedInEmail ?? null).toBeNull();
  });
});

describe("the website's name goes to the checkout as the way back from a claim, without a page check (plan 5.2; FR-111, FR-218)", () => {
  it.each([
    ["true", "https://give.example.test/about-us"],
    ["false", null],
  ])(
    "keeps a link's return page only when the website serves pages (releases %s), and its checkout always",
    async (releases, page) => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);

      try {
        const returnOf = async (address: string) => {
          const rendered = await renderCheckout(
            suspenseIn(
              CheckoutPage({
                searchParams: Promise.resolve({
                  fund_id: FUND,
                  return: address,
                }),
              }),
            ),
          );

          return rendered.props.link.returnUrl;
        };

        await expect(
          returnOf("https://give.example.test/about-us"),
        ).resolves.toBe(page);
        await expect(
          returnOf("https://give.example.test/checkout?amount=25.00"),
        ).resolves.toBe("https://give.example.test/checkout?amount=25.00");
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("omits the website's name when the website cannot serve its home page", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");

    try {
      const rendered = await renderCheckout(
        suspenseIn(
          CheckoutPage({ searchParams: Promise.resolve({ fund_id: FUND }) }),
        ),
      );

      expect(rendered.props.websiteHomeName).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    [
      "an organization's name",
      "give.example.test",
      "give.example.test",
      "give.example.test",
    ],
    [
      "a name with a port, as local stacks have",
      "give.example.test:3000",
      "give.example.test:3000",
      null,
    ],
    ["Core's donor name", "give.asymmetric.al", null, null],
  ])("on %s", async (_label, host, websiteHost, websiteHomeName) => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
    request.host = host;

    try {
      const rendered = await renderCheckout(
        suspenseIn(
          CheckoutPage({ searchParams: Promise.resolve({ fund_id: FUND }) }),
        ),
      );

      expect(rendered.props.websiteHost).toBe(websiteHost);
      expect(rendered.props.websiteHomeName).toBe(websiteHomeName);
    } finally {
      vi.unstubAllEnvs();
      request.host = "give.example.test";
    }
  });
});

describe("AL-2671 N5 part 2 PR 2: on Core's donor name the checkout reads the signed-in person only at request time", () => {
  it.each(["on", "off"])(
    "with paths %s, waits for the request with connection() before it reads the session, so a prefetch's prerender, which resolves the request's headers, never reads the session or the clock",
    async (paths) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths === "on" ? "1" : "");
      request.host = "give.asymmetric.al";
      request.order.length = 0;
      let open = () => {};

      request.ready = new Promise<void>((resolve) => {
        open = resolve;
      });
      const before = reads.user;

      try {
        const boundary = suspenseIn(
          CheckoutPage({ searchParams: Promise.resolve({ fund_id: FUND }) }),
        );

        assert.isNotNull(boundary);
        const resolving = resolveAsyncElement(boundary);
        await vi.waitFor(() => expect(request.order).toEqual(["connection"]));
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
        expect(request.order).toEqual(["connection"]);
        expect(reads.user - before).toBe(0);
        open();
        await resolving;
      } finally {
        open();
        request.ready = null;
        request.host = "give.example.test";
        vi.unstubAllEnvs();
      }

      expect(request.order).toEqual(["connection", "user"]);
      expect(reads.user - before).toBe(1);
    },
  );
});

describe("AL-2671 N5 part 2 PR 3 rule 9 (T-7ARWeh): on Core's donor name a read of the session that fails is not a sign-out", () => {
  async function coreCheckout(session: NonNullable<typeof request.session>) {
    request.host = "give.asymmetric.al";
    request.session = session;

    try {
      const boundary = suspenseIn(
        CheckoutPage({ searchParams: Promise.resolve({ fund_id: FUND }) }),
      );

      return await renderCheckout(boundary);
    } finally {
      request.host = "give.example.test";
      request.session = null;
    }
  }

  const failed = (name: string, status: number) => ({
    answer: { data: { user: null }, error: { name, status, message: name } },
  });

  it.each([
    [
      "the auth service cannot be reached",
      failed("AuthRetryableFetchError", 0),
    ],
    ["the auth service rate limits the read", failed("AuthApiError", 429)],
    ["the auth service fails", failed("AuthApiError", 502)],
    ["the read throws", { throws: true }],
  ])(
    "%s: the checkout is told the read was unavailable, and gets no address",
    async (_, session) => {
      const rendered = await coreCheckout(session);
      expect(rendered.type).toBe(CheckoutPageClient);
      expect(rendered.props.signedInEmail ?? null).toBeNull();
      expect(rendered.props.sessionUnavailable).toBe(true);
    },
  );

  it.each([
    ["there is no session", failed("AuthSessionMissingError", 400)],
    ["the session's token is refused", failed("AuthApiError", 403)],
    ["no user and no error", { answer: { data: { user: null }, error: null } }],
  ])("%s: the checkout is signed out, not unavailable", async (_, session) => {
    const rendered = await coreCheckout(session);
    expect(rendered.type).toBe(CheckoutPageClient);
    expect(rendered.props.signedInEmail ?? null).toBeNull();
    expect(rendered.props.sessionUnavailable ?? false).toBe(false);
  });
});
