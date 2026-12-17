import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import { GET } from "../../../../../packages/api/src/donor-portal/statements";

const h = vi.hoisted(() => ({
  auth: vi.fn(),

  rpc: vi.fn(),
  order:
    vi.fn<
      () => Promise<{ data: unknown; count: number | null; error: unknown }>
    >(),
  send: vi.fn(),
}));

vi.mock("@asym/auth/context", async (original) => ({
  ...(await original<typeof import("@asym/auth/context")>()),
  getAuthContext: h.auth,
}));

vi.mock("@asym/email", () => ({ sendEmail: h.send }));

const tenant = "11111111-1111-4111-8111-111111111111";
const assignment = "22222222-2222-4222-8222-222222222222";

const download = () =>
  GET(
    new NextRequest(
      "http://localhost/api/donor/statements/2024?donorId=elsewhere&tenantId=elsewhere",
      { headers: { authorization: "Bearer statement-fixture" } },
    ),
    { params: Promise.resolve({ year: "2024" }) },
  );

const gift = (i: number) => ({
  id: `gift-${i}`,
  date: "2024-01-04",
  designation: "Water",
  currency: i === 1000 ? "JPY" : "USD",
  gross: i === 1000 ? 1200 : 100,
  refunded: i === 1000 ? 50 : 0,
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

function context(role: "donor" | "staff" | "missionary") {
  return {
    userId: "login",
    profileId: "profile",
    tenantId: tenant,
    isAuthenticated: true,
    role,
    memberships: membershipsForRole(role, tenant),
    assignment: {
      assignmentId: assignment,
      tenantId: tenant,
      membershipRole: role,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.auth.mockResolvedValue(context("donor"));

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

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
      await request.json(),
      request.headers.get("prefer"),
    );
    const { data, error, count } = await h.order();

    if (error !== null) {
      return Response.json(error, { status: 400 });
    }

    return Response.json(data, {
      headers: count === null ? {} : { "Content-Range": `*/${count}` },
    });
  });

  vi.stubGlobal("fetch", transport);
  h.order.mockResolvedValue({ data: pages(), count: 3, error: null });

  return () => {
    vi.unstubAllGlobals();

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
    expect(body).toContain("USD\t$1,000.00\t$0.00");
    expect(body).toContain("JPY\t¥1,200\t¥50");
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
      h.auth.mockResolvedValue({ userId: null, isAuthenticated: false });
    } else if (kind === "no profile") {
      h.auth.mockResolvedValue({
        ...context("donor"),
        profileId: null,
        isAuthenticated: false,
      });
    } else {
      h.auth.mockResolvedValue(context(kind));
    }

    const res = await download();
    expect(res.status).toBe(kind === "signed out" ? 401 : 404);
    expect(res.headers.has("content-disposition")).toBe(false);

    expect(h.rpc).toHaveBeenCalledTimes(kind === "no linked donor" ? 1 : 0);

    expect(h.send).not.toHaveBeenCalled();
  });

  it("answers 401 with x-asym-scope-refused when a signed-in caller has a stale or revoked document scope", async () => {
    h.auth.mockResolvedValue({
      userId: "login",
      profileId: "profile",
      tenantId: null,
      isAuthenticated: false,
      role: null,
      memberships: [],
      assignment: null,
      scopeRefused: true,
      assignmentDenial: "revoked",
    });
    const res = await download();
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
