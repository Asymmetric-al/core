import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  GET as GET_DESTINATIONS,
  POST as LINK,
} from "../../../../packages/api/src/admin/accounting/payout-destinations";
import {
  DESTINATION_CHANGED,
  DESTINATION_REFUSED,
  destinationLinkedSchema,
  payoutDestinationsAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/payout-destinations-answer";
import type { PayoutDestinations } from "../../../../packages/api/src/admin/accounting/payout-destinations-answer";
import {
  POST,
  REVIEW,
} from "../../../../packages/api/src/admin/accounting/payout-releases";
import {
  PAYOUTS_CHANGED,
  payoutReviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/payout-releases-answer";
import type { PayoutReview } from "../../../../packages/api/src/admin/accounting/payout-releases-answer";
import { GET as GET_RELEASE } from "../../../../packages/api/src/admin/accounting/release";
import {
  RELEASE_REFUSED,
  releaseCreatedSchema,
  releaseDetailAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/releases-answer";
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
import { addAccount } from "../issue-1086/bank-evidence-harness";
import { giftOn, withoutTheRight } from "../issue-1091/refunds-harness";
import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  ARRIVED,
  DESTINATION,
  DESTINATION_CALLS,
  GIVEN,
  LEFT,
  bookedMovements,
  bookedSteps,
  callDestinations,
  chargeOf,
  checking,
  link,
  onePayout,
  paidOn,
  payoutBooks,
  processorFor,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";

const ACCOUNTING = "https://admin.example.test/api/admin/accounting";

const ROUTE = `${ACCOUNTING}/releases`;

const DESTINATIONS = `${ACCOUNTING}/payout-destinations`;

const NOT_YOURS = { code: "not_permitted_or_not_found" };

const TO_BANKS: ReadonlySet<string> = new Set(DESTINATION_CALLS);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the payouts through the routes and the services",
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
        async (name, args) =>
          await (TO_BANKS.has(name) ? callDestinations : callReleases)(
            db,
            who,
            name,
            args,
          ),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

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

    const asking = async (extra: JsonObject = {}) =>
      await sending(REVIEW, `${ROUTE}/payouts/review`, {
        monthStart: null,
        after: null,
        treatment: null,
        ...extra,
      });

    const post = async (body: JsonObject) =>
      await sending(POST, `${ROUTE}/payouts`, body);

    const asksDestinations = async (entity?: string) =>
      await GET_DESTINATIONS(
        new NextRequest(
          entity ? `${DESTINATIONS}?legalEntityId=${entity}` : DESTINATIONS,
          { headers: caller.headers() },
        ),
      );

    const links = async (body: JsonObject) =>
      await sending(LINK, DESTINATIONS, body);

    const reviewed = async (extra: JsonObject = {}) => {
      const response = await asking(extra);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = payoutReviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a review, not ${body.state}`);
      }

      return body.review;
    };

    const destinations = async () => {
      const response = await asksDestinations();
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = payoutDestinationsAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected the destinations, not ${body.state}`);
      }

      return body.found;
    };

    const releasing = (
      review: PayoutReview,
      extra: JsonObject = {},
    ): JsonObject => ({
      legalEntityId: review.legalEntityId,
      factIds: review.payouts
        .filter(({ state }) => state === "in")
        .map(({ factId }) => factId),
      treatment: review.decision?.treatment ?? null,
      reviewSha256: review.reviewSha256,
      reason: "All checked.",
      commandId: randomUUID(),
      ...extra,
    });

    const linking = (
      { legalEntityId, destinations: [first] }: PayoutDestinations,
      bankAccountId: string | null,
      extra: JsonObject = {},
    ): JsonObject => ({
      legalEntityId,
      settlementAccountId: first?.settlementAccountId ?? null,
      destinationId: first?.destinationId ?? null,
      bankAccountId,
      reason: "The last four digits are the same.",
      expectedRevision: first?.revision ?? null,
      commandId: randomUUID(),
      ...extra,
    });

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const paidTo = async (books: PayoutBooks) => {
      const { paid } = await onePayout(db, books);
      const { bank } = await checking(db, books.org);
      await bookedMovements(db, books.org);

      return { ...books, paid, bank };
    };

    const withAPayout = async (
      run: (paid: Awaited<ReturnType<typeof paidTo>>) => Promise<void>,
      { linked = true } = {},
    ) => {
      await inTx(db, async () => {
        const paid = await paidTo(await payoutBooks(db));

        if (linked) {
          await link(db, paid.org, paid.bank);
        }

        signIn(paid.org.finance);
        await run(paid);
      });
    };

    it("reads both steps of a payout with their days, their funds and the bank account, and without a donor", async () => {
      await withAPayout(async ({ org, paid, own }) => {
        const review = await reviewed();
        expect(review).toMatchObject({
          legalEntityId: org.entity,
          monthStart: month(-1),
          mayRelease: true,
          limit: 100,
          blocks: [],
          stoppedBy: null,
          months: [{ monthStart: month(-1), state: "open", payouts: 2 }],
          payouts: [
            {
              payoutId: paid.id,
              event: "payout_left",
              amount: 9700,
              fromTheOpening: null,
              state: "in",
              reason: null,
              waits: [],
              bank: null,
              happenedOn: LEFT,
              accountingDate: LEFT,
            },
            {
              payoutId: paid.id,
              event: "payout_arrived",
              amount: 9700,
              state: "in",
              reason: null,
              waits: [],
              bank: { label: "Checking" },
              happenedOn: ARRIVED,
              accountingDate: ARRIVED,
            },
          ],
        });

        for (const { shares } of review.payouts) {
          expect(
            Object.fromEntries(
              shares.map(({ fundName, amount }) => [fundName, amount]),
            ),
          ).toStrictEqual({ "Clean water": 6000, [own]: 3700 });
        }

        expect(new Set(review.payouts.flatMap(Object.keys))).toEqual(
          new Set([
            "factId",
            "payoutId",
            "event",
            "amount",
            "fromTheOpening",
            "byBalance",
            "reversesPayoutId",
            "failureCode",
            "state",
            "reason",
            "waits",
            "shares",
            "byHand",
            "bank",
            "reconciledUntil",
            "happenedOn",
            "recordedOn",
            "accountingDate",
          ]),
        );
      });
    });

    it("says what a payout that names no gifts waits for, and then how it is shared", async () => {
      await inTx(db, async () => {
        const { org, water } = await payoutBooks(db);

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 10_000, fund: water },
        ]);

        const processor = processorFor(db, org);
        const charge = chargeOf(gift, GIVEN, 10_000, 300);
        await processor.counts(charge);

        const byHand = paidOn(LEFT, ARRIVED, 4000, {
          automatic: false,
          reconciliation_status: "not_applicable",
          status: "in_transit",
        });

        await processor.pays(byHand, []);
        signIn(org.finance);

        await expect(reviewed()).resolves.toMatchObject({
          payouts: [
            {
              payoutId: byHand.id,
              state: "waits",
              reason: "movements_waiting",
              byBalance: { held: null, rule: null },
              waits: [{ reason: "gift_not_released", count: 1, amount: 9700 }],
              shares: [],
            },
          ],
        });
        await bookedMovements(db, org);
        await expect(reviewed()).resolves.toMatchObject({
          payouts: [
            {
              payoutId: byHand.id,
              state: "in",
              reason: null,
              byBalance: { held: 9700, rule: "shared" },
              waits: [],
              shares: [{ fundName: "Clean water", amount: 4000 }],
            },
          ],
        });
        await processor.says(byHand, {
          failure_balance_transaction: charge.id,
        });
        await expect(reviewed()).resolves.toMatchObject({
          payouts: [
            {
              payoutId: byHand.id,
              state: "waits",
              reason: "movements_waiting",
              byBalance: { held: null, rule: null },
              shares: [],
            },
          ],
        });
      });
    });

    it("releases, answers a repeat once, and reads the release back", async () => {
      await withAPayout(async ({ org, paid }) => {
        const review = await reviewed();
        const command = releasing(review);
        const response = await post(command);
        expect(response.status).toBe(200);
        const made = releaseCreatedSchema.parse(await response.json());
        expect(made).toMatchObject({ outcome: "applied" });
        await settle(db);

        const stored = await storedReleases(db, org.tenant);
        const again = await post(command);
        await expect(again.json()).resolves.toEqual({
          ...made,
          outcome: "exact_replay",
        });
        await expect(storedReleases(db, org.tenant)).resolves.toEqual(stored);

        const one = releaseDetailAnswerSchema.parse(
          await (
            await GET_RELEASE(
              new NextRequest(`${ROUTE}/release?releaseId=${made.releaseId}`, {
                headers: caller.headers(),
              }),
            )
          ).json(),
        );

        expect(one).toMatchObject({
          state: "found",
          release: {
            holds: "payouts",
            mappingVersion: null,
            costTotals: null,
            refundTotals: null,
            payoutTotals: {
              left: { payouts: 1, amount: 9700 },
              arrived: { payouts: 1, amount: 9700 },
              returned: { payouts: 0, amount: 0 },
            },
            gifts: [],
            refunds: [],
            costs: [],
            payouts: [
              {
                payoutId: paid.id,
                event: "payout_left",
                amount: 9700,
                dates: { happenedOn: LEFT, accountingDate: LEFT },
              },
              {
                payoutId: paid.id,
                event: "payout_arrived",
                amount: 9700,
                dates: { happenedOn: ARRIVED, accountingDate: ARRIVED },
              },
            ],
          },
        });
        await expect(reviewed()).resolves.toMatchObject({ payouts: [] });
      });
    });

    it("refuses with a code and plain words, and stores nothing", async () => {
      await withAPayout(async ({ org }) => {
        const review = await reviewed();
        const before = await storedReleases(db, org.tenant);
        const steps = await bookedSteps(db, org);
        const factId = review.payouts[0]?.factId ?? "";

        for (const [extra, status, code, words] of [
          [{ reviewSha256: "a".repeat(64) }, 409, "stale", PAYOUTS_CHANGED],
          [
            { reason: " " },
            422,
            "reason_missing",
            RELEASE_REFUSED.reason_missing,
          ],
          [{ factIds: [] }, 400, "invalid", null],
          [{ factIds: [factId, factId] }, 400, "invalid", null],
          [{ factIds: ["not-an-id"] }, 400, "invalid", null],
          [{ treatment: "by_hand" }, 400, "invalid", null],
          [{ factIds: [randomUUID()] }, 404, NOT_YOURS.code, null],
          [{ surprise: true }, 404, NOT_YOURS.code, null],
        ] satisfies [JsonObject, number, string, string | null][]) {
          const response = await post(releasing(review, extra));
          expect(response.status, JSON.stringify(extra)).toBe(status);
          await expect(response.json()).resolves.toMatchObject(
            words === null ? { code } : { code, error: words },
          );
        }

        await expect(storedReleases(db, org.tenant)).resolves.toEqual(before);
        await expect(bookedSteps(db, org)).resolves.toStrictEqual(steps);
      });
    });

    it("answers for another organization as if its payout did not exist", async () => {
      await withAPayout(async (mine) => {
        const theirs = await paidTo(await payoutBooks(db));
        await link(db, theirs.org, theirs.bank);
        signIn(theirs.org.finance);
        const foreign = await reviewed();
        const command = releasing(foreign);
        const factId = foreign.payouts[0]?.factId ?? "";
        const foreignBanks = await destinations();

        signIn(mine.org.finance);
        const own = await reviewed();
        const banks = await destinations();
        const before = await storedReleases(db, theirs.org.tenant);

        for (const response of [
          await asking({ legalEntityId: theirs.org.entity }),
          await post(command),
          await post(releasing(own, { factIds: [factId] })),
          await asksDestinations(theirs.org.entity),
          await links(linking(foreignBanks, null)),
          await links(linking(banks, theirs.bank)),
          await links(
            linking(banks, null, {
              settlementAccountId:
                foreignBanks.destinations[0]?.settlementAccountId ?? null,
            }),
          ),
        ]) {
          expect(response.status).toBe(404);
          await expect(response.json()).resolves.toMatchObject(NOT_YOURS);
        }

        await expect(reviewed({ after: factId })).resolves.toEqual(own);
        await expect(destinations()).resolves.toEqual(banks);
        await expect(storedReleases(db, theirs.org.tenant)).resolves.toEqual(
          before,
        );
      });
    });

    it("shows the payouts to a person who may see but not release them, and refuses their release", async () => {
      await withAPayout(async ({ org }) => {
        const command = releasing(await reviewed());
        const before = await storedReleases(db, org.tenant);
        await withoutTheRight(db, "staff_finance", "accounting.release");
        await expect(reviewed()).resolves.toMatchObject({ mayRelease: false });
        const response = await post(command);
        expect(response.status).toBe(404);
        await expect(response.json()).resolves.toMatchObject(NOT_YOURS);
        await expect(storedReleases(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("lets no one without the right in, before the database is asked", async () => {
      await withAPayout(async ({ org, bank }) => {
        const command = releasing(await reviewed());
        const change = linking(await destinations(), bank);
        const before = await storedReleases(db, org.tenant);
        signIn(org.finance, "development");

        for (const response of [
          await asking(),
          await post(command),
          await asksDestinations(),
          await links(change),
        ]) {
          expect(response.status).toBe(403);
        }

        await expect(storedReleases(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("keeps an arrival waiting until a person says which bank account it is, then lets it in", async () => {
      await withAPayout(
        async ({ org, bank, paid }) => {
          await expect(reviewed()).resolves.toMatchObject({
            payouts: [
              { event: "payout_left", state: "in" },
              {
                event: "payout_arrived",
                state: "waits",
                reason: "destination_not_linked",
              },
            ],
          });

          const before = await destinations();
          expect(before).toMatchObject({
            legalEntityId: org.entity,
            mayChange: true,
            destinations: [
              {
                destinationId: DESTINATION,
                payouts: 1,
                lastPayout: {
                  payoutId: paid.id,
                  amount: 9700,
                  currency: "usd",
                  arrivalDate: ARRIVED,
                },
                revision: 0,
                bankAccountId: null,
                problem: "destination_not_linked",
              },
            ],
            bankAccounts: [{ bankAccountId: bank, label: "Checking" }],
          });

          const command = linking(before, bank);
          const response = await links(command);
          expect(response.status).toBe(200);

          const linked = destinationLinkedSchema.parse(await response.json());
          expect(linked).toStrictEqual({
            outcome: "applied",
            legalEntityId: org.entity,
            revision: 1,
          });
          const again = await links(command);
          await expect(again.json()).resolves.toStrictEqual({
            ...linked,
            outcome: "exact_replay",
          });
          await expect(destinations()).resolves.toMatchObject({
            destinations: [{ revision: 1, bankAccountId: bank, problem: null }],
          });
          await expect(reviewed()).resolves.toMatchObject({
            payouts: [
              { event: "payout_left", state: "in" },
              { event: "payout_arrived", state: "in", reason: null },
            ],
          });
        },
        { linked: false },
      );
    });

    it("refuses a wrong bank account with a code and plain words, and keeps what was said before", async () => {
      await withAPayout(async ({ org, bank }) => {
        const euros = await addAccount(db, org, {
          p_label: "Euro account",
          p_currency: "eur",
        });

        const now = await destinations();

        for (const [account, extra, status, code, words] of [
          [null, { expectedRevision: 0 }, 409, "stale", DESTINATION_CHANGED],
          [
            bank,
            {},
            422,
            "nothing_changes",
            DESTINATION_REFUSED.nothing_changes,
          ],
          [
            euros,
            {},
            422,
            "currency_not_supported",
            DESTINATION_REFUSED.currency_not_supported,
          ],
          [
            null,
            { reason: " " },
            422,
            "reason_missing",
            DESTINATION_REFUSED.reason_missing,
          ],
          [null, { destinationId: "ba-checking!" }, 400, "invalid", null],
          [null, { expectedRevision: -1 }, 400, "invalid", null],
          [null, { destinationId: "ba_unknown" }, 404, NOT_YOURS.code, null],
          [randomUUID(), {}, 404, NOT_YOURS.code, null],
          [null, { surprise: true }, 404, NOT_YOURS.code, null],
        ] satisfies [
          string | null,
          JsonObject,
          number,
          string,
          string | null,
        ][]) {
          const response = await links(linking(now, account, extra));
          expect(response.status, `${code} ${JSON.stringify(extra)}`).toBe(
            status,
          );
          await expect(response.json()).resolves.toMatchObject(
            words === null ? { code } : { code, error: words },
          );
        }

        await expect(destinations()).resolves.toEqual(now);
      });
    });
  },
);
