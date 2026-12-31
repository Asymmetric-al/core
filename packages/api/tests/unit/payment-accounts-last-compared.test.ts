import {
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "./offline-supabase";
import { NextRequest } from "next/server";
import { expect, test } from "vitest";
import { z } from "zod";

import { createPaymentAccountsHandlers } from "../../src/admin/payment-accounts/route";

const OTHER_TENANT = "7e694d2e-e4b0-4438-9fa9-5f6e2564561e";
const ENTITY = "22222222-2222-4222-8222-222222222222";
const SECOND_ENTITY = "33333333-3333-4333-8333-333333333333";
const OLDER_BINDING = "55555555-5555-4555-8555-555555555555";
const SECOND_BINDING = "66666666-6666-4666-8666-666666666666";
const COMPARED = "2026-12-23T10:30:00+00:00";
const EARLIER = "2026-12-20T08:00:00+00:00";
const READ_LAST = "2026-12-23T12:00:00+00:00";

const entity = (id: string) => ({
  id,
  tenant_id: tenantId,
  name: "GiveHope Organization",
  legal_name: "GiveHope Organization Inc.",
  country_code: "US",
  currency: "usd",
  tax_id: null,
  tax_time_zone: null,
  created_at: "2026-11-23T00:00:00Z",
});

const bindingRow = {
  id: "44444444-4444-4444-8444-444444444444",
  tenant_id: tenantId,
  legal_entity_id: ENTITY,
  version: 1,
  status: "active",
  provider_account_ref: "acct_own",
  livemode: false,
  activated_at: null,
  restricted_at: null,
  disconnected_at: null,
  created_at: "2026-11-23T00:00:00Z",
  updated_at: "2026-11-23T00:00:00Z",
};

const binding = (over: Partial<typeof bindingRow> = {}) => ({
  ...bindingRow,
  ...over,
});

const accountRow = {
  id: "77777777-7777-4777-8777-777777777777",
  tenant_id: tenantId,
  provider_account_id: "acct_own",
  livemode: false,
  reconciled_at: READ_LAST,
};

const account = (
  over: Partial<typeof accountRow> & {
    payments_compared_at?: string | null;
  } = {},
) => ({
  ...accountRow,
  payments_compared_at: COMPARED,
  ...over,
});

const shown = z.object({
  legalEntities: z.array(
    z.object({
      id: z.string(),
      currentBinding: z.looseObject({ id: z.string() }).nullable(),
    }),
  ),
});

const cardFeeRow = {
  tenant_id: tenantId,
  choice: "optional_opt_out",
  rate_bps: 290,
  revision: 0,
};

type Rows = readonly { tenant_id: string }[];

function read(
  stored: {
    bindings: Rows;
    accounts?: Rows | Response;
    accountsAt?: (url: URL) => Response;
    entities?: Rows;
    cardFee?: Response;
  },
  organization = tenantId,
) {
  const requests = offlineCaller(
    async (url, request) => {
      const own = (rows: Rows) => {
        const kept = rows.filter((row) => row.tenant_id === organization);

        return Response.json(kept, {
          headers: { "content-range": `*/${kept.length}` },
        });
      };

      switch (url.pathname) {
        case "/rest/v1/rpc/check_staff_session": {
          return Response.json({
            state: "active",
            user_id: userId,
            session_id: "staff-session",
            proof: "password",
          });
        }

        case "/rest/v1/rpc/list_payment_legal_entities": {
          return own(stored.entities ?? [entity(ENTITY)]);
        }

        case "/rest/v1/rpc/read_card_fee_setting": {
          z.strictObject({ p_tenant_id: z.literal(organization) }).parse(
            await request.json(),
          );

          return (
            stored.cardFee ??
            Response.json({ ...cardFeeRow, tenant_id: organization })
          );
        }

        case "/rest/v1/payment_account_bindings": {
          return own(stored.bindings);
        }

        case "/rest/v1/payment_onboarding_intents": {
          return Response.json([]);
        }

        case "/rest/v1/payment_provider_accounts": {
          z.literal("GET").parse(request.method);

          if (stored.accounts instanceof Response) {
            return stored.accounts;
          }

          return stored.accountsAt?.(url) ?? own(stored.accounts ?? []);
        }

        default: {
          throw new Error(`Unexpected request ${url.pathname}`);
        }
      }
    },
    { admin: true },
  );

  const { GET } = createPaymentAccountsHandlers({
    getSecretKey: () => "sk_test_123",
  });

  const answer = GET(
    new NextRequest("https://admin.asymmetric.al/api/admin/payment-accounts", {
      headers: callerHeaders(),
    }),
  );

  return { requests, answer };
}

async function bindings(answer: Promise<Response>) {
  const response = await answer;
  expect(response.status).toBe(200);

  return shown
    .parse(await response.json())
    .legalEntities.map(({ currentBinding }) => currentBinding);
}

test("AL-2671 FR-117 9: the comparison time is read once, with the caller's own session, and is the account's own", async () => {
  const { requests, answer } = read({
    bindings: [
      binding(),
      binding({ tenant_id: OTHER_TENANT, provider_account_ref: "acct_other" }),
    ],
    accounts: [
      account(),
      account({
        tenant_id: OTHER_TENANT,
        provider_account_id: "acct_other",
        payments_compared_at: "2020-01-01T00:00:00+00:00",
      }),
    ],
  });

  await expect(bindings(answer)).resolves.toMatchObject([
    { payments_compared_at: COMPARED, comparable: true },
  ]);

  const reads = requests.filter((request) =>
    request.url.includes("payment_provider_accounts"),
  );

  expect(reads).toHaveLength(1);
  expect(reads[0]?.headers.get("authorization")).toBe("Bearer offline-user");
  expect(reads[0]?.headers.get("apikey")).toBe("test-anon-key");
});

test("AL-2671 FR-117 9: a session that is given no account row, as another organization's is not, answers without a time", async () => {
  const { answer } = read({
    bindings: [binding()],
    accounts: [
      account({
        tenant_id: OTHER_TENANT,
        payments_compared_at: "2020-01-01T00:00:00+00:00",
      }),
    ],
  });

  const [current] = await bindings(answer);
  expect(current).not.toHaveProperty("payments_compared_at");
  expect(current).not.toHaveProperty("comparable");
});

test("AL-2671 FR-117 8: an account never compared answers null, even after it was read, because the time of the last read is not the time of a comparison", async () => {
  const { answer } = read({
    bindings: [binding()],
    accounts: [account({ payments_compared_at: null })],
  });

  await expect(bindings(answer)).resolves.toMatchObject([
    { payments_compared_at: null, comparable: true },
  ]);
});

test("AL-2671 FR-117 8: the live row of a Stripe account never lends its time to the test binding", async () => {
  const { answer } = read({
    bindings: [binding()],
    accounts: [
      account({ livemode: true }),
      account({ payments_compared_at: null }),
    ],
  });

  await expect(bindings(answer)).resolves.toMatchObject([
    { payments_compared_at: null },
  ]);
});

test.each(["disconnected", "pending"])(
  "AL-2671 FR-117 8: a second connection to one Stripe account, even a %s one, means its payments are never compared, and says nothing about another account",
  async (status) => {
    const { answer } = read({
      entities: [entity(ENTITY), entity(SECOND_ENTITY)],
      bindings: [
        binding({ version: 2 }),
        binding({ id: OLDER_BINDING, status }),
        binding({
          id: SECOND_BINDING,
          legal_entity_id: SECOND_ENTITY,
          provider_account_ref: "acct_second",
        }),
      ],
      accounts: [
        account(),
        account({
          provider_account_id: "acct_second",
          payments_compared_at: EARLIER,
        }),
      ],
    });

    await expect(bindings(answer)).resolves.toMatchObject([
      { id: bindingRow.id, comparable: false, payments_compared_at: COMPARED },
      { id: SECOND_BINDING, comparable: true, payments_compared_at: EARLIER },
    ]);
  },
);

const listedAccounts = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    ...account({ payments_compared_at: null }),
    id: `88888888-8888-4888-8888-${String(n).padStart(12, "0")}`,
    provider_account_id: `acct_listed${n}`,
  }));

