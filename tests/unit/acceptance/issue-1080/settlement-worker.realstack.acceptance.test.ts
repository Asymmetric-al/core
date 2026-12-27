import { Client, escapeIdentifier } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { Stripe } from "../../../../packages/api/node_modules/stripe/esm/stripe.esm.node";
import { runSettlementSchedule } from "../../../../packages/api/src/admin/accounting/settlement-schedule";
import type {
  SettlementReader,
  SettlementRpc,
} from "../../../../packages/api/src/admin/accounting/settlement-schedule";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { settlementReaderFor } from "../../../../packages/api/src/workflows/functions/settlement-schedule";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  readFailure,
  removeRest2aTenants,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Fixture } from "../issue-2681/wp8a-rest2a-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  deliverer,
  providerEvent,
  serviceClient,
  serviceRolePool,
} from "../issue-2685/payment-events-harness";
import {
  DAY,
  accountId,
  component,
  countOf,
  kept,
  nowSeconds,
  payout,
  state,
} from "./settlement-kit";

const DONOR = "Ann Donor";

const empty = { items: [], hasMore: false, requestId: null };

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1080: the settlement worker on a real database (committed)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const pool = serviceRolePool(ADMIN_URL);
    const sent: string[] = [];
    let fx: Fixture;

    const stripeRequest = vi.spyOn(
      Stripe.StripeResource.prototype,
      "_makeRequest",
    );

    const rpc: SettlementRpc = async (fn, args) => {
      const names = Object.keys(args)
        .map((name, index) => `${escapeIdentifier(name)} => $${index + 1}`)
        .join(", ");

      const values = Object.values(args).map((value: unknown) =>
        isRecord(value) ? JSON.stringify(value) : value,
      );

      sent.push(JSON.stringify(args));

      try {
        if (fn === "settlement_due_work") {
          const { rows } = await pool.query(
            "SELECT * FROM public.settlement_due_work(1000) WHERE tenant_id = ANY($1::uuid[])",
            [[fx.A.tenant, fx.B.tenant]],
          );

          return { data: rows, error: null };
        }

        const { rows } = await pool.query(
          `SELECT public.${escapeIdentifier(fn)}(${names}) AS r`,
          values,
        );

        return { data: readRow(rows[0]).r, error: null };
      } catch (error) {
        const { code, message } = readFailure(error);

        return {
          data: null,
          error: { code: code ?? "", message: message ?? "" },
        };
      }
    };

    const run = (reader: SettlementReader) =>
      runSettlementSchedule({ rpc, reader: () => reader });

    const later = () =>
      db.query(
        "UPDATE private.settlement_accounts SET last_read_at = now() - interval '1 hour' WHERE tenant_id = ANY($1::uuid[])",
        [[fx.A.tenant, fx.B.tenant]],
      );

    const evidenceRows = () =>
      countOf(
        db,
        `SELECT ((SELECT count(*) FROM private.processor_payouts WHERE tenant_id = $1)
               + (SELECT count(*) FROM private.settlement_components WHERE tenant_id = $1))::int AS n`,
        [fx.A.tenant],
      );

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      fx = await seedTwoTenants(db);
      await db.query("COMMIT");
    });

    afterEach(() => {
      stripeRequest.mockReset();
    });

    afterAll(async () => {
      stripeRequest.mockRestore();
      await pool.end();
      await removeRest2aTenants(db, fx);
      await db.end();
    });

    it("keeps what Stripe says through the real reader, and no name, address or digits of a donor", async () => {
      const facts = component();
      const po = payout();

      const balanceTransaction = {
        ...facts,
        object: "balance_transaction",
        description: DONOR,
        source: {
          id: facts.source_id,
          object: facts.source_kind,
          livemode: facts.source_livemode,
          payment_intent: facts.payment_intent,
          billing_details: { name: DONOR, email: "ann@example.test" },
        },
        fee_details: facts.fee_parts.map((part) => ({
          ...part,
          application: null,
          description: DONOR,
        })),
      };

      const providerPayout = {
        ...po,
        object: "payout",
        description: DONOR,
        metadata: { name: DONOR },
        statement_descriptor: DONOR,
        trace_id: { status: "supported", value: "trace-6789" },
      };

      stripeRequest.mockImplementation(
        async (_method, path, _params, options) => {
          const listed =
            path === "/v1/payouts" ? providerPayout : balanceTransaction;

          return {
            has_more: false,
            data: options?.stripeAccount === fx.A.account ? [listed] : [],
          };
        },
      );

      const result = await run(settlementReaderFor("sk_test_1"));

      expect(result.failed).toStrictEqual([]);
      expect(result.accounts.map((a) => a.state)).toStrictEqual([
        "complete",
        "complete",
      ]);

      const components = await kept(db, "settlement_components", fx.A.tenant);
      const payouts = await kept(db, "processor_payouts", fx.A.tenant);

      expect(components).toMatchObject([
        { component_id: facts.id, payment_intent_id: facts.payment_intent },
      ]);
      expect(payouts).toMatchObject([{ payout_id: po.id, status: "paid" }]);
      expect(JSON.stringify([sent, result, components, payouts])).not.toMatch(
        /Ann Donor|example\.test|trace-6789/,
      );
    });

    it("takes a signed payout event as a hint only: it writes no evidence, and the next run reads that payout again", async () => {
      const old = payout({ created: nowSeconds() - 380 * DAY });

      const send = deliverer(serviceClient(pool), async () => {
        throw new Error("No invoice is read for a payout event.");
      });

      const before = await evidenceRows();

      const answer = await send(
        providerEvent(
          fx.A,
          "payout.failed",
          { id: old.id, object: "payout", amount: 999, status: "failed" },
          nowSeconds(),
        ),
      );

      expect(answer.status).toBe(200);
      await expect(evidenceRows()).resolves.toBe(before);
      await later();

      const result = await run({
        listBalance: async () => empty,
        listPayouts: async () => empty,
        listPayoutMembers: async () => empty,
        retrievePayout: async (_account, id) => ({
          item: id === old.id ? { ...old, status: "failed" } : null,
          requestId: null,
        }),
      });

      expect(result.failed).toStrictEqual([]);

      const payouts = await kept(db, "processor_payouts", fx.A.tenant);

      expect(payouts.filter((row) => row.payout_id === old.id)).toMatchObject([
        { revision: 1, amount: "5000", status: "failed" },
      ]);
    });

    const providerRow = (facts: ReturnType<typeof payout>) => ({
      ...facts,
      object: "payout",
    });

    const movement = (facts: ReturnType<typeof component>) => ({
      ...facts,
      object: "balance_transaction",
      source: facts.source_id,
      fee_details: facts.fee_parts,
    });

    it("keeps reading the balance and the other payouts while the provider refuses one payout for good", async () => {
      const open = [1, 2, 3].map((n) =>
        payout({ created: nowSeconds() - (60 + n) * DAY, status: "pending" }),
      );

      const bad = open[1]?.id ?? "";
      const broken = payout({ created: nowSeconds() - DAY });
      const lines = [component()];
      let status = "pending";

      stripeRequest.mockImplementation(
        async (_method, path, params, options) => {
          if (options?.stripeAccount !== fx.A.account) {
            return { has_more: false, data: [] };
          }

          if (path === "/v1/balance_transactions") {
            return {
              has_more: false,
              data: JSON.stringify(params).includes('"payout"')
                ? []
                : lines.map(movement),
            };
          }

          if (path === "/v1/payouts") {
            const all = [
              { ...providerRow(broken), method: null },
              ...open.map(providerRow),
            ];

            const from = JSON.stringify(params).includes('"gte"') ? 1 : 4;

            return { has_more: false, data: all.slice(0, from) };
          }

          const found = open.find((p) => path.endsWith(p.id));

          if (!found) {
            throw Object.assign(new Error(DONOR), {
              statusCode: 404,
              code: "resource_missing",
            });
          }

          if (found.id === bad && status === "paid") {
            throw Object.assign(new Error(DONOR), { statusCode: 400 });
          }

          return { ...providerRow(found), status };
        },
      );

      await db.query(
        "UPDATE private.settlement_accounts SET complete_until = NULL, payouts_complete_until = NULL WHERE tenant_id = $1",
        [fx.A.tenant],
      );
      await later();
      await expect(
        run(settlementReaderFor("sk_test_1")),
      ).resolves.toMatchObject({ failed: ["malformed"] });
      status = "paid";
      await db.query(
        "UPDATE private.settlement_accounts SET payouts_complete_until = now() WHERE tenant_id = $1",
        [fx.A.tenant],
      );

      for (const amount of [701, 702]) {
        lines.unshift(component({ amount, created: nowSeconds() - DAY }));
        await later();
        stripeRequest.mockClear();
        const result = await run(settlementReaderFor("sk_test_1"));
        expect(result.failed).toHaveLength(1);
        expect(
          stripeRequest.mock.calls.filter(([, path]) => path.endsWith(bad)),
        ).toHaveLength(1);
        const amounts = await kept(db, "settlement_components", fx.A.tenant);
        expect(amounts.map((r) => r.amount)).toContain(String(amount));
      }

      const rows = await kept(db, "processor_payouts", fx.A.tenant);
      expect(
        rows.filter(
          (r) =>
            r.status === "paid" &&
            open.some((p) => p.id === r.payout_id && p.id !== bad),
        ),
      ).toHaveLength(2);
      const row = await state(db, fx.A.account);
      expect(row.unread_payouts).toMatchObject({
        [bad]: { class: "read_failed", tries: 2 },
        [broken.id]: { class: "malformed", tries: 3 },
      });
      expect(JSON.stringify([sent, row])).not.toContain(DONOR);
    });

    it("keeps why one account failed and completes the other", async () => {
      await later();

      const result = await run({
        listBalance: async (account) => {
          if (account === fx.A.account) {
            throw Object.assign(new Error(DONOR), {
              statusCode: 403,
              code: "account_invalid",
            });
          }

          return empty;
        },
        listPayouts: async () => empty,
        listPayoutMembers: async () => empty,
        retrievePayout: async () => ({ item: null, requestId: null }),
      });

      const own = await accountId(db, fx.A.account);

      expect(result.accounts.find((a) => a.id === own)?.state).toBe(
        "access_lost",
      );
      expect(result.accounts.find((a) => a.id !== own)?.state).toBe("complete");
      await expect(state(db, fx.A.account)).resolves.toMatchObject({
        last_failure_class: "access_lost",
        lease_until: null,
      });
    });
  },
);
