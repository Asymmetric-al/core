import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ENTRY } from "../../../../packages/api/src/admin/accounting/entries";
import { entryDetailAnswerSchema } from "../../../../packages/api/src/admin/accounting/entries-answer";
import { REVIEW } from "../../../../packages/api/src/admin/accounting/payout-releases";
import { payoutReviewAnswerSchema } from "../../../../packages/api/src/admin/accounting/payout-releases-answer";
import {
  POST,
  PREVIEW,
} from "../../../../packages/api/src/admin/accounting/payouts-by-hand";
import {
  BY_HAND_CHANGED,
  BY_HAND_REFUSED,
  payoutPreviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/payouts-by-hand-answer";
import { GET as GET_RELEASE } from "../../../../packages/api/src/admin/accounting/release";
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
import {
  callReleases,
  settle,
  storedReleases,
} from "../issue-1041/accounting-release-harness";
import { withoutTheRight } from "../issue-1091/refunds-harness";
import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { callEntries } from "./accounting-entries-harness";
import {
  SETTLE_CALLS,
  UNKNOWN,
  callSettled,
  readAgain,
  withUnknownMoney,
} from "./payouts-by-hand-harness";
import type { Shares } from "./payouts-by-hand-harness";
import { LEFT, bookedSteps, payoutBooks } from "./payouts-harness";

const ACCOUNTING = "https://admin.example.test/api/admin/accounting";

const ROUTE = `${ACCOUNTING}/releases/payouts/by-hand`;

const NOT_YOURS = { code: "not_permitted_or_not_found" };

const BY_HAND: ReadonlySet<string> = new Set(SETTLE_CALLS);

const divided = (factId: string, shares: Shares): JsonObject => ({
  factId,
  treatment: null,
  shares: Object.entries(shares).map(([fundId, amount]) => ({
    fundId,
    amount,
  })),
});

const takenBack = (factId: string): JsonObject => ({
  factId,
  treatment: null,
  takeBack: true,
});

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a payout that a person settles, through the routes and the services",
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
          if (BY_HAND.has(name)) {
            return await callSettled(db, who, name, args);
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

    const checking = async (payout: JsonObject, extra: JsonObject = {}) =>
      await sending(PREVIEW, `${ROUTE}/preview`, { payout, ...extra });

    const posting = async (body: JsonObject) =>
      await sending(POST, ROUTE, body);

    const checked = async (payout: JsonObject) => {
      const response = await checking(payout);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = payoutPreviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a preview, not ${body.state}`);
      }

      return body.preview;
    };

    const commandOf = (
      payout: JsonObject,
      previewSha256: string | null,
      extra: JsonObject = {},
    ): JsonObject => ({
      payout,
      previewSha256,
      reason: "The bank statement says whose it is.",
      commandId: randomUUID(),
      ...extra,
    });

    const posted = async (payout: JsonObject) => {
      const { previewSha256 } = await checked(payout);
      const command = commandOf(payout, previewSha256);
      const response = await posting(command);
      expect(response.status).toBe(200);
      const made = releaseCreatedSchema.parse(await response.json());
      await settle(db);

      return { command, made };
    };

    const reviewed = async () => {
      const response = await sending(
        REVIEW,
        `${ACCOUNTING}/releases/payouts/review`,
        { monthStart: null, after: null, treatment: null },
      );

      const body = payoutReviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a review, not ${body.state}`);
      }

      return body.review;
    };

    const reading = (path: string) =>
      new NextRequest(`${ACCOUNTING}${path}`, { headers: caller.headers() });

    const releaseOf = async (releaseId: string) => {
      const response = await GET_RELEASE(
        reading(`/releases/release?releaseId=${releaseId}`),
      );

      const body = releaseDetailAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a release, not ${body.state}`);
      }

      return body.release;
    };

    const entryOf = async (entryId: string) => {
      const response = await ENTRY(reading(`/entries/${entryId}`), {
        params: Promise.resolve({ entryId }),
      });

      return entryDetailAnswerSchema.parse(await response.json()).entry;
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
      const waiting = await withUnknownMoney(db, books);

      return { ...books, ...waiting };
    };

    const withAWaitingPayout = async (
      run: (
        waiting: Awaited<ReturnType<typeof waitsForAPerson>>,
      ) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const waiting = await waitsForAPerson();
        signIn(waiting.org.finance);
        await run(waiting);
      });
    };

    it("says that a person may settle it, checks the shares, posts them once and reads them back", async () => {
      await withAWaitingPayout(
        async ({ org, own, paid, fact, shares, water, operating }) => {
          const {
            payouts: [left, arrived],
          } = await reviewed();

          expect(left).toMatchObject({
            factId: fact,
            state: "waits",
            reason: "movements_waiting",
            byHand: { because: "movements_waiting" },
          });
          expect(
            Object.fromEntries(
              left?.byHand?.known.map(({ fundId, amount }) => [
                fundId,
                amount,
              ]) ?? [],
            ),
          ).toStrictEqual({ [water]: 6000, [operating]: 3700 });
          expect(arrived).toMatchObject({
            event: "payout_arrived",
            reason: "payout_not_left",
            byHand: null,
          });

          const payout = divided(fact, shares);
          const preview = await checked(payout);
          expect(preview).toMatchObject({
            legalEntityId: org.entity,
            mayChoose: true,
            refusals: [],
            blocks: [],
            payout: {
              factId: fact,
              payoutId: paid.id,
              event: "payout_left",
              undoes: null,
              amount: 11_700,
              state: "in",
              happenedOn: LEFT,
              accountingDate: LEFT,
            },
            decision: { state: "ready" },
          });
          expect(preview.previewSha256).toMatch(/^[0-9a-f]{64}$/u);
          expect(preview.recorded).toContainEqual(
            expect.objectContaining({
              side: "debit",
              accountRole: "payout_in_transit",
              fundName: "School meals",
              amount: UNKNOWN,
            }),
          );

          const { command, made } = await posted(payout);
          expect(made).toMatchObject({
            outcome: "applied",
            legalEntityId: org.entity,
          });

          const stored = await storedReleases(db, org.tenant);
          const again = await posting(command);
          await expect(again.json()).resolves.toEqual({
            ...made,
            outcome: "exact_replay",
          });
          await expect(storedReleases(db, org.tenant)).resolves.toEqual(stored);

          const release = await releaseOf(made.releaseId);
          expect(release).toMatchObject({
            payoutTotals: {
              left: { payouts: 1, amount: 11_700 },
              takenBack: { payouts: 0, amount: 0 },
            },
            payouts: [{ factId: fact, event: "payout_left", byHand: true }],
          });

          const entry = await entryOf(release.payouts[0]?.entryId ?? "");
          expect(entry.source).toMatchObject({
            event: "payout_left",
            payout: {
              payoutId: paid.id,
              amount: 11_700,
              leftEntryId: null,
              byHand: true,
              because: "movements_waiting",
              undoesEntryId: null,
              takenBackEntryId: null,
              takeBack: fact,
              takeBackProblem: null,
            },
          });
          expect(new Set(entry.funds.map(({ fundName }) => fundName))).toEqual(
            new Set(["Clean water", "School meals", own]),
          );
        },
      );
    });

    it("takes it back by the same entry the other way round, and lets a person settle it again", async () => {
      await withAWaitingPayout(async ({ org, paid, fact, shares }) => {
        const payout = divided(fact, shares);
        const first = await releaseOf((await posted(payout)).made.releaseId);
        const firstEntryId = first.payouts[0]?.entryId ?? "";

        const preview = await checked(takenBack(fact));
        expect(preview).toMatchObject({
          refusals: [],
          payout: {
            factId: fact,
            payoutId: paid.id,
            event: "payout_taken_back",
            undoes: "payout_left",
            amount: 11_700,
            state: "in",
            accountingDate: LEFT,
          },
        });

        const { made } = await posted(takenBack(fact));
        const undone = await releaseOf(made.releaseId);
        expect(undone).toMatchObject({
          payoutTotals: {
            left: { payouts: 0, amount: 0 },
            takenBack: { payouts: 1, amount: 11_700 },
          },
          payouts: [{ event: "payout_taken_back", byHand: false }],
        });

        const undoneEntryId = undone.payouts[0]?.entryId ?? "";
        await expect(entryOf(undoneEntryId)).resolves.toMatchObject({
          source: {
            event: "payout_taken_back",
            payout: { undoesEntryId: firstEntryId, takeBack: null },
          },
        });
        await expect(entryOf(firstEntryId)).resolves.toMatchObject({
          source: {
            payout: { takenBackEntryId: undoneEntryId, takeBack: null },
          },
        });

        await readAgain(db, org, paid.id);
        await expect(reviewed()).resolves.toMatchObject({
          payouts: [
            { factId: fact, byHand: { because: "movements_waiting" } },
            { event: "payout_arrived", byHand: null },
          ],
        });
        await posted(payout);
        await expect(bookedSteps(db, org)).resolves.toHaveLength(3);
      });
    });

    it("says every reason why the shares can't be booked, and gives no fingerprint for them", async () => {
      await withAWaitingPayout(async ({ fact, shares, water }) => {
        const stranger = randomUUID();

        await expect(
          checked(divided(fact, { [water]: 6000, [stranger]: 700 })),
        ).resolves.toMatchObject({
          refusals: [
            {
              reason: "shares_differ",
              difference: 5000,
              fundId: null,
              until: null,
            },
            {
              reason: "fund_unknown",
              difference: null,
              fundId: stranger,
              until: null,
            },
          ],
          recorded: [],
          previewSha256: null,
        });

        await posted(divided(fact, shares));
        const late = await checking(divided(fact, shares));
        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "stale",
          error: BY_HAND_CHANGED,
        });
      });
    });

    it("refuses with a code and plain words, and stores nothing", async () => {
      await withAWaitingPayout(async ({ org, fact, shares, water }) => {
        const payout = divided(fact, shares);
        const { previewSha256 } = await checked(payout);
        const before = await storedReleases(db, org.tenant);
        const one = { fundId: water, amount: 11_700 };

        for (const [extra, status, code, words] of [
          [{ previewSha256: "a".repeat(64) }, 409, "stale", BY_HAND_CHANGED],
          [
            { reason: " " },
            422,
            "reason_missing",
            BY_HAND_REFUSED.reason_missing,
          ],
          [
            { reason: "a".repeat(501) },
            422,
            "reason_too_long",
            BY_HAND_REFUSED.reason_too_long,
          ],
          [
            { payout: divided(fact, { [water]: 6000 }) },
            422,
            "payout_refused",
            BY_HAND_REFUSED.payout_refused,
          ],
          [{ payout: takenBack(fact) }, 409, "stale", BY_HAND_CHANGED],
          [
            { payout: divided(randomUUID(), shares) },
            404,
            NOT_YOURS.code,
            null,
          ],
          [{ payout: divided(fact, {}) }, 400, "invalid", null],
          [{ payout: divided(fact, { [water]: 0 }) }, 400, "invalid", null],
          [{ payout: divided(fact, { [water]: 0.5 }) }, 400, "invalid", null],
          [
            { payout: { factId: fact, treatment: null, shares: [one, one] } },
            400,
            "invalid",
            null,
          ],
          [{ payout: { ...payout, takeBack: true } }, 400, "invalid", null],
          [
            { payout: { ...payout, treatment: "by_hand" } },
            400,
            "invalid",
            null,
          ],
          [{ previewSha256: null }, 400, "invalid", null],
          [{ surprise: true }, 404, NOT_YOURS.code, null],
        ] satisfies [JsonObject, number, string, string | null][]) {
          const response = await posting(
            commandOf(payout, previewSha256, extra),
          );

          expect(response.status, JSON.stringify(extra)).toBe(status);
          await expect(response.json()).resolves.toMatchObject(
            words === null ? { code } : { code, error: words },
          );
        }

        await expect(storedReleases(db, org.tenant)).resolves.toEqual(before);
        await expect(bookedSteps(db, org)).resolves.toStrictEqual([]);
      });
    });

    it("answers for another organization as if its payout did not exist", async () => {
      await withAWaitingPayout(async (mine) => {
        const theirs = await waitsForAPerson();
        signIn(theirs.org.finance);
        const payout = divided(theirs.fact, theirs.shares);
        const { previewSha256 } = await checked(payout);
        signIn(mine.org.finance);

        for (const response of [
          await checking(payout),
          await checking(payout, { legalEntityId: theirs.org.entity }),
          await posting(commandOf(payout, previewSha256)),
          await posting(
            commandOf(payout, previewSha256, {
              legalEntityId: theirs.org.entity,
            }),
          ),
        ]) {
          expect(response.status).toBe(404);
          await expect(response.json()).resolves.toMatchObject(NOT_YOURS);
        }

        await expect(bookedSteps(db, theirs.org)).resolves.toStrictEqual([]);
      });
    });

    it("lets in only a person who may set up the books", async () => {
      await withAWaitingPayout(async ({ org, fact, shares }) => {
        const payout = divided(fact, shares);
        const { previewSha256 } = await checked(payout);
        const command = commandOf(payout, previewSha256);
        signIn(org.finance, "development");

        for (const response of [
          await checking(payout),
          await posting(command),
        ]) {
          expect(response.status).toBe(403);
        }

        signIn(org.finance);
        await withoutTheRight(
          db,
          "staff_finance",
          "accounting.adjust_closed_periods",
        );
        await expect(checked(payout)).resolves.toMatchObject({
          mayChoose: false,
        });
        await withoutTheRight(db, "staff_finance", "accounting.manage_setup");

        for (const response of [
          await checking(payout),
          await posting(command),
        ]) {
          expect(response.status).toBe(404);
          await expect(response.json()).resolves.toMatchObject(NOT_YOURS);
        }

        await expect(bookedSteps(db, org)).resolves.toStrictEqual([]);
      });
    });
  },
);
