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
  accountId,
  answerOf,
  component,
  DAY,
  listed,
  nextOf,
  nowSeconds,
  payout,
  readAll,
  record,
  start,
} from "../issue-1080/settlement-kit";
import type { Provider } from "../issue-1080/settlement-kit";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import { askPayout, debitOf, providerOf } from "./payout-story";

const instant = (second: number) => new Date(second * 1000).toISOString();
const utc = (second: number) => instant(second).replace(".000Z", "+00:00");

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1082: a complete balance window proves activity, never payout membership",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let A: Side;
    let B: Side;
    let id: string;
    const at = nowSeconds() - 2 * DAY;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("BEGIN");
      ({ A, B } = await seedTwoTenants(db));
      id = await accountId(db, A.account);
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(() => db.end());

    async function detail(payoutId: string, side = A) {
      const finance = await staff(db, side, "finance");
      await db.query(
        `INSERT INTO authz.assignment_legal_entity_grants
           (tenant_id, assignment_id, scope, legal_entity_id)
         VALUES ($1, $2, 'legal_entity', $3)`,
        [side.tenant, finance.assignment, side.entity],
      );

      return await askPayout(db, finance, payoutId, { entity: side.entity });
    }

    async function keep(provider: Provider) {
      const { answer } = await readAll(db, id, A.account, provider);
      expect(answer).toMatchObject({ outcome: "kept", next: null });
      await role(db, null);
    }

    async function keepUntil(provider: Provider, until: number) {
      const first = await start(db, id);
      expect(first).toMatchObject({ outcome: "read" });

      const resumed = await db.query(
        `UPDATE private.settlement_accounts
            SET pass_until = to_timestamp($2), lease_until = now() - interval '1 second'
          WHERE tenant_id = $1 AND ticket = $3 AND pass_pages = 0`,
        [A.tenant, until, first.ticket],
      );

      expect(resumed.rowCount).toBe(1);
      await keep(provider);
    }

    async function history() {
      await role(db, null);

      const result = await db.query(`
        SELECT currency, balance_type, net::int, movement_count, evidence_sha256, pages
          FROM private.settlement_balance_windows
         ORDER BY read_started_at, until_at`);

      return readRows(result.rows);
    }

    it.each([
      ["a manual transfer", { automatic: false }, "not_attributable"],
      ["an instant transfer", { method: "instant" }, "not_attributable"],
      [
        "no provider breakdown",
        { reconciliation_status: "not_applicable" },
        "not_attributable",
      ],
      [
        "an unfinished list",
        { reconciliation_status: "in_progress" },
        "waiting",
      ],
      [
        "a failed transfer",
        { automatic: false, status: "failed" },
        "not_attributable",
      ],
      [
        "a canceled transfer",
        { automatic: false, status: "canceled" },
        "not_attributable",
      ],
      [
        "a reversed transfer",
        { automatic: false, reversed_by: "po_return" },
        "not_attributable",
      ],
    ] as const)(
      "shows bounded activity for %s",
      async (_name, change, expected) => {
        const paid = payout({ created: at, amount: 412, ...change });
        const activity = component({ created: at - 1, amount: 700, fee: 59 });
        const debit = debitOf(paid);
        await keep({
          payouts: [paid],
          components: [activity, debit],
          pageSize: 1,
        });

        const result = await detail(paid.id);
        expect(result).toMatchObject({
          payout: {
            state: expected,
            status: paid.status,
            transaction_count: null,
          },
          composition: null,
          cost_evidence: null,
          balance_window: {
            mode: "balance_window",
            currency: "usd",
            balance_type: "payments",
            pages: 2,
            movement_count: 2,
            amount_minor: 288,
            fee_minor: 59,
            net_minor: 229,
            unclassified: 0,
          },
        });
        const windowText = JSON.stringify(result.balance_window);

        for (const fact of [
          activity.id,
          debit.id,
          debit.sha256,
          A.account,
          paid.id,
        ]) {
          expect(windowText).not.toContain(fact);
        }

        const members = await db.query(
          "SELECT count(*)::int AS n FROM private.settlement_snapshot_members",
        );

        expect(members.rows).toEqual([{ n: 0 }]);
      },
    );

    it("uses the second after the last debit as a half-open boundary in one type of balance and currency", async () => {
      const old = payout({ created: at - 3, amount: 500, automatic: false });
      const paid = payout({ created: at, amount: 1100, automatic: false });

      const movements = [
        debitOf(old),
        component({ created: at - 3, amount: 55, fee: 0 }),
        component({ created: at - 2, amount: 1200, fee: 59 }),
        component({ created: at - 1, currency: "cad", fee: 0 }),
        component({ created: at - 1, balance_type: "issuing", fee: 0 }),
        component({
          created: at,
          amount: 70,
          fee: 0,
          type: "new_kind",
          reporting_category: "unseen",
        }),
        debitOf(paid),
        component({ created: at + 1, amount: 700, fee: 0 }),
      ];

      await keep({ components: movements, payouts: [paid, old], pageSize: 2 });
      const result = await detail(paid.id);

      expect(result).toMatchObject({
        composition: null,
        balance_window: {
          mode: "balance_window",
          currency: "usd",
          balance_type: "payments",
          pages: 4,
          movement_count: 3,
          amount_minor: 170,
          fee_minor: 59,
          net_minor: 111,
          unclassified: 1,
          classifications: [
            {
              class: "charge",
              count: 1,
              amount_minor: 1200,
              fee_minor: 59,
              net_minor: 1141,
            },
            {
              class: "payout",
              count: 1,
              amount_minor: -1100,
              fee_minor: 0,
              net_minor: -1100,
            },
            {
              class: null,
              count: 1,
              amount_minor: 70,
              fee_minor: 0,
              net_minor: 70,
              example: { type: "new_kind", reporting_category: "unseen" },
            },
          ],
        },
      });

      const times = await db.query(
        "SELECT from_at, until_at FROM private.settlement_balance_windows ORDER BY until_at",
      );

      expect(times.rows[1]).toEqual({
        from_at: new Date(instant(at - 2)),
        until_at: new Date(instant(at + 1)),
      });
    });

    it("preserves the interval when the three-day overlap reaches only its last debit", async () => {
      const transferAt = at - 2 * DAY;

      const old = payout({
        created: transferAt - 3 * DAY,
        amount: 50_000,
        automatic: false,
      });

      const charge = component({
        created: transferAt - 2 * DAY - 7200,
        amount: 100_000,
        fee: 3200,
      });

      const paid = payout({
        created: transferAt,
        amount: 96_800,
        automatic: false,
      });

      const provider = {
        components: [debitOf(old), charge, debitOf(paid)],
        payouts: [old, paid],
        pageSize: 1,
      };

      const expected = {
        composition: null,
        balance_window: {
          from_at: utc(old.created + 1),
          until_at: utc(transferAt + 1),
          movement_count: 2,
          amount_minor: 3200,
          fee_minor: 3200,
          net_minor: 0,
        },
      };

      await keepUntil(provider, transferAt + 3 * DAY - 3900);
      await expect(detail(paid.id)).resolves.toMatchObject(expected);
      const before = await history();
      const { asked, answer } = await readAll(db, id, A.account, provider);
      expect(answer).toMatchObject({ outcome: "kept", next: null });
      expect(asked[0]?.created_gte).toBeGreaterThan(charge.created);
      expect(asked[0]?.created_gte).toBe(transferAt - 3900);
      await expect(detail(paid.id)).resolves.toMatchObject(expected);
      const after = await history();
      expect(after.slice(0, 2)).toEqual(before);
      expect(after[2]?.evidence_sha256).toBe(before[1]?.evidence_sha256);
      await keep(provider);
      await expect(detail(paid.id)).resolves.toMatchObject(expected);
      await expect(history()).resolves.toEqual(after);
    });

    it("joins consecutive reads before the first sight of a transfer, using the last observation in each overlap", async () => {
      const previous = payout({ created: at - 10 * DAY, automatic: false });
      const early = component({ created: at - 9 * DAY });
      const revised = component({ created: at - 8 * DAY });
      const omitted = component({ created: at - 7 * DAY });
      const paid = payout({ created: at, automatic: false, amount: 1782 });
      const debit = debitOf(paid);

      await keepUntil(
        {
          components: [
            debitOf(previous),
            component({ created: previous.created }),
            early,
            revised,
            omitted,
            component({ created: early.created, balance_type: "issuing" }),
            component({ created: early.created, currency: "cad", fee: 0 }),
          ],
          payouts: [previous],
          pageSize: 2,
        },
        at - 5 * DAY,
      );
      await keepUntil(
        {
          components: [component({ ...revised, amount: 900, net: 841 })],
          payouts: [previous],
        },
        at - 2 * DAY,
      );
      await keepUntil({ components: [], payouts: [previous] }, at - DAY);
      await keep({ components: [debit], payouts: [previous, paid] });
      await expect(detail(paid.id)).resolves.toMatchObject({
        composition: null,
        balance_window: {
          from_at: utc(previous.created + 1),
          until_at: utc(at + 1),
          movement_count: 3,
          amount_minor: 118,
          fee_minor: 118,
          net_minor: 0,
        },
      });
    });

    it("closes the earlier interval at a newly observed transfer and never carries its activity past that second", async () => {
      const early = component({ created: at - 10 * DAY });
      const previous = payout({ created: at - 5 * DAY, automatic: false });
      const sameSecond = component({ created: previous.created });
      const later = component({ created: previous.created + 1, amount: 1300 });
      const paid = payout({ created: at, amount: 1241, automatic: false });

      await keepUntil({ components: [early], payouts: [] }, at - 6 * DAY);
      await keepUntil(
        {
          components: [early, debitOf(previous), sameSecond, later],
          payouts: [previous],
        },
        at - DAY,
      );

      const provider = {
        components: [debitOf(paid)],
        payouts: [paid, previous],
      };

      await keep(provider);
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: {
          from_at: utc(later.created),
          movement_count: 2,
          fee_minor: 59,
          net_minor: 0,
        },
      });
      const split = payout({ created: at - 1, automatic: false, amount: 350 });
      await keep({
        components: [...provider.components, debitOf(split)],
        payouts: [...provider.payouts, split],
      });
      await expect(detail(split.id)).resolves.toMatchObject({
        balance_window: { movement_count: 2, net_minor: 891 },
      });
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: {
          from_at: utc(at),
          movement_count: 1,
          fee_minor: 0,
          net_minor: -1241,
        },
      });
    });

    it("keeps the earlier activity separate for identical IDs in two accounts and retires a missing debit", async () => {
      const paid = payout({ created: at, automatic: false, amount: 941 });
      const debit = debitOf(paid);
      const credit = component({ created: at - 3 * DAY });
      const bId = await accountId(db, B.account);

      const other = {
        components: [debit, component({ ...credit, amount: 1500, net: 1441 })],
        payouts: [paid],
      };

      for (let pass = 0; pass < 2; pass += 1) {
        await keep({ components: [debit, credit], payouts: [paid] });
        const { answer } = await readAll(db, bId, B.account, other);
        expect(answer).toMatchObject({ outcome: "kept", next: null });
      }

      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: { from_at: utc(credit.created), net_minor: 0 },
      });
      await expect(detail(paid.id, B)).resolves.toMatchObject({
        balance_window: { from_at: utc(credit.created), net_minor: 500 },
      });
      await keep({ components: [], payouts: [paid] });
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: null,
      });
      await expect(detail(paid.id, B)).resolves.toMatchObject({
        balance_window: { net_minor: 500 },
      });
    });

    it("never guesses a balance from an amount and date, an unrelated payout, or a listed-only movement", async () => {
      const paid = payout({ created: at, automatic: false });

      const other = payout({
        created: at,
        automatic: false,
        amount: paid.amount,
      });

      await keep({ payouts: [paid], components: [debitOf(other)] });
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: null,
        composition: null,
      });
    });

    it("keeps the earlier proof when a corrected observation or a provider list arrives", async () => {
      const paid = payout({ created: at, automatic: false, amount: 941 });
      const gift = component({ created: at - 1 });
      const debit = debitOf(paid);
      await keep({ components: [debit, gift], payouts: [paid] });
      const before = await history();
      expect(before).toMatchObject([
        {
          net: 0,
          movement_count: 2,
        },
      ]);
      expect(before[0]?.evidence_sha256).toMatch(/^[a-f0-9]{64}$/u);

      const changed = component({ ...gift, amount: 900, net: 841 });
      await keep({ components: [debit, changed], payouts: [paid] });
      const after = await history();
      expect(after[0]).toEqual(before[0]);
      expect(after[1]).toMatchObject({ net: -100 });
      expect(after[1]?.evidence_sha256).not.toBe(before[0]?.evidence_sha256);
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: { net_minor: -100 },
      });

      const exact = { ...paid, automatic: true, amount: 841 };
      await keep(providerOf({ paid: exact, members: [changed] }));
      await expect(detail(paid.id)).resolves.toMatchObject({
        payout: { state: "exact" },
        balance_window: null,
        composition: { transaction_fees_minor: 59 },
      });
      expect((await history()).slice(0, 2)).toEqual(after);
    });

    it("publishes no partial page and resumes at the durable cursor after an expired lease", async () => {
      const paid = payout({ created: at, automatic: false });

      const provider = {
        components: [debitOf(paid), component({ created: at - 2 })],
        payouts: [paid],
        pageSize: 1,
      };

      const first = await start(db, id);
      const next = nextOf(first);
      await record(db, id, first.ticket, answerOf(A.account, next, provider));
      await expect(history()).resolves.toEqual([]);
      await db.query(
        "UPDATE private.settlement_accounts SET lease_until = now() - interval '1 second' WHERE tenant_id = $1",
        [A.tenant],
      );
      await keep(provider);
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: { pages: 2, movement_count: 2 },
      });
    });

    it("withholds duplicate pages and never bridges a gap through that reading", async () => {
      const early = component({ created: at - 10 * DAY });
      await keepUntil({ components: [early], payouts: [] }, at - 6 * DAY);
      const paid = payout({ created: at - 5 * DAY, automatic: false });
      const initial = await start(db, id);
      const first = debitOf(paid);
      const second = component({ created: paid.created });

      const a = await record(
        db,
        id,
        initial.ticket,
        listed(A.account, nextOf(initial), [first], true),
      );

      const b = await record(
        db,
        id,
        initial.ticket,
        listed(A.account, nextOf(a), [second], true),
      );

      const last = await record(
        db,
        id,
        initial.ticket,
        listed(A.account, nextOf(b), [first]),
      );

      expect(last).toMatchObject({
        outcome: "kept",
        next: { stage: "payouts" },
      });
      await expect(history()).resolves.toEqual([]);
      await record(db, id, initial.ticket, listed(A.account, nextOf(last), []));
      const recent = payout({ created: at, automatic: false });
      await keep({ components: [debitOf(recent)], payouts: [recent] });
      await expect(detail(recent.id)).resolves.toMatchObject({
        balance_window: { from_at: utc(at), movement_count: 1 },
      });
    });

    it("shares one interval between simultaneous debits and gives repeated evidence the same digest", async () => {
      const first = payout({ created: at, amount: 300, automatic: false });
      const second = payout({ created: at, amount: 200, method: "instant" });
      const transfers = [debitOf(first), debitOf(second)];
      const credit = component({ amount: 750, fee: 0, created: at });
      const payouts = [first, second];

      await keep({ components: [credit, ...transfers], payouts, pageSize: 1 });
      await keep({ components: [...transfers, credit], payouts, pageSize: 3 });
      const records = await history();

      expect(records).toMatchObject([
        { net: 250, movement_count: 3, pages: 3 },
        { net: 250, movement_count: 3, pages: 1 },
      ]);
      expect(records[1]?.evidence_sha256).toBe(records[0]?.evidence_sha256);

      for (const paid of payouts) {
        await expect(detail(paid.id)).resolves.toMatchObject({
          balance_window: { net_minor: 250, movement_count: 3 },
          composition: null,
        });
      }
    });

    it("keeps a manual balance window when the provider gives only the same payout ID", async () => {
      const paid = payout({ created: at, automatic: false, amount: 941 });
      const debit = debitOf(paid);
      const credit = component({ created: at - 1 });
      await keep({ components: [debit, credit], payouts: [paid] });

      const unexpanded = {
        ...debit,
        source_kind: null,
        source_livemode: null,
        sha256: "d".repeat(64),
      };

      await keep({ components: [unexpanded, credit], payouts: [paid] });
      await expect(history()).resolves.toHaveLength(2);
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: { movement_count: 2, net_minor: 0 },
      });
    });

    it.each([
      ["a different payout", { source_id: "po_other", source_kind: null }],
      ["no payout ID", { source_id: null, source_kind: null }],
      ["a conflicting source type", { source_kind: "charge" }],
    ])(
      "hides a manual window when its latest debit names %s",
      async (_why, change) => {
        const paid = payout({ created: at, automatic: false });
        const debit = debitOf(paid);
        await keep({ components: [debit], payouts: [paid] });
        await expect(detail(paid.id)).resolves.toMatchObject({
          balance_window: { movement_count: 1 },
        });
        await keep({
          components: [{ ...debit, ...change }],
          payouts: [paid],
        });
        await expect(detail(paid.id)).resolves.toMatchObject({
          balance_window: null,
        });
      },
    );

    it("retires the displayed interval when a later complete reading omits the same debit", async () => {
      const paid = payout({ created: at, automatic: false });
      const activity = component({ created: at - 1 });
      await keep({ components: [debitOf(paid), activity], payouts: [paid] });
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: { movement_count: 2 },
      });

      await keep({ components: [activity], payouts: [paid] });
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: null,
      });
      await expect(history()).resolves.toHaveLength(1);
    });

    it("reuses the pinned revision's digest but preserves a different observation of the same facts", async () => {
      const paid = payout({ created: at, automatic: false });
      const debit = debitOf(paid);
      const credit = component({ created: at - 1 });
      const observed = { ...credit, sha256: "a".repeat(64) };

      for (const gift of [credit, observed, credit]) {
        await keep({ components: [debit, gift], payouts: [paid] });
      }

      const readings = await history();
      expect(readings).toHaveLength(3);
      expect(readings[0]?.evidence_sha256).toBe(readings[2]?.evidence_sha256);
      expect(readings[0]?.evidence_sha256).not.toBe(
        readings[1]?.evidence_sha256,
      );

      const pins = await db.query(
        `SELECT x.revision, x.sha256 FROM private.settlement_balance_pages AS p,
                jsonb_to_recordset(p.pins) AS x(id text, revision integer, sha256 text)
          WHERE x.id = $1 ORDER BY p.read_started_at`,
        [credit.id],
      );

      expect(pins.rows).toEqual([
        { revision: 1, sha256: null },
        { revision: 1, sha256: observed.sha256 },
        { revision: 1, sha256: null },
      ]);
    });

    it("keeps the transfer readable when a class total is beyond exact JSON integers", async () => {
      const paid = payout({ created: at, automatic: false, amount: 500 });

      const large = () =>
        component({ amount: 5_000_000_000_000_000, fee: 0, created: at - 1 });

      const offset = component({
        created: at - 1,
        amount: -4_000_000_000_000_000,
        fee: 0,
        type: "refund",
        reporting_category: "refund",
      });

      await keep({
        components: [large(), large(), offset, debitOf(paid)],
        payouts: [paid],
      });
      await expect(detail(paid.id)).resolves.toMatchObject({
        payout: { state: "not_attributable", amount_minor: 500 },
        balance_window: null,
      });
    });

    it("finishes a 30-page balance with distinct seconds inside the worker budget per page", async () => {
      const paid = payout({ created: at, amount: 400, automatic: false });

      const credits = Array.from({ length: 2999 }, (_, index) =>
        component({ created: at - 3 * DAY - index, amount: 1, fee: 0 }),
      );

      const provider = {
        components: [debitOf(paid), ...credits],
        payouts: [paid],
      };

      await db.query("SET LOCAL statement_timeout = '5s'");
      await keep(provider);
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: { pages: 30, movement_count: 3000, net_minor: 2599 },
        composition: null,
      });
      await keep(provider);
      await expect(detail(paid.id)).resolves.toMatchObject({
        balance_window: { pages: 1, movement_count: 3000, net_minor: 2599 },
        composition: null,
      });
    });

    it("keeps both the observation and the window immutable, including for a table owner", async () => {
      const paid = payout({ created: at, automatic: false });
      await keep({ components: [debitOf(paid)], payouts: [paid] });

      for (const table of [
        "settlement_balance_pages",
        "settlement_balance_windows",
      ]) {
        for (const statement of [
          `UPDATE private.${table} SET read_started_at = read_started_at`,
          `DELETE FROM private.${table}`,
          `TRUNCATE private.${table} CASCADE`,
        ]) {
          await db.query("SAVEPOINT change");
          await expect(db.query(statement)).rejects.toThrow(
            "posted_fact_immutable",
          );
          await db.query("ROLLBACK TO SAVEPOINT change");
        }
      }
    });

    it("limits each reading to the entered organization, even for matching identifiers", async () => {
      const paid = payout({ created: at, automatic: false });
      await keep({ components: [debitOf(paid)], payouts: [paid] });
      await expect(detail(paid.id, B)).resolves.toMatchObject({
        outcome: "not_found",
      });
      await role(db, "tenant_guard");
      await db.query("SELECT tenant_guard.enter($1)", [B.tenant]);

      for (const table of [
        "settlement_balance_pages",
        "settlement_balance_windows",
      ]) {
        const result = await db.query(
          `SELECT count(*)::int AS n FROM private.${table}`,
        );

        expect(result.rows).toEqual([{ n: 0 }]);
      }

      await role(db, null);
    });
  },
);
