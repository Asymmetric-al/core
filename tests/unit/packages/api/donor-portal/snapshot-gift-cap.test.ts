import { describe, expect, it } from "vitest";

import { getDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/service";

import { fixtureGiftPage } from "./portal-admin-fake";

type Row = Record<string, unknown>;

/** Answers each table's query, honoring `.limit()` like PostgREST. */
function fakeAdmin(
  donations: Row[],
  pledges: Row[] = [],
  postedLines: Row[] = [],
) {
  const limits: number[] = [];
  const rpcs: { fn: string; args: Row }[] = [];

  const client = {
    rpc: (fn: string, args: Row) => {
      rpcs.push({ fn, args });

      if (fn === "donor_own_gift_page" || fn === "donor_portal_gift_page") {
        return Promise.resolve({
          data: fixtureGiftPage(donations, postedLines, args),
          error: null,
        });
      }

      if (fn === "donor_own_refund_entry_count") {
        return Promise.resolve({ data: 0, error: null });
      }

      if (fn === "donor_own_pledges") {
        const lim = typeof args.p_limit === "number" ? args.p_limit : null;

        return Promise.resolve({
          data: lim === null ? pledges : pledges.slice(0, lim),
          error: null,
        });
      }

      if (fn === "donor_own_avatar_state") {
        return Promise.resolve({
          data: [{ state: "none", asset_id: null }],
          error: null,
        });
      }

      if (
        fn === "donor_own_receipt_file_states" ||
        fn === "donor_own_receipt_file_projections"
      ) {
        return Promise.resolve({ data: [], error: null });
      }

      if (fn === "posted_gift_effective_lines_for_tenant") {
        return {
          range: (from: number, to: number) =>
            Promise.resolve({
              data: postedLines.slice(from, to + 1),
              error: null,
            }),
        };
      }

      return Promise.resolve({
        data:
          fn === "donor_own_lifetime" ||
          fn === "donor_portal_lifetime" ||
          fn === "donor_portal_login_lifetime"
            ? [{ given_cents: 0, gift_count: 0 }]
            : [],
        error: null,
      });
    },
    from(table: string) {
      let limit: number | null = null;
      let exactHeadCount = false;

      const answer = () => {
        if (exactHeadCount) {
          return { data: null, count: 0, error: null };
        }

        if (table === "profiles") {
          return {
            data: { id: "p-1", display_name: "Dana", user_id: "u-1" },
            error: null,
          };
        }

        if (table === "account_links") {
          return { data: { party_id: "party-1" }, error: null };
        }

        if (table === "donors") {
          return { data: [{ id: "d-1", tenant_id: "t-1" }], error: null };
        }

        if (table === "gift_receipt_facts" || table === "gift_receipt_files") {
          return { data: [], error: null };
        }

        if (table === "donations") {
          return {
            data: limit === null ? donations : donations.slice(0, limit),
            error: null,
          };
        }

        if (table === "donor_pledges") {
          return {
            data: limit === null ? pledges : pledges.slice(0, limit),
            error: null,
          };
        }

        return { data: null, error: null };
      };

      const query: Row = {
        select: (
          _columns?: string,
          options?: { count?: string; head?: boolean },
        ) => {
          exactHeadCount = options?.head === true && options.count === "exact";

          return query;
        },
        eq: () => query,
        in: () => query,
        is: () => query,
        or: () => query,
        order: () => query,
        range: () => query,
        limit: (count: number) => {
          limit = count;

          if (table === "donations") {
            limits.push(count);
          }

          return query;
        },
        single: () => Promise.resolve(answer()),
        maybeSingle: () => Promise.resolve(answer()),
        then: (ok: (value: unknown) => unknown) =>
          Promise.resolve(answer()).then(ok),
      };

      return query;
    },
  };

  return { client: client as never, limits, rpcs };
}

function gifts(count: number): Row[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `g-${index}`,
    amount: 1000,
    currency: "usd",
    status: "completed",
    gift_date: "2026-03-01",
    created_at: "2026-03-01T00:00:00.000Z",
  }));
}

describe("donor portal snapshot gift list (D-18, AL-2678 WP5 rest: the fake answers the person's account link and a list of at most two donors on its Party; D-18, AL-2681: the fake answers .or, the filter that keeps the person's own and counted gifts, and the read of the login's gifts without a donor, none (fix round F2))", () => {
  it("carries the newest 250 gifts and says when older gifts were left out", async () => {
    const { client } = fakeAdmin(gifts(300));

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
    });

    expect(snapshot.donations).toHaveLength(250);
    expect(snapshot.donationsComplete).toBe(false);
  });

  it("says the list is complete when every gift fits", async () => {
    const { client } = fakeAdmin(gifts(250));

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
    });

    expect(snapshot.donations).toHaveLength(250);
    expect(snapshot.donationsComplete).toBe(true);
  });
});

