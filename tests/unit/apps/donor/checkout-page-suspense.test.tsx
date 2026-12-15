import { isValidElement, Suspense } from "react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { resolveAsyncElement } from "../../helpers/resolve-async-element";

const reads = vi.hoisted(() => ({ headers: 0, host: 0, user: 0 }));
const answers = vi.hoisted(() => ({ rows: [] as unknown[] }));

const request = vi.hoisted(() => ({
  host: "give.example.test",
  order: [] as string[],
  ready: null as Promise<void> | null,
  session: null as null | { answer?: unknown; throws?: boolean },
}));

vi.mock("next/headers", () => ({
  headers: async () => {
    reads.headers += 1;

    return new Headers({ host: request.host });
  },
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  connection: async () => {
    request.order.push("connection");
    await request.ready;
  },
}));

vi.mock("@asym/database/supabase/server", () => ({
  createAnonymousClient: () => ({
    rpc: async () => {
      reads.host += 1;

      return { data: answers.rows, error: null };
    },
  }),
  createClient: async () => ({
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

const { default: CheckoutPage } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/page");

const { CheckoutPageClient } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client");

type Element = ReactElement<{ children?: unknown; fallback?: unknown }>;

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

  if (!isValidElement(node)) {
    return null;
  }

  const element = node as Element;

  if (element.type === Suspense) {
    return element;
  }

  return suspenseIn(element.props.children);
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
    expect(boundary, BOUNDARY_MESSAGE).not.toBeNull();
    expect(boundary!.props.fallback).toBeTruthy();
    expect(reads).toEqual({ headers: 0, host: 0, user: 0 });
  });

  it("inside the boundary the reads happen, and the checkout gets the link the address carried", async () => {
    const boundary = suspenseIn(
      CheckoutPage({ searchParams: Promise.resolve({ fund_id: FUND }) }),
    );

    expect(boundary, BOUNDARY_MESSAGE).not.toBeNull();

    const rendered = (await resolveAsyncElement(boundary)) as ReactElement<{
      link: { target: unknown };
    }>;

    expect(rendered.type).toBe(CheckoutPageClient);
    expect(rendered.props.link.target).toEqual({ kind: "fund", id: FUND });
    expect(
      (rendered.props as unknown as { accountLinks: boolean }).accountLinks,
    ).toBe(false);
    expect(reads.headers).toBe(1);
    expect(reads.host).toBeGreaterThan(0);
  });
});

describe("N5 part 2 invariant 2, test 2 (AL-2671): on an organization's name the checkout page opens no session", () => {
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
    )!;

    const body = boundary.props.children as ReactElement<object>;
    const render = body.type as (props: object) => Promise<unknown>;

    const rendered = (await render(body.props)) as ReactElement<{
      surface: string;
      siteId: string | null;
      signedInEmail?: string | null;
    }>;

    answers.rows = [];
    expect(rendered.props).not.toHaveProperty("isHome");
    expect(rendered.props.surface).toBe("website");
    expect(rendered.props.siteId).toBe(SITE);
    expect(reads.user - before).toBe(0);
    expect(rendered.props.signedInEmail ?? null).toBeNull();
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
        )!;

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
  type Rendered = ReactElement<{
    signedInEmail?: string | null;
    sessionUnavailable?: boolean;
  }>;

  async function coreCheckout(session: NonNullable<typeof request.session>) {
    request.host = "give.asymmetric.al";
    request.session = session;

    try {
      const boundary = suspenseIn(
        CheckoutPage({ searchParams: Promise.resolve({ fund_id: FUND }) }),
      )!;

      const body = boundary.props.children as ReactElement<object>;
      const render = body.type as (props: object) => Promise<unknown>;

      return (await render(body.props)) as Rendered;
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
