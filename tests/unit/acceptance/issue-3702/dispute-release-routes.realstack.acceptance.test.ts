import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ENTRY } from "../../../../packages/api/src/admin/accounting/entries";
import { entryDetailAnswerSchema } from "../../../../packages/api/src/admin/accounting/entries-answer";
import { GET as GET_RELEASE } from "../../../../packages/api/src/admin/accounting/release";
import {
  POST,
  REVIEW,
} from "../../../../packages/api/src/admin/accounting/refund-releases";
import { refundReviewAnswerSchema } from "../../../../packages/api/src/admin/accounting/refund-releases-answer";
import type { RefundReview } from "../../../../packages/api/src/admin/accounting/refund-releases-answer";
import {
  releaseCreatedSchema,
  releaseDetailAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/releases-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  callReleases,
  settle,
  storedReleases,
} from "../issue-1041/accounting-release-harness";
import {
  booked,
  dayIn,
  refundBooks,
  refunded,
  releaseRefunds,
  withoutTheRight,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { callEntries } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  disputeNamed,
  disputeTold,
  stepsBooked,
} from "./dispute-books-harness";

const ACCOUNTING = "https://admin.example.test/api/admin/accounting";

const ROUTE = `${ACCOUNTING}/releases`;

const GIVEN = dayIn(-3, 10);

const REFUNDED = dayIn(-3, 20);

const OPENED = dayIn(-2, 12);

