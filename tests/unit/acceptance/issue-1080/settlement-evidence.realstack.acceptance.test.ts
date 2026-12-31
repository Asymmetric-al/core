import type { JsonObject } from "@asym/database/types";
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
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  DAY,
  FAIL,
  accountId,
  answerOf,
  command,
  component,
  hint,
  kept,
  listed,
  nextOf,
  nowSeconds,
  payout,
  readAll,
  record,
  said,
  start,
  state,
  unreadPayout,
} from "./settlement-kit";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1080: keep what the provider says about payouts and balance movements",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let A: Side;
    let B: Side;
    let id: string;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("BEGIN");
      const fx = await seedTwoTenants(db);
      A = fx.A;
      B = fx.B;
      id = await accountId(db, A.account);
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
    });

    const items = (count: number, over: Parameters<typeof component>[0] = {}) =>
      Array.from({ length: count }, (_, i) =>
        component({ created: nowSeconds() - 2 * DAY - i, ...over }),
      );

    it.each([
      [1, 3],
      [2, 150],
      [30, 2950],
    ])("reads a balance of %i page(s) to its end", async (pages, count) => {
      const components = items(count);

      const { answer, asked } = await readAll(db, id, A.account, {
        components,
        payouts: [payout()],
      });

      expect(answer).toMatchObject({ outcome: "kept", next: null });
      expect(asked.filter((n) => n.stage === "balance")).toHaveLength(pages);
      expect(asked[0]).toMatchObject({ stage: "balance", created_gte: null });
      await expect(
        kept(db, "settlement_components", A.tenant),
      ).resolves.toHaveLength(count);
      await expect(
        kept(db, "processor_payouts", A.tenant),
      ).resolves.toHaveLength(1);
      const row = await state(db, A.account);
      expect(row.pass_stage).toBeNull();
      expect(row.lease_until).toBeNull();
      expect(row.last_complete_pass_at).toBeInstanceOf(Date);
      expect(row.complete_until).toStrictEqual(
        new Date((asked[0]?.created_lt ?? 0) * 1000),
      );
    });

    it("says complete only after the last balance page, and goes on after a crash from the page it kept", async () => {
      const provider = { components: items(5), payouts: [], pageSize: 2 };
      const first = await start(db, id);
      const one = nextOf(first);

      const second = await record(
        db,
        id,
        first.ticket,
        answerOf(A.account, one, provider),
      );

      const two = nextOf(second);
      expect(two.starting_after).toBe(provider.components[1]?.id);

      const third = await record(
        db,
        id,
        first.ticket,
        answerOf(A.account, two, provider),
      );

      expect((await state(db, A.account)).complete_until).toBeNull();
      await expect(start(db, id)).resolves.toStrictEqual({ outcome: "busy" });
      await db.query(
        "UPDATE private.settlement_accounts SET lease_until = now() - interval '1 second' WHERE provider_account_id = $1",
        [A.account],
      );

      const late = await record(
        db,
        id,
        first.ticket,
        answerOf(A.account, nextOf(third), provider),
      );

      expect(late).toStrictEqual({ outcome: "lease_lost" });
      await expect(
        kept(db, "settlement_components", A.tenant),
      ).resolves.toHaveLength(4);
      const again = await start(db, id);
      expect(again.ticket).not.toBe(first.ticket);
      expect(nextOf(again)).toStrictEqual(nextOf(third));
      await expect(
        record(
          db,
          id,
          first.ticket,
          answerOf(A.account, nextOf(again), provider),
        ),
      ).resolves.toStrictEqual({ outcome: "lease_lost" });

      const last = await record(
        db,
        id,
        again.ticket,
        answerOf(A.account, nextOf(again), provider),
      );

      expect(nextOf(last).stage).toBe("payouts");
      await expect(
        kept(db, "settlement_components", A.tenant),
      ).resolves.toHaveLength(5);
      expect((await state(db, A.account)).complete_until).toStrictEqual(
        new Date(one.created_lt * 1000),
      );
    });

    it("keeps the bounds of a pass while new activity arrives, and reads it in the next pass", async () => {
      const provider = { components: items(4), payouts: [], pageSize: 2 };
      const first = await start(db, id);
      const one = nextOf(first);
      await record(db, id, first.ticket, answerOf(A.account, one, provider));
      const fresh = component({ created: one.created_lt + 1 });

      const beyond = await record(
        db,
        id,
        first.ticket,
        listed(
          A.account,
          { ...one, starting_after: provider.components[1]?.id ?? null },
          [fresh],
        ),
      );

      expect(beyond).toMatchObject({
        refused: "22023",
        message: "settlement_page_order",
      });

      const { asked } = await (async () => {
        await db.query(
          "UPDATE private.settlement_accounts SET lease_until = now() - interval '1 second' WHERE provider_account_id = $1",
          [A.account],
        );

        return await readAll(db, id, A.account, provider);
      })();

      expect(asked[0]?.created_lt).toBe(one.created_lt);
      const next = await start(db, id);
      expect(nextOf(next).created_gte).toBe(one.created_lt - 3 * DAY);
    });

    it("writes nothing for the same facts again, not even when the status or the digest differs", async () => {
      const facts = component({
        fee: 50,
        fee_parts: [
          { amount: 20, currency: "usd", type: "tax" },
          { amount: 30, currency: "usd", type: "stripe_fee" },
        ],
      });

      const po = payout();
      await readAll(db, id, A.account, { components: [facts], payouts: [po] });

      await readAll(db, id, A.account, {
        components: [
          {
            ...facts,
            status: "available",
            fee_parts: facts.fee_parts.toReversed(),
            sha256: "a".repeat(64),
          },
        ],
        payouts: [{ ...po, sha256: "b".repeat(64) }],
      });

      const [row, ...others] = await kept(
        db,
        "settlement_components",
        A.tenant,
      );

      expect(others).toStrictEqual([]);
      expect(row).toMatchObject({ revision: 1, first_status: "pending" });
      await expect(
        kept(db, "processor_payouts", A.tenant),
      ).resolves.toHaveLength(1);
    });

    it("keeps a changed fee as the next revision and the first one as it was", async () => {
      const facts = component();
      await readAll(db, id, A.account, { components: [facts], payouts: [] });
      await readAll(db, id, A.account, {
        components: [{ ...facts, fee: 70, net: 930, status: "available" }],
        payouts: [],
      });

      await expect(
        kept(db, "settlement_components", A.tenant),
      ).resolves.toMatchObject([
        { revision: 1, fee: "59", net: "941", first_status: "pending" },
        { revision: 2, fee: "70", net: "930", first_status: "pending" },
      ]);
    });

    it("keeps a payout that was paid and failed 20 days later as two revisions", async () => {
      const po = payout({ created: nowSeconds() - 20 * DAY });
      await readAll(db, id, A.account, { components: [], payouts: [po] });
      await readAll(db, id, A.account, {
        components: [],
        payouts: [
          {
            ...po,
            status: "failed",
            failure_code: "account_closed",
            failure_balance_transaction: "txn_failure",
          },
        ],
      });
      await expect(
        kept(db, "processor_payouts", A.tenant),
      ).resolves.toMatchObject([
        { revision: 1, status: "paid", failure_code: null },
        { revision: 2, status: "failed", failure_code: "account_closed" },
      ]);
    });

    it("reads a payout from last year again when an event names it, and one that is still open", async () => {
      const old = payout({ created: nowSeconds() - 380 * DAY });

      const open = payout({
        created: nowSeconds() - 60 * DAY,
        status: "in_transit",
      });

      const quiet = payout({ created: nowSeconds() - 390 * DAY });
      const provider = { components: [], payouts: [old, open, quiet] };
      await readAll(db, id, A.account, provider);
      await hint(db, A, old.id);
      await hint(db, A, "po_unknown");

      const { asked, answer } = await readAll(db, id, A.account, {
        components: [],
        payouts: [{ ...old, status: "failed" }, open, quiet],
      });

      const byId = asked.filter((n) => n.stage === "payout_reads");
      expect(byId.flatMap((n) => n.payouts).toSorted()).toStrictEqual(
        [old.id, open.id, "po_unknown"].toSorted(),
      );
      expect(answer).toMatchObject({ outcome: "kept", next: null });
      expect(
        (await kept(db, "processor_payouts", A.tenant)).filter(
          (row) => row.payout_id === old.id,
        ),
      ).toMatchObject([{ status: "paid" }, { status: "failed" }]);
    });

    const readByID = async (payouts: ReturnType<typeof payout>[]) => {
      const provider = { components: [], payouts };
      await readAll(db, id, A.account, provider);
      let answer = await start(db, id);
      const { ticket } = answer;

      while (nextOf(answer).stage !== "payout_reads") {
        answer = await record(
          db,
          id,
          ticket,
          answerOf(A.account, nextOf(answer), provider),
        );
      }

      return { ticket, next: nextOf(answer) };
    };

    const openPayout = () =>
      payout({ created: nowSeconds() - 60 * DAY, status: "pending" });

    it("keeps with each payout the request that answered for it", async () => {
      const open = [openPayout(), openPayout(), openPayout()];
      const { ticket, next } = await readByID(open);
      const paid = open.map((p) => ({ ...p, status: "paid" }));
      const [first, second, third] = paid.map((p) => p.id);

      const answered = answerOf(A.account, next, {
        components: [],
        payouts: paid,
      });

      await expect(
        record(db, id, ticket, {
          ...answered,
          request_ids: {
            [`${first}`]: "req_first",
            [`${second}`]: null,
            [`${third}`]: "req_third",
          },
        }),
      ).resolves.toMatchObject({ outcome: "kept", kept: 3 });

      const rows = await kept(db, "processor_payouts", A.tenant);
      expect(
        Object.fromEntries(
          rows
            .filter((row) => row.status === "paid")
            .map((row) => [row.payout_id, row.provider_request_id]),
        ),
      ).toStrictEqual({
        [`${first}`]: "req_first",
        [`${second}`]: null,
        [`${third}`]: "req_third",
      });
      expect(
        rows
          .filter((row) => row.status === "pending")
          .map((row) => row.provider_request_id),
      ).toStrictEqual(["req_test", "req_test", "req_test"]);
    });

    it.each<[string, (id: string) => JsonObject]>([
      ["no requests at all", () => ({})],
      ["one request for all of them", () => ({ request_id: "req_test" })],
      ["a list", () => ({ request_ids: ["req_test"] })],
      ["a payout without its request", () => ({ request_ids: {} })],
      [
        "a request for a payout that isn't in the answer",
        (payoutId) => ({
          request_ids: { [payoutId]: "req_test", po_other: "req_other" },
        }),
      ],
      [
        "something else beside the payouts of the answer",
        (payoutId) => ({
          request_ids: { [payoutId]: "req_test", note: "Ann Donor" },
        }),
      ],
      [
        "a request that has another form",
        (payoutId) => ({ request_ids: { [payoutId]: "Ann Donor" } }),
      ],
      [
        "a request that is no text",
        (payoutId) => ({ request_ids: { [payoutId]: 7 } }),
      ],
      [
        "both ways at once",
        (payoutId) => ({
          request_id: "req_test",
          request_ids: { [payoutId]: "req_test" },
        }),
      ],
    ])("refuses payouts read by their IDs with %s", async (_what, requests) => {
      const open = openPayout();
      const { ticket, next } = await readByID([open]);
      const before = await kept(db, "processor_payouts", A.tenant);

      await expect(
        record(db, id, ticket, {
          account: A.account,
          stage: next.stage,
          items: [{ ...open, status: "paid" }],
          missing: [],
          ...requests(open.id),
        }),
      ).resolves.toMatchObject({
        refused: "22023",
        message: "settlement_page_malformed",
      });
      await expect(
        kept(db, "processor_payouts", A.tenant),
      ).resolves.toStrictEqual(before);
    });

    it("reads more open payouts than one page holds, ten at a time, and ends", async () => {
      const open = Array.from({ length: 23 }, () =>
        payout({ created: nowSeconds() - 60 * DAY, status: "pending" }),
      );

      const provider = { components: [], payouts: open };
      await readAll(db, id, A.account, provider);
      const { asked } = await readAll(db, id, A.account, provider);
      expect(
        asked
          .filter((n) => n.stage === "payout_reads")
          .map((n) => n.payouts.length),
      ).toStrictEqual([10, 10, 3]);
    });

    it("stops at an amount that does not add up, names it and keeps nothing of the page", async () => {
      const bad = component({ net: 1 });
      const first = await start(db, id);

      const answer = await record(
        db,
        id,
        first.ticket,
        listed(A.account, nextOf(first), [component(), bad]),
      );

      expect(answer).toStrictEqual({
        outcome: "arithmetic",
        object_id: bad.id,
      });
      await expect(
        kept(db, "settlement_components", A.tenant),
      ).resolves.toStrictEqual([]);
      await expect(state(db, A.account)).resolves.toMatchObject({
        last_failure_class: "arithmetic",
        last_failure_object_id: bad.id,
        complete_until: null,
        ticket: null,
      });
      expect(nextOf(await start(db, id))).toStrictEqual(nextOf(first));
    });

    it("keeps an unknown category and yen as the provider gave them", async () => {
      const odd = component({
        type: "brand_new_type",
        reporting_category: "other_adjustment",
      });

      const yen = component({
        currency: "jpy",
        amount: 1200,
        fee: 43,
        exchange_rate: "0.0067",
      });

      await readAll(db, id, A.account, {
        components: [odd, yen],
        payouts: [payout({ amount: -300, status: "some_new_status" })],
      });
      const rows = await kept(db, "settlement_components", A.tenant);
      expect(rows.find((r) => r.component_id === odd.id)).toMatchObject({
        type: "brand_new_type",
        reporting_category: "other_adjustment",
      });
      expect(rows.find((r) => r.component_id === yen.id)).toMatchObject({
        currency: "jpy",
        amount: "1200",
        net: "1157",
        exchange_rate: "0.0067",
      });
    });

    const refusals: [
      string,
      string,
      (page: JsonObject, other: string) => JsonObject,
    ][] = [
      [
        "a page of another account",
        "settlement_account_mismatch",
        (page, other) => ({ ...page, account: other }),
      ],
      [
        "a page of another stage",
        "settlement_page_unasked",
        (page) => ({ ...page, stage: "payouts", items: [] }),
      ],
      [
        "another cursor",
        "settlement_cursor_changed",
        (page) => ({ ...page, starting_after: "txn_other" }),
      ],
      [
        "an open window",
        "settlement_window_changed",
        (page) => ({ ...page, created_lt: nowSeconds() }),
      ],
      [
        "another lower bound",
        "settlement_window_changed",
        (page) => ({ ...page, created_gte: 5 }),
      ],
      [
        "items out of order",
        "settlement_page_order",
        (page) => ({
          ...page,
          items: [
            component({ created: nowSeconds() - 5 * DAY }),
            component({ created: nowSeconds() - 4 * DAY }),
          ],
        }),
      ],
      [
        "an item twice",
        "settlement_page_malformed",
        (page) => {
          const one = component();

          return { ...page, items: [one, one] };
        },
      ],
      [
        "an empty page with more to come",
        "settlement_page_malformed",
        (page) => ({ ...page, items: [], has_more: true }),
      ],
      [
        "101 items",
        "settlement_page_malformed",
        (page) => ({ ...page, items: items(101) }),
      ],
      [
        "a description",
        "settlement_page_malformed",
        (page) => ({
          ...page,
          items: [{ ...component(), description: "Gift of Ann Donor" }],
        }),
      ],
      [
        "a name inside a fee",
        "settlement_page_malformed",
        (page) => ({
          ...page,
          items: [
            {
              ...component(),
              fee_parts: [
                {
                  amount: 59,
                  currency: "usd",
                  type: "stripe_fee",
                  description: "Ann Donor",
                },
              ],
            },
          ],
        }),
      ],
      [
        "a broken amount",
        "settlement_page_malformed",
        (page) => ({ ...page, items: [{ ...component(), amount: "12" }] }),
      ],
      [
        "a live source",
        "live_mode_refused",
        (page) => ({ ...page, items: [component({ source_livemode: true })] }),
      ],
    ];

    it.each(refusals)(
      "refuses %s and writes nothing",
      async (_, message, change) => {
        const first = await start(db, id);
        const page = listed(A.account, nextOf(first), [component()]);

        await expect(
          record(db, id, first.ticket, change(page, B.account)),
        ).resolves.toMatchObject({ refused: "22023", message });
        await expect(
          kept(db, "settlement_components", A.tenant),
        ).resolves.toStrictEqual([]);
      },
    );

    it("refuses a page that repeats its cursor or lists something newer than the page before", async () => {
      const provider = { components: items(4), payouts: [], pageSize: 2 };
      const first = await start(db, id);

      const second = await record(
        db,
        id,
        first.ticket,
        answerOf(A.account, nextOf(first), provider),
      );

      const next = nextOf(second);

      await expect(
        record(
          db,
          id,
          first.ticket,
          listed(A.account, next, provider.components.slice(1, 2)),
        ),
      ).resolves.toMatchObject({ message: "settlement_cursor_repeated" });
      await expect(
        record(
          db,
          id,
          first.ticket,
          listed(A.account, next, [component({ created: nowSeconds() - DAY })]),
        ),
      ).resolves.toMatchObject({ message: "settlement_page_order" });
    });

    it("refuses a live payout and an answer about payouts nobody asked for", async () => {
      const open = payout({
        created: nowSeconds() - 60 * DAY,
        status: "pending",
      });

      const provider = { components: [], payouts: [open] };
      await readAll(db, id, A.account, provider);
      let answer = await start(db, id);
      const ticket = answer.ticket;
      answer = await record(
        db,
        id,
        ticket,
        answerOf(A.account, nextOf(answer), provider),
      );

      await expect(
        record(
          db,
          id,
          ticket,
          listed(A.account, nextOf(answer), [payout({ livemode: true })]),
        ),
      ).resolves.toMatchObject({
        refused: "22023",
        message: "live_mode_refused",
      });
      answer = await record(
        db,
        id,
        ticket,
        answerOf(A.account, nextOf(answer), provider),
      );
      expect(nextOf(answer).payouts).toStrictEqual([open.id]);
      await expect(
        record(db, id, ticket, {
          account: A.account,
          stage: "payout_reads",
          request_ids: {},
          items: [payout()],
          missing: [],
        }),
      ).resolves.toMatchObject({
        refused: "22023",
        message: "settlement_page_unasked",
      });
    });

    const unreadOf = async () =>
      (await state(db, A.account)).unread_payouts ?? {};

    const moveBack = async (...columns: string[]) =>
      await db.query(
        `UPDATE private.settlement_accounts SET ${columns
          .map((name) => `${name} = ${name} - interval '1 hour'`)
          .join(", ")} WHERE provider_account_id = $1`,
        [A.account],
      );

    const entry = async (payoutId: string) =>
      readRow(
        (
          await db.query(
            `SELECT u ->> 'class' AS class, (u ->> 'tries')::int AS tries, u ->> 'since' AS since,
                    extract(epoch FROM (u ->> 'ask_after')::timestamptz
                      - (u ->> 'asked_at')::timestamptz)::int AS wait
               FROM (SELECT unread_payouts -> $2 AS u FROM private.settlement_accounts
                      WHERE provider_account_id = $1) AS s`,
            [A.account, payoutId],
          )
        ).rows[0],
      );

    const wait = async (payoutId: string, asked: string, after: string) =>
      await db.query(
        `UPDATE private.settlement_accounts SET unread_payouts = jsonb_set(jsonb_set(unread_payouts,
           ARRAY[$2, 'asked_at'], to_jsonb(now() - $3::interval)),
           ARRAY[$2, 'ask_after'], to_jsonb(now() + $4::interval))
          WHERE provider_account_id = $1`,
        [A.account, payoutId, asked, after],
      );

    const nothing = { components: [], payouts: [] };

    const askedInPass = async (
      provider: Parameters<typeof readAll>[3] = nothing,
    ) => askedByID((await readAll(db, id, A.account, provider)).asked);

    const askedByID = (asked: { stage: string; payouts: string[] }[]) =>
      asked.flatMap((n) => (n.stage === "payout_reads" ? n.payouts : []));

    it("goes past one payout on the list that can't be read, names it, and reads the balance on in the next pass", async () => {
      const [newest, bad, oldest] = [1, 2, 3].map((days) =>
        payout({ created: nowSeconds() - days * DAY }),
      );

      const before = component();
      const payouts = [newest, bad, oldest].flatMap((p) => (p ? [p] : []));
      const badId = bad?.id ?? "";

      const provider = {
        components: [before],
        payouts,
        pageSize: 1,
        unread: [badId],
      };

      const first = await readAll(db, id, A.account, provider);

      expect(first.answer).toMatchObject({
        outcome: "kept",
        unread: "malformed",
        next: null,
      });
      expect(askedByID(first.asked)).toStrictEqual([]);

      const keptIds = async () =>
        (await kept(db, "processor_payouts", A.tenant)).map((r) => r.payout_id);

      await expect(keptIds()).resolves.toStrictEqual(
        payouts.flatMap((p) => (p.id === badId ? [] : [p.id])).toSorted(),
      );
      await expect(state(db, A.account)).resolves.toMatchObject({
        pass_stage: null,
        payouts_complete_until: null,
        hints_read_until: null,
        last_complete_pass_at: null,
        last_failure_class: "malformed",
        last_failure_object_id: badId,
        unread_payouts: { [badId]: { class: "malformed", tries: 1 } },
      });

      await moveBack("complete_until");
      const { complete_until: until } = await state(db, A.account);

      const second = await readAll(db, id, A.account, {
        ...provider,
        components: [component({ created: nowSeconds() - DAY }), before],
      });

      await expect(
        kept(db, "settlement_components", A.tenant),
      ).resolves.toHaveLength(2);
      const now = await state(db, A.account);
      expect(Number(now.complete_until)).toBeGreaterThan(Number(until));
      expect(now.payouts_complete_until).toBeNull();
      expect(askedByID(second.asked)).toStrictEqual([]);

      const repaired = await readAll(db, id, A.account, {
        ...provider,
        unread: [],
      });

      expect(repaired.answer).toMatchObject({ unread: null, next: null });
      await expect(keptIds()).resolves.toHaveLength(3);
      const last = await state(db, A.account);
      expect(last.unread_payouts).toStrictEqual({});
      expect(last.payouts_complete_until).toStrictEqual(last.complete_until);
      expect(last.last_complete_pass_at).toBeInstanceOf(Date);
    });

    it("goes past one kept payout that can't be read by its ID, asks it once in each pass and reads the others", async () => {
      const open = Array.from({ length: 12 }, () =>
        payout({ created: nowSeconds() - 60 * DAY, status: "pending" }),
      );

      const badId = open.map((p) => p.id).toSorted()[0] ?? "";
      await readAll(db, id, A.account, { components: [], payouts: open });
      await moveBack("complete_until", "payouts_complete_until");
      const before = await state(db, A.account);

      const provider = {
        components: [component()],
        payouts: open.map((p) => ({ ...p, status: "paid" })),
        unread: [badId],
      };

      const { asked, answer } = await readAll(db, id, A.account, provider);
      expect(askedByID(asked).filter((p) => p === badId)).toHaveLength(1);
      expect(answer).toMatchObject({ unread: "read_failed", next: null });
      const rows = await kept(db, "processor_payouts", A.tenant);
      expect(rows.filter((r) => r.status === "paid")).toHaveLength(11);
      const after = await state(db, A.account);
      expect(after).toMatchObject({
        last_failure_class: "read_failed",
        last_failure_object_id: badId,
        unread_payouts: { [badId]: { class: "read_failed", tries: 1 } },
      });
      expect(after.payouts_complete_until).toStrictEqual(
        before.payouts_complete_until,
      );
      expect(after.hints_read_until).toStrictEqual(before.hints_read_until);
      expect(Number(after.complete_until)).toBeGreaterThan(
        Number(before.complete_until),
      );

      const next = await readAll(db, id, A.account, provider);
      expect(next.asked[0]?.stage).toBe("balance");
      expect(askedByID(next.asked)).toStrictEqual([badId]);
      await expect(unreadOf()).resolves.toMatchObject({
        [badId]: { tries: 2 },
      });
      await readAll(db, id, A.account, { ...provider, unread: [] });
      await expect(unreadOf()).resolves.toStrictEqual({});
      expect(
        Number((await state(db, A.account)).payouts_complete_until),
      ).toBeGreaterThan(Number(before.payouts_complete_until));
    });

    it("keeps asking for a payout only an event named until it can be read", async () => {
      const named = payout({ created: nowSeconds() - 380 * DAY });
      await readAll(db, id, A.account, { components: [], payouts: [] });
      await hint(db, A, named.id);
      const provider = { components: [], payouts: [named] };
      await readAll(db, id, A.account, { ...provider, unread: [named.id] });
      await expect(unreadOf()).resolves.toHaveProperty(named.id);
      const { asked } = await readAll(db, id, A.account, provider);
      expect(askedByID(asked)).toStrictEqual([named.id]);
      await expect(unreadOf()).resolves.toStrictEqual({});
      await expect(
        kept(db, "processor_payouts", A.tenant),
      ).resolves.toHaveLength(1);
    });

    it.each(["payouts", "payout_reads"])(
      "ends the pass when the whole %s stage fails, and reads the balance first in the next one",
      async (stage) => {
        const open = payout({
          created: nowSeconds() - 60 * DAY,
          status: "pending",
        });

        const provider = { components: [], payouts: [open] };
        await readAll(db, id, A.account, provider);
        await moveBack("complete_until", "payouts_complete_until");
        const before = await state(db, A.account);
        let answer = await start(db, id);
        const { ticket } = answer;

        while (nextOf(answer).stage !== stage) {
          answer = await record(
            db,
            id,
            ticket,
            answerOf(A.account, nextOf(answer), provider),
          );
        }

        await expect(
          said(db, FAIL, [id, ticket, "read_failed", null]),
        ).resolves.toStrictEqual({ outcome: "recorded" });
        const after = await state(db, A.account);
        expect(after.pass_stage).toBeNull();
        expect(after.payouts_complete_until).toStrictEqual(
          before.payouts_complete_until,
        );
        expect(after.hints_read_until).toStrictEqual(before.hints_read_until);
        const late = component();

        const next = await readAll(db, id, A.account, {
          ...provider,
          components: [late],
        });

        expect(next.asked[0]?.stage).toBe("balance");
        expect(askedByID(next.asked)).toStrictEqual([open.id]);
        await expect(
          kept(db, "settlement_components", A.tenant),
        ).resolves.toMatchObject([{ component_id: late.id }]);
      },
    );

    it("does not go past a balance movement that can't be read: it names it and goes on from the same page", async () => {
      const provider = { components: items(3), payouts: [], pageSize: 2 };
      const first = await start(db, id);

      const second = await record(
        db,
        id,
        first.ticket,
        answerOf(A.account, nextOf(first), provider),
      );

      const bad = provider.components[2]?.id ?? "";

      await expect(
        record(
          db,
          id,
          first.ticket,
          listed(A.account, nextOf(second), [
            unreadPayout(bad, nowSeconds() - 3 * DAY),
          ]),
        ),
      ).resolves.toMatchObject({ message: "settlement_page_malformed" });
      await expect(
        said(db, FAIL, [id, first.ticket, "malformed", bad]),
      ).resolves.toStrictEqual({ outcome: "recorded" });
      await expect(state(db, A.account)).resolves.toMatchObject({
        complete_until: null,
        last_failure_class: "malformed",
        last_failure_object_id: bad,
      });
      const again = await readAll(db, id, A.account, provider);
      expect(again.asked[0]).toStrictEqual(nextOf(second));
      await expect(
        kept(db, "settlement_components", A.tenant),
      ).resolves.toHaveLength(3);
    });

    it("records a kept payout the provider no longer knows, and asks again at a growing distance", async () => {
      const gone = payout({
        created: nowSeconds() - 60 * DAY,
        status: "pending",
      });

      await readAll(db, id, A.account, { components: [], payouts: [gone] });
      await moveBack(
        "complete_until",
        "payouts_complete_until",
        "hints_read_until",
      );
      const before = await state(db, A.account);

      await expect(askedInPass()).resolves.toStrictEqual([gone.id]);
      const { since, ...first } = await entry(gone.id);
      expect(first).toStrictEqual({ class: "missing", tries: 1, wait: 3600 });
      const row = await state(db, A.account);
      expect(row.last_failure_class).toBeNull();

      for (const mark of ["payouts_complete_until", "hints_read_until"]) {
        expect(Number(row[mark])).toBeGreaterThan(Number(before[mark]));
      }

      await expect(askedInPass()).resolves.toStrictEqual([]);
      await wait(gone.id, "1 hour", "-1 second");
      await expect(askedInPass()).resolves.toStrictEqual([gone.id]);
      await expect(entry(gone.id)).resolves.toStrictEqual({
        class: "missing",
        tries: 2,
        wait: 7200,
        since,
      });
      await expect(askedInPass()).resolves.toStrictEqual([]);

      await wait(gone.id, "1 hour", "1 hour");
      await hint(db, A, gone.id);
      await expect(askedInPass()).resolves.toStrictEqual([gone.id]);
      await expect(entry(gone.id)).resolves.toMatchObject({
        tries: 2,
        wait: 7200,
      });
      await expect(askedInPass()).resolves.toStrictEqual([]);

      await db.query(
        "UPDATE private.settlement_accounts SET unread_payouts = jsonb_set(unread_payouts, ARRAY[$2, 'tries'], '40') WHERE provider_account_id = $1",
        [A.account, gone.id],
      );
      await wait(gone.id, "40 days", "-1 second");
      await askedInPass();
      await expect(entry(gone.id)).resolves.toMatchObject({
        tries: 41,
        wait: 30 * DAY,
      });
      await wait(gone.id, "40 days", "-1 second");
      await readAll(db, id, A.account, { components: [], payouts: [gone] });
      await expect(unreadOf()).resolves.toStrictEqual({});
      await expect(
        kept(db, "processor_payouts", A.tenant),
      ).resolves.toHaveLength(1);
    });

    it("asks again for a missing payout that was already paid", async () => {
      const paid = payout({ created: nowSeconds() - 60 * DAY });
      await readAll(db, id, A.account, { components: [], payouts: [paid] });
      await hint(db, A, paid.id);
      await expect(askedInPass()).resolves.toStrictEqual([paid.id]);
      await db.query(
        "UPDATE private.settlement_accounts SET hints_read_until = now() + interval '1 day' WHERE provider_account_id = $1",
        [A.account],
      );
      await wait(paid.id, "1 hour", "-1 second");
      await expect(askedInPass()).resolves.toStrictEqual([paid.id]);
      await expect(entry(paid.id)).resolves.toMatchObject({ tries: 2 });
    });

    it("never loses a payout it named as unread: unknown for a time, it is missing, and is kept in the end", async () => {
      const lost = payout({ created: nowSeconds() - 40 * DAY });
      const provider = { components: [], payouts: [lost] };
      const unreadable = { ...provider, unread: [lost.id] };
      await readAll(db, id, A.account, unreadable);
      await readAll(db, id, A.account, unreadable);
      const { since } = await entry(lost.id);
      await expect(entry(lost.id)).resolves.toMatchObject({
        class: "malformed",
        tries: 2,
      });
      await expect(askedInPass()).resolves.toStrictEqual([lost.id]);
      const missing = await entry(lost.id);
      expect(missing).toMatchObject({ class: "missing", tries: 1, wait: 3600 });
      expect(missing.since).not.toBe(since);
      await expect(askedInPass()).resolves.toStrictEqual([]);
      await wait(lost.id, "1 hour", "-1 second");
      await expect(askedInPass(provider)).resolves.toStrictEqual([lost.id]);
      await expect(unreadOf()).resolves.toStrictEqual({});
      await expect(
        kept(db, "processor_payouts", A.tenant),
      ).resolves.toMatchObject([{ payout_id: lost.id, status: "paid" }]);
    });

    it("notices an open payout of the last days that the list leaves out, also while another one is unread", async () => {
      const open = payout({
        created: nowSeconds() - 10 * DAY,
        status: "in_transit",
      });

      const bad = payout({ created: nowSeconds() - 5 * DAY });
      await readAll(db, id, A.account, {
        components: [],
        payouts: [open, bad],
        unread: [bad.id],
      });
      await expect(
        askedInPass({ components: [], payouts: [bad], unread: [bad.id] }),
      ).resolves.toStrictEqual([open.id]);
      await expect(unreadOf()).resolves.toMatchObject({
        [open.id]: { class: "missing" },
        [bad.id]: { class: "malformed" },
      });
    });

    it("reads a paid payout of the last days by its ID when an event says it failed and the list leaves it out", async () => {
      const paid = payout({ created: nowSeconds() - 31 * DAY });
      await readAll(db, id, A.account, { components: [], payouts: [paid] });
      await hint(db, A, paid.id);
      let answer = await start(db, id);
      const { ticket } = answer;

      for (const stage of ["balance", "payouts"]) {
        expect(nextOf(answer).stage).toBe(stage);
        answer = await record(
          db,
          id,
          ticket,
          listed(A.account, nextOf(answer), []),
        );
      }

      expect(nextOf(answer).payouts).toStrictEqual([paid.id]);
      await record(
        db,
        id,
        ticket,
        answerOf(A.account, nextOf(answer), {
          components: [],
          payouts: [{ ...paid, status: "failed" }],
        }),
      );
      await expect(
        kept(db, "processor_payouts", A.tenant),
      ).resolves.toMatchObject([{ status: "paid" }, { status: "failed" }]);
    });

    it("asks again in the next pass when an event arrives between the provider's answer and its record", async () => {
      const gone = payout({
        created: nowSeconds() - 60 * DAY,
        status: "pending",
      });

      await readAll(db, id, A.account, { components: [], payouts: [gone] });
      let answer = await start(db, id);
      const { ticket } = answer;

      while (nextOf(answer).stage !== "payout_reads") {
        answer = await record(
          db,
          id,
          ticket,
          answerOf(A.account, nextOf(answer), nothing),
        );
      }

      const event = await hint(db, A, gone.id);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        "UPDATE public.stripe_connect_events SET received_at = clock_timestamp() WHERE id = $1",
        [event.id],
      );
      await db.query("SET LOCAL session_replication_role = origin");
      await record(
        db,
        id,
        ticket,
        answerOf(A.account, nextOf(answer), nothing),
      );
      await expect(entry(gone.id)).resolves.toMatchObject({ class: "missing" });
      await expect(askedInPass()).resolves.toStrictEqual([gone.id]);
    });

    it("stays silent about an event's payout the provider does not know and Core never kept", async () => {
      await hint(db, A, "po_unknown");

      const { asked } = await readAll(db, id, A.account, {
        components: [],
        payouts: [],
      });

      expect(askedByID(asked)).toStrictEqual(["po_unknown"]);
      const row = await state(db, A.account);
      expect(row.unread_payouts).toStrictEqual({});
      expect(row.last_failure_class).toBeNull();
    });

    it("refuses a page of a later pass with an item older than its lower bound", async () => {
      const old = component({ created: nowSeconds() - 10 * DAY });
      await readAll(db, id, A.account, { components: [], payouts: [] });
      const first = await start(db, id);
      const next = nextOf(first);
      expect(next.created_gte).toBeGreaterThan(old.created);
      await expect(
        record(
          db,
          id,
          first.ticket,
          listed(A.account, next, [
            component({ created: next.created_gte ?? 0 }),
            old,
          ]),
        ),
      ).resolves.toMatchObject({
        refused: "22023",
        message: "settlement_page_order",
      });
      await expect(
        kept(db, "settlement_components", A.tenant),
      ).resolves.toStrictEqual([]);
    });

    it("takes nothing but the ID, the time and the reason for a payout that can't be read", async () => {
      const first = await start(db, id);

      const second = await record(
        db,
        id,
        first.ticket,
        listed(A.account, nextOf(first), []),
      );

      const mark = unreadPayout("po_bad", nowSeconds() - DAY);

      for (const item of [
        { ...mark, description: "Ann Donor" },
        { ...mark, created: null },
        { ...mark, id: "Ann Donor" },
        { ...mark, unread: "Ann Donor" },
        { ...mark, unread: "missing" },
      ]) {
        await expect(
          record(
            db,
            id,
            first.ticket,
            listed(A.account, nextOf(second), [item]),
          ),
        ).resolves.toMatchObject({ message: "settlement_page_malformed" });
      }

      await expect(
        said(db, FAIL, [id, first.ticket, "malformed", "Ann Donor"]),
      ).resolves.toMatchObject({
        refused: "22023",
        message: "settlement_failure_object",
      });
    });

    it("refuses a live account in every command", async () => {
      await db.query(
        `INSERT INTO public.payment_onboarding_intents
           (id, tenant_id, legal_entity_id, livemode, version, status, reason, created_by, assignment_id,
            provider_account_id, confirmed_at, confirmed_by_event)
         SELECT 'a1080000-0000-4000-8000-000000000001', tenant_id, legal_entity_id, true, version, status,
                reason, created_by, assignment_id, 'acct_live1080', confirmed_at, confirmed_by_event
           FROM public.payment_onboarding_intents WHERE provider_account_id = $1`,
        [A.account],
      );
      await db.query(
        `INSERT INTO public.payment_provider_accounts
           (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
         VALUES ($1, $2, 'acct_live1080', true, 'a1080000-0000-4000-8000-000000000001', now())`,
        [A.tenant, A.entity],
      );
      const live = await accountId(db, "acct_live1080");
      const ticket = "a1080000-0000-4000-8000-000000000002";

      const refused = { refused: "22023", message: "live_mode_refused" };
      await expect(start(db, live)).resolves.toMatchObject(refused);
      await expect(record(db, live, ticket, {})).resolves.toMatchObject(
        refused,
      );
      await expect(
        said(db, FAIL, [live, ticket, "read_failed", null]),
      ).resolves.toMatchObject(refused);
    });

    it("does not take the ticket of one organization for the account of another", async () => {
      const other = await accountId(db, B.account);
      const mine = await start(db, id);
      const theirs = await start(db, other);

      await expect(
        record(
          db,
          other,
          mine.ticket,
          listed(B.account, nextOf(theirs), [component()]),
        ),
      ).resolves.toStrictEqual({ outcome: "lease_lost" });

      const foreign = await said(
        db,
        "SELECT tenant_guard.start_settlement_read($1::uuid, $2::uuid) AS r",
        [A.tenant, other],
      );

      expect(foreign).toMatchObject({ refused: "42501" });
      await expect(
        kept(db, "settlement_components", B.tenant),
      ).resolves.toStrictEqual([]);
    });

    it("answers for an unknown account, a disconnected one and a stopped organization", async () => {
      await expect(
        start(db, "a1080000-0000-4000-8000-0000000000ff"),
      ).resolves.toStrictEqual({ outcome: "unknown_anchor" });
      const first = await start(db, id);
      await db.query(
        "UPDATE public.payment_account_bindings SET status = 'disconnected', disconnected_at = now() WHERE id = $1",
        [A.binding],
      );
      await expect(
        record(
          db,
          id,
          first.ticket,
          listed(A.account, nextOf(first), [component()]),
        ),
      ).resolves.toStrictEqual({ outcome: "no_binding" });
      await expect(start(db, id)).resolves.toStrictEqual({
        outcome: "no_binding",
      });
      await expect(
        kept(db, "settlement_components", A.tenant),
      ).resolves.toStrictEqual([]);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
        [B.tenant],
      );
      await db.query("SET LOCAL session_replication_role = origin");
      await expect(
        start(db, await accountId(db, B.account)),
      ).resolves.toStrictEqual({
        outcome: "organization_inactive",
      });
    });

    it("keeps why a read ended and lets the next one begin", async () => {
      const first = await start(db, id);
      await expect(
        said(db, FAIL, [id, first.ticket, "guess", null]),
      ).resolves.toMatchObject({
        refused: "23514",
      });
      await expect(
        said(db, FAIL, [id, first.ticket, "access_lost", null]),
      ).resolves.toStrictEqual({ outcome: "recorded" });
      await expect(
        said(db, FAIL, [id, first.ticket, "access_lost", null]),
      ).resolves.toStrictEqual({ outcome: "lease_lost" });
      await expect(state(db, A.account)).resolves.toMatchObject({
        last_failure_class: "access_lost",
      });
      expect(nextOf(await start(db, id))).toStrictEqual(nextOf(first));
    });

    it("names the accounts that waited longest and brings one with a payout event forward", async () => {
      const other = await accountId(db, B.account);

      const due = async () => {
        const answer = await command(
          db,
          "SELECT id FROM public.settlement_due_work(1000)",
          [],
        );

        expect(answer.ok).toBe(true);

        return answer.rows.flatMap((row) =>
          row.id === id || row.id === other ? [row.id] : [],
        );
      };

      await expect(due()).resolves.toHaveLength(2);
      await readAll(db, id, A.account, { components: [], payouts: [] });
      await expect(due()).resolves.toStrictEqual([other]);
      await readAll(db, other, B.account, { components: [], payouts: [] });

      const read = async (account: string, minutes: number) =>
        await db.query(
          "UPDATE private.settlement_accounts SET last_read_at = now() - make_interval(mins => $2), hints_read_until = now() - make_interval(mins => $2) WHERE provider_account_id = $1",
          [account, minutes],
        );

      await read(A.account, 20);
      await read(B.account, 40);
      await expect(due()).resolves.toStrictEqual([other, id]);
      await hint(db, A, "po_hint");
      await expect(due()).resolves.toStrictEqual([id, other]);
      await read(B.account, 90);
      await expect(due()).resolves.toStrictEqual([other, id]);
    });

    it("brings an account with a payout event forward before its first pass has ended", async () => {
      const other = await accountId(db, B.account);
      const { ticket } = await start(db, id);
      await said(db, FAIL, [id, ticket, "read_failed", null]);
      await readAll(db, other, B.account, nothing);

      const { rows } = await db.query<{ read_until: Date | null }>(
        `UPDATE private.settlement_accounts AS s
            SET last_read_at = now() - CASE s.provider_account_id WHEN $1 THEN interval '20 minutes' ELSE interval '40 minutes' END,
                hints_read_until = s.hints_read_until - interval '40 minutes'
          WHERE s.provider_account_id IN ($1, $2)
          RETURNING CASE s.provider_account_id WHEN $1 THEN s.hints_read_until END AS read_until`,
        [A.account, B.account],
      );

      expect(rows).toStrictEqual([{ read_until: null }, { read_until: null }]);

      const due = async () => {
        const answer = await command(
          db,
          "SELECT id FROM public.settlement_due_work(1000) WHERE id = ANY($1::uuid[])",
          [[id, other]],
        );

        return answer.rows.map((row) => row.id);
      };

      await expect(due()).resolves.toStrictEqual([other, id]);
      await hint(db, A, "po_hint");
      await expect(due()).resolves.toStrictEqual([id, other]);
    });

    it("gives an account that was refused no head start, so that the healthy ones are read as often", async () => {
      const sides = [A, B];

      for (let pair = 0; pair < 4; pair += 1) {
        const more = await seedTwoTenants(db);
        sides.push(more.A, more.B);
      }

      const accounts = await Promise.all(
        sides.map(async (side) => ({
          side,
          id: await accountId(db, side.account),
        })),
      );

      const refused = accounts.slice(0, 2);
      const tenants = sides.map((side) => side.tenant);

      const later = async () =>
        await db.query(
          `UPDATE private.settlement_accounts
              SET last_read_at = last_read_at - interval '30 minutes',
                  last_page_at = last_page_at - interval '30 minutes',
                  last_failure_at = last_failure_at - interval '30 minutes',
                  hints_read_until = hints_read_until - interval '30 minutes'
            WHERE tenant_id = ANY($1::uuid[])`,
          [tenants],
        );

      const refuse = async (account: string) => {
        const { ticket } = await start(db, account);
        await said(db, FAIL, [account, ticket, "access_refused", null]);
      };

      for (const account of accounts) {
        await readAll(db, account.id, account.side.account, nothing);
      }

      await later();

      for (const account of refused) {
        await refuse(account.id);
      }

      const healthyReads = async (withEvents: boolean) => {
        await db.query("SAVEPOINT table_of_runs");

        for (const { side } of withEvents ? refused : []) {
          await hint(db, side, "po_waiting");
        }

        let reads = 0;

        for (let run = 0; run < 6; run += 1) {
          await later();

          const due = await command(
            db,
            "SELECT id FROM public.settlement_due_work(1000) WHERE tenant_id = ANY($1::uuid[])",
            [tenants],
          );

          let stopped = 0;

          for (const row of due.rows) {
            const account = accounts.find((a) => a.id === row.id);

            if (!account || stopped === 2) {
              break;
            }

            if (refused.includes(account)) {
              stopped += 1;
              await refuse(account.id);
            } else {
              reads += 1;
              await readAll(db, account.id, account.side.account, nothing);
            }
          }
        }

        await db.query("ROLLBACK TO SAVEPOINT table_of_runs");

        return reads;
      };

      const quiet = await healthyReads(false);
      expect(quiet).toBeGreaterThan(20);
      await expect(healthyReads(true)).resolves.toBe(quiet);
    });

    it("keeps the head start of an account that only named a payout it can't read", async () => {
      const bad = payout();
      const other = await accountId(db, B.account);
      await readAll(db, id, A.account, nothing);
      await readAll(db, other, B.account, nothing);
      await readAll(db, id, A.account, {
        components: [],
        payouts: [bad],
        unread: [bad.id],
      });
      await moveBack("last_read_at", "last_failure_at", "hints_read_until");
      await db.query(
        "UPDATE private.settlement_accounts SET last_read_at = last_read_at - interval '90 minutes' WHERE provider_account_id = $1",
        [B.account],
      );
      await hint(db, A, "po_waiting");

      const due = await command(
        db,
        "SELECT id FROM public.settlement_due_work(1000) WHERE id = ANY($1::uuid[])",
        [[id, other]],
      );

      expect(due.rows.map((row) => row.id)).toStrictEqual([id, other]);
    });

    it("never changes or deletes evidence, and lets nobody read or write it directly", async () => {
      await readAll(db, id, A.account, {
        components: [component()],
        payouts: [payout()],
      });

      for (const table of ["settlement_components", "processor_payouts"]) {
        for (const sql of [
          `UPDATE private.${table} SET recorded_at = recorded_at`,
          `DELETE FROM private.${table}`,
          `TRUNCATE private.${table} CASCADE`,
        ]) {
          await db.query("SAVEPOINT change");
          await expect(db.query(sql)).rejects.toThrow("posted_fact_immutable");
          await db.query("ROLLBACK TO SAVEPOINT change");
        }

        const direct = await command(db, `SELECT * FROM private.${table}`, []);
        expect(direct.code).toBe("42501");
      }

      for (const name of ["anon", "authenticated"]) {
        await db.query("SAVEPOINT caller");
        await role(db, name);
        await expect(
          db.query("SELECT public.start_settlement_read($1::uuid)", [id]),
        ).rejects.toMatchObject({ code: "42501" });
        await db.query("ROLLBACK TO SAVEPOINT caller");
      }
    });

    it("lets only the service role run a command, and writes to the evidence tables alone", async () => {
      const commands = await db.query(
        `SELECT p.oid::regprocedure::text AS command,
                array_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                  ELSE a.grantee::regrole::text END) FILTER (WHERE a.grantee <> p.proowner)
                  AS grantees
           FROM pg_catalog.pg_proc AS p
           CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) AS a
          WHERE p.pronamespace IN ('public'::regnamespace, 'tenant_guard'::regnamespace)
            AND p.proname IN ('settlement_due_work', 'start_settlement_read',
              'record_settlement_page', 'record_settlement_failure')
          GROUP BY p.oid`,
      );

      expect(commands.rows).toHaveLength(7);
      expect(
        commands.rows.every(
          (row: unknown) =>
            JSON.stringify(readRow(row).grantees) === '["service_role"]',
        ),
      ).toBe(true);

      const written = async () => {
        await role(db, null);

        const { rows } = await db.query(
          `SELECT schemaname || '.' || relname AS name,
                  (n_tup_ins + n_tup_upd + n_tup_del)::int AS rows
             FROM pg_catalog.pg_stat_xact_user_tables`,
        );

        return new Map(
          readRows(rows).map((row) => [row.name, row.rows] as const),
        );
      };

      const before = await written();
      await readAll(db, id, A.account, {
        components: items(3),
        payouts: [payout()],
      });
      const failed = await start(db, id);
      await said(db, FAIL, [id, failed.ticket, "read_failed", null]);
      const after = await written();

      expect(
        [...after]
          .flatMap(([name, rows]) =>
            rows === before.get(name) ? [] : [readText(name)],
          )
          .toSorted(),
      ).toStrictEqual([
        "private.processor_payouts",
        "private.settlement_accounts",
        "private.settlement_balance_pages",
        "private.settlement_components",
        "private.settlement_member_lists",
        "private.settlement_snapshots",
      ]);
    });

    it("classes only the pairs the provider prints and answers nothing for the rest", async () => {
      const { rows } = await db.query(
        `SELECT private.settlement_component_class(t, c) AS class
           FROM (VALUES ('charge','charge'), ('payment','charge'), ('payment_refund','refund'),
             ('payment_refund','refund_failure'), ('adjustment','dispute'),
             ('adjustment','dispute_reversal'), ('stripe_fee','fee'),
             ('payout_failure','payout_reversal'), ('reserved_funds','risk_reserved_funds'),
             ('payout_minimum_balance_hold','payout_minimum_balance_hold'),
             ('adjustment','fee'), ('adjustment','other_adjustment'), ('charge','payout'),
             ('brand_new','charge'), (NULL,'charge'), ('charge',NULL)) AS v(t, c)`,
      );

      expect(
        rows.map((row: unknown) => (isRecord(row) ? row.class : undefined)),
      ).toStrictEqual([
        "charge",
        "charge",
        "refund",
        "refund_failure",
        "dispute",
        "dispute_reversal",
        "provider_fee",
        "payout_reversal",
        "reserve",
        "minimum_balance",
        null,
        null,
        null,
        null,
        null,
        null,
      ]);
    });
  },
);
