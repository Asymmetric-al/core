import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET as GET_RELEASE } from "../../../../packages/api/src/admin/accounting/release";
import {
  POST,
  REVIEW,
} from "../../../../packages/api/src/admin/accounting/refund-releases";
import {
  REFUNDS_CHANGED,
  refundReviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/refund-releases-answer";
import type { RefundReview } from "../../../../packages/api/src/admin/accounting/refund-releases-answer";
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
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  callReleases,
  settle,
  storedReleases,
} from "../issue-1041/accounting-release-harness";
import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import {
  booked,
  bookedFor,
  dayIn,
  refundBooks,
  refunded,
  standingOf,
  withoutTheRight,
} from "./refunds-harness";
import type { Gift } from "./refunds-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/releases";

const GIVEN = dayIn(-2, 10);

const REFUNDED = dayIn(-1, 20);

describe.skipIf(!ADMIN_URL)(
  "AL-1091: the refunds through the routes and the service",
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
        async (name, args) => await callReleases(db, who, name, args),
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
        new NextRequest(`${ROUTE}/refunds${address}`, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const asking = async (extra: JsonObject = {}) =>
      await sending(REVIEW, "/review", {
        periodStart: null,
        after: null,
        refunds: [],
        ...extra,
      });

    const post = async (body: JsonObject) => await sending(POST, "", body);

    const reviewed = async (extra: JsonObject = {}) => {
      const response = await asking(extra);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = refundReviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a review, not ${body.state}`);
      }

      return body.review;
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

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const withARefund = async (
      run: (org: Books, gift: Gift) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 3000, REFUNDED);
        signIn(org.finance);
        await run(org, gift);
      });
    };

    it("reads the refund with its dates and what it lowers, without a donor", async () => {
      await withARefund(async (org, gift) => {
        const review = await reviewed();
        expect(review).toMatchObject({
          legalEntityId: org.entity,
          periodStart: month(-1),
          mayRelease: true,
          limit: 100,
          blocks: [],
          shortfalls: [],
          refunds: [
            {
              event: "refund",
              postedGiftId: gift.gift,
              giftDate: GIVEN,
              amount: 3000,
              state: "in",
              happenedOn: REFUNDED,
              accountingDate: REFUNDED,
              treatment: "own_date",
              recorded: [{ accountRole: "contribution_income", amount: 3000 }],
            },
          ],
        });
        expect(new Set(review.refunds.flatMap(Object.keys))).toEqual(
          new Set([
            "refundId",
            "event",
            "postedGiftId",
            "contributionId",
            "giftDate",
            "giftEntryId",
            "amount",
            "currency",
            "state",
            "reason",
            "inTheWay",
            "happenedOn",
            "recordedOn",
            "accountingDate",
            "treatment",
            "treatments",
            "firstOpenMonth",
            "dispute",
            "recorded",
          ]),
        );
      });
    });

    it("releases, answers a repeat once, and reads the release back", async () => {
      await withARefund(async (org, gift) => {
        const review = await reviewed();
        const command = releasing(review);
        const response = await post(command);
        expect(response.status).toBe(200);
        const made = releaseCreatedSchema.parse(await response.json());
        expect(made).toMatchObject({ outcome: "applied", sequence: 2 });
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
            holds: "refunds",
            refundTotals: {
              refunded: { refunds: 1, amount: 3000 },
              returned: { refunds: 0, amount: 0 },
            },
            gifts: [],
            refunds: [{ postedGiftId: gift.gift, amount: 3000 }],
            recorded: review.recorded,
          },
        });
        await expect(reviewed()).resolves.toMatchObject({ refunds: [] });
      });
    });

    it("refuses with a code and plain words, and stores nothing", async () => {
      await withARefund(async (org, gift) => {
        const review = await reviewed();
        const before = await storedReleases(db, org.tenant);
        const standing = await standingOf(db, org, gift.gift);
        const [first] = review.refunds;
        const refundId = first?.refundId ?? "";

        for (const [extra, status, code, words] of [
          [{ reviewSha256: "a".repeat(64) }, 409, "stale", REFUNDS_CHANGED],
          [
            { reason: " " },
            422,
            "reason_missing",
            RELEASE_REFUSED.reason_missing,
          ],
          [{ refunds: [] }, 400, "invalid", null],
          [
            {
              refunds: [
                { refundId, treatment: null },
                { refundId, treatment: null },
              ],
            },
            400,
            "invalid",
            null,
          ],
          [
            { refunds: [{ refundId, treatment: "by_hand" }] },
            400,
            "invalid",
            null,
          ],
          [
            { refunds: [{ refundId: randomUUID(), treatment: null }] },
            404,
            "not_permitted_or_not_found",
            null,
          ],
          [{ surprise: true }, 404, "not_permitted_or_not_found", null],
        ] satisfies [JsonObject, number, string, string | null][]) {
          const response = await post(releasing(review, extra));
          expect(response.status, JSON.stringify(extra)).toBe(status);
          await expect(response.json()).resolves.toMatchObject(
            words === null ? { code } : { code, error: words },
          );
        }

        await expect(storedReleases(db, org.tenant)).resolves.toEqual(before);
        await expect(standingOf(db, org, gift.gift)).resolves.toEqual(standing);
      });
    });

    it("answers for another organization as if its refund did not exist", async () => {
      await withARefund(async (mine) => {
        const theirs = await refundBooks(db);
        const gift = await booked(db, theirs, GIVEN);
        await refunded(db, theirs, gift, 900, REFUNDED);
        signIn(theirs.finance);
        const foreign = await reviewed();
        const command = releasing(foreign);
        const refundId = foreign.refunds[0]?.refundId ?? "";

        signIn(mine.finance);
        const own = await reviewed();

        for (const response of [
          await asking({ legalEntityId: theirs.entity }),
          await asking({ after: refundId }),
          await post(command),
          await post(
            releasing(own, { refunds: [{ refundId, treatment: null }] }),
          ),
        ]) {
          expect(response.status).toBe(404);
          await expect(response.json()).resolves.toMatchObject({
            code: "not_permitted_or_not_found",
          });
        }
      });
    });

    it("shows the refunds to a person who may see but not release them, and refuses their release", async () => {
      await withARefund(async (org, gift) => {
        const command = releasing(await reviewed());
        const before = await storedReleases(db, org.tenant);
        await withoutTheRight(db, "staff_finance", "accounting.release");
        await expect(reviewed()).resolves.toMatchObject({ mayRelease: false });
        const response = await post(command);
        expect(response.status).toBe(404);
        await expect(response.json()).resolves.toMatchObject({
          code: "not_permitted_or_not_found",
        });
        await expect(storedReleases(db, org.tenant)).resolves.toEqual(before);
        await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([]);
      });
    });

    it("lets no one without the right in, before the database is asked", async () => {
      await withARefund(async (org) => {
        const command = releasing(await reviewed());
        const before = await storedReleases(db, org.tenant);
        signIn(org.finance, "development");

        for (const response of [await asking(), await post(command)]) {
          expect(response.status).toBe(403);
        }

        await expect(storedReleases(db, org.tenant)).resolves.toEqual(before);
      });
    });
  },
);
