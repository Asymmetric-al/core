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
import { debitOf, readPayout } from "../issue-1081/payout-story";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  readFailure,
  removeRest2aTenants,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Fixture, Side } from "../issue-2681/wp8a-rest2a-harness";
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
  hint,
  kept,
  nowSeconds,
  payout,
  readAll,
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
    let retries: Fixture;
    let interrupted: Fixture;
    let history: Fixture;

    const stripeRequest = vi.spyOn(
      Stripe.StripeResource.prototype,
      "_makeRequest",
    );

    const rpcFor =
      (tenants: string[]): SettlementRpc =>
      async (fn, args) => {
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
              [tenants],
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

    const run = (
      reader: SettlementReader,
      tenants = [fx.A.tenant, fx.B.tenant],
    ) => runSettlementSchedule({ rpc: rpcFor(tenants), reader: () => reader });

    const later = (tenants = [fx.A.tenant, fx.B.tenant]) =>
      db.query(
        "UPDATE private.settlement_accounts SET last_read_at = now() - interval '1 hour' WHERE tenant_id = ANY($1::uuid[])",
        [tenants],
      );

    const visit = async (side: Side) => {
      await later([side.tenant]);

      const result = await run(settlementReaderFor("sk_test_1"), [side.tenant]);
      expect(result.accounts).toHaveLength(1);

      return result;
    };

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
      retries = await seedTwoTenants(db);
      interrupted = await seedTwoTenants(db);
      history = await seedTwoTenants(db);
      await db.query("COMMIT");
    });

    afterEach(() => {
      stripeRequest.mockReset();
    });

    afterAll(async () => {
      stripeRequest.mockRestore();
      await pool.end();
      await removeRest2aTenants(db, fx);
      await removeRest2aTenants(db, retries);
      await removeRest2aTenants(db, interrupted);
      await removeRest2aTenants(db, history);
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
        retrieveBalanceTransaction: async () => ({
          item: null,
          requestId: null,
        }),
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
        retrieveBalanceTransaction: async () => ({
          item: null,
          requestId: null,
        }),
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

    const reportPayout = async (side: Side, payoutId: string) => {
      await db.query("BEGIN");

      try {
        const finance = await staff(db, side, "finance");
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants
             (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [side.tenant, finance.assignment, side.entity],
        );

        return await readPayout(db, finance, payoutId, { entity: side.entity });
      } finally {
        await db.query("ROLLBACK");
      }
    };

    it("recovers an older disputed return through the worker without counting the lookup as a list item", async () => {
      const side = history.A;
      const created = nowSeconds() - 4 * DAY;
      const charge = component({ created });
      const other = component({ created });

      const returned = component({
        id: charge.id,
        created,
        type: "payout_failure",
        reporting_category: "payout_reversal",
        source_id: "po_earlier",
        source_kind: "payout",
        payment_intent: null,
      });

      const pages = [returned, other, charge];
      const lookup = `/v1/balance_transactions/${charge.id}`;
      const accounts: unknown[] = [];

      stripeRequest.mockImplementation(
        async (_method, path, _params, options) => {
          if (path === lookup) {
            accounts.push(options?.stripeAccount);

            return {
              ...movement(charge),
              lastResponse: { requestId: "req_history_return" },
            };
          }

          const item =
            path === "/v1/balance_transactions" ? pages.shift() : null;

          return {
            has_more: Boolean(item) && pages.length > 0,
            data: item ? [movement(item)] : [],
          };
        },
      );

      await expect(visit(side)).resolves.toMatchObject({ failed: [] });
      expect(pages).toHaveLength(0);
      expect(accounts).toEqual([]);

      await expect(visit(side)).resolves.toMatchObject({ failed: [] });
      expect(accounts).toEqual([side.account]);

      const evidence = await db.query(
        `SELECT checked_return ->> 'request_id' AS request_id, pins, pending_returns
           FROM private.settlement_balance_pages
          WHERE tenant_id = $1 AND requested_return = $2`,
        [side.tenant, charge.id],
      );

      expect(evidence.rows).toEqual([
        { request_id: "req_history_return", pins: [], pending_returns: null },
      ]);

      await expect(visit(side)).resolves.toMatchObject({ failed: [] });
      expect(accounts).toEqual([side.account]);
    });

    it("recovers a 60-day-old payout from its independent debit without moving either date", async () => {
      const side = fx.B;
      const created = nowSeconds() - 60 * DAY;

      const paid = payout({
        created,
        arrival_date: created + DAY,
        amount: 941,
      });

      const debit = debitOf(paid);

      const otherPayouts = [null, "ba_not_a_transaction"].map(
        (balance_transaction) =>
          payout({ created, arrival_date: created + DAY, balance_transaction }),
      );

      const historical = [paid, ...otherPayouts];

      const member = component({
        created: created - DAY,
        available_on: created,
      });

      await db.query("BEGIN");

      for (const old of historical) {
        await hint(db, side, old.id);
      }

      const id = await accountId(db, side.account);

      const { answer } = await readAll(db, id, side.account, {
        components: [],
        payouts: historical,
        members: { [paid.id]: [debit, member] },
      });

      await db.query("COMMIT");
      expect(answer.outcome).toBe("kept");

      const reported = () => reportPayout(side, paid.id);

      await expect(reported()).resolves.toMatchObject({
        payout: { state: "differs", problems: ["debit_missing"] },
      });

      const lookup = `/v1/balance_transactions/${debit.id}`;

      const listed = (facts: typeof debit) => ({
        ...movement(facts),
        source: {
          id: facts.source_id,
          object: facts.source_kind,
          livemode: false,
          payment_intent: facts.payment_intent,
        },
      });

      stripeRequest.mockImplementation(
        async (_method, path, params, options) => {
          if (options?.stripeAccount !== side.account) {
            return { has_more: false, data: [] };
          }

          if (path === lookup) {
            return {
              ...listed(debit),
              lastResponse: { requestId: "req_history" },
            };
          }

          const named = historical.find(
            (old) => path === `/v1/payouts/${old.id}`,
          );

          if (named) {
            return providerRow(named);
          }

          if (isRecord(params) && params.payout === paid.id) {
            const more = params.starting_after === undefined;

            return { has_more: more, data: [listed(more ? member : debit)] };
          }

          return { has_more: false, data: [] };
        },
      );

      const nextPass = async () => {
        await db.query(
          "UPDATE private.settlement_accounts SET last_read_at = now() - interval '1 hour' WHERE tenant_id = $1",
          [side.tenant],
        );
        await expect(
          run(settlementReaderFor("sk_test_1")),
        ).resolves.toMatchObject({
          failed: [],
        });
      };

      await db.query(
        "UPDATE private.settlement_member_lists SET ask_after = ask_after - interval '1 hour' WHERE tenant_id = $1 AND payout_id = ANY($2)",
        [side.tenant, historical.map((old) => old.id)],
      );
      await nextPass();
      await expect(reported()).resolves.toMatchObject({
        payout: {
          state: "exact",
          problems: [],
          amount_minor: 941,
          transaction_count: 1,
          difference_minor: 0,
        },
        composition: {
          transaction_fees_minor: 59,
          transactions: [{ transaction_id: member.id, net_minor: 941 }],
        },
      });
      await nextPass();
      expect(
        stripeRequest.mock.calls.filter(([, path]) =>
          path.startsWith("/v1/balance_transactions/"),
        ),
      ).toEqual([
        [
          "GET",
          lookup,
          { expand: ["source"] },
          { stripeAccount: side.account },
        ],
      ]);
      expect(
        stripeRequest.mock.calls.flatMap(([_method, _path, params]) =>
          isRecord(params) && params.payout === paid.id
            ? [params.starting_after]
            : [],
        ),
      ).toStrictEqual([undefined, member.id]);
      const rows = await kept(db, "settlement_components", side.tenant);
      expect(rows.filter((row) => row.component_id === debit.id)).toMatchObject(
        [
          {
            from_balance: false,
            provider_created_at: new Date(created * 1000),
          },
          {
            from_balance: true,
            provider_created_at: new Date(created * 1000),
            provider_request_id: "req_history",
          },
        ],
      );
      const payouts = await kept(db, "processor_payouts", side.tenant);
      expect(payouts.filter((row) => row.payout_id === paid.id)).toMatchObject([
        { provider_created_at: new Date(created * 1000) },
      ]);
    });

    it.each([1, 2])(
      "finishes the other 49 payouts when the newest two keep hitting HTTP 429 on member page %i",
      async (page) => {
        const side = page === 1 ? interrupted.A : retries.A;
        const newest = nowSeconds() - DAY;

        const pending = Array.from({ length: 51 }, (_, index) => {
          const created = newest - index * 60;

          const paid = payout({
            created,
            arrival_date: created + 2 * DAY,
            status: "pending",
            amount: index < 2 ? 1882 : 941,
          });

          return {
            paid,
            member: component({
              created: created - DAY,
              available_on: created,
            }),
          };
        });

        const limited = pending.slice(0, 2).map(({ paid }) => paid.id);
        const refusals: number[] = [];
        const debits = pending.map(({ paid }) => movement(debitOf(paid)));

        stripeRequest.mockImplementation(async (_method, path, params) => {
          if (path === "/v1/payouts") {
            return {
              has_more: false,
              data: pending.map(({ paid }) => providerRow(paid)),
            };
          }

          const named = pending.find(
            ({ paid }) => path === `/v1/payouts/${paid.id}`,
          );

          if (named) {
            return providerRow(named.paid);
          }

          if (isRecord(params) && "payout" in params) {
            const entry = pending.find(({ paid }) => paid.id === params.payout);

            if (!entry) {
              throw new Error("Unexpected payout");
            }

            const position = limited.indexOf(entry.paid.id) + 1;
            const throttled = position > 0;

            const cursor = page === 1 ? undefined : entry.member.id;

            if (throttled && params.starting_after === cursor) {
              refusals.push(position);
              throw Object.assign(new Error("Rate limited"), {
                statusCode: 429,
              });
            }

            return { has_more: throttled, data: [movement(entry.member)] };
          }

          return { has_more: false, data: debits };
        });

        for (let pass = 0; pass < 3; pass += 1) {
          await expect(visit(side)).resolves.toMatchObject({
            failed: ["rate_limited"],
          });
        }

        expect.soft(new Set(refusals)).toEqual(new Set([1, 2]));

        const finished = await countOf(
          db,
          `SELECT count(DISTINCT payout_id)::int AS n
           FROM private.settlement_snapshots
          WHERE tenant_id = $1 AND payout_id = ANY($2)
            AND cardinality(problems) = 0 AND member_count = 1 AND net = 941`,
          [side.tenant, pending.slice(2).map(({ paid }) => paid.id)],
        );

        expect(
          finished,
          `Rate-limited payout positions by visit: ${refusals.join(", ")}`,
        ).toBe(49);
      },
    );

    it.each(["corrected payout", "interrupted list"])(
      "withholds exact status and retries after a disputed debit returns HTTP 404 (%s)",
      async (scenario) => {
        const afterInterruption = scenario === "interrupted list";
        const side = afterInterruption ? interrupted.B : retries.B;
        const created = nowSeconds() - 7 * DAY;

        const paid = payout({
          created,
          arrival_date: created + DAY,
          amount: 941,
        });

        const debit = debitOf(paid, -940);

        const member = component({
          created: created - DAY,
          available_on: created,
          fee: afterInterruption ? 59 : 60,
        });

        const lookup = `/v1/balance_transactions/${debit.id}`;
        let amount = 941;
        let lookups = 0;
        let pages = 0;

        stripeRequest.mockImplementation(async (_method, path, params) => {
          if (path === "/v1/payouts") {
            return {
              has_more: false,
              data: [providerRow({ ...paid, amount })],
            };
          }

          if (path === lookup) {
            lookups += 1;

            if (lookups === (afterInterruption ? 2 : 1)) {
              throw Object.assign(new Error("Missing debit"), {
                statusCode: 404,
                code: "resource_missing",
              });
            }

            return movement(afterInterruption ? debitOf(paid) : debit);
          }

          if (isRecord(params) && params.payout === paid.id) {
            if (params.starting_after === member.id) {
              throw Object.assign(new Error("Rate limited"), {
                statusCode: 429,
              });
            }

            pages += 1;

            return {
              has_more: afterInterruption && pages === 2,
              data: [movement(member)],
            };
          }

          return {
            has_more: false,
            data:
              isRecord(params) &&
              isRecord(params.created) &&
              params.created.gte === undefined
                ? [movement(debit), movement(member)]
                : [],
          };
        });

        const retry = async () => {
          await db.query(
            `UPDATE private.settlement_member_lists SET ask_after = ask_after - interval '1 day'
            WHERE tenant_id = $1 AND payout_id = $2`,
            [side.tenant, paid.id],
          );
          await visit(side);

          return await reportPayout(side, paid.id);
        };

        await expect(visit(side)).resolves.toMatchObject({ failed: [] });
        const initial = await reportPayout(side, paid.id);

        expect(lookups).toBe(0);
        expect(initial.payout).toMatchObject({
          state: "differs",
          problems: afterInterruption
            ? ["debit_differs"]
            : ["debit_differs", "sum_differs"],
          amount_minor: 941,
          difference_minor: afterInterruption ? 0 : 1,
        });

        const beforeMissing = afterInterruption ? await retry() : initial;

        expect(beforeMissing.payout?.state).not.toBe("exact");
        expect(pages).toBe(afterInterruption ? 2 : 1);
        expect(lookups).toBe(afterInterruption ? 1 : 0);

        amount = afterInterruption ? 941 : 940;

        const missing = await retry();

        expect(lookups).toBe(afterInterruption ? 2 : 1);
        expect(pages).toBe(afterInterruption ? 3 : 2);
        expect(missing.payout).toMatchObject({ amount_minor: amount });
        expect.soft(missing.payout?.state).not.toBe("exact");

        const recovered = await retry();

        expect(lookups).toBe(afterInterruption ? 3 : 2);
        expect(recovered.payout).toMatchObject({
          amount_minor: amount,
          state: "exact",
          difference_minor: 0,
          transaction_count: 1,
        });
      },
    );
  },
);