describe("donor portal snapshot recurring gifts (D-18, AL-2681: the fake answers .or, the filter that keeps the person's own and counted gifts, and the read of the login's gifts without a donor, none (fix round F2))", () => {
  it("says when recurring gifts past the newest 100 were left out", async () => {
    const pledges = Array.from({ length: 120 }, (_, index) => ({
      id: `p-${index}`,
      amount: 1000,
      currency: "usd",
      frequency: "monthly",
      status: index === 119 ? "active" : "cancelled",
      created_at: "2026-03-01T00:00:00.000Z",
    }));

    const { client } = fakeAdmin([], pledges);

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
    });

    expect(snapshot.recurringGifts).toHaveLength(100);
    expect(snapshot.recurringGiftsComplete).toBe(false);
  });

  it("says the recurring gifts are complete when they all fit", async () => {
    const { client } = fakeAdmin([], []);

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
    });

    expect(snapshot.recurringGiftsComplete).toBe(true);
  });
});

describe("donor portal snapshot refunds (D-18, AL-2681: the fake answers .or, the filter that keeps the person's own and counted gifts, and the read of the login's gifts without a donor, none (fix round F2))", () => {
  it("carries each gift's refunded amount", async () => {
    const { client } = fakeAdmin([
      { ...gifts(1)[0], id: "g-r", amount: 10_000, refund_amount: 4000 },
    ]);

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
    });

    expect(snapshot.donations[0]).toMatchObject({
      amountCents: 10_000,
      refundedAmountCents: 4000,
      refundedAmount: 40,
    });
  });
});

describe("AL-2681 PR 2b, issue 2857 item 36: the lifetime figures are read by login, with no capped list", () => {
  it("the snapshot reads donor_own_lifetime from the caller session, and passes no gift list", async () => {
    const { client, rpcs } = fakeAdmin(gifts(3));
    await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
    });
    const lifetime = rpcs.filter((r) => r.fn.includes("lifetime"));

    const read = {
      fn: "donor_own_lifetime",
      args: undefined,
    };

    expect(lifetime).toEqual([read, read]);
  });
});

