import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  GET,
  PAYOUT,
} from "../../../../packages/api/src/admin/accounting/payouts";
import {
  payoutAnswerSchema,
  payoutsAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/payouts-answer";
import { removePayoutRows } from "../../../e2e/helpers/payouts";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import {
  DAY,
  accountId,
  component,
  nowSeconds,
  payout,
  readAll,
} from "../issue-1080/settlement-kit";
import {
  addAccount,
  admitted,
  bankRow,
} from "../issue-1086/bank-evidence-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  charge,
  debitOf,
  disputed,
  givingFor,
  providerOf,
  twoPayouts,
} from "./payout-story";

const ROUTE = "https://admin.example.test/api/admin/accounting/payouts";

const COMMANDS = {
  read_payouts: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_before_created_at",
    "p_before_payout_id",
    "p_limit",
  ],
  read_payout: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_payout_id",
    "p_after",
    "p_limit",
  ],
} as const;

const isRead = (name: string): name is keyof typeof COMMANDS =>
  name in COMMANDS;

const isArgument = (name: keyof typeof COMMANDS, given: string) =>
  COMMANDS[name].some((argument) => argument === given);

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1081: payouts through the routes",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let A: Side;
    let B: Side;
    let id: string;
    let signedIn: Staff;
    const asked: string[] = [];

    const caller = staffRequests("caller-token", async (url, request) => {
      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => {
          if (!isRead(name)) {
            throw new Error(`Unexpected call ${name}`);
          }

          asked.push(name);

          if (Object.keys(args).some((given) => !isArgument(name, given))) {
            throw new Error(`Unexpected arguments for ${name}`);
          }

          const answer = await asCaller(
            db,
            who,
            `SELECT public.${name}(${COMMANDS[name]
              .map((argument, place) => `${argument} => $${place + 1}`)
              .join(", ")}) AS r`,
            COMMANDS[name].map((argument) => args[argument] ?? null),
          );

          await role(db, null);

          return answer.ok
            ? { data: answer.rows[0]?.r ?? null, error: null }
            : {
                data: null,
                error: {
                  code: answer.code ?? null,
                  message: answer.message ?? null,
                  hint: null,
                  details: null,
                },
              };
        },
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const list = async (query: Record<string, string> = {}) =>
      await GET(
        new NextRequest(
          `${ROUTE}?${new URLSearchParams({ legalEntityId: A.entity, ...query })}`,
          { headers: caller.headers() },
        ),
      );

    const open = async (payoutId: string, query: Record<string, string> = {}) =>
      await PAYOUT(
        new NextRequest(
          `${ROUTE}/${payoutId}?${new URLSearchParams({ legalEntityId: A.entity, ...query })}`,
          { headers: caller.headers() },
        ),
        { params: Promise.resolve({ payoutId }) },
      );

    const opened = async (payoutId: string, query?: Record<string, string>) => {
      const response = await open(payoutId, query);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      return payoutAnswerSchema.parse(await response.json());
    };

    beforeAll(() => db.connect());

    beforeEach(async () => {
      await db.query("BEGIN");
      ({ A, B } = await seedTwoTenants(db));
      id = await accountId(db, A.account);
      const finance = await staff(db, A, "finance");
      await grantAllEntities(db, finance);
      signIn(finance);
      asked.length = 0;
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(() => db.end());

    it("shows movement in a balance without naming the gifts in a manual payout", async () => {
      const at = nowSeconds() - DAY;
      const paid = payout({ created: at, automatic: false, amount: 800 });
      const known = component({ created: at - 5, amount: 1000, fee: 59 });

      const unknown = component({
        created: at - 2,
        amount: 90,
        fee: 0,
        type: "new_kind",
        reporting_category: "unseen",
      });

      await readAll(db, id, A.account, {
        components: [debitOf(paid), unknown, known],
        payouts: [paid],
        pageSize: 2,
      });
      const answer = await opened(paid.id);

      expect(answer).toMatchObject({
        detail: {
          payout: { state: "not_attributable", transactionCount: null },
          composition: null,
          costEvidence: null,
          balanceWindow: {
            mode: "balance_window",
            currency: "usd",
            balanceType: "payments",
            pages: 2,
            movementCount: 3,
            amountMinor: 290,
            feeMinor: 59,
            netMinor: 231,
            unclassified: 1,
            classifications: [
              { class: "charge", count: 1, netMinor: 941 },
              { class: "payout", count: 1, netMinor: -800 },
              {
                class: null,
                count: 1,
                netMinor: 90,
                example: { type: "new_kind", reportingCategory: "unseen" },
              },
            ],
          },
        },
      });

      const window =
        answer.state === "found" ? answer.detail.balanceWindow : null;

      expect(Date.parse(window?.fromAt ?? "")).toBe((at - 5) * 1000);
      expect(Date.parse(window?.untilAt ?? "")).toBe((at + 1) * 1000);
      expect(Date.parse(window?.readAt ?? "")).toBeGreaterThan(at * 1000);

      for (const hidden of [
        known.id,
        known.sha256,
        unknown.id,
        A.account,
        paid.balance_transaction ?? "txn_missing",
      ]) {
        expect(JSON.stringify(answer)).not.toContain(hidden);
      }
    });

    it("carries a dispute that was won and a kind nobody knows, each with its own answer", async () => {
      const giving = await givingFor(db, A);
      const gift = await giving.cardGift([{ amount: 2500 }]);
      const dispute = await giving.dispute(gift, 2500, "needs_response");
      await giving.dispute(gift, 2500, "won", dispute);
      const at = nowSeconds() - 4 * DAY;

      const members = [
        charge(gift, 2500, 0, at),
        disputed(dispute, gift, 2500, 1500, at),
        component({
          amount: 7000,
          fee: 0,
          type: "something_new",
          reporting_category: "something_new",
        }),
      ];

      const paid = payout({ amount: 5500 });
      await readAll(db, id, A.account, providerOf({ paid, members }));

      const answer = await opened(paid.id);

      expect(answer).toMatchObject({
        detail: {
          payout: { state: "unknown_kind", differenceMinor: 0 },
          costEvidence: null,
          composition: {
            unattributed: [
              { reason: "dispute_won", count: 1, amountMinor: -2500 },
            ],
            other: [{ class: null, count: 1, amountMinor: 7000 }],
          },
        },
      });

      const rows =
        answer.state === "found"
          ? answer.detail.composition?.transactions
          : undefined;

      expect(rows?.find((row) => row.class === null)).toMatchObject({
        reason: null,
        parts: [],
        contributionId: null,
      });
    });

    it("lists the payouts and opens one to the cent, never for a cache", async () => {
      const { first, second } = await twoPayouts(db, A);
      await readAll(db, id, A.account, providerOf(first, second));
      const response = await list();
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(payoutsAnswerSchema.parse(await response.json())).toMatchObject({
        state: "found",
        payouts: {
          legalEntityId: A.entity,
          hasMore: false,
          readings: [{ livemode: false, failure: null }],
          payouts: [
            { payoutId: second.paid.id, amountMinor: 6592, state: "exact" },
            { payoutId: first.paid.id, amountMinor: 16_702, state: "exact" },
          ],
        },
      });

      await expect(opened(second.paid.id)).resolves.toMatchObject({
        state: "found",
        detail: {
          payout: { differenceMinor: 0, transactionCount: 4 },
          costEvidence: {
            costCount: 3,
            totalMinor: 1908,
            missing: 0,
            differs: 0,
            unclassified: 0,
          },
          composition: {
            funds: [
              { name: "Clean water", totalMinor: -601 },
              { name: "School meals", totalMinor: 3600 },
              { name: "Teacher training", totalMinor: 5501 },
            ],
            unattributed: [],
            transactionFeesMinor: 1908,
            ownFeesMinor: 0,
            nextAfter: null,
          },
          bankAccountCount: 0,
          bankLines: [],
        },
      });
    });

    it("withholds the fee total when the balance lacks a listed transaction", async () => {
      const paid = payout({ amount: 1882 });
      const known = component();
      const provider = providerOf({ paid, members: [known, component()] });
      await readAll(db, id, A.account, {
        ...provider,
        components: [debitOf(paid), known],
      });

      const answer = await opened(paid.id);
      expect(answer).toMatchObject({
        detail: {
          payout: { state: "exact" },
          composition: { transactionFeesMinor: 118 },
          costEvidence: {
            costCount: 1,
            totalMinor: null,
            missing: 1,
            differs: 0,
            unclassified: 0,
          },
        },
      });
    });

    const payoutWithBankRow = async () => {
      const { first, second } = await twoPayouts(db, A);
      await readAll(db, id, A.account, providerOf(first, second));
      const org = { tenant: A.tenant, entity: A.entity, finance: signedIn };
      const account = await addAccount(db, org);

      const day = new Date(second.paid.arrival_date * 1000)
        .toISOString()
        .slice(0, 10);

      await admitted(db, org, {
        account,
        rows: [bankRow(day, 6593, "Private statement text")],
      });

      return second.paid.id;
    };

    it("leaves free text from the statement out of the payout response", async () => {
      const response = await open(await payoutWithBankRow());
      const body: unknown = await response.json();
      expect(body).toMatchObject({
        state: "found",
        detail: { bankLines: [{ amountMinor: 6593, differenceMinor: 1 }] },
      });
      expect(JSON.stringify(body)).not.toContain("Private statement text");
    });

    it("keeps unrelated payouts, bank rows and same-named funds when the journey cleans up", async () => {
      const payoutId = await payoutWithBankRow();
      const before = await opened(payoutId);

      if (before.state !== "found" || !before.detail.composition) {
        throw new Error("Expected a payout with a breakdown");
      }

      expect(before.detail.bankLines).toMatchObject([{ amountMinor: 6593 }]);
      const names = before.detail.composition.funds.map((fund) => fund.name);
      expect(names).toContain("Clean water");
      await role(db, null);
      await db.query("set constraints all immediate");
      await removePayoutRows(db, A.tenant);
      await db.query("set local session_replication_role = origin");
      await expect(opened(payoutId)).resolves.toEqual(before);
    });

    it("goes on where a page ended, and says when the list changed meanwhile", async () => {
      const members = Array.from({ length: 51 }, (_, n) =>
        component({
          amount: 100,
          fee: 0,
          created: nowSeconds() - 3 * DAY - n,
        }),
      );

      const one = { paid: payout({ amount: 5000 }), members };
      await readAll(db, id, A.account, providerOf(one));
      const page = await opened(one.paid.id);

      if (page.state !== "found" || !page.detail.composition?.nextAfter) {
        throw new Error("Expected a page that goes on");
      }

      expect(page.detail.composition.transactions).toHaveLength(50);
      const after = page.detail.composition.nextAfter;
      await expect(opened(one.paid.id, { after })).resolves.toMatchObject({
        detail: {
          composition: {
            nextAfter: null,
            transactions: [{ transactionId: members[50]?.id }],
          },
        },
      });

      await db.query(
        "UPDATE private.settlement_member_lists SET ask_after = now() - interval '1 hour' WHERE tenant_id = $1",
        [A.tenant],
      );
      await readAll(
        db,
        id,
        A.account,
        providerOf({ ...one, members: members.slice(1) }),
      );
      await expect(opened(one.paid.id, { after })).resolves.toStrictEqual({
        state: "changed",
      });
    });

    it("pages the payouts from the last one shown", async () => {
      const { first, second } = await twoPayouts(db, A);
      await readAll(db, id, A.account, providerOf(first, second));
      const whole = payoutsAnswerSchema.parse(await (await list()).json());

      if (whole.state !== "found") {
        throw new Error("Expected payouts");
      }

      const older = await list({
        beforeCreatedAt: whole.payouts.payouts[0]?.createdAt ?? "",
        beforePayoutId: second.paid.id,
      });

      expect(payoutsAnswerSchema.parse(await older.json())).toMatchObject({
        payouts: { payouts: [{ payoutId: first.paid.id }], hasMore: false },
      });
    });

    it("confirms list access for a missing payout but never after the entity grant is withdrawn", async () => {
      const { first } = await twoPayouts(db, A);
      await readAll(db, id, A.account, providerOf(first));
      await expect(opened(first.paid.id)).resolves.toMatchObject({
        state: "found",
      });

      const missing = await open("po_never1seen");
      expect(missing.status).toBe(404);
      await expect(missing.json()).resolves.toMatchObject({
        code: "payout_not_found",
      });
      await role(db, null);
      await db.query(
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE tenant_id = $1 AND assignment_id = $2",
        [A.tenant, signedIn.assignment],
      );

      for (const payoutId of [first.paid.id, "po_never1seen", "not-a-payout"]) {
        const refused = await open(payoutId);
        expect(refused.status).toBe(404);
        await expect(refused.json()).resolves.toMatchObject({
          code: "not_permitted_or_not_found",
        });
      }
    });

    it("checks list scope on missing payouts and keeps malformed cursors and unknown options out of the database", async () => {
      const { first } = await twoPayouts(db, A);
      await readAll(db, id, A.account, providerOf(first));

      for (const [payoutId, query] of [
        ["po_never1seen", {}],
        ["not-a-payout", {}],
        [first.paid.id, { after: "txn_1" }],
        [first.paid.id, { limit: "5" }],
        [first.paid.id, { legalEntityId: B.entity }],
      ] as const) {
        expect((await open(payoutId, query)).status).toBe(404);
      }

      expect((await list({ beforePayoutId: first.paid.id })).status).toBe(404);
      expect(asked).toStrictEqual([
        "read_payout",
        "read_payouts",
        "read_payouts",
        "read_payout",
        "read_payouts",
      ]);

      const foreign = await staff(db, B, "finance");
      await grantAllEntities(db, foreign);
      signIn(foreign);
      expect((await open(first.paid.id)).status).toBe(404);
      expect(
        (await open(first.paid.id, { legalEntityId: B.entity })).status,
      ).toBe(404);

      const development = await staff(db, A, "development");
      signIn(development, "development");
      asked.length = 0;
      expect((await open(first.paid.id)).status).toBe(403);
      expect((await list()).status).toBe(403);
      expect(asked).toStrictEqual([]);
    });
  },
);
