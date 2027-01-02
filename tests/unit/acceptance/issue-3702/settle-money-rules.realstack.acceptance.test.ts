import { lostPosting } from "./lost-posting-harness";
import { randomUUID } from "node:crypto";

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

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { callReleases } from "../issue-1041/accounting-release-harness";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  EITHER,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import { withoutTheRight } from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, readEntry } from "./accounting-entries-harness";
import { act, hardClose, month, softClose } from "./accounting-periods-harness";
import { filesFrom, undoing } from "./books-files";
import {
  accountFor,
  accountsOf,
  adding,
  change,
} from "./chart-of-accounts-harness";
import { askForTwo } from "./hard-close-harness";
import { ledgerDefinitions } from "./ledger-definitions";
import {
  GIVEN,
  payoutBooks,
  processorFor,
  retired,
  standing,
} from "./payouts-harness";
import { sqlOf } from "./posted-gifts-harness";
import {
  MONEY_MIGRATION,
  asCost,
  asOwed,
  callMoney,
  costAccount,
  goingTo,
  linesOfRelease,
  moneyDigestOf,
  moneyOf,
  onlyMoney,
  previewedMoney,
  refusalsOf,
  sendMoney,
  settledMoney,
  settlingMoney,
  takingMoneyBack,
  waitingMoney,
  withoutAGift,
} from "./settle-money-harness";
import { DUE, faultsIn, holdBooks } from "./restore-check-harness";

const APPLIED = { outcome: "applied" };

const INTENTS = "private.accounting_posting_intents";

const REASON = "The provider's letter of the 20th says what it was.";

async function unexplained(db: Client, cents = -2500) {
  const books = await payoutBooks(db);
  await processorFor(db, books.org).counts(withoutAGift(GIVEN, cents));

  return {
    ...books,
    money: await onlyMoney(db, books.org),
    cost: await costAccount(db, books.org),
  };
}

async function aWorkersFund(db: Client, org: Books) {
  const worker = await addMissionary(db, org, "Ada Field");
  await role(db, null);

  const { rows } = await db.query(
    `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, fund_kind,
            missionary_id, public_visibility, restriction_class)
     VALUES ($1, $2, 'Support', 'usd', 'missionary', $3, 'listed', 'unrestricted')
     RETURNING id`,
    [org.tenant, org.entity, worker],
  );

  return readText(readRow(rows[0]).id);
}

async function secondCost(db: Client, org: Books) {
  await expect(
    change(
      db,
      org,
      adding(org, {
        p_chart_role: "expense",
        p_number: "5190",
        p_name: "Charges of the provider",
      }),
    ),
  ).resolves.toMatchObject({ outcome: "applied" });

  const account = (await accountsOf(db, org)).find(
    ({ number }) => number === "5190",
  );

  return readText(account?.account_id);
}