function database(rows: ReturnType<typeof listedAccounts>, lost = 0) {
  return (url: URL) => {
    const limit = Number(url.searchParams.get("limit") ?? 1000);
    const after = url.searchParams.get("id")?.replace(/^gt\./, "") ?? "";

    const mode = url.searchParams.get("livemode");

    const kept = rows.filter(
      ({ id, livemode }) =>
        id > after && (mode === null || mode === `eq.${livemode}`),
    );

    return Response.json(kept.slice(0, Math.min(limit, 1000)), {
      headers: { "content-range": `*/${kept.length + lost}` },
    });
  };
}

test("AL-2671 FR-149: a comparison time past the first thousand accounts is read, page after page", async () => {
  const rows = listedAccounts(1001);

  const { requests, answer } = read({
    bindings: [binding()],
    accountsAt: database([
      ...rows.slice(0, 1000),
      {
        ...account(),
        id: "99999999-9999-4999-8999-999999999999",
      },
    ]),
  });

  await expect(bindings(answer)).resolves.toMatchObject([
    { payments_compared_at: COMPARED, comparable: true },
  ]);

  const reads = requests
    .map((request) => new URL(request.url).searchParams)
    .filter((params) => params.get("select")?.includes("payments_compared_at"));

  expect(reads.map((params) => params.get("id"))).toEqual([
    null,
    `gt.${rows[499]?.id}`,
    `gt.${rows[999]?.id}`,
  ]);
  expect(
    reads.map((params) => [
      params.get("tenant_id"),
      params.get("livemode"),
      params.get("order"),
    ]),
  ).toEqual(reads.map(() => [`eq.${tenantId}`, "eq.false", "id.asc"]));
});