describe("AL-2681 WP8b PR 2b Addendum 1 A4: gift held for attribution review is hidden from all donors until settled", () => {
  it("hides a provisionally matched line-based gift with an open name_mismatch hold before review and shows it to the settled owner after review", async () => {
    let giftDonorId = "donor-holder";
    let holdResolvedAt: string | null = null;

    const makeClient = (caller: {
      profileId: string;
      userId: string;
      partyId: string;
      donorId: string;
    }) => {
      const client = {
        rpc: (fn: string, args: Row = {}) => {
          if (fn === "donor_own_gift_page" || fn === "donor_portal_gift_page") {
            const visible =
              caller.donorId === giftDonorId && holdResolvedAt !== null;

            const donations = visible
              ? [
                  {
                    id: "gift-held-1",
                    amount: 6500,
                    currency: "usd",
                    status: "completed",
                    intake_format: "line_based",
                    gift_date: "2026-12-01",
                    staged_gift: { status: "needs_review" },
                  },
                ]
              : [];

            return Promise.resolve({
              data: fixtureGiftPage(donations, [], args),
              error: null,
            });
          }

          if (fn === "donor_own_refund_entry_count") {
            return Promise.resolve({ data: 0, error: null });
          }

          if (fn === "donor_own_pledges") {
            return Promise.resolve({ data: [], error: null });
          }

          if (fn === "donor_own_avatar_state") {
            return Promise.resolve({
              data: [{ state: "none", asset_id: null }],
              error: null,
            });
          }

          if (
            fn === "donor_own_receipt_file_states" ||
            fn === "donor_own_receipt_file_projections"
          ) {
            return Promise.resolve({ data: [], error: null });
          }

          return Promise.resolve({
            data:
              fn === "donor_own_lifetime" ||
              fn === "donor_portal_login_lifetime"
                ? [{ given_cents: 0, gift_count: 0 }]
                : [],
            error: null,
          });
        },
        from(table: string) {
          const answer = () => {
            if (table === "profiles") {
              return {
                data: {
                  id: caller.profileId,
                  display_name: caller.donorId,
                  user_id: caller.userId,
                },
                error: null,
              };
            }

            if (table === "account_links") {
              return { data: { party_id: caller.partyId }, error: null };
            }

            if (table === "donors") {
              return {
                data: [{ id: caller.donorId, tenant_id: "t-1" }],
                error: null,
              };
            }

            if (table === "donor_pledges") {
              return { data: [], error: null };
            }

            return { data: null, error: null };
          };

          const query: Row = {
            select: () => query,
            eq: () => query,
            in: () => query,
            or: () => query,
            order: () => query,
            limit: () => query,
            single: () => Promise.resolve(answer()),
            maybeSingle: () => Promise.resolve(answer()),
            then: (ok: (value: unknown) => unknown) =>
              Promise.resolve(answer()).then(ok),
          };

          return query;
        },
      };

      return client as never;
    };

    const holder = {
      profileId: "p-holder",
      userId: "u-holder",
      partyId: "party-holder",
      donorId: "donor-holder",
    };

    const guest = {
      profileId: "p-guest",
      userId: "u-guest",
      partyId: "party-guest",
      donorId: "donor-guest",
    };

    const holderBefore = await getDonorPortalSnapshot({
      sessionClient: makeClient(holder),
      profileId: holder.profileId,
      tenantId: "t-1",
    });

    const guestBefore = await getDonorPortalSnapshot({
      sessionClient: makeClient(guest),
      profileId: guest.profileId,
      tenantId: "t-1",
    });

    expect(holderBefore.donations).toEqual([]);
    expect(guestBefore.donations).toEqual([]);

    giftDonorId = guest.donorId;
    holdResolvedAt = "2026-12-01T01:00:00.000Z";

    const holderAfter = await getDonorPortalSnapshot({
      sessionClient: makeClient(holder),
      profileId: holder.profileId,
      tenantId: "t-1",
    });

    const guestAfter = await getDonorPortalSnapshot({
      sessionClient: makeClient(guest),
      profileId: guest.profileId,
      tenantId: "t-1",
    });

    expect(holderAfter.donations).toEqual([]);
    expect(guestAfter.donations.map((d) => d.id)).toEqual(["gift-held-1"]);
  });
});

describe("AL-2681 WP8b PR 2b Addendum 1 A8(a): capped history never appends older posted gifts past the cutoff", () => {
  it("251 legacy 2026 gifts plus an older 2025 posted gift keeps donationsComplete false and omits the 2025 posted gift so YTD never claims complete", async () => {
    const legacy251 = Array.from({ length: 251 }, (_, index) => ({
      id: `g-2026-${index}`,
      amount: 100,
      currency: "usd",
      status: "completed",
      intake_format: "legacy_header",
      gift_date: "2026-03-01",
      created_at: "2026-03-01T00:00:00.000Z",
    }));

    const olderPosted2025 = [
      {
        tenant_id: "t-1",
        posted_gift_id: "pg-2025-old",
        donation_id: null,
        fund_id: null,
        missionary_id: null,
        legal_entity_id: "le-1",
        donor_id: "d-1",
        is_anonymous: false,
        gift_date: "2025-12-15",
        currency: "usd",
        effective_amount_cents: 5000,
        fee_cover_amount_cents: 0,
        recorded_outside_asym: true,
        posted_at: "2025-12-15T12:00:00.000Z",
      },
    ];

    const { client } = fakeAdmin(legacy251, [], olderPosted2025);

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
    });

    expect(snapshot.donationsComplete).toBe(false);
    expect(snapshot.donations).toHaveLength(250);
    expect(
      snapshot.donations.some(
        (gift) => new Date(gift.date).getUTCFullYear() < 2026,
      ),
    ).toBe(false);
  });

  it("includes older posted gifts when the history list is complete", async () => {
    const legacy5 = gifts(5);

    const olderPosted2025 = [
      {
        tenant_id: "t-1",
        posted_gift_id: "pg-2025-old",
        donation_id: null,
        fund_id: null,
        missionary_id: null,
        legal_entity_id: "le-1",
        donor_id: "d-1",
        is_anonymous: false,
        gift_date: "2025-12-15",
        currency: "usd",
        effective_amount_cents: 5000,
        fee_cover_amount_cents: 0,
        recorded_outside_asym: true,
        posted_at: "2025-12-15T12:00:00.000Z",
      },
    ];

    const { client } = fakeAdmin(legacy5, [], olderPosted2025);

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "p-1",
      tenantId: "t-1",
    });

    expect(snapshot.donationsComplete).toBe(true);
    expect(snapshot.donations.map((gift) => gift.id)).toContain("pg-2025-old");
  });
});