async function entryOf(db: Client, org: Books, event: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT e.id FROM ${ENTRIES} AS e
       JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
      WHERE e.tenant_id = $1 AND i.source_event = $2`,
    [org.tenant, event],
  );

  return readText(readRow(rows[0]).id);
}

const sourceOf = async (db: Client, org: Books, entry: string) =>
  readRow((await readEntry(db, org, entry)).source);

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: the rules for money that a person settles",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const denied = async (run: () => Promise<object>) => {
      await db.query("SAVEPOINT asked");
      await expect(run()).resolves.toStrictEqual({ error: "42501" });
      await db.query("ROLLBACK TO SAVEPOINT asked");
    };

    const codeOf = async (name: string, org: Books, args: JsonObject) => {
      await db.query("SAVEPOINT asked");
      const { error } = await callMoney(db, org.finance, name, args);
      await db.query("ROLLBACK TO SAVEPOINT asked");

      return error?.code ?? null;
    };

    it("asks for a second person where the organization's rules do, and leaves the money in the list for the one who asks", async () => {
      const { org, operating, money, cost } = await unexplained(db);
      const asked = asCost(money, cost, operating);
      const preview = await previewedMoney(db, org, asked);

      const rules: readonly (readonly [
        "separation_of_duties" | "one_approver",
        number | null,
        boolean,
      ])[] = [
        ["separation_of_duties", null, true],
        ["one_approver", 2499, true],
        ["one_approver", 2500, false],
      ];

      for (const [mode, above, needed] of rules) {
        await askForTwo(db, org.tenant, mode, above);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([
          ["movement", -2500, needed ? "second_person_needed" : null],
        ]);
        expect(refusalsOf(await previewedMoney(db, org, asked))).toStrictEqual(
          needed ? ["second_person_needed"] : [],
        );
      }

      await askForTwo(db, org.tenant, "separation_of_duties");
      await expect(
        sendMoney(db, org, settlingMoney(org, asked, preview)),
      ).resolves.toMatchObject({
        outcome: "refused",
        reason: "second_person_needed",
      });
      await askForTwo(db, org.tenant, "one_approver", 2500);
      await settledMoney(db, org, asked);
      await askForTwo(db, org.tenant, "one_approver", 2499);
      expect(
        refusalsOf(await previewedMoney(db, org, takingMoneyBack(money))),
      ).toStrictEqual(["second_person_needed"]);
    });

    it("leaves another organization's money alone, and asks for the right to book by hand", async () => {
      const ours = await unexplained(db);
      const theirs = await payoutBooks(db);
      const { org, operating, money, cost } = ours;
      const asked = asCost(money, cost, operating);
      await expect(
        previewedMoney(db, theirs.org, asked),
      ).resolves.toStrictEqual({ outcome: "not_found" });
      await expect(
        sendMoney(
          db,
          theirs.org,
          settlingMoney(theirs.org, asked, { error: null }),
        ),
      ).resolves.toStrictEqual({ outcome: "not_found" });
      await expect(
        previewedMoney(db, theirs.org, takingMoneyBack(money)),
      ).resolves.toStrictEqual({ outcome: "not_found" });
      await expect(waitingMoney(db, theirs.org)).resolves.toStrictEqual([]);

      const preview = await previewedMoney(db, org, asked);

      const refused = async (who = org.finance) => {
        await denied(() => previewedMoney(db, org, asked, who));
        await denied(() =>
          sendMoney(db, org, settlingMoney(org, asked, preview), who),
        );
      };

      await denied(() => moneyOf(db, org, theirs.org.finance));
      await refused(theirs.org.finance);
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        can_settle: true,
      });
      await withoutTheRight(db, "staff_finance", "accounting.manage_setup");
      await refused();
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        can_settle: false,
        decide: { count: 1 },
      });
      await withoutTheRight(db, "staff_finance", "accounting.view");
      await denied(() => moneyOf(db, org));
    });

    it("takes a Fund of the organization's own, not one that is a worker's or another organization's", async () => {
      const { org, money, cost } = await unexplained(db);
      const elsewhere = await payoutBooks(db);

      for (const fund of [
        elsewhere.water,
        await aWorkersFund(db, org),
        randomUUID(),
      ]) {
        const asked = asCost(money, cost, fund);
        const preview = await previewedMoney(db, org, asked);
        expect(preview).toMatchObject({
          refusals: [{ reason: "fund_unknown", fund_id: fund }],
          review_sha256: null,
        });
        await expect(
          sendMoney(db, org, settlingMoney(org, asked, preview)),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "fund_unknown",
          refusals: [{ reason: "fund_unknown", fund_id: fund }],
        });
      }

      expect(
        refusalsOf(await previewedMoney(db, org, asCost(money, cost, null))),
      ).toStrictEqual(["fund_needed"]);
    });

    it("takes the Fund for card fees like any other", async () => {
      const { org, money, cost } = await unexplained(db);
      await role(db, null);

      const { rows } = await db.query(
        `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, fund_kind,
                system_purpose, public_visibility, restriction_class)
         VALUES ($1, $2, 'Fees', 'usd', 'system', 'fee_cover', 'hidden', 'unrestricted')
         RETURNING id`,
        [org.tenant, org.entity],
      );

      const fees = readText(readRow(rows[0]).id);
      await settledMoney(db, org, asCost(money, cost, fees));
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
    });

    it("takes an account of the organization that is in use, and a cost with its function and region", async () => {
      const { org, operating, money, cost } = await unexplained(db);
      const elsewhere = await payoutBooks(db);
      const theirCost = await costAccount(db, elsewhere.org);
      const owed = (await accountFor(db, org, "other_asset")).id;
      const income = (await accountFor(db, org, "other_income")).id;
      const chosen = asCost(money, cost, operating);

      const asked: readonly (readonly [JsonObject, readonly string[]])[] = [
        [chosen, []],
        [asOwed(money, owed, operating), []],
        [{ ...chosen, account_id: null }, ["account_needed"]],
        [{ ...chosen, account_id: theirCost }, ["account_unknown"]],
        [{ ...chosen, account_id: owed }, ["account_unknown"]],
        [{ ...chosen, account_id: randomUUID() }, ["account_unknown"]],
        [{ ...chosen, expense_function: null }, ["expense_function_needed"]],
        [{ ...chosen, expense_function: "guess" }, ["expense_function_needed"]],
        [{ ...chosen, activity_region: null }, ["activity_region_needed"]],
        [
          { ...asOwed(money, owed, operating), expense_function: "management" },
          ["expense_answers_not_taken"],
        ],
        [
          goingTo(money, "other_income", income, operating),
          ["account_not_allowed"],
        ],
        [goingTo(money, "bank", owed, operating), ["account_not_allowed"]],
      ];

      for (const [choice, refusals] of asked) {
        expect(
          refusalsOf(await previewedMoney(db, org, choice)),
          JSON.stringify(choice),
        ).toStrictEqual(refusals);
      }

      const other = await secondCost(db, org);
      await settledMoney(db, org, asCost(money, other, operating));
      await retired(db, org, other);
      expect(
        refusalsOf(await previewedMoney(db, org, takingMoneyBack(money))),
      ).toStrictEqual([]);
      expect(refusalsOf(await previewedMoney(db, org, chosen))).toStrictEqual([
        JSON.stringify({ outcome: "stale" }),
      ]);
      await settledMoney(db, org, takingMoneyBack(money));
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      expect(
        refusalsOf(
          await previewedMoney(db, org, asCost(money, other, operating)),
        ),
      ).toStrictEqual(["account_retired"]);
    });

    it("books nothing on an account that is retired, and the list keeps the money", async () => {
      const { org, operating, money } = await unexplained(db);
      const other = await secondCost(db, org);
      await retired(db, org, other);
      expect(
        refusalsOf(
          await previewedMoney(db, org, asCost(money, other, operating)),
        ),
      ).toStrictEqual(["account_retired"]);
      await expect(waitingMoney(db, org)).resolves.toHaveLength(1);
    });

    it("answers a request that isn't one with an error, before it reads the books", async () => {
      const { org, operating, money, cost } = await unexplained(db);
      const chosen = asCost(money, cost, operating);

      for (const wrong of [
        null,
        [],
        "money",
        {},
        { money_id: money },
        { money_id: "1" },
        { money_id: money, take_back: false },
        { money_id: money, take_back: true, confirm: true },
        { money_id: money, confirm: "true" },
        { ...chosen, amount: 1 },
        { ...chosen, take_back: true },
        { ...chosen, role: "contribution_income" },
        { ...chosen, role: null },
        { ...chosen, account_id: "1" },
        { ...chosen, fund_id: "1" },
        { ...chosen, fund_id: { id: operating } },
        { ...chosen, expense_function: 1 },
        { ...chosen, expense_function: "m".repeat(101) },
        { ...chosen, treatment: "another_day" },
      ]) {
        await expect(
          codeOf("preview_settled_money", org, {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_money: wrong,
          }),
        ).resolves.toBe("22023");
        await expect(
          codeOf("settle_processor_money", org, {
            ...settlingMoney(org, chosen, { error: null }),
            p_money: wrong,
          }),
        ).resolves.toBe("22023");
      }

      for (const extra of [
        { p_review_sha256: "x" },
        { p_review_sha256: null },
        { p_command_id: null },
        { p_correlation_id: null },
      ]) {
        await expect(
          codeOf(
            "settle_processor_money",
            org,
            settlingMoney(org, chosen, { error: null }, extra),
          ),
        ).resolves.toBe("22023");
      }
    });

    it("needs a reason, and books only what was reviewed", async () => {
      const { org, operating, water, money, cost } = await unexplained(db);
      const asked = asCost(money, cost, operating);
      const preview = await previewedMoney(db, org, asked);

      const send = (extra: JsonObject) =>
        sendMoney(db, org, settlingMoney(org, asked, preview, extra));

      for (const reason of [null, "", " \n\t "]) {
        await expect(send({ p_reason: reason })).resolves.toStrictEqual({
          outcome: "invalid",
          reason: "reason_missing",
        });
      }

      await expect(send({ p_reason: "a".repeat(501) })).resolves.toStrictEqual({
        outcome: "invalid",
        reason: "reason_too_long",
      });
      await expect(
        send({ p_review_sha256: "0".repeat(64) }),
      ).resolves.toStrictEqual({ outcome: "stale" });
      await expect(
        sendMoney(
          db,
          org,
          settlingMoney(org, asCost(money, cost, water), preview),
        ),
      ).resolves.toStrictEqual({ outcome: "stale" });
      await expect(waitingMoney(db, org)).resolves.toHaveLength(1);
    });

    it("keeps one entry when the answer is lost and the movement no longer waits", async () => {
      const { org, operating, money, cost } = await unexplained(db);
      const asked = asCost(money, cost, operating);
      const before = await previewedMoney(db, org, asked);
      const tries = lostPosting(settlingMoney(org, asked, before));
      const saved = await sendMoney(db, org, tries.first);
      expect(saved).toMatchObject(APPLIED);
      const entry = await entryOf(db, org, "money_settled");

      await expect(previewedMoney(db, org, asked)).resolves.toMatchObject({
        outcome: "stale",
      });
      await expect(
        sendMoney(db, org, tries.retryOriginal()),
      ).resolves.toStrictEqual({
        ...saved,
        outcome: "exact_replay",
      });
      await expect(entryOf(db, org, "money_settled")).resolves.toBe(entry);
      await role(db, null);

      const result = await db.query(
        `SELECT e.id FROM ${ENTRIES} AS e
          JOIN ${INTENTS} AS i ON i.tenant_id=e.tenant_id AND i.id=e.posting_intent_id
          WHERE e.tenant_id=$1 AND i.source_event='money_settled'`,
        [org.tenant],
      );

      expect(result.rows).toEqual([{ id: entry }]);
    });

    it("expires an unused approval after another person settled the same movement and took it back", async () => {
      const { org, operating, money, cost } = await unexplained(db);
      const asked = asCost(money, cost, operating);

      const old = settlingMoney(
        org,
        asked,
        await previewedMoney(db, org, asked),
      );

      await settledMoney(db, org, asked);
      await settledMoney(db, org, takingMoneyBack(money));

      await expect(sendMoney(db, org, old)).resolves.toStrictEqual({
        outcome: "stale",
      });
      await expect(waitingMoney(db, org)).resolves.toHaveLength(1);
      await settledMoney(db, org, asked);
    });

    it("answers the same command the same way, and a changed one with a conflict", async () => {
      const { org, operating, water, money, cost } = await unexplained(db);
      const asked = asCost(money, cost, operating);

      const command = settlingMoney(
        org,
        asked,
        await previewedMoney(db, org, asked),
        { p_reason: `  ${REASON.replace(" ", " \n ")} ` },
      );

      const first = await sendMoney(db, org, command);
      expect(first).toMatchObject(APPLIED);

      const replayed = {
        ...first,
        outcome: "exact_replay",
      };

      await expect(sendMoney(db, org, command)).resolves.toStrictEqual(
        replayed,
      );
      await expect(
        sendMoney(db, org, {
          ...command,
          p_reason: REASON,
          p_correlation_id: randomUUID(),
          p_money: {
            ...asked,
            account_id: cost.toUpperCase(),
            fund_id: operating.toUpperCase(),
          },
        }),
      ).resolves.toStrictEqual(replayed);

      for (const changed of [
        { p_reason: "Another reason." },
        { p_review_sha256: "0".repeat(64) },
        { p_money: asCost(money, cost, water) },
        { p_money: { ...asked, activity_region: "outside_united_states" } },
        { p_money: takingMoneyBack(money) },
        { p_money: { ...asked, money_id: randomUUID() } },
      ]) {
        await expect(
          sendMoney(db, org, { ...command, ...changed }),
        ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
      }

      const back = takingMoneyBack(money);

      const undo = settlingMoney(
        org,
        back,
        await previewedMoney(db, org, back),
      );

      await expect(sendMoney(db, org, undo)).resolves.toMatchObject(APPLIED);
      await expect(sendMoney(db, org, undo)).resolves.toMatchObject({
        outcome: "exact_replay",
      });
      await expect(
        sendMoney(db, org, { ...undo, p_money: asked }),
      ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
    });

    it("dates money that comes late by the organization's rules for corrections", async () => {
      const { org, operating } = await payoutBooks(db);
      const cost = await costAccount(db, org);
      const months = [month(-3), month(-2), month(-1)];
      await confirmCorrections(db, org, EITHER);
      await softClose(db, org, ...months);
      await hardClose(db, org, ...months);
      await processorFor(db, org).counts(withoutAGift(GIVEN, -2500));
      const money = await onlyMoney(db, org);
      const asked = asCost(money, cost, operating);
      await expect(previewedMoney(db, org, asked)).resolves.toMatchObject({
        refusals: [],
        decision: { state: "choose", reason: "several_ways", treatment: null },
        money: { amount: -2500, happened_on: GIVEN, accounting_date: null },
        review_sha256: null,
      });
      const later = { ...asked, treatment: "first_open_month" };
      const release = await settledMoney(db, org, later);
      await expect(linesOfRelease(db, release)).resolves.toMatchObject([
        { on: month(0) },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("is never dated before the entry that it answers, when its month opens again", async () => {
      const { org, operating } = await payoutBooks(db);
      const cost = await costAccount(db, org);
      const months = [month(-3), month(-2), month(-1)];
      await softClose(db, org, ...months);
      await hardClose(db, org, ...months);
      await processorFor(db, org).counts(withoutAGift(GIVEN, -2500));
      const money = await onlyMoney(db, org);
      const asked = asCost(money, cost, operating);
      await settledMoney(db, org, asked);
      await settledMoney(db, org, takingMoneyBack(money));
      await expect(
        act(db, org, "reopen_to_soft_closed", month(-1)),
      ).resolves.toMatchObject(APPLIED);
      await expect(previewedMoney(db, org, asked)).resolves.toMatchObject({
        refusals: [],
        money: { happened_on: GIVEN, accounting_date: month(0) },
      });
      await settledMoney(db, org, asked);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("books nothing while the books wait for their check after a restore", async () => {
      const { org, operating, money, cost } = await unexplained(db);
      const asked = asCost(money, cost, operating);
      const before = await previewedMoney(db, org, asked);
      await expect(holdBooks(db, org)).resolves.toMatchObject({ ok: true });
      await expect(previewedMoney(db, org, asked)).resolves.toMatchObject({
        refusals: [],
        blocks: [{ cause: "period", reason: DUE }],
        review_sha256: null,
      });
      await expect(
        sendMoney(db, org, settlingMoney(org, asked, before)),
      ).resolves.toMatchObject({ outcome: "blocked", reason: DUE });
      await expect(waitingMoney(db, org)).resolves.toHaveLength(1);
    });

    it("keeps the reason, who booked it and what was reviewed in the release, the entry and the log", async () => {
      const { org, operating, money, cost } = await unexplained(db);
      const asked = asCost(money, cost, operating);
      const preview = await previewedMoney(db, org, asked);
      const first = await settledMoney(db, org, asked);
      const entry = await entryOf(db, org, "money_settled");
      await expect(sourceOf(db, org, entry)).resolves.toMatchObject({
        event: "money_settled",
        release_id: first,
        contribution_id: null,
        money: {
          money_id: money,
          kind: "movement",
          amount: -2500,
          settled_entry_id: null,
          undone_entry_id: null,
        },
      });
      const second = await settledMoney(db, org, takingMoneyBack(money));
      const back = await entryOf(db, org, "money_taken_back");
      await expect(sourceOf(db, org, entry)).resolves.toMatchObject({
        money: { settled_entry_id: null, undone_entry_id: back },
      });
      await expect(sourceOf(db, org, back)).resolves.toMatchObject({
        event: "money_taken_back",
        release_id: second,
        money: { settled_entry_id: entry, undone_entry_id: null },
      });

      const { data } = await callReleases(
        db,
        org.finance,
        "read_accounting_release",
        {
          p_tenant_id: org.tenant,
          p_legal_entity_id: org.entity,
          p_release_id: first,
        },
      );

      expect(data).toMatchObject({
        outcome: "found",
        holds: "money",
        review_sha256: moneyDigestOf(preview),
        reason: REASON,
        money: [{ money_id: money, event: "money_settled", amount: -2500 }],
      });
      await role(db, null);

      const { rows } = await db.query(
        `SELECT action, details ->> 'release_id' AS release, details ->> 'money_id' AS money
           FROM public.audit_logs
          WHERE tenant_id = $1 AND action LIKE 'accounting_money_%'
          ORDER BY details ->> 'sequence'`,
        [org.tenant],
      );

      expect(rows).toStrictEqual([
        { action: "accounting_money_settled", release: first, money },
        { action: "accounting_money_taken_back", release: second, money },
      ]);
    });

    describe("the migration", () => {
      const stack = filesFrom(MONEY_MIGRATION);
      const up = stack.map(sqlOf).join("\n");

      const down = undoing(stack).map(sqlOf).join("\n");

      it("goes back and forward while the books hold nothing", async () => {
        await role(db, null);
        const now = await ledgerDefinitions(db);
        await db.query(down);
        const before = JSON.stringify(await ledgerDefinitions(db));
        expect(before).toContain("accounting_opening_dispute_parts");
        expect(before).not.toMatch(
          /accounting_money_|\bmoney_id\b|money_settled|settled_by_hand/u,
        );
        await db.query(up);
        await expect(ledgerDefinitions(db)).resolves.toStrictEqual(now);
        const { org, operating, money, cost } = await unexplained(db);
        await settledMoney(db, org, asCost(money, cost, operating));
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      });

      it("refuses to go back, or forward, once the books hold an entry", async () => {
        const { org, operating, money, cost } = await unexplained(db);
        await settledMoney(db, org, asCost(money, cost, operating));
        await role(db, null);

        for (const sql of [down, up]) {
          await db.query("SAVEPOINT tried");
          await expect(attempt(db, sql)).resolves.toMatchObject({
            ok: false,
            code: "23514",
          });
          await db.query("ROLLBACK TO SAVEPOINT tried");
        }
      });
    });
  },
);
