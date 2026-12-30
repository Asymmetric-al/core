import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";
import { readMonthlySupport } from "../../../../../packages/api/src/missionary-portal/monthly-support";
import { byNewestPledge } from "../../../../../packages/api/src/missionary-portal/own-pledges";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";

const SUPPORT = {
  ...NO_MONTHLY_SUPPORT,
  current: { giver_count: 3, monthly: [{ currency: "usd", cents: 10_000 }] },
  named_donor_ids: ["taylor"],
};

const partner = (id: string) => ({
  id,
  name: id,
  email: null,
  avatar_url: null,
});

const giftFrom = (donor_id: string) => ({
  posted_gift_id: `gift-${donor_id}`,
  donor_id,
  gift_date: "2026-11-02",
  currency: "usd",
  amount_cents: 5000,
  is_recurring: false,
});

function client(answer: () => Response) {
  const asked: unknown[] = [];

  const sessionClient = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);

    switch (defined(url.pathname.split("/").at(-1))) {
      case "missionary_supporter_monthly": {
        asked.push(
          await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
        );

        return answer();
      }

      case "profiles": {
        return Response.json({ id: "profile" });
      }

      case "missionary_own_workspace_record": {
        return Response.json({ id: "worker" });
      }

      case "missionary_supporter_recent_gifts": {
        return Response.json(["taylor", "avery"].map(giftFrom));
      }

      case "missionary_supporter_names": {
        return Response.json(["taylor", "avery"].map(partner));
      }

      case "missionary_task_page": {
        return Response.json({ tasks: [], next: null });
      }

      default: {
        return Response.json([]);
      }
    }
  });

  return { asked, sessionClient };
}

const home = (sessionClient: ReturnType<typeof client>["sessionClient"]) =>
  getMissionaryPortalSnapshot({
    sessionClient,
    assignmentId: "assignment",
    profileId: "profile",
    tenantId: "tenant",
    loginEmail: null,
  });

describe("monthly support on Home", () => {
  it("shows the reader's count and amount, asked once with nothing from the caller", async () => {
    const { asked, sessionClient } = client(() => Response.json(SUPPORT));

    expect((await home(sessionClient)).support).toMatchObject({
      monthlyPartnerCount: 3,
      unnamedMonthlyPartnerCount: 2,
      recurringMonthlyCents: 10_000,
      recurringCurrency: "USD",
    });
    expect(asked).toEqual([{}]);
  });

  it("marks who gives monthly from the reader's answer", async () => {
    const { sessionClient } = client(() => Response.json(SUPPORT));
    const { donorRelationships } = await home(sessionClient);

    expect(
      Object.fromEntries(
        defined(donorRelationships).map((row) => [row.id, row.hasActivePledge]),
      ),
    ).toEqual({
      taylor: true,
      avery: false,
    });
  });

  it.each([
    ["a refusal", () => Response.json({ message: "no" }, { status: 500 })],
    ["no answer", () => Response.json(null)],
    [
      "a count that is missing",
      () => Response.json({ ...SUPPORT, current: { monthly: [] } }),
    ],
    [
      "a negative count",
      () =>
        Response.json({
          ...SUPPORT,
          current: { giver_count: -1, monthly: [] },
        }),
    ],
    [
      "paused support that is missing",
      () => Response.json({ ...SUPPORT, paused: undefined }),
    ],
    [
      "an amount that is text",
      () =>
        Response.json({
          ...SUPPORT,
          current: {
            giver_count: 1,
            monthly: [{ currency: "usd", cents: "10000" }],
          },
        }),
    ],
  ])("fails on %s instead of showing zero", async (_label, answer) => {
    const { sessionClient } = client(answer);

    await expect(readMonthlySupport(sessionClient)).rejects.toMatchObject({
      status: 500,
    });
    const logged = vi.spyOn(console, "error").mockReturnValue();
    expect((await home(sessionClient)).support).toMatchObject({
      monthlyPartnerCount: null,
      recurringMonthlyCents: null,
      recurringCurrency: null,
    });
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("asks only for the partners of the page", async () => {
    const { asked, sessionClient } = client(() => Response.json(SUPPORT));
    await readMonthlySupport(sessionClient, ["taylor"]);
    expect(asked).toEqual([{ p_donor_ids: ["taylor"] }]);
  });
});

describe("byNewestPledge", () => {
  it("orders by the full stored time, not by milliseconds alone", () => {
    const at = (created_at: string | null) => ({ created_at });

    const newestFirst = [
      at(null),
      at("2026-03-01T10:00:00.1239+00:00"),
      at("2026-03-01T10:00:00.123401+00:00"),
      at("2026-03-01T10:00:00.1234+00:00"),
      at("2026-03-01T10:00:00.123+00:00"),
      at("2026-03-01T10:00:00.12+00:00"),
      at("2026-03-01T10:00:00+00:00"),
    ];

    expect(newestFirst.toReversed().toSorted(byNewestPledge)).toEqual(
      newestFirst,
    );
    expect(
      byNewestPledge(
        at("2026-03-01T10:00:00.1234+00:00"),
        at("2026-03-01T10:00:00.123400+00:00"),
      ),
    ).toBe(0);
  });
});
