import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ENTRY } from "../../../../packages/api/src/admin/accounting/entries";
import { entryDetailAnswerSchema } from "../../../../packages/api/src/admin/accounting/entries-answer";
import { REVIEW } from "../../../../packages/api/src/admin/accounting/refund-releases";
import { refundReviewAnswerSchema } from "../../../../packages/api/src/admin/accounting/refund-releases-answer";
import { GET as GET_RELEASE } from "../../../../packages/api/src/admin/accounting/release";
import { GET as GET_RELEASES } from "../../../../packages/api/src/admin/accounting/releases";
import {
  releaseCreatedSchema,
  releaseDetailAnswerSchema,
  releaseListAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/releases-answer";
import {
  GET,
  POST,
  PREVIEW,
} from "../../../../packages/api/src/admin/accounting/settle-money";
import {
  MONEY_CHANGED,
  MONEY_NOT_POSTED,
  moneyPreviewAnswerSchema,
  moneyToSettleAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/settle-money-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import {
  callReleases,
  settle,
  storedReleases,
} from "../issue-1041/accounting-release-harness";
import {
  dayIn,
  releaseRefunds,
  withoutTheRight,
} from "../issue-1091/refunds-harness";
import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { callEntries } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import { ARRIVED, payoutBooks, processorFor } from "./payouts-harness";
import {
  MONEY_CALLS,
  aboveTheGift,
  callMoney,
  costAccount,
  excessOf,
  wentBack,
  withoutAGift,
} from "./settle-money-harness";

const ACCOUNTING = "https://admin.example.test/api/admin/accounting";

const ROUTE = `${ACCOUNTING}/settle-money`;

const NOT_YOURS = { code: "not_permitted_or_not_found" };

const MONEY: ReadonlySet<string> = new Set(MONEY_CALLS);

const RETURNED = dayIn(-1, 27);

const chosen = (
  moneyId: string,
  role: string,
  accountId: string,
  fundId: string | null,
  extra: JsonObject = {},
): JsonObject => ({
  moneyId,
  treatment: null,
  role,
  accountId,
  fundId,
  expenseFunction: null,
  activityRegion: null,
  ...extra,
});

const asCost = (moneyId: string, accountId: string, fundId: string) =>
  chosen(moneyId, "expense", accountId, fundId, {
    expenseFunction: "management",
    activityRegion: "united_states",
  });

const takenBack = (moneyId: string): JsonObject => ({
  moneyId,
  treatment: null,
  takeBack: true,
});

describe.skipIf(!ADMIN_URL)(
  "AL-3702: money that no gift explains, through the routes and the services",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;
    let signedIn: Staff | null = null;

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => {
          if (MONEY.has(name)) {
            return await callMoney(db, who, name, args);
          }

          return await (
            name === "read_accounting_entry" ? callEntries : callReleases
          )(db, who, name, args);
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

    const reading = (address: string) =>
      new NextRequest(address, { headers: caller.headers() });

    const sending = async (
      handler: typeof POST,
      address: string,
      body: JsonObject,
    ) =>
      await handler(
        new NextRequest(address, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const checking = async (money: JsonObject, extra: JsonObject = {}) =>
      await sending(PREVIEW, `${ROUTE}/preview`, { money, ...extra });

    const posting = async (body: JsonObject) =>
      await sending(POST, ROUTE, body);

    const listed = async () => {
      const response = await GET(reading(ROUTE));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = moneyToSettleAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a list, not ${body.state}`);
      }

      return body.found;
    };

    const checked = async (money: JsonObject) => {
      const response = await checking(money);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = moneyPreviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a preview, not ${body.state}`);
      }

      return body.preview;
    };

    const commandOf = (
      money: JsonObject,
      previewSha256: string | null,
      extra: JsonObject = {},
    ): JsonObject => ({
      money,
      previewSha256,
      reason: "The provider's letter says what it was.",
      commandId: randomUUID(),
      ...extra,
    });

    const posted = async (money: JsonObject) => {
      const { previewSha256 } = await checked(money);
      const command = commandOf(money, previewSha256);
      const response = await posting(command);
      expect(response.status).toBe(200);
      const made = releaseCreatedSchema.parse(await response.json());
      await settle(db);

      return { command, made };
    };

    const releaseOf = async (releaseId: string) => {
      const response = await GET_RELEASE(
        reading(`${ACCOUNTING}/releases/release?releaseId=${releaseId}`),
      );

      const body = releaseDetailAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a release, not ${body.state}`);
      }

      return body.release;
    };

    const newestReleases = async () => {
      const response = await GET_RELEASES(reading(`${ACCOUNTING}/releases`));
      const body = releaseListAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected the releases, not ${body.state}`);
      }

      return body.list.releases;
    };

    const entryOf = async (entryId: string) => {
      const response = await ENTRY(
        reading(`${ACCOUNTING}/entries/${entryId}`),
        { params: Promise.resolve({ entryId }) },
      );

      return entryDetailAnswerSchema.parse(await response.json()).entry;
    };

    const refundsNow = async () => {
      const response = await sending(
        REVIEW,
        `${ACCOUNTING}/releases/refunds/review`,
        { periodStart: null, after: null, refunds: [] },
      );

      const body = refundReviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a review, not ${body.state}`);
      }

      return body.review;
    };

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const waitsForAPerson = async () => {
      const books = await payoutBooks(db);
      const dispute = await aboveTheGift(db, books);
      const account = await costAccount(db, books.org);

      return { ...books, ...dispute, account };
    };

    const withAnExcess = async (
      run: (
        waiting: Awaited<ReturnType<typeof waitsForAPerson>> & {
          moneyId: string;
        },
      ) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const waiting = await waitsForAPerson();
        signIn(waiting.org.finance);
        const [first] = (await listed()).decide.rows;
        await run({ ...waiting, moneyId: first?.moneyId ?? "" });
      });
    };

    it("lists it, checks what finance chose, posts it once and reads it back", async () => {
      await withAnExcess(async ({ org, gift, operating, account, moneyId }) => {
        const before = await listed();

        expect(before).toMatchObject({
          legalEntityId: org.entity,
          canSettle: true,
          open: { count: 0, rows: [] },
          settled: { count: 0, rows: [] },
          heldBack: [],
        });
        expect(before.decide).toStrictEqual({
          count: 1,
          rows: [
            {
              moneyId,
              kind: "excess",
              amount: -4000,
              class: null,
              category: null,
              contributionId: gift.stage.donation,
              happenedOn: ARRIVED,
              recordedOn: before.decide.rows[0]?.recordedOn,
              roles: ["expense", "other_asset"],
              funds: null,
              fundIsFixed: false,
              confirm: false,
              reason: null,
              inTheWay: null,
              belongsTo: null,
            },
          ],
          waiting: 0,
        });

        const money = asCost(moneyId, account, operating);
        const preview = await checked(money);
        expect(preview).toMatchObject({
          legalEntityId: org.entity,
          refusals: [],
          blocks: [],
          money: {
            moneyId,
            event: "money_settled",
            kind: "excess",
            amount: -4000,
            class: null,
            happenedOn: ARRIVED,
            accountingDate: ARRIVED,
          },
          decision: { state: "ready" },
        });
        expect(preview.previewSha256).toMatch(/^[0-9a-f]{64}$/u);
        expect(
          preview.recorded.map(({ side, accountRole, fundName, amount }) => [
            side,
            accountRole,
            fundName,
            amount,
          ]),
        ).toStrictEqual([
          ["debit", "expense", "R1a fund", 4000],
          ["credit", "processor_clearing", "R1a fund", 4000],
        ]);

        const { command, made } = await posted(money);
        expect(made).toMatchObject({
          outcome: "applied",
          legalEntityId: org.entity,
        });

        const stored = await storedReleases(db, org.tenant);
        await expect((await posting(command)).json()).resolves.toEqual({
          ...made,
          outcome: "exact_replay",
        });
        await expect(storedReleases(db, org.tenant)).resolves.toEqual(stored);

        const release = await releaseOf(made.releaseId);
        expect(release).toMatchObject({
          holds: "money",
          giftCount: 1,
          amount: 4000,
          mappingVersion: null,
          refundTotals: null,
          costTotals: null,
          payoutTotals: null,
          gifts: [],
          refunds: [],
          money: [
            {
              moneyId,
              event: "money_settled",
              kind: "excess",
              amount: -4000,
              settledEntryId: null,
              dates: { happenedOn: ARRIVED, accountingDate: ARRIVED },
            },
          ],
        });
        expect((await newestReleases())[0]).toMatchObject({
          id: made.releaseId,
          holds: "money",
        });

        const entryId = release.money[0]?.entryId ?? "";
        await expect(entryOf(entryId)).resolves.toMatchObject({
          entryId,
          origin: "source_fact",
          source: {
            event: "money_settled",
            contributionId: gift.stage.donation,
            releaseId: made.releaseId,
            money: {
              moneyId,
              kind: "excess",
              amount: -4000,
              class: null,
              settledEntryId: null,
              undoneEntryId: null,
            },
            dates: { happenedOn: ARRIVED },
          },
        });

        const after = await listed();
        expect(after.decide).toStrictEqual({ count: 0, rows: [], waiting: 0 });
        expect(after.settled).toMatchObject({
          count: 1,
          toTakeBack: 0,
          rows: [
            {
              moneyId,
              event: "money_settled",
              amount: -4000,
              entryId,
              entryDate: ARRIVED,
              reason: command.reason,
              account: { accountRole: "expense" },
              state: "stands",
            },
          ],
        });
      });
    });

    it("takes it back by the same entry the other way round, and asks again", async () => {
      await withAnExcess(async ({ operating, account, moneyId }) => {
        const money = asCost(moneyId, account, operating);
        const first = await releaseOf((await posted(money)).made.releaseId);
        const settledEntryId = first.money[0]?.entryId ?? "";

        await expect(checked(takenBack(moneyId))).resolves.toMatchObject({
          refusals: [],
          money: { event: "money_taken_back", amount: 4000 },
        });

        const { made } = await posted(takenBack(moneyId));
        const undone = await releaseOf(made.releaseId);
        expect(undone.money).toMatchObject([
          { event: "money_taken_back", moneyId, settledEntryId },
        ]);

        const undoneEntryId = undone.money[0]?.entryId ?? "";
        await expect(entryOf(settledEntryId)).resolves.toMatchObject({
          source: { money: { settledEntryId: null, undoneEntryId } },
        });
        await expect(entryOf(undoneEntryId)).resolves.toMatchObject({
          source: {
            event: "money_taken_back",
            money: { settledEntryId, undoneEntryId: null },
          },
        });

        const now = await listed();
        expect(now.decide.rows).toMatchObject([{ moneyId, amount: -4000 }]);
        expect(
          now.settled.rows.map(({ event, state }) => [event, state]),
        ).toStrictEqual([
          ["money_taken_back", "answers"],
          ["money_settled", "taken_back"],
        ]);

        await posted(money);
        await expect(listed()).resolves.toMatchObject({
          decide: { count: 0 },
          settled: { count: 3 },
        });
      });
    });

    it("names the Funds of the opening that a payment nobody posted can come from", async () => {
      await inTx(db, async () => {
        const { org, water, meals, teachers, payment } = await wentBack(
          db,
          { water: 8000, meals: 9000 },
          { water: 2000, teachers: 3000 },
        );

        const account = await costAccount(db, org);
        signIn(org.finance);
        const { decide } = await listed();
        expect(decide).toMatchObject({
          count: 1,
          rows: [
            {
              kind: "unposted",
              class: "refund",
              amount: -5000,
              contributionId: payment.stage.donation,
              fundIsFixed: false,
            },
          ],
        });
        expect(new Set(decide.rows[0]?.funds)).toStrictEqual(
          new Set([
            { fundId: water, fundName: "Clean water", amount: 8000 },
            { fundId: meals, fundName: "School meals", amount: 9000 },
          ]),
        );
        const moneyId = decide.rows[0]?.moneyId ?? "";
        await expect(
          checked(asCost(moneyId, account, teachers)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "fund_not_in_the_opening", fundId: teachers }],
        });
      });
    });

    it("tells a release of refunds what comes back with a dispute that was won after all", async () => {
      await withAnExcess(
        async ({ org, gift, dispute, operating, account, moneyId }) => {
          await posted(asCost(moneyId, account, operating));
          await disputeTold(db, org, gift, {
            status: "won",
            cents: 10_000,
            on: RETURNED,
            id: dispute,
          });

          const { refunds } = await refundsNow();
          expect(refunds).toMatchObject([
            {
              event: "dispute_won_after_loss",
              state: "in",
              dispute: {
                comesBack: {
                  moneyId: await excessOf(db, dispute, 3),
                  amount: 4000,
                },
              },
            },
          ]);

          await releaseRefunds(db, org);
          const [newest] = await newestReleases();
          expect(newest).toMatchObject({ holds: "money", amount: 4000 });
          await expect(releaseOf(newest?.id ?? "")).resolves.toMatchObject({
            money: [{ event: "money_returned", amount: 4000 }],
          });
          await expect(listed()).resolves.toMatchObject({
            decide: { count: 0 },
            settled: {
              rows: [
                { event: "money_returned", state: "returned" },
                { event: "money_settled", state: "came_back" },
              ],
            },
          });
        },
      );
    });

    it("shows an open dispute by Fund and what the provider holds back, and books money that came in", async () => {
      await inTx(db, async () => {
        const books = await payoutBooks(db);
        const { org, water, operating } = books;
        await aboveTheGift(db, books, "needs_response");

        const { id: income } = await accountFor(db, org, "other_income");
        const day = `${month(-1).slice(0, 8)}18`;

        await processorFor(db, org).counts(
          withoutAGift(day, 2500),
          withoutAGift(
            day,
            -900,
            {
              type: "reserved_funds",
              reporting_category: "risk_reserved_funds",
            },
            1,
          ),
        );
        signIn(org.finance);

        const { decide, open, heldBack } = await listed();
        expect(open).toMatchObject({
          count: 1,
          rows: [
            {
              openedOn: ARRIVED,
              funds: [{ fundId: water, fundName: "Clean water", amount: 6000 }],
              aboveTheGift: 4000,
            },
          ],
        });
        expect(heldBack).toStrictEqual([{ class: "reserve", amount: 900 }]);
        expect(decide.rows).toMatchObject([
          {
            kind: "movement",
            amount: 2500,
            contributionId: null,
            roles: ["other_income", "other_liability"],
          },
        ]);

        const { made } = await posted(
          chosen(
            decide.rows[0]?.moneyId ?? "",
            "other_income",
            income,
            operating,
          ),
        );

        const { recorded } = await releaseOf(made.releaseId);
        expect(
          recorded.map(({ side, accountRole, amount }) => [
            side,
            accountRole,
            amount,
          ]),
        ).toStrictEqual([
          ["debit", "processor_clearing", 2500],
          ["credit", "other_income", 2500],
        ]);
      });
    });

    it("says every reason why it can't be booked, and gives no fingerprint for it", async () => {
      await withAnExcess(async ({ operating, account, moneyId }) => {
        const stranger = randomUUID();

        await expect(
          checked(chosen(moneyId, "expense", account, stranger)),
        ).resolves.toMatchObject({
          refusals: [
            { reason: "expense_function_needed", fundId: null, until: null },
            { reason: "activity_region_needed", fundId: null, until: null },
            { reason: "fund_unknown", fundId: stranger, until: null },
          ],
          recorded: [],
          previewSha256: null,
        });

        const money = asCost(moneyId, account, operating);
        await posted(money);
        const late = await checking(money);
        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "stale",
          error: MONEY_CHANGED,
        });
      });
    });

    it("refuses with a code and plain words, and stores nothing", async () => {
      await withAnExcess(async ({ org, operating, account, moneyId }) => {
        const money = asCost(moneyId, account, operating);
        const { previewSha256 } = await checked(money);
        const before = await storedReleases(db, org.tenant);

        for (const [extra, status, code, words] of [
          [{ previewSha256: "a".repeat(64) }, 409, "stale", MONEY_CHANGED],
          [
            { reason: " " },
            422,
            "reason_missing",
            MONEY_NOT_POSTED.reason_missing,
          ],
          [
            { reason: "a".repeat(501) },
            422,
            "reason_too_long",
            MONEY_NOT_POSTED.reason_too_long,
          ],
          [
            { money: chosen(moneyId, "expense", account, operating) },
            422,
            "money_refused",
            MONEY_NOT_POSTED.money_refused,
          ],
          [{ money: takenBack(moneyId) }, 404, NOT_YOURS.code, null],
          [
            { money: asCost(randomUUID(), account, operating) },
            404,
            NOT_YOURS.code,
            null,
          ],
          [
            { money: { ...money, role: "contribution_income" } },
            400,
            "invalid",
            null,
          ],
          [{ money: { ...money, amount: 4000 } }, 400, "invalid", null],
          [{ money: { ...money, takeBack: true } }, 400, "invalid", null],
          [{ money: { ...money, treatment: "by_hand" } }, 400, "invalid", null],
          [
            { money: { moneyId, treatment: null, confirm: false } },
            400,
            "invalid",
            null,
          ],
          [{ previewSha256: null }, 400, "invalid", null],
          [{ surprise: true }, 404, NOT_YOURS.code, null],
        ] satisfies [JsonObject, number, string, string | null][]) {
          const response = await posting(
            commandOf(money, previewSha256, extra),
          );

          expect(response.status, JSON.stringify(extra)).toBe(status);
          await expect(response.json()).resolves.toMatchObject(
            words === null ? { code } : { code, error: words },
          );
        }

        await expect(storedReleases(db, org.tenant)).resolves.toEqual(before);
        await expect(listed()).resolves.toMatchObject({
          decide: { count: 1 },
          settled: { count: 0 },
        });
      });
    });

    it("answers for another organization as if its money did not exist", async () => {
      await withAnExcess(async (mine) => {
        const theirs = await waitsForAPerson();
        signIn(theirs.org.finance);
        const [first] = (await listed()).decide.rows;

        const money = asCost(
          first?.moneyId ?? "",
          theirs.account,
          theirs.operating,
        );

        const { previewSha256 } = await checked(money);
        signIn(mine.org.finance);

        for (const response of [
          await GET(reading(`${ROUTE}?legalEntityId=${theirs.org.entity}`)),
          await checking(money),
          await checking(money, { legalEntityId: theirs.org.entity }),
          await posting(commandOf(money, previewSha256)),
          await posting(
            commandOf(money, previewSha256, {
              legalEntityId: theirs.org.entity,
            }),
          ),
        ]) {
          expect(response.status).toBe(404);
          await expect(response.json()).resolves.toMatchObject(NOT_YOURS);
        }

        expect((await listed()).decide.rows).toMatchObject([
          { moneyId: mine.moneyId },
        ]);
      });
    });

    it("shows it to whoever may see the books, and lets only a person who may set them up post it", async () => {
      await withAnExcess(async ({ org, operating, account, moneyId }) => {
        const money = asCost(moneyId, account, operating);
        const { previewSha256 } = await checked(money);
        const command = commandOf(money, previewSha256);
        signIn(org.finance, "development");

        for (const response of [
          await GET(reading(ROUTE)),
          await checking(money),
          await posting(command),
        ]) {
          expect(response.status).toBe(403);
        }

        signIn(org.finance);
        await withoutTheRight(db, "staff_finance", "accounting.manage_setup");
        await expect(listed()).resolves.toMatchObject({
          canSettle: false,
          decide: { count: 1 },
        });

        for (const response of [
          await checking(money),
          await posting(command),
        ]) {
          expect(response.status).toBe(404);
          await expect(response.json()).resolves.toMatchObject(NOT_YOURS);
        }

        await expect(listed()).resolves.toMatchObject({
          settled: { count: 0 },
        });
      });
    });
  },
);
