import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import type { getAuthContext } from "@asym/auth/context";
import { callerFetch } from "../admin/organization-funds-fixture";
import {
  GET,
  createStatementGetHandler,
} from "../../../../../packages/api/src/donor-portal/statements";

const h = vi.hoisted(() => ({
  signedIn: true,
  hasProfile: true,

  rpc: vi.fn(),
  order:
    vi.fn<
      () => Promise<{ data: unknown; count: number | null; error: unknown }>
    >(),
  send: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Observe the email workspace Resend constructor. Invalid mail can stop during validation before any transport request.
vi.mock(
  "../../../../../packages/email/node_modules/resend/dist/index.mjs",
  () => ({
    Resend: h.send,
  }),
);

let role: "staff" | "donor" | "missionary";

const tenant = "11111111-1111-4111-8111-111111111111";
const assignment = "22222222-2222-4222-8222-222222222222";

const download = (handler = GET) =>
  handler(
    new NextRequest(
      "http://localhost/api/donor/statements/2024?donorId=elsewhere&tenantId=elsewhere",
      {
        headers: {
          authorization: "Bearer statement-fixture",
          "x-asym-role-class": role,
        },
      },
    ),
    { params: Promise.resolve({ year: "2024" }) },
  );

const refunds = new Map([
  [3, 25],
  [700, 30],
  [1000, 50],
]);

const gift = (i: number) => ({
  id: `gift-${i}`,
  date: "2024-01-04",
  designation: "Water",
  currency: i === 1000 ? "JPY" : "USD",
  gross: i === 1000 ? 1200 : 100,
  refunded: refunds.get(i) ?? 0,
  source: i === 1000 ? "previous_system" : "legacy",
});

const pages = () =>
  Array.from({ length: 3 }, (_, page) => ({
    page_number: page + 1,
    gift_count: 1001,
    donor_name: "Avery Donor",
    donor_email: "avery@example.test",
    gifts: Array.from({ length: page === 2 ? 1 : 500 }, (_slot, n) =>
      gift(page * 500 + n),
    ),
  }));

const login = "22222222-0000-4000-8000-000000000001";

beforeEach(() => {
  vi.clearAllMocks();
  h.signedIn = true;
  h.hasProfile = true;
  role = "donor";

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (
      url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
      request.headers.get("authorization") !== "Bearer statement-fixture"
    ) {
      throw new Error("Wrong statement caller");
    }

    if (
      !h.signedIn &&
      request.method === "GET" &&
      url.pathname === "/auth/v1/user"
    ) {
      return Response.json({ message: "Signed out" }, { status: 401 });
    }

    if (
      !h.hasProfile &&
      request.method === "GET" &&
      url.pathname === "/rest/v1/profiles" &&
      url.searchParams.get("user_id") === `eq.${login}`
    ) {
      return Response.json(null);
    }

    return await callerFetch(
      {
        userId: login,
        role,
        tenantId: tenant,
        profileId: "profile",
        assignmentId: assignment,
        staffRole: role === "staff" ? "development" : null,
        isTenantAdmin: false,
        email: null,
        revision: "1",
      },
      async (_url, scoped) => {
        if (
          url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
          request.method !== "POST" ||
          url.pathname !== "/rest/v1/rpc/donor_annual_activity" ||
          url.searchParams.get("order") !== "page_number.asc" ||
          request.headers.get("authorization") !== "Bearer statement-fixture" ||
          request.headers.get("x-asym-tenant") !== tenant ||
          request.headers.get("x-asym-assignment") !== assignment
        ) {
          throw new Error("Unexpected activity query");
        }

        h.rpc(
          "donor_annual_activity",
          await scoped.json(),
          request.headers.get("prefer"),
        );
        const { data, error, count } = await h.order();

        if (error !== null) {
          return Response.json(error, { status: 400 });
        }

        return Response.json(data, {
          headers: count === null ? {} : { "Content-Range": `*/${count}` },
        });
      },
      "statement-fixture",
    )(request);
  });

  vi.stubGlobal("fetch", transport);
  h.order.mockResolvedValue({ data: pages(), count: 3, error: null });

  return () => {
    vi.unstubAllGlobals();

    if (h.send.mock.calls.length) {
      throw new Error("Unexpected statement email");
    }

    for (const result of transport.mock.settledResults) {
      if (result.type === "rejected") {
        throw new Error("Unexpected offline request", { cause: result.value });
      }
    }
  };
});

describe("annual giving activity download", () => {
  it("downloads 1,001 gifts once, names the donor and previous system, and totals original gifts and confirmed refunds by currency without sending mail", async () => {
    const res = await download();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
    const body = await res.text();
    expect(body).toContain("Not an official statement.");
    expect(body).toContain("Donor: Avery Donor");
    const lines = body.split("\n");

    const totals = lines.indexOf("Currency\tOriginal gifts\tConfirmed refunds");

    expect(lines.slice(totals + 1, lines.indexOf("", totals))).toEqual([
      "JPY\t¥1,200\t¥50",
      "USD\t$1,000.00\t$0.55",
    ]);
    expect(
      body.split("\n").flatMap((line) => line.match(/\bgift-\d+\b/g) ?? []),
    ).toEqual(Array.from({ length: 1001 }, (_, i) => `gift-${i}`));
    expect(
      body.split("\n").find((line) => line.includes("\tgift-1000\t")),
    ).toMatch(/previous system/i);
    expect(h.rpc).toHaveBeenCalledWith(
      "donor_annual_activity",
      { p_year: 2024 },
      "count=exact",
    );
    expect(h.send).not.toHaveBeenCalled();
  });

  it("keeps the original fund amount and processing fee separate after a refund", async () => {
    h.order.mockResolvedValue({
      data: [
        {
          page_number: 1,
          gift_count: 1,
          donor_name: "Avery Donor",
          donor_email: null,
          gifts: [
            {
              ...gift(0),
              source: "posted",
              gross: 10_330,
              refunded: 1033,
              purposes: [{ name: "Water", gross: 10_000 }],
              fee_cover: 330,
            },
          ],
        },
      ],
      count: 1,
      error: null,
    });

    const body = await (await download()).text();

    expect(body.split("\n")).toContain(
      "2024-01-04\tgift-0\tWater $100.00; Processing fee $3.30\tUSD\t$103.30\t$10.33\tPosted gift",
    );
    expect(body.split("\n")).toContain("USD\t$103.30\t$10.33");
  });

  it("writes each purpose of a split gift with its own amount, in the gift's currency, and leaves other gifts as they were", async () => {
    const row = (
      id: string,
      currency: string,
      gross: number,
      designation: string,
      split: {
        purposes?: { name: string; gross: number }[];
        fee_cover?: number;
      } = {},
    ) => ({ ...gift(0), id, currency, gross, designation, ...split });

    const gifts = [
      row("usd", "USD", 10_330, "Water, Jordan Hale", {
        purposes: [
          { name: "Water", gross: 4999 },
          { name: "Jordan Hale", gross: 5001 },
        ],
        fee_cover: 330,
      }),
      row("jpy", "JPY", 3000, "Water, Relief", {
        purposes: [
          { name: "Water", gross: 1200 },
          { name: "Relief", gross: 1800 },
        ],
        fee_cover: 0,
      }),
      row("kwd", "KWD", 12_345, "Water, Relief", {
        purposes: [
          { name: "Water", gross: 2345 },
          { name: "Relief", gross: 10_000 },
        ],
        fee_cover: 0,
      }),
      row("older", "USD", 9000, "Water, Relief", {
        purposes: [
          { name: "Water", gross: 4000 },
          { name: "Relief", gross: 6000 },
        ],
        fee_cover: 0,
      }),
      row("one", "USD", 500, "Water"),
    ];

    h.order.mockResolvedValue({
      data: [
        {
          page_number: 1,
          gift_count: gifts.length,
          donor_name: "Avery Donor",
          donor_email: "avery@example.test",
          gifts,
        },
      ],
      count: 1,
      error: null,
    });

    const cells = (await (await download()).text())
      .replaceAll("\u00A0", " ")
      .split("\n")
      .filter((line) => line.startsWith("2024-01-04\t"))
      .map((line) => line.split("\t"));

    expect(cells.map((cell) => [cell[1], cell[2], cell[4]])).toEqual([
      [
        "usd",
        "Water $49.99; Jordan Hale $50.01; Processing fee $3.30",
        "$103.30",
      ],
      ["jpy", "Water ¥1,200; Relief ¥1,800", "¥3,000"],
      ["kwd", "Water KWD 2.345; Relief KWD 10.000", "KWD 12.345"],
      ["older", "Water, Relief", "$90.00"],
      ["one", "Water", "$5.00"],
    ]);
  });

  it("downloads an empty year cleanly when zero gifts remain after imported voids", async () => {
    h.order.mockResolvedValue({
      data: [
        {
          page_number: 1,
          gift_count: 0,
          donor_name: "Avery Donor",
          donor_email: "avery@example.test",
          gifts: [],
        },
      ],
      count: 1,
      error: null,
    });
    const res = await download();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.text();
    expect(body).toContain("Not an official statement.");
    expect(body).toContain("Donor: Avery Donor");
    expect(body).toContain("Gift count: 0");
    expect(h.send).not.toHaveBeenCalled();
  });

  it.each([
    "failed",
    "missing page",
    "short page",
    "later page with a higher gift count",
    "later page with a lower gift count",
    "duplicate gift",
    "missing count",
    "invalid amount",
  ])("refuses a %s before emitting any download", async (fault) => {
    const rows = pages();

    if (fault === "missing page") {
      rows.pop();
    }

    if (fault === "short page") {
      const row = rows[0];
      assert.isDefined(row);
      row.gifts.pop();
    }

    if (fault === "later page with a higher gift count") {
      const page = rows[1];
      assert.isDefined(page);
      page.gift_count = 1002;
    }

    if (fault === "later page with a lower gift count") {
      const page = rows[1];
      assert.isDefined(page);
      page.gift_count = 1000;
    }

    if (fault === "duplicate gift") {
      const row1 = rows[2];
      assert.isDefined(row1);
      const gift1 = row1.gifts[0];
      assert.isDefined(gift1);
      const row2 = rows[0];
      assert.isDefined(row2);
      const gift2 = row2.gifts[0];
      assert.isDefined(gift2);
      gift1.id = gift2.id;
    }

    if (fault === "invalid amount") {
      const row3 = rows[0];
      assert.isDefined(row3);
      const gift3 = row3.gifts[0];
      assert.isDefined(gift3);
      gift3.gross = Number.MAX_SAFE_INTEGER + 1;
    }

    h.order.mockResolvedValue({
      data: rows,
      count: fault === "missing count" ? null : 3,
      error: fault === "failed" ? { message: "page unavailable" } : null,
    });
    const res = await download();
    expect(res.status).toBe(503);
    expect(res.headers.has("content-disposition")).toBe(false);
    await expect(res.text()).resolves.not.toContain("Avery");
    expect(h.send).not.toHaveBeenCalled();
  });

  it.each([
    "staff",
    "missionary",
    "no profile",
    "signed out",
    "no linked donor",
  ] as const)("conceals the export from %s", async (kind) => {
    if (kind === "no linked donor") {
      h.order.mockResolvedValue({ data: [], count: 0, error: null });
    } else if (kind === "signed out") {
      h.signedIn = false;
    } else if (kind === "no profile") {
      h.hasProfile = false;
    } else {
      role = kind;
    }

    const res = await download();
    expect(res.status).toBe(kind === "signed out" ? 401 : 404);
    expect(res.headers.has("content-disposition")).toBe(false);

    expect(h.rpc).toHaveBeenCalledTimes(kind === "no linked donor" ? 1 : 0);

    expect(h.send).not.toHaveBeenCalled();
  });

  it("answers 401 with x-asym-scope-refused when a signed-in caller has a stale or revoked document scope", async () => {
    const readAuth = vi.fn<typeof getAuthContext>().mockResolvedValue({
      email: null,
      userId: "login",
      profileId: "profile",
      tenantId: null,
      isAuthenticated: false,
      role: null,
      memberships: [],
      assignment: null,
      scopeRefused: true,
      // @ts-expect-error -- AL-2728: Preserve the legacy revoked reason passed through the refusal header outside the current denial union.
      assignmentDenial: "revoked",
    });

    const res = await download(createStatementGetHandler(readAuth));
    expect(res.status).toBe(401);
    expect(res.headers.get("x-asym-scope-refused")).toBe("revoked");
    expect(res.headers.has("content-disposition")).toBe(false);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();

    const { ownApiFetch } = await import("@asym/database/own-api");
    const fetchMock = vi.fn(async () => res);
    vi.stubGlobal("fetch", fetchMock);

    try {
      const fetched = await ownApiFetch("/api/donor/statements/2024");
      expect(fetched.status).toBe(401);
      expect(fetched.headers.get("x-asym-scope-refused")).toBe("revoked");
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
