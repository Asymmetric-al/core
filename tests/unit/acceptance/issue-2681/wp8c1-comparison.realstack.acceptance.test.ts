import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  storeEvent,
  work,
  digest,
  giftIntake,
  inTx,
  launch,
  moneyRows,
  paymentIntent,
  pidOf,
  recordReference,
  rest2aWorld,
  role,
  said,
  staff,
  twoSessions,
} from "./wp8a-rest2a-harness";
import type { Outcome } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readText,
  readInteger,
  readRow,
  readRowId,
  readRows,
} from "./postgres-result";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

async function moneyOnly(client: Client, tenant: string) {
  const rows = await moneyRows(client, tenant);

  return {
    intakes: rows.intakes,
    gifts: rows.gifts,
    allocations: rows.allocations,
    observations: rows.observations,
    audit: rows.audit,
  };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Payment = {
  id: string;
  object: "payment_intent";
  status: string;
  amount: number;
  amount_received: number;
  currency: string;
  livemode: boolean;
  created: number;
  paid_at?: number | null;
};

type InvalidPayment = Omit<
  Payment,
  "object" | "livemode" | "amount" | "created" | "amount_received"
> & {
  object: string;
  livemode?: boolean | string;
  amount: number | null;
  created: number | null;
  amount_received: number | null;
};

const now = () => Math.floor(Date.now() / 1000);

const payment = (over: Partial<Payment> = {}): Payment => ({
  id: paymentIntent(),
  object: "payment_intent",
  status: "succeeded",
  amount: 10_300,
  amount_received: 10_300,
  currency: "usd",
  livemode: false,
  created: now() - 7200,
  ...over,
});

const page = (
  payments: (Payment | InvalidPayment)[],
  complete = true,
  nextCursor: string | null = null,
  listedAt = Date.now() / 1000 + 60,
) => ({ payments, complete, next_cursor: nextCursor, listed_at: listedAt });

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8c pull request 1, issue 2857 items 20, 21 and 25: the scheduled comparison of payments with Stripe, and access loss (real stack, every test rolled back unless it says two sessions)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function asService(
      sql: string,
      params: unknown[],
      label: string,
    ): Promise<Outcome> {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      await db.query(`SAVEPOINT ${label}`);

      try {
        const r = readCommand((await db.query(sql, params)).rows[0]);
        await db.query(`RELEASE SAVEPOINT ${label}`);

        return r;
      } catch (error) {
        await db.query(`ROLLBACK TO SAVEPOINT ${label}`);
        const err = readRow(error);

        return { refusal: `${String(err.code)} ${String(err.message)}` };
      } finally {
        await role(db, null);
      }
    }

    const compare = (accountRow: string, body: unknown) =>
      asService(
        "SELECT public.compare_provider_payments($1, $2::jsonb) AS r",
        [accountRow, JSON.stringify(body)],
        "wp8c1_compare",
      );

    const reconcile = (accountRow: string, snapshot: unknown) =>
      asService(
        "SELECT public.reconcile_payment_account($1, $2::jsonb) AS r",
        [accountRow, JSON.stringify(snapshot)],
        "wp8c1_reconcile",
      );

    async function accountRowOf(client: Client, tenant: string) {
      return readRowId(
        (
          await client.query(
            "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND livemode = false",
            [tenant],
          )
        ).rows[0],
      );
    }

    function openedCases(value: unknown) {
      if (!Array.isArray(value)) {
        throw new TypeError("Expected opened payment cases");
      }

      return readRows(value);
    }

    async function comparisonCases(tenant: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT kind, provenance, event_id, payment_object_id, donation_id, provider_account_ref,
                  livemode, provider_object
             FROM public.payment_event_cases
            WHERE tenant_id = $1
            ORDER BY payment_object_id, kind`,
            [tenant],
          )
        ).rows,
      );
    }

    async function comparisonTasks(tenant: string) {
      await role(db, null);

      return (
        await db.query<{ id: string; status: string; links: string[] }>(
          `SELECT t.id, t.status,
                  array(SELECT l.record_type FROM public.mission_control_task_links AS l
                         WHERE l.task_id = t.id) AS links
             FROM public.mission_control_tasks AS t
            WHERE t.tenant_id = $1 AND t.issue_type = 'payment_comparison_case'`,
          [tenant],
        )
      ).rows;
    }

    async function cursorOf(accountRow: string) {
      await role(db, null);

      return must(
        (
          await db.query<{
            payments_cursor: string | null;
            payments_compared_at: Date | null;
          }>(
            "SELECT payments_cursor, payments_compared_at FROM public.payment_provider_accounts WHERE id = $1",
            [accountRow],
          )
        ).rows[0],
      );
    }

    async function intakeWith(
      side: Parameters<typeof giftIntake>[1],
      status: string,
      pi: string,
    ) {
      const intake = await giftIntake(db, side, { status });
      await recordReference(db, intake.donationId, pi);

      return intake;
    }

    it("item 20: a payment at Stripe with no intake, a collected amount that differs, a success Core has not recorded after an hour, and a Core-paid gift Stripe does not hold each open one case with the provider's object and one task, with no event; a second tick opens nothing; no money row changes", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);
        const unrecorded = payment();
        const missingInCore = payment({ paid_at: now() - 7200 });
        const differs = payment({ amount_received: 9999 });

        const missingAtProvider = payment({
          status: "requires_payment_method",
          amount_received: 0,
        });

        const agrees = payment();
        const tooYoung = payment({ created: now() - 60, paid_at: now() - 60 });
        const pending = await intakeWith(w.A, "pending", missingInCore.id);
        const mismatched = await intakeWith(w.A, "pending", differs.id);

        const paidInCore = await intakeWith(
          w.A,
          "completed",
          missingAtProvider.id,
        );

        await intakeWith(w.A, "completed", agrees.id);
        await intakeWith(w.A, "pending", tooYoung.id);
        const before = digest(await moneyOnly(db, w.A.tenant));

        const first = await compare(
          accountRow,
          page([
            unrecorded,
            missingInCore,
            differs,
            missingAtProvider,
            agrees,
            tooYoung,
          ]),
        );

        expect(first).toMatchObject({
          outcome: "compared",
          compared: 6,
          complete: true,
          payments_cursor: null,
        });
        expect(
          openedCases(first.opened)
            .map((o) => `${readText(o.payment_object_id)}:${readText(o.kind)}`)
            .sort(),
        ).toEqual(
          [
            `${unrecorded.id}:unmatched_payment`,
            `${missingInCore.id}:effect_missing_in_core`,
            `${differs.id}:amount_mismatch`,
            `${missingAtProvider.id}:effect_missing_at_provider`,
          ].sort(),
        );

        const cases = await comparisonCases(w.A.tenant);
        expect(cases).toHaveLength(4);

        for (const c of cases) {
          expect(c).toMatchObject({
            provenance: "reconciliation",
            event_id: null,
            provider_account_ref: w.A.account,
            livemode: false,
          });
          expect(readRowId(c.provider_object)).toBe(c.payment_object_id);
        }

        const byPi = Object.fromEntries(
          cases.map((c) => [readText(c.payment_object_id), c.donation_id]),
        );

        expect(byPi[unrecorded.id]).toBeNull();
        expect(byPi[missingInCore.id]).toBe(pending.donationId);
        expect(byPi[differs.id]).toBe(mismatched.donationId);
        expect(byPi[missingAtProvider.id]).toBe(paidInCore.donationId);
        const tasks = await comparisonTasks(w.A.tenant);
        expect(tasks).toHaveLength(4);
        expect(tasks.every((t) => t.links.includes("payment_event_case"))).toBe(
          true,
        );

        const second = await compare(
          accountRow,
          page([unrecorded, missingInCore, differs, missingAtProvider, agrees]),
        );

        expect(second).toMatchObject({ outcome: "compared", opened: [] });
        await expect(comparisonCases(w.A.tenant)).resolves.toHaveLength(4);
        await expect(comparisonTasks(w.A.tenant)).resolves.toHaveLength(4);
        expect(digest(await moneyOnly(db, w.A.tenant))).toBe(before);
      }));

    it("item 20: a pass that the page does not finish keeps its cursor for the next tick, the reconciliation hands that cursor back, and the finishing page clears it and stamps when the pass ended", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);
        const newest = payment({ status: "canceled", amount_received: 0 });
        const older = payment({ status: "canceled", amount_received: 0 });

        await expect(
          compare(accountRow, page([newest], false, newest.id)),
        ).resolves.toMatchObject({
          complete: false,
          payments_cursor: newest.id,
        });
        await expect(cursorOf(accountRow)).resolves.toEqual({
          payments_cursor: newest.id,
          payments_compared_at: null,
        });
        await expect(
          reconcile(accountRow, {
            id: w.A.account,
            livemode: false,
            closed: false,
            card_payments_status: "active",
          }),
        ).resolves.toMatchObject({
          outcome: "in_line",
          payments_cursor: newest.id,
        });

        await expect(compare(accountRow, page([older]))).resolves.toMatchObject(
          {
            complete: true,
            payments_cursor: null,
          },
        );
        const after = await cursorOf(accountRow);
        expect(after.payments_cursor).toBeNull();
        expect(after.payments_compared_at).not.toBeNull();
      }));

    it("AL-2671 FR-117 9: row security shows staff when their own organization's account was last compared, and never another organization's account or time", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const staffOfA = await staff(db, w.A, "admin");
        const staffOfB = await staff(db, w.B, "admin");
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);

        await expect(compare(accountRow, page([]))).resolves.toMatchObject({
          complete: true,
        });

        const seenBy = (who: typeof staffOfA) =>
          asCaller(
            db,
            who,
            `SELECT provider_account_id, livemode, payments_compared_at IS NOT NULL AS compared
               FROM public.payment_provider_accounts`,
          );

        await expect(seenBy(staffOfA)).resolves.toMatchObject({
          ok: true,
          rows: [
            {
              provider_account_id: w.A.account,
              livemode: false,
              compared: true,
            },
          ],
        });
        await expect(seenBy(staffOfB)).resolves.toMatchObject({
          ok: true,
          rows: [
            {
              provider_account_id: w.B.account,
              livemode: false,
              compared: false,
            },
          ],
        });
      }));

    async function windowOf(accountRow: string) {
      await role(db, null);

      return must(
        (
          await db.query<{
            payments_cursor: string | null;
            window_from: number | null;
          }>(
            `SELECT payments_cursor,
                  EXTRACT(EPOCH FROM payments_window_from)::double precision AS window_from
             FROM public.payment_provider_accounts WHERE id = $1`,
            [accountRow],
          )
        ).rows[0],
      );
    }

    const DAY = 24 * 60 * 60;

    const bounded = (body: ReturnType<typeof page>, createdGte: unknown) => ({
      ...body,
      created_gte: createdGte,
    });

    const reading = (account: string) => ({
      id: account,
      livemode: false,
      closed: false,
      card_payments_status: "active",
    });

    it("PR 2901 review, outcome 2: the page that starts a pass stores the window's bound beside its cursor, reconcile answers both, a page of that pass listed from another bound is refused with nothing written, and the finishing page clears both", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);
        const bound = now() - 30 * DAY;

        const [first, second, last] = [1, 2, 3].map(() =>
          payment({ status: "canceled", amount_received: 0 }),
        );

        assert.isDefined(first);
        assert.isDefined(second);
        assert.isDefined(last);

        await expect(
          compare(accountRow, bounded(page([first], false, first.id), bound)),
        ).resolves.toMatchObject({
          outcome: "compared",
          payments_cursor: first.id,
        });
        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: first.id,
          window_from: bound,
        });
        await expect(
          reconcile(accountRow, reading(w.A.account)),
        ).resolves.toMatchObject({
          outcome: "in_line",
          payments_cursor: first.id,
          payments_window_from: bound,
        });

        await expect(
          compare(
            accountRow,
            bounded(page([second], false, second.id), bound + DAY),
          ),
        ).resolves.toEqual({ refusal: "22023 comparison_window_changed" });
        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: first.id,
          window_from: bound,
        });

        await expect(
          compare(accountRow, bounded(page([second], false, second.id), bound)),
        ).resolves.toMatchObject({ payments_cursor: second.id });
        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: second.id,
          window_from: bound,
        });

        await expect(
          compare(accountRow, bounded(page([last]), bound)),
        ).resolves.toMatchObject({ complete: true, payments_cursor: null });
        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: null,
          window_from: null,
        });
        await expect(
          reconcile(accountRow, reading(w.A.account)),
        ).resolves.toMatchObject({
          payments_cursor: null,
          payments_window_from: null,
        });

        await db.query("SAVEPOINT window_alone");

        const alone = await db
          .query(
            "UPDATE public.payment_provider_accounts SET payments_window_from = now() WHERE id = $1",
            [accountRow],
          )
          .then(() => "updated")
          .catch((error: unknown) => readRow(error).code);

        await db.query("ROLLBACK TO SAVEPOINT window_alone");
        expect(alone).toBe("23514");
      }));

    it("PR 2901 review, outcome 2: an older build's page names no bound, so a pass it starts stores none and a pass in progress keeps its bound; the newer build's next page gives a pass with no bound its bound; a bound that is not whole seconds is a malformed page", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);
        const bound = now() - 30 * DAY;

        const [a, b, c, d] = [1, 2, 3, 4].map(() =>
          payment({ status: "canceled", amount_received: 0 }),
        );

        assert.isDefined(a);
        assert.isDefined(b);
        assert.isDefined(c);
        assert.isDefined(d);

        await compare(accountRow, page([a], false, a.id));
        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: a.id,
          window_from: null,
        });
        await expect(
          reconcile(accountRow, reading(w.A.account)),
        ).resolves.toMatchObject({
          payments_cursor: a.id,
          payments_window_from: null,
        });

        await compare(accountRow, bounded(page([b], false, b.id), bound));
        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: b.id,
          window_from: bound,
        });

        await compare(accountRow, page([c], false, c.id));
        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: c.id,
          window_from: bound,
        });

        await compare(accountRow, page([d]));
        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: null,
          window_from: null,
        });

        for (const odd of [bound + 0.5, String(bound), -1, true]) {
          await expect(
            compare(accountRow, bounded(page([], false, a.id), odd)),
            JSON.stringify(odd),
          ).resolves.toEqual({ refusal: "22023 comparison_page_malformed" });
        }

        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: null,
          window_from: null,
        });
      }));

    const continuing = (
      body: ReturnType<typeof page>,
      createdGte: number,
      startingAfter: unknown,
    ) => ({ ...body, created_gte: createdGte, starting_after: startingAfter });

    it("PR 2901 review, note 4: a page is taken only from the cursor the database holds: one from another cursor, or one that starts a pass while one is under way, is refused with nothing written; an older build's page, naming no cursor, is taken as before; a cursor that is no PaymentIntent is a malformed page", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);
        const bound = now() - 30 * DAY;

        const [a, b, c] = [1, 2, 3].map(() =>
          payment({ status: "canceled", amount_received: 0 }),
        );

        assert.isDefined(a);
        assert.isDefined(b);
        assert.isDefined(c);

        await expect(
          compare(accountRow, continuing(page([a], false, a.id), bound, null)),
        ).resolves.toMatchObject({
          outcome: "compared",
          payments_cursor: a.id,
        });

        for (const stale of ["pi_elsewhere1", null]) {
          await expect(
            compare(
              accountRow,
              continuing(page([b], false, b.id), bound, stale),
            ),
            JSON.stringify(stale),
          ).resolves.toEqual({ refusal: "22023 comparison_cursor_changed" });
        }

        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: a.id,
          window_from: bound,
        });
        await expect(comparisonCases(w.A.tenant)).resolves.toEqual([]);

        await expect(
          compare(accountRow, page([b], false, b.id)),
        ).resolves.toMatchObject({ payments_cursor: b.id });
        await expect(
          compare(accountRow, continuing(page([c]), bound, b.id)),
        ).resolves.toMatchObject({ complete: true, payments_cursor: null });

        for (const odd of ["ch_notapayment", 7, true]) {
          await expect(
            compare(accountRow, continuing(page([], false, a.id), bound, odd)),
            JSON.stringify(odd),
          ).resolves.toEqual({ refusal: "22023 comparison_page_malformed" });
        }
      }));

    it("two sessions (PR 2901 review, note 4): two ticks that continue a pass from the same stored cursor take the first page only; the second, from a cursor the database no longer holds, waits, is refused, and the stored cursor stays the first's", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        const accountRow = await accountRowOf(db, fx.A.tenant);
        const bound = now() - 30 * DAY;

        const [first, second] = [1, 2].map(() =>
          payment({ status: "canceled", amount_received: 0 }),
        );

        assert.isDefined(first);
        assert.isDefined(second);

        const sql =
          "SELECT public.compare_provider_payments($1, $2::jsonb) AS r";

        const body = (p: Payment) =>
          JSON.stringify(continuing(page([p], false, p.id), bound, null));

        const pid2 = await pidOf(s2);
        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE service_role");

        const taken = readCommand(
          (await s1.query(sql, [accountRow, body(first)])).rows[0],
        );

        await s2.query("BEGIN");
        await s2.query("SET LOCAL ROLE service_role");
        const late = launch(s2, sql, [accountRow, body(second)]);
        const waited = await blockedBy(db, pid2);
        await s1.query("COMMIT");
        const answer = await late;
        await s2.query("ROLLBACK");
        expect(taken).toMatchObject({
          outcome: "compared",
          payments_cursor: first.id,
        });
        expect({ waited, second: said(answer) }).toEqual({
          waited: true,
          second: "22023 comparison_cursor_changed",
        });
        await expect(windowOf(accountRow)).resolves.toEqual({
          payments_cursor: first.id,
          window_from: bound,
        });
      }));

    it("hands a binding that ended during the active tick to its frozen ended-account cursor", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);

        const listed = async () =>
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.money_due_work(NULL) AS d WHERE d.kind = 'account' AND d.id = $1",
                  [accountRow],
                )
              ).rows[0],
            ).n,
          );

        await expect(listed()).resolves.toBe(1);
        await db.query(
          "UPDATE public.payment_account_bindings SET status = 'disconnected', disconnected_at = now() WHERE id = $1",
          [w.A.binding],
        );
        await expect(listed()).resolves.toBe(0);
        await expect(
          reconcile(accountRow, reading(w.A.account)),
        ).resolves.toMatchObject({
          outcome: "no_binding",
          payments_cursor: null,
        });
        const stray = payment();
        const compared = await compare(accountRow, page([stray]));
        expect(compared).toMatchObject({ outcome: "no_binding" });
        await expect(comparisonCases(w.A.tenant)).resolves.toHaveLength(0);
      }));

    it("item 20: a live-mode payment, a malformed page and a cursor that is no PaymentIntent are refused with nothing written; only service_role may compare", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);
        await expect(
          compare(accountRow, page([payment({ livemode: true })])),
        ).resolves.toEqual({ refusal: "22023 live_mode_refused" });
        await expect(
          compare(accountRow, { payments: [], complete: "yes" }),
        ).resolves.toEqual({ refusal: "22023 comparison_page_malformed" });
        await expect(
          compare(accountRow, page([], false, "ch_not_a_payment")),
        ).resolves.toEqual({ refusal: "22023 comparison_page_malformed" });
        await expect(comparisonCases(w.A.tenant)).resolves.toEqual([]);
        await expect(cursorOf(accountRow)).resolves.toMatchObject({
          payments_cursor: null,
        });
        await expect(compare(randomUUID(), page([]))).resolves.toMatchObject({
          outcome: "unknown_anchor",
        });
        await role(db, null);

        const can = readRows(
          (
            await db.query(
              `SELECT r, has_function_privilege(r, 'public.compare_provider_payments(uuid,jsonb)', 'EXECUTE') AS can
               FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r ORDER BY r`,
            )
          ).rows,
        ).map((r) => r.can);

        expect(can).toEqual([false, false, true]);
      }));

    it("item 20: another organization's intake for the same PaymentIntent never answers for this account: A sees an unrecorded payment, B's rows are untouched", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);
        const shared = payment();
        await intakeWith(w.B, "completed", shared.id);
        const bBefore = digest(await moneyOnly(db, w.B.tenant));
        const r = await compare(accountRow, page([shared]));
        expect(openedCases(r.opened).map((o) => o.kind)).toEqual([
          "unmatched_payment",
        ]);
        await expect(comparisonCases(w.B.tenant)).resolves.toEqual([]);
        expect(digest(await moneyOnly(db, w.B.tenant))).toBe(bBefore);
      }));

    describe("items 21 and 25: an account that withdrew access is flagged; a transport failure is not", () => {
      const readingOf = (account: string) => ({
        id: account,
        livemode: false,
        closed: false,
        card_payments_status: "active",
      });

      async function driftTasks(tenant: string) {
        await role(db, null);

        return (
          await db.query<{ id: string; status: string }>(
            `SELECT id, status FROM public.mission_control_tasks
              WHERE tenant_id = $1 AND issue_type = 'payment_account_drift' ORDER BY created_at`,
            [tenant],
          )
        ).rows;
      }

      it("an access-lost reading stamps the account and opens one drift task, binding kept; the next tick answers already_flagged; a task staff moved to in progress is reused (item 25)", () =>
        inTx(db, async () => {
          const w = await rest2aWorld(db);
          await role(db, null);
          const accountRow = await accountRowOf(db, w.A.tenant);
          const lost = { id: w.A.account, livemode: false, access_lost: true };
          const first = await reconcile(accountRow, lost);
          expect(first).toMatchObject({
            outcome: "drift_flagged",
            observed: "disconnected",
            binding_status: "active",
          });
          await role(db, null);

          const account = readRow(
            (
              await db.query(
                "SELECT reconciled_at FROM public.payment_provider_accounts WHERE id = $1",
                [accountRow],
              )
            ).rows[0],
          );

          expect(account.reconciled_at).not.toBeNull();
          await expect(reconcile(accountRow, lost)).resolves.toMatchObject({
            outcome: "already_flagged",
            task_id: first.task_id,
          });
          await db.query(
            "UPDATE public.mission_control_tasks SET status = 'in_progress' WHERE id = $1",
            [first.task_id],
          );
          await expect(reconcile(accountRow, lost)).resolves.toMatchObject({
            outcome: "already_flagged",
            task_id: first.task_id,
          });
          await expect(driftTasks(w.A.tenant)).resolves.toEqual([
            { id: first.task_id, status: "in_progress" },
          ]);

          const binding = readRow(
            (
              await db.query(
                "SELECT status FROM public.payment_account_bindings WHERE id = $1",
                [w.A.binding],
              )
            ).rows[0],
          ).status;

          expect(binding).toBe("active");
          await expect(
            reconcile(accountRow, readingOf(w.A.account)),
          ).resolves.toMatchObject({ outcome: "in_line" });
        }));

      it("a failed read (a bad platform key, a generic 401 or 403, a timeout, a 429 or a 5xx) answers read_failed for both accounts sharing that key and opens no task", () =>
        inTx(db, async () => {
          const w = await rest2aWorld(db);
          await role(db, null);

          for (const side of [w.A, w.B]) {
            const accountRow = await accountRowOf(db, side.tenant);
            await expect(
              reconcile(accountRow, {
                id: side.account,
                livemode: false,
                read_failed: true,
              }),
            ).resolves.toMatchObject({ outcome: "read_failed" });
            await expect(driftTasks(side.tenant)).resolves.toEqual([]);
          }
        }));

      it("two sessions (fix round R5 c): two ticks reading the same access loss at once on a restricted binding open one drift task that observed disconnected", () =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
          const accountRow = await accountRowOf(db, fx.A.tenant);
          await db.query(
            "UPDATE public.payment_account_bindings SET status = 'restricted', restricted_at = now() WHERE id = $1",
            [fx.A.binding],
          );

          const lost = JSON.stringify({
            id: fx.A.account,
            livemode: false,
            access_lost: true,
          });

          const sql =
            "SELECT public.reconcile_payment_account($1, $2::jsonb) AS r";

          const pid2 = await pidOf(s2);
          await s1.query("BEGIN");
          await s1.query("SET LOCAL ROLE service_role");

          const first = readCommand(
            (await s1.query(sql, [accountRow, lost])).rows[0],
          );

          await s2.query("BEGIN");
          await s2.query("SET LOCAL ROLE service_role");
          const second = launch(s2, sql, [accountRow, lost]);
          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const answer = await second;
          await s2.query("COMMIT");
          expect({ waited, second: said(answer) }).toEqual({
            waited: true,
            second: "committed",
          });
          expect(first).toMatchObject({ outcome: "drift_flagged" });
          expect(answer.ok && readRow(answer.rows[0]).r).toMatchObject({
            outcome: "already_flagged",
            task_id: first.task_id,
          });

          const observed = readRows(
            (
              await db.query(
                `SELECT l.metadata ->> 'observed' AS observed
                 FROM public.mission_control_task_links AS l
                WHERE l.task_id = $1 AND l.metadata ? 'observed'`,
                [first.task_id],
              )
            ).rows,
          ).map((r) => r.observed);

          expect(observed).toEqual(["disconnected"]);

          const tasks = readInteger(
            readRow(
              (
                await db.query(
                  `SELECT count(*)::int AS n FROM public.mission_control_tasks
                WHERE tenant_id = $1 AND issue_type = 'payment_account_drift'`,
                  [fx.A.tenant],
                )
              ).rows[0],
            ).n,
          );

          expect(tasks).toBe(1);
        }));
    });

    it("fix rounds R6 and R7: the comparison stores only the nine named fields of a payment (second addendum A11: the time it was paid among them); a page that is not complete must name its cursor; an item that is not a test-mode PaymentIntent is refused", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);

        const loaded = {
          ...payment(),
          client_secret: "pi_x_secret_y",
          shipping: { name: "Gail Guest", address: { line1: "1 Main St" } },
          metadata: { asym_gift: "x" },
        };

        await expect(
          compare(accountRow, page([loaded])),
        ).resolves.toMatchObject({
          outcome: "compared",
        });

        const [storedCase] = await comparisonCases(w.A.tenant);
        assert.isDefined(storedCase);
        const stored = readRow(storedCase.provider_object);

        expect(Object.keys(stored).sort()).toEqual(
          [
            "amount",
            "amount_received",
            "created",
            "currency",
            "id",
            "livemode",
            "object",
            "paid_at",
            "status",
          ].sort(),
        );

        const before = await cursorOf(accountRow);
        await expect(
          compare(accountRow, page([], false, null)),
        ).resolves.toEqual({
          refusal: "22023 comparison_page_malformed",
        });
        await expect(cursorOf(accountRow)).resolves.toEqual(before);

        for (const odd of [
          { ...payment(), object: "charge" },
          { ...payment(), livemode: "true" },
          (({ livemode: _ignored, ...rest }) => rest)(payment()),
        ]) {
          await expect(compare(accountRow, page([odd]))).resolves.toEqual({
            refusal: "22023 comparison_page_malformed",
          });
        }
      }));

    it("addendum A5: a reconciliation case is refused unless its account, its mode and the provider's object are all present", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);

        for (const [account, livemode, object] of [
          [null, false, '{"id":"pi_x"}'],
          ["acct_alpha1", null, '{"id":"pi_x"}'],
          ["acct_alpha1", false, null],
        ] as const) {
          await db.query("SAVEPOINT a5");
          await role(db, "tenant_guard");
          await db.query("SELECT tenant_guard.enter($1::uuid)", [w.A.tenant]);

          const refused = await db
            .query(
              `INSERT INTO public.payment_event_cases
                 (tenant_id, kind, event_id, payment_object_id, provenance, provider_account_ref, livemode, provider_object)
               VALUES ($1, 'unmatched_payment', NULL, $2, 'reconciliation', $3, $4, $5::jsonb)`,
              [w.A.tenant, paymentIntent(), account, livemode, object],
            )
            .then(() => "inserted")
            .catch((error: unknown) => readRow(error).code);

          await db.query("ROLLBACK TO SAVEPOINT a5");
          await role(db, null);
          expect(refused).toBe("23514");
        }
      }));

    it("addendum A6: a success Core records after the provider's list was read opens no effect-missing-at-provider case; one recorded before the list does", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);

        const txStart = Number(
          readRow(
            (await db.query("SELECT extract(epoch FROM now()) AS t")).rows[0],
          ).t,
        );

        const listed = payment({
          status: "requires_payment_method",
          amount_received: 0,
        });

        await intakeWith(w.A, "pending", listed.id);
        await work(
          db,
          (
            await storeEvent(db, w.A, {
              type: "payment_intent.succeeded",
              pi: listed.id,
              amount: listed.amount,
            })
          ).id,
        );
        await expect(
          compare(accountRow, page([listed], true, null, txStart - 1)),
        ).resolves.toMatchObject({ outcome: "compared" });
        expect(
          (await comparisonCases(w.A.tenant)).filter(
            (c) => c.kind === "effect_missing_at_provider",
          ),
        ).toEqual([]);
        await expect(
          compare(accountRow, page([listed], true, null, txStart + 60)),
        ).resolves.toMatchObject({ outcome: "compared" });
        expect(
          (await comparisonCases(w.A.tenant)).filter(
            (c) => c.kind === "effect_missing_at_provider",
          ),
        ).toHaveLength(1);
        await expect(
          compare(accountRow, {
            payments: [listed],
            complete: true,
            next_cursor: null,
          }),
        ).resolves.toEqual({ refusal: "22023 comparison_page_malformed" });
      }));

    it("second addendum A11 and A12: the hour of grace runs from the payment's own time, and from the intent's creation when the page gives none (third list A13), never from the listing; a page item with no amount received is a malformed page and writes nothing (the SQL half is a pin: it refused this before A12; A12's red is the schedule's mapping)", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);
        const paidJustNow = payment({ paid_at: now() - 120 });
        const paidLongAgo = payment({ paid_at: now() - 7200 });
        const noTime = payment({ paid_at: null });
        await intakeWith(w.A, "pending", paidJustNow.id);
        await intakeWith(w.A, "pending", paidLongAgo.id);
        await intakeWith(w.A, "pending", noTime.id);

        const result = await compare(
          accountRow,
          page([paidJustNow, paidLongAgo, noTime], true, null, now()),
        );

        expect(
          openedCases(result.opened)
            .map((o) => `${readText(o.payment_object_id)}:${readText(o.kind)}`)
            .sort(),
        ).toEqual(
          [
            `${paidLongAgo.id}:effect_missing_in_core`,
            `${noTime.id}:effect_missing_in_core`,
          ].sort(),
        );

        const before = await comparisonCases(w.A.tenant);

        const malformed = await compare(
          accountRow,
          page([
            {
              ...payment(),
              amount_received: null,
            },
          ]),
        );

        expect(malformed).toHaveProperty(
          "refusal",
          expect.stringMatching(/^22023 comparison_page_malformed/),
        );
        await expect(comparisonCases(w.A.tenant)).resolves.toEqual(before);
      }));

    it("third list A13 and A16 (b): a succeeded payment with no time of its own runs its hour from the intent's creation, never from the listing, and stays opened on the next run; an item without a whole amount or creation time is a malformed page", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const accountRow = await accountRowOf(db, w.A.tenant);
        const untimed = payment({ created: now() - 7200, paid_at: null });
        await intakeWith(w.A, "pending", untimed.id);

        const first = await compare(
          accountRow,
          page([untimed], true, null, now()),
        );

        expect(
          openedCases(first.opened).map(
            (o) => `${readText(o.payment_object_id)}:${readText(o.kind)}`,
          ),
        ).toEqual([`${untimed.id}:effect_missing_in_core`]);
        await compare(accountRow, page([untimed], true, null, now() + 1800));
        expect(
          (await comparisonCases(w.A.tenant)).filter(
            (c) => c.payment_object_id === untimed.id,
          ),
        ).toHaveLength(1);

        for (const broken of [{ amount: null }, { created: null }]) {
          const before = await comparisonCases(w.A.tenant);

          const refused = await compare(
            accountRow,
            page([{ ...payment(), ...broken }]),
          );

          expect(refused, JSON.stringify(broken)).toHaveProperty(
            "refusal",
            expect.stringMatching(/^22023 comparison_page_malformed/),
          );
          await expect(comparisonCases(w.A.tenant)).resolves.toEqual(before);
        }
      }));
  },
);