const LOST = dayIn(-1, 5);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the steps of a dispute through the routes and the service",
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
          await (name.includes("entr") ? callEntries : callReleases)(
            db,
            who,
            name,
            args,
          ),
      );
    });

    const signIn = (who: Staff) => {
      signedIn = who;
      caller.select(callerOf(who, "finance"));
    };

    const sending = async (
      handler: typeof POST,
      address: string,
      body: JsonObject,
    ) =>
      await handler(
        new NextRequest(`${ROUTE}/refunds${address}`, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const reviewed = async () => {
      const response = await sending(REVIEW, "/review", {
        periodStart: null,
        after: null,
        refunds: [],
      });

      expect(response.status).toBe(200);

      const text = await response.text();
      const body = refundReviewAnswerSchema.parse(JSON.parse(text));

      if (body.state !== "found") {
        throw new Error(`Expected a review, not ${body.state}`);
      }

      return { review: body.review, text };
    };

    const releasing = (
      review: RefundReview,
      extra: JsonObject = {},
    ): JsonObject => ({
      legalEntityId: review.legalEntityId,
      refunds: review.refunds
        .filter(({ state }) => state === "in")
        .map(({ refundId, treatment }) => ({ refundId, treatment })),
      reviewSha256: review.reviewSha256,
      reason: "All checked.",
      commandId: randomUUID(),
      ...extra,
    });

    const releaseOf = async (releaseId: string) =>
      releaseDetailAnswerSchema.parse(
        await (
          await GET_RELEASE(
            new NextRequest(`${ROUTE}/release?releaseId=${releaseId}`, {
              headers: caller.headers(),
            }),
          )
        ).json(),
      );

    const entryOf = async (entryId: string) => {
      const response = await ENTRY(
        new NextRequest(`${ACCOUNTING}/entries/${entryId}`, {
          headers: caller.headers(),
        }),
        { params: Promise.resolve({ entryId }) },
      );

      expect(response.status).toBe(200);

      return entryDetailAnswerSchema.parse(await response.json());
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

    const withADispute = async (
      run: (org: Books, gift: Gift, reference: string) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 4000, REFUNDED);
        await releaseRefunds(db, org);

        const reference = await disputeTold(db, org, gift, {
          status: "needs_response",
          cents: 10_000,
          on: OPENED,
        });

        signIn(org.finance);
        await run(org, gift, reference);
      });
    };

    it("reads a new dispute with what falls on its gift and what is above it, without its reference or a donor", async () => {
      await withADispute(async (_org, gift, reference) => {
        const { review, text } = await reviewed();
        expect(review).toMatchObject({
          periodStart: month(-2),
          blocks: [],
          shortfalls: [],
          refunds: [
            {
              event: "dispute_opened",
              postedGiftId: gift.gift,
              amount: 6000,
              state: "in",
              reason: null,
              happenedOn: OPENED,
              accountingDate: OPENED,
              dispute: {
                id: await disputeNamed(db, reference),
                step: 1,
                disputed: 10_000,
                aboveTheGift: 4000,
              },
              recorded: [
                { accountRole: "processor_dispute_receivable", amount: 6000 },
              ],
            },
          ],
        });
        expect(text).not.toContain(reference);
      });
    });

    it("releases the new dispute and then its loss, and reads both back with their entries", async () => {
      await withADispute(async (org, gift, reference) => {
        const id = await disputeNamed(db, reference);
        signIn(org.finance);
        const { review } = await reviewed();
        const command = releasing(review);

        const opened = releaseCreatedSchema.parse(
          await (await sending(POST, "", command)).json(),
        );

        await settle(db);
        await expect(
          (await sending(POST, "", command)).json(),
        ).resolves.toStrictEqual({ ...opened, outcome: "exact_replay" });

        const first = await releaseOf(opened.releaseId);
        const step = { id, step: 1, disputed: 10_000, aboveTheGift: 4000 };
        expect(first).toMatchObject({
          state: "found",
          release: {
            holds: "refunds",
            refundTotals: {
              refunded: { refunds: 0, amount: 0 },
              returned: { refunds: 0, amount: 0 },
              disputes: [{ event: "dispute_opened", steps: 1, amount: 6000 }],
            },
            refunds: [
              {
                postedGiftId: gift.gift,
                event: "dispute_opened",
                dispute: step,
              },
            ],
            recorded: review.recorded,
          },
        });

        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: LOST,
          id: reference,
        });
        signIn(org.finance);
        const { review: next } = await reviewed();
        expect(next.refunds).toMatchObject([
          {
            event: "dispute_lost",
            amount: 6000,
            state: "in",
            accountingDate: LOST,
            dispute: { ...step, step: 2 },
          },
        ]);

        const lost = releaseCreatedSchema.parse(
          await (await sending(POST, "", releasing(next))).json(),
        );

        await settle(db);
        const second = await releaseOf(lost.releaseId);

        const entryId =
          second.state === "found"
            ? (second.release.refunds[0]?.entryId ?? "")
            : "";

        await expect(entryOf(entryId)).resolves.toMatchObject({
          entry: {
            source: {
              event: "dispute_lost",
              releaseId: lost.releaseId,
              dispute: {
                disputed: 10_000,
                ofTheGift: 6000,
                aboveTheGift: 4000,
              },
            },
          },
        });
        await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
          { event: "dispute_opened", date: OPENED },
          { event: "dispute_lost", date: LOST },
        ]);
      });
    });

    it("answers for another organization's dispute as if it did not exist, and stores nothing", async () => {
      await withADispute(async (theirs, gift) => {
        const { review: foreign } = await reviewed();
        const command = releasing(foreign);
        const refundId = foreign.refunds[0]?.refundId ?? "";
        const before = await storedReleases(db, theirs.tenant);
        const mine = await refundBooks(db);
        const own = await booked(db, mine, GIVEN);
        await refunded(db, mine, own, 1000, REFUNDED);
        signIn(mine.finance);
        const { review } = await reviewed();

        for (const body of [
          command,
          releasing(review, { refunds: [{ refundId, treatment: null }] }),
        ]) {
          const response = await sending(POST, "", body);
          expect(response.status).toBe(404);
          await expect(response.json()).resolves.toMatchObject({
            code: "not_permitted_or_not_found",
          });
        }

        await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([]);
        await expect(storedReleases(db, theirs.tenant)).resolves.toStrictEqual(
          before,
        );
      });
    });

    it("shows a dispute to a person who may see but not release it, and refuses the release", async () => {
      await withADispute(async (_org, gift) => {
        const { review } = await reviewed();
        await withoutTheRight(db, "staff_finance", "accounting.release");
        await expect(reviewed()).resolves.toMatchObject({
          review: { mayRelease: false },
        });
        const response = await sending(POST, "", releasing(review));
        expect(response.status).toBe(404);
        await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([]);
      });
    });
  },
);