test("AL-2671 FR-149: live accounts are never read, so they neither fill a page nor count as missing", async () => {
  const { answer } = read({
    bindings: [binding()],
    accountsAt: database([
      ...listedAccounts(500).map((row) => ({ ...row, livemode: true })),
      { ...account(), id: "99999999-9999-4999-8999-999999999999" },
    ]),
  });

  await expect(bindings(answer)).resolves.toMatchObject([
    { payments_compared_at: COMPARED },
  ]);
});

test("AL-2671 FR-149: an account added while a full last page was read is noticed, also when the pages end exactly at the count", async () => {
  const rows = listedAccounts(1000);

  const added = {
    ...account({ payments_compared_at: null }),
    id: "88888888-8888-4888-8888-00000000070a",
    provider_account_id: "acct_added",
  };

  const before = database(rows);

  const after = database(
    [...rows, added].sort((a, b) => (a.id < b.id ? -1 : 1)),
  );

  const { answer } = read({
    bindings: [binding()],
    accountsAt: (url) =>
      url.searchParams.has("id") ? after(url) : before(url),
  });

  expect((await answer).status).toBe(503);
});

test("AL-2671 FR-149: accounts that changed while they were read answer as the page's other lists do, never with a part of them", async () => {
  const { answer } = read({
    bindings: [binding()],
    accountsAt: database(listedAccounts(3), 1),
  });

  const response = await answer;
  expect(response.status).toBe(503);
  await expect(response.json()).resolves.toMatchObject({
    error: "Unable to load all payment accounts. Refresh and try again.",
  });
});

test("AL-2671 FR-117 8: a comparison time that cannot be read fails the page as its other reads do", async () => {
  const { answer } = read({
    bindings: [binding()],
    accounts: Response.json(
      { code: "42501", message: "permission denied for table" },
      { status: 403 },
    ),
  });

  const response = await answer;
  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toMatchObject({
    error: "You do not have permission to manage payment accounts.",
  });
});

test("AL-705: the page's one answer holds the organization's choice about the card processing fee, read with the caller's own session", async () => {
  const { answer } = read({
    bindings: [],
    cardFee: Response.json({
      ...cardFeeRow,
      choice: "off",
      rate_bps: 220,
      revision: 4,
    }),
  });

  const response = await answer;
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    cardFee: { choice: "off", rateBps: 220, revision: 4 },
  });
});

test.each([
  ["another organization's row", { ...cardFeeRow, tenant_id: OTHER_TENANT }],
  ["a choice nobody knows", { ...cardFeeRow, choice: "mandatory" }],
  ["a rate outside the limits", { ...cardFeeRow, rate_bps: 501 }],
  ["nothing", null],
])(
  "AL-705: the page gets no answer when the choice about the card processing fee is %s",
  async (_, row) => {
    const { answer } = read({ bindings: [], cardFee: Response.json(row) });
    const response = await answer;
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: "Failed to load payment accounts.",
    });
  },
);

test("AL-705: a refused read of the choice about the card processing fee refuses the page", async () => {
  const { answer } = read({
    bindings: [],
    cardFee: Response.json(
      { code: "42501", message: "permission denied" },
      { status: 403 },
    ),
  });

  const response = await answer;
  expect(response.status).toBe(403);
});
