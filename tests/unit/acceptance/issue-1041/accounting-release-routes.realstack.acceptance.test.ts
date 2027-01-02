import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET as GET_RELEASE } from "../../../../packages/api/src/admin/accounting/release";
import { GET as GET_REVIEW } from "../../../../packages/api/src/admin/accounting/release-review";
import {
  GET as GET_RELEASES,
  POST,
} from "../../../../packages/api/src/admin/accounting/releases";
import {
  RELEASE_BLOCKED,
  RELEASE_CHANGED,
  RELEASE_REFUSED,
  releaseCreatedSchema,
  releaseDetailAnswerSchema,
  releaseListAnswerSchema,
  releaseReviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/releases-answer";
import type { ReleaseReview } from "../../../../packages/api/src/admin/accounting/releases-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import { callerOf } from "./accounting-doorway-harness";
import { copyWithTermsOwner } from "./accounting-effects-harness";
import type { Books } from "./accounting-effects-harness";
import {
  NOTHING,
  callReleases,
  giftIn,
  keptBooks,
  releasesServiceFor,
  settle,
  storedReleases,
} from "./accounting-release-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/releases";

const LAST = month(-1);

describe.skipIf(!ADMIN_URL)(
  "AL-1062, AL-1063: the review and the releases through the routes and the service",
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

    const asked = (address: string) =>
      new NextRequest(`${ROUTE}${address}`, { headers: caller.headers() });

    const post = async (body: JsonObject) =>
      await POST(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const reviewed = async (query = "") => {
      const response = await GET_REVIEW(asked(`/review${query}`));
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = releaseReviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a review, not ${body.state}`);
      }

      return body.review;
    };

    const releasing = (
      review: ReleaseReview,
      extra: JsonObject = {},
    ): JsonObject => ({
      legalEntityId: review.legalEntityId,
      postedGiftIds: review.gifts
        .filter(({ state }) => state === "in")
        .map(({ postedGiftId }) => postedGiftId),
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

    const inBooks = async (
      run: (org: Books, gifts: string[]) => Promise<void>,
      mapped = true,
    ) => {
      await inTx(db, async () => {
        const org = await keptBooks(db, { mapped });

        const gifts = [
          await giftIn(db, org, -1, [{ amount: 5000 }], 5),
          await giftIn(db, org, -1, [{ amount: 700 }], 6),
        ];

        signIn(org.finance);
        await run(org, gifts);
      });
    };

    it("reads the same review as the service, without a donor", async () => {
      await inBooks(async (org, gifts) => {
        const review = await reviewed(`?periodStart=${LAST}`);
        await expect(
          releasesServiceFor(db, org.finance).getReleaseReview({}),
        ).resolves.toEqual({ outcome: "found", review });
        expect(review).toMatchObject({
          legalEntityId: org.entity,
          periodStart: LAST,
          mayRelease: true,
          limit: 100,
          blocks: [],
          nextAfter: null,
          totals: [
            {
              currency: "usd",
              posted: { gifts: 2, amount: 5700 },
              included: { gifts: 2, amount: 5700 },
            },
          ],
        });
        expect(review.gifts.map(({ postedGiftId }) => postedGiftId)).toEqual(
          gifts,
        );
        expect(new Set(review.gifts.flatMap(Object.keys))).toEqual(
          new Set([
            "postedGiftId",
            "contributionId",
            "state",
            "reason",
            "inTheWay",
            "date",
            "amount",
            "currency",
            "returned",
          ]),
        );
      });
    });

    it("releases, answers a repeat once, and reads the release back", async () => {
      await inBooks(async (org) => {
        const review = await reviewed();
        const command = releasing(review);
        const response = await post(command);
        expect(response.status).toBe(200);
        const made = releaseCreatedSchema.parse(await response.json());
        expect(made).toMatchObject({ outcome: "applied", sequence: 1 });
        await settle(db);

        const again = await post(command);
        await expect(again.json()).resolves.toEqual({
          ...made,
          outcome: "exact_replay",
        });
        await expect(storedReleases(db, org.tenant)).resolves.toEqual({
          releases: 1,
          gifts: 2,
          evidence: 1,
          intents: 2,
          entries: 2,
          audits: 1,
        });

        const list = releaseListAnswerSchema.parse(
          await (await GET_RELEASES(asked(""))).json(),
        );

        expect(list).toMatchObject({
          state: "found",
          list: {
            nextBefore: null,
            releases: [
              {
                id: made.releaseId,
                sequence: 1,
                periodStart: LAST,
                giftCount: 2,
                amount: 5700,
                reason: "All checked.",
                reviewSha256: review.reviewSha256,
              },
            ],
          },
        });

        const one = releaseDetailAnswerSchema.parse(
          await (
            await GET_RELEASE(asked(`/release?releaseId=${made.releaseId}`))
          ).json(),
        );

        expect(one).toMatchObject({
          state: "found",
          release: { recorded: review.recorded, gifts: [{}, {}] },
        });
        await expect(
          releasesServiceFor(db, org.finance).getRelease({
            releaseId: made.releaseId,
          }),
        ).resolves.toMatchObject({ outcome: "found" });
      });
    });

    it("refuses with a code and plain words, and stores nothing", async () => {
      await inBooks(async (org) => {
        const review = await reviewed();
        const [first] = review.gifts;

        for (const [extra, status, code, words] of [
          [{ reviewSha256: "a".repeat(64) }, 409, "stale", RELEASE_CHANGED],
          [
            { reason: " " },
            422,
            "reason_missing",
            RELEASE_REFUSED.reason_missing,
          ],
          [{ postedGiftIds: [] }, 400, "invalid", null],
          [
            {
              postedGiftIds: [
                first?.postedGiftId ?? "",
                first?.postedGiftId ?? "",
              ],
            },
            400,
            "invalid",
            null,
          ],
          [
            { postedGiftIds: [randomUUID()] },
            404,
            "not_permitted_or_not_found",
            null,
          ],
          [{ surprise: true }, 404, "not_permitted_or_not_found", null],
        ] satisfies [JsonObject, number, string, string | null][]) {
          const response = await post(releasing(review, extra));
          expect(response.status, code).toBe(status);
          await expect(response.json()).resolves.toMatchObject(
            words === null ? { code } : { code, error: words },
          );
        }

        await expect(storedReleases(db, org.tenant)).resolves.toEqual(NOTHING);
      });
    });

    it("tells the same command with another reason apart from a repeat", async () => {
      await inBooks(async () => {
        const command = releasing(await reviewed());
        await post(command);
        const response = await post({ ...command, reason: "Another reason." });
        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
      });
    });

    it("names what holds a release back", async () => {
      await inBooks(async () => {
        const review = await reviewed();
        expect(review).toMatchObject({
          reviewSha256: null,
          blocks: [{ cause: "mapping", reason: "mapping_missing" }],
        });

        const response = await post(
          releasing(review, {
            postedGiftIds: review.gifts.map(({ postedGiftId }) => postedGiftId),
            reviewSha256: "a".repeat(64),
          }),
        );

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          code: "mapping_missing",
          error: RELEASE_BLOCKED.mapping_missing,
        });
      }, false);
    });

    it("answers a month without gifts, another person's scope and a strange address alike", async () => {
      await inBooks(async () => {
        for (const [ask, address] of [
          [GET_REVIEW, "/review?periodStart=2001-01-01"],
          [GET_REVIEW, "/review?periodStart=soon"],
          [GET_REVIEW, `/review?after=${randomUUID()}`],
          [GET_RELEASES, "?before=0"],
          [GET_RELEASES, "?before=1&before=2"],
          [GET_RELEASE, `/release?releaseId=${randomUUID()}`],
          [GET_RELEASE, "/release"],
        ] as const) {
          const response = await ask(asked(address));
          expect(response.status, address).toBe(404);
          await expect(response.json(), address).resolves.toMatchObject({
            code: "not_permitted_or_not_found",
          });
        }
      });
    });

    it("answers for another organization as if its entity, gift and release did not exist", async () => {
      await inBooks(async (mine) => {
        const theirs = await keptBooks(db);
        const gift = await giftIn(db, theirs, -1, [{ amount: 900 }], 5);
        await giftIn(db, theirs, -1, [{ amount: 300 }], 6);
        signIn(theirs.finance);

        const made = releaseCreatedSchema.parse(
          await (await post(releasing(await reviewed()))).json(),
        );

        const foreign = `legalEntityId=${theirs.entity}`;

        const addresses = [
          [GET_REVIEW, `/review?${foreign}`],
          [GET_REVIEW, `/review?after=${gift}`],
          [GET_RELEASES, `?${foreign}`],
          [GET_RELEASE, `/release?releaseId=${made.releaseId}`],
          [GET_RELEASE, `/release?${foreign}&releaseId=${made.releaseId}`],
        ] as const;

        for (const [ask, address] of addresses) {
          const own = await ask(asked(address));
          expect(own.status, address).toBe(200);
        }

        signIn(mine.finance);

        for (const [ask, address] of addresses) {
          const response = await ask(asked(address));
          expect(response.status, address).toBe(404);
          await expect(response.json(), address).resolves.toMatchObject({
            code: "not_permitted_or_not_found",
          });
        }

        const taken = await post(
          releasing(await reviewed(), { postedGiftIds: [gift] }),
        );

        expect(taken.status).toBe(404);
        await expect(storedReleases(db, mine.tenant)).resolves.toEqual(NOTHING);
      });
    });

    it("lets no one without the right in, before the database is asked", async () => {
      await inBooks(async (org) => {
        const command = releasing(await reviewed());
        signIn(org.finance, "development");

        for (const response of [
          await GET_REVIEW(asked("/review")),
          await GET_RELEASES(asked("")),
          await GET_RELEASE(asked(`/release?releaseId=${randomUUID()}`)),
          await post(command),
        ]) {
          expect(response.status).toBe(403);
        }

        await expect(storedReleases(db, org.tenant)).resolves.toEqual(NOTHING);
      });
    });
  },
);
