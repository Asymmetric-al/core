import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "../../../../packages/api/src/missionaries/metrics";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./admin/organization-funds-fixture";

const TENANT = "00000000-0000-4000-8000-0000000000d1";
const WORKER = "00000000-0000-4000-8000-0000000000d2";

const SUMMARY = {
  days: [
    {
      gift_date: "2026-11-02",
      kind: "recurring",
      currency: "usd",
      cents: 7500,
    },
    { gift_date: "2026-11-02", kind: "offline", currency: "usd", cents: 100 },
  ],
  year: {
    gift_count: 4,
    median_cents: 1250,
    partners_before: 3,
    partners_again: 2,
  },
};

const own = [{ id: WORKER, tenant_id: TENANT }];

async function metrics(
  query: string,
  summary: () => Response = () => Response.json(SUMMARY),
  role: "missionary" | "staff" = "missionary",
) {
  const caller = {
    ...administrator,
    tenantId: TENANT,
    email: null,
    role,
    staffRole: role === "staff" ? ("development" as const) : null,
    isTenantAdmin: false,
  };

  const reads: string[] = [];
  const asked: unknown[] = [];

  vi.stubGlobal(
    "fetch",
    callerFetch(
      caller,
      async (url, request) => {
        const name = url.pathname.split("/").at(-1) ?? "";
        reads.push(name);

        if (name === "missionary_supporter_summary") {
          asked.push(await request.clone().json());

          return summary();
        }

        const rows =
          name === "missionaries" || name === "missionary_own_workspace_record"
            ? own
            : [];

        const single = request.headers
          .get("accept")
          ?.includes("vnd.pgrst.object");

        return Response.json(single ? rows[0] : rows);
      },
      "caller-token",
    ),
  );

  const response = await GET(
    new NextRequest(
      `http://localhost/api/missionaries/${WORKER}/metrics${query}`,
      { headers: callerHeaders(caller, "caller-token") },
    ),
    { params: Promise.resolve({ id: WORKER }) },
  );

  const body: unknown = await response.json();

  return { status: response.status, body, reads, asked };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a missionary's giving added up in the database", () => {
  it("answers the days and the year of the month asked for, from one read", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-20T12:00:00Z"),
      toFake: ["Date"],
    });
    const answer = await metrics("?months=25&month=2026-11");

    expect(answer.status).toBe(200);
    expect(answer.asked).toEqual([
      { p_since: "2024-10-20T12:00:00.000Z", p_month: "2026-11-01" },
    ]);
    expect(answer.reads).not.toContain("missionary_posted_gift_history");
    expect(answer.reads).not.toContain("missionary_own_legacy_gifts");
    expect(answer.reads).not.toContain("missionary_supporter_names");
    expect(answer.body).toEqual({
      currency: "USD",
      donations: [
        {
          id: "2026-11-02 recurring usd",
          amount: 7500,
          currency: "USD",
          donation_type: "recurring",
          created_at: "2026-11-02T00:00:00.000Z",
          gift_date: "2026-11-02",
          status: "completed",
        },
        {
          id: "2026-11-02 offline usd",
          amount: 100,
          currency: "USD",
          donation_type: "offline",
          created_at: "2026-11-02T00:00:00.000Z",
          gift_date: "2026-11-02",
          status: "completed",
        },
      ],
      lastYear: {
        giftCount: 4,
        medianGiftCents: 1250,
        priorPartners: 3,
        retainedPartners: 2,
      },
    });
  });

  it.each([
    "",
    "?months=25",
    "?month=2026-13",
    "?month=2026-1",
    "?month=now",
    "?month=0000-01",
  ])("answers gift by gift to a page that asks with %j", async (query) => {
    const answer = await metrics(query);

    expect(answer.reads).toContain("missionary_posted_gift_history");
    expect(answer.reads).not.toContain("missionary_supporter_summary");
    expect(answer.body).toMatchObject({ donations: [] });
    expect(answer.body).not.toHaveProperty("lastYear");
  });

  it("answers gift by gift to staff, whose figures come from their own reader", async () => {
    const answer = await metrics("?month=2026-11", undefined, "staff");

    expect(answer.status).toBe(200);
    expect(answer.reads).not.toContain("missionary_supporter_summary");
    expect(answer.body).not.toHaveProperty("lastYear");
  });

  it.each([
    ["57014", 500],
    ["42501", 403],
  ])("answers no figures when the read ends with %s", async (code, status) => {
    vi.spyOn(console, "error").mockReturnValue(undefined);

    const answer = await metrics("?month=2026-11", () =>
      Response.json({ code, message: "no" }, { status }),
    );

    expect(answer.status).toBe(status);
    expect(answer.body).not.toHaveProperty("donations");
    expect(answer.reads).not.toContain("missionary_posted_gift_history");
  });

  it.each([
    ["nothing", null],
    ["no year", { days: SUMMARY.days }],
    [
      "an amount that is text",
      {
        ...SUMMARY,
        days: [{ ...SUMMARY.days[0], cents: "7500" }],
      },
    ],
  ])("answers no figures when the database sends %s", async (_case, data) => {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    const answer = await metrics("?month=2026-11", () => Response.json(data));

    expect(answer.status).toBe(500);
    expect(answer.body).not.toHaveProperty("donations");
  });
});
