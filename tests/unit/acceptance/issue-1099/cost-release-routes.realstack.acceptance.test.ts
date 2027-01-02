import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  POST,
  REVIEW,
} from "../../../../packages/api/src/admin/accounting/cost-releases";
import {
  COSTS_CHANGED,
  costReviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/cost-releases-answer";
import type { CostReview } from "../../../../packages/api/src/admin/accounting/cost-releases-answer";
import { GET as GET_RELEASE } from "../../../../packages/api/src/admin/accounting/release";
import {
  RELEASE_REFUSED,
  releaseCreatedSchema,
  releaseDetailAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/releases-answer";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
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
import { dayIn, withoutTheRight } from "../issue-1091/refunds-harness";
import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import { bookedCosts, chargeOn, feeBooks, readFees } from "./fees-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/releases";

const CHARGED = dayIn(-1, 10);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the payment processor's fees through the routes and the service",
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
        new NextRequest(`${ROUTE}/costs${address}`, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const asking = async (extra: JsonObject = {}) =>
      await sending(REVIEW, "/review", {
        monthStart: null,
        after: null,
        treatment: null,
        ...extra,
      });

    const post = async (body: JsonObject) => await sending(POST, "", body);

    const reviewed = async (extra: JsonObject = {}) => {
      const response = await asking(extra);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = costReviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a review, not ${body.state}`);
      }

      return body.review;
    };

    const releasing = (
      review: CostReview,
      extra: JsonObject = {},
    ): JsonObject => ({
      legalEntityId: review.legalEntityId,
      costIds: review.costs
        .filter(({ state }) => state === "in")
        .map(({ costId }) => costId),
      treatment: review.decision?.treatment ?? null,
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

    const withAFee = async (
      run: (org: Books, charge: ComponentFacts) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const org = await feeBooks(db);
        const charge = chargeOn(CHARGED, 10_000, 320);
        await readFees(db, org, [charge]);
        signIn(org.finance);
        await run(org, charge);
      });
    };

    it("reads the fee with its dates and what it costs, without a donor", async () => {
      await withAFee(async (org, charge) => {
        const review = await reviewed();
        expect(review).toMatchObject({
          legalEntityId: org.entity,
          monthStart: month(-1),
          mayRelease: true,
          limit: 100,
          blocks: [],
          costs: [
            {
              componentId: charge.id,
              event: "processor_cost",
              accountRole: "processor_fee",
              amount: 320,
              whole: 320,
              bookedBefore: 0,
              state: "in",
              reason: null,
              happenedOn: CHARGED,
              accountingDate: CHARGED,
            },
          ],
        });
        expect(new Set(review.costs.flatMap(Object.keys))).toEqual(
          new Set([
            "costId",
            "componentId",
            "sourceId",
            "sourceKind",
            "class",
            "event",
            "accountRole",
            "amount",
            "whole",
            "bookedBefore",
            "state",
            "reason",
            "inTheWay",
            "happenedOn",
            "recordedOn",
            "accountingDate",
          ]),
        );
      });
    });

    it("releases, answers a repeat once, and reads the release back", async () => {
      await withAFee(async (org, charge) => {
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
            holds: "costs",
            mappingVersion: null,
            costTotals: {
              charged: { costs: 1, amount: 320 },
              returned: { costs: 0, amount: 0 },
            },
            gifts: [],
            refunds: [],
            costs: [
              {
                componentId: charge.id,
                event: "processor_cost",
                accountRole: "processor_fee",
                amount: 320,
                dates: { happenedOn: CHARGED, accountingDate: CHARGED },
              },
            ],
            recorded: review.recorded.map((line) => ({
              ...line,
              gifts: review.costs.map(({ costId }) => costId),
            })),
          },
        });
        await expect(reviewed()).resolves.toMatchObject({ costs: [] });
      });
    });

    it("refuses with a code and plain words, and stores nothing", async () => {
      await withAFee(async (org) => {
        const review = await reviewed();
        const before = await storedReleases(db, org.tenant);
        const costId = review.costs[0]?.costId ?? "";

        for (const [extra, status, code, words] of [
          [{ reviewSha256: "a".repeat(64) }, 409, "stale", COSTS_CHANGED],
          [
            { reason: " " },
            422,
            "reason_missing",
            RELEASE_REFUSED.reason_missing,
          ],
          [{ costIds: [] }, 400, "invalid", null],
          [{ costIds: [costId, costId] }, 400, "invalid", null],
          [{ costIds: ["not-an-id"] }, 400, "invalid", null],
          [{ treatment: "by_hand" }, 400, "invalid", null],
          [
            { costIds: [randomUUID()] },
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
        await expect(bookedCosts(db, org)).resolves.toStrictEqual([]);
      });
    });

    it("answers for another organization as if its fee did not exist", async () => {
      await withAFee(async (mine) => {
        const theirs = await feeBooks(db);
        await readFees(db, theirs, [chargeOn(CHARGED, 5000, 175)]);
        signIn(theirs.finance);
        const foreign = await reviewed();
        const command = releasing(foreign);
        const costId = foreign.costs[0]?.costId ?? "";

        signIn(mine.finance);
        const own = await reviewed();
        const before = await storedReleases(db, theirs.tenant);

        for (const response of [
          await asking({ legalEntityId: theirs.entity }),
          await post(command),
          await post(releasing(own, { costIds: [costId] })),
        ]) {
          expect(response.status).toBe(404);
          await expect(response.json()).resolves.toMatchObject({
            code: "not_permitted_or_not_found",
          });
        }

        await expect(reviewed({ after: costId })).resolves.toEqual(own);
        await expect(storedReleases(db, theirs.tenant)).resolves.toEqual(
          before,
        );
      });
    });

    it("shows the fees to a person who may see but not release them, and refuses their release", async () => {
      await withAFee(async (org) => {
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
        await expect(bookedCosts(db, org)).resolves.toStrictEqual([]);
      });
    });

    it("lets no one without the right in, before the database is asked", async () => {
      await withAFee(async (org) => {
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