describe("the donor gift detail snapshot", () => {
  const caller = { profileId: "p-1", tenantId: "t-1" };

  const header = {
    ...gifts(1)[0],
    id: "gift",
    intake_format: "line_based",
    amount: 10_000,
    refund_amount: 3000,
  };

  const posted = {
    tenant_id: "t-1",
    donor_id: "d-1",
    posted_gift_id: "posted",
    donation_id: "gift",
    gift_date: "2026-03-01",
    effective_amount_cents: 7000,
    reversed_amount_cents: 0,
    fee_cover_amount_cents: 0,
    currency: "usd",
    recorded_outside_asym: false,
    posted_at: "2026-03-01",
  };

  function changingRead(rows: Row[], page: Row[]) {
    const { client } = fakeAdmin(
      rows,
      [],
      [{ ...posted, effective_amount_cents: 10_000 }],
    );

    const db = client as { rpc: (name: string, args: Row) => unknown };
    const original = db.rpc;
    db.rpc = (name, args) => {
      if (name === "donor_own_gift_page" || name === "donor_portal_gift_page") {
        expect(args).toMatchObject({
          p_after: "",
          p_limit: 100,
        });

        return Promise.resolve({ data: page, error: null });
      }

      if (name === "line_based_gift_lines") {
        const chain = {
          order: () => chain,
          range: () => Promise.resolve({ data: [], error: null }),
        };

        return chain;
      }

      return original(name, args);
    };

    return getDonorPortalSnapshot({ ...caller, sessionClient: client });
  }

  it("uses one financial version for a linked gift across a refund", async () => {
    const snapshot = await changingRead(
      [header],
      [
        {
          gift_key: "i:gift",
          donation: header,
          posted_lines: [{ ...posted, refundedAmountCents: 3000 }],
          intakes_complete: true,
        },
      ],
    );

    expect(snapshot.donations[0]).toMatchObject({
      id: "gift",
      amountCents: 10_000,
      refundedAmountCents: 3000,
    });
  });

  it("drops a formerly owned staged header when the current donor read no longer returns it", async () => {
    const snapshot = await changingRead([header], []);
    expect(snapshot.donations).toEqual([]);
  });
});

it("keeps both allocations and the gift-wide reversal together across a page boundary", async () => {
  const { client } = fakeAdmin([]);
  const rpcClient = client as { rpc: (name: string, args: Row) => unknown };
  const original = rpcClient.rpc;

  const line = (id: string, cents: number, reversed: number) => ({
    tenant_id: "t-1",
    donor_id: "d-1",
    posted_gift_id: id,
    donation_id: null,
    gift_date: "2026-03-01",
    effective_amount_cents: cents,
    reversed_amount_cents: reversed,
    fee_cover_amount_cents: 0,
    currency: "usd",
    recorded_outside_asym: false,
    posted_at: "2026-03-01",
  });

  const first = Array.from({ length: 999 }, () => line("first", 1, 0));
  const afterLoss = [line("split", 0, 200), line("split", 0, 200)];
  const pages: string[] = [];
  rpcClient.rpc = (name, args) => {
    if (name === "posted_gift_effective_lines_for_tenant") {
      return {
        range: (from: number) =>
          Promise.resolve({
            data:
              from === 0 ? [...first, line("split", 100, 0)] : [afterLoss[1]],
            error: null,
          }),
      };
    }

    if (name === "donor_own_gift_page" || name === "donor_portal_gift_page") {
      pages.push(String(args.p_after));

      const data =
        args.p_after === ""
          ? Array.from({ length: 100 }, (_, i) => ({
              gift_key: `p:${String(i).padStart(3, "0")}`,
              donation: null,
              posted_lines: [line(`prior-${i}`, 1, 0)],
              intakes_complete: true,
            }))
          : [
              {
                gift_key: "p:split",
                donation: null,
                posted_lines: afterLoss,
                intakes_complete: true,
              },
            ];

      return Promise.resolve({ data, error: null });
    }

    return original(name, args);
  };

  const snapshot = await getDonorPortalSnapshot({
    sessionClient: client,
    profileId: "p-1",
    tenantId: "t-1",
  });

  expect(snapshot.donations.find((g) => g.id === "split")).toMatchObject({
    amountCents: 200,
    reversedAmountCents: 200,
    status: "Reversed",
  });
  expect(pages).toEqual(["", "p:099", "", "p:099"]);
});
