import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ENTRY_CHANGED,
  ENTRY_REFUSED,
  entryPostedSchema,
  entryPreviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/entries-answer";
import {
  GET,
  PUT,
  POST,
  PREVIEW,
} from "../../../../packages/api/src/admin/accounting/fund-transfers";
import { TRANSFER_BLOCKED } from "../../../../packages/api/src/admin/accounting/fund-transfers-answer";
import {
  activities,
  activitiesByFund,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { ADMIN_URL, inTx, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  BANK,
  NET_ASSETS,
  openingOrg,
  carried,
  saved,
  opened,
} from "./openings-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { askLines, figuresOf, reportOf } from "./accounting-reports-harness";
import { addFund } from "./chart-of-accounts-harness";
import { askTransfers, movedKey } from "./fund-transfers-harness";
import {
  FOOD_CENTS,
  centsHeld,
  decideTerms,
  mayOnlyLook,
  received,
  restrictionBooks,
  restrictionsServiceFor,
  settleAll,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/fund-transfers";

const HELD = 80_000;

interface Scene {
  books: Restricted;
  wells: Restriction;
  other: string;
}

describe.skipIf(!ADMIN_URL)(
  "AL-3702: moves between Funds through the routes and the service",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: Staff | null = null;
    let proof: "fresh" | "old" = "fresh";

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
        async (name, args) => await askTransfers(db, who, name, args, proof),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const sending = (path: string, body: JsonObject) =>
      new NextRequest(`${ROUTE}${path}`, {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const check = async (transfer: JsonObject, extra: JsonObject = {}) =>
      await PREVIEW(sending("/preview", { transfer, ...extra }));

    const post = async (body: JsonObject) => await POST(sending("", body));

    const checked = async (transfer: JsonObject) => {
      const response = await check(transfer);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = entryPreviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected a preview");
      }

      return body.preview;
    };

    const moveFor = (
      { books, wells, other }: Scene,
      amountCents: number,
      extra: JsonObject = {},
    ): JsonObject => ({
      entryDate: month(0),
      entryKind: "ordinary",
      reason: "Both asked for the same wells.",
      reference: null,
      accountId: books.bank.id,
      fromFundId: wells.fund,
      toFundId: other,
      restrictionKey: wells.key,
      amountCents,
      sameTerms: true,
      ...extra,
    });

    const posting = async (transfer: JsonObject, extra: JsonObject = {}) => ({
      transfer,
      previewSha256: (await checked(transfer)).previewSha256,
      commandId: randomUUID(),
      ...extra,
    });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inBooks = async (run: (scene: Scene) => Promise<void>) => {
      await inTx(db, async () => {
        const books = await restrictionBooks(db);
        const { org, relief } = books;
        const wells = await decideTerms(db, org, relief, "Wells", "purpose");
        await received(db, books, wells, HELD);
        const other = await addFund(db, org);
        await decideTerms(db, org, other, "Wells of others", "purpose");
        signIn(org.finance);
        await run({ books, wells, other });
      });
    };

    it("shows Finance the maximum it can still match between two Funds", () =>
      inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const borrower = await addFund(db, org);
        await saved(
          db,
          org,
          [
            carried("1300", fund, 10_000),
            carried(NET_ASSETS, fund, -10_000),
            carried("2500", borrower, -10_000),
            carried(BANK, borrower, 10_000),
          ],
          { attested: true, answers: opensIn(month(-3)) },
        );
        const openingEntryId = await opened(db, org);
        signIn(org.finance);

        const response = await PUT(
          new NextRequest(ROUTE, {
            method: "PUT",
            headers: {
              ...caller.headers(),
              "content-type": "application/json",
            },
            body: JSON.stringify({
              legalEntityId: org.entity,
              openingEntryId,
              lenderId: fund,
              borrowerId: borrower,
              amountCents: 10_001,
              commandId: randomUUID(),
            }),
          }),
        );

        expect(response.status).toBe(422);
        await expect(response.json()).resolves.toMatchObject({
          code: "loan_opening_short",
          error: "At most $100.00 can be matched between these two funds.",
        });
      }));

    it("lends restricted money, reads the outstanding balance and accepts a repayment", async () => {
      await inBooks(async (scene) => {
        const { books, other } = scene;

        const transfer = moveFor(scene, 20_000, {
          act: "loan",
          sameTerms: false,
          restrictionKey: null,
          dueOn: month(0),
        });

        await expect(checked(transfer)).resolves.toMatchObject({
          restrictedAmountCents: 20_000,
          refusals: [],
        });
        const response = await post(await posting(transfer));
        const { entryId } = entryPostedSchema.parse(await response.json());
        await settleAll(db);

        const repay = {
          ...transfer,
          act: "repayment",
          loanId: entryId,
          fromFundId: other,
          toFundId: books.relief,
          dueOn: null,
          amountCents: 10_000,
        };

        const posted = await post(await posting(repay));
        expect(posted.status).toBe(200);
        await settleAll(db);

        const read = await GET(
          new NextRequest(ROUTE, { headers: caller.headers() }),
        );

        await expect(read.json()).resolves.toMatchObject({
          state: "found",
          loans: [
            {
              loanId: entryId,
              lentCents: 20_000,
              paidCents: 10_000,
              openCents: 10_000,
            },
          ],
        });
      });
    });

    it("checks a move, posts it once, and shows the restriction in the Fund that has the money now", async () => {
      await inBooks(async (scene) => {
        const { books, wells, other } = scene;
        const { org } = books;
        const transfer = moveFor(scene, 40_000);

        await expect(checked(transfer)).resolves.toMatchObject({
          amountCents: 40_000,
          refusals: [],
          funds: [
            { debitCents: 40_000, creditCents: 40_000 },
            { debitCents: 40_000, creditCents: 40_000 },
          ],
        });
        await expect(centsHeld(db, org, wells)).resolves.toBe(HELD);

        const sent = await posting(transfer, { legalEntityId: org.entity });
        const first = await post(sent);
        expect(first.status).toBe(200);

        const answer = entryPostedSchema.parse(await first.json());
        await settleAll(db);
        await expect((await post(sent)).json()).resolves.toMatchObject({
          outcome: "exact_replay",
          entryId: answer.entryId,
        });

        const read = await restrictionsServiceFor(
          db,
          org.finance,
        ).getRestrictions({});

        if (read.outcome !== "found") {
          throw new Error("Expected the restrictions");
        }

        expect(
          read.found.restrictions.map(
            ({ fundId, restrictionKey, heldCents }) => [
              fundId,
              restrictionKey,
              heldCents,
            ],
          ),
        ).toEqual(
          expect.arrayContaining([
            [wells.fund, wells.key, HELD - 40_000],
            [other, movedKey(wells), 40_000],
          ]),
        );
      });
    });

    it("shows the move in the report of each Fund, not in that of the organization, and opens the lines behind every figure", async () => {
      await inBooks(async (scene) => {
        const { books, wells, other } = scene;
        const { org } = books;
        const months = { firstMonth: month(0), lastMonth: month(0) };
        const before = activities(await reportOf(db, org, months));
        await post(await posting(moveFor(scene, 40_000)));
        await settleAll(db);

        const report = await reportOf(db, org, months);
        const whole = activities(report);
        expect(whole.transfers).toStrictEqual([]);

        for (const figure of ["change", "start", "end"] as const) {
          for (const column of ["without", "with", "total"] as const) {
            expect(whole[figure][column].cents).toBe(
              before[figure][column].cents,
            );
          }
        }

        const byFund = new Map(
          activitiesByFund(report).map(({ fund, transfers, change }) => [
            fund.fundId,
            [transfers.cents, change.cents],
          ]),
        );

        expect(byFund.get(wells.fund)).toStrictEqual([-40_000, -40_000]);
        expect(byFund.get(other)).toStrictEqual([40_000, 40_000]);

        expect(activities(report, other).transfers).toMatchObject([
          {
            columns: {
              without: { cents: 0 },
              with: { cents: 40_000 },
              total: { cents: 40_000 },
            },
          },
        ]);

        const behinds = new Map(
          figuresOf(report).map(({ behind }) => [
            JSON.stringify(behind),
            behind,
          ]),
        );

        for (const behind of behinds.values()) {
          await expect(
            askLines(db, org, report, behind),
          ).resolves.toMatchObject({ outcome: "found" });
        }
      });
    });

    it("asks for a fresh sign-in before it takes a person's word that the terms are the same", async () => {
      await inBooks(async (scene) => {
        const command = await posting(moveFor(scene, 40_000));

        proof = "old";
        const refused = await post(command);
        proof = "fresh";
        expect(refused.status).toBe(403);
        expect(refused.headers.get("x-asym-fresh-proof")).toBe("required");
        await expect(refused.json()).resolves.toMatchObject({
          code: "FRESH_PROOF_REQUIRED",
        });
        expect((await post(command)).status).toBe(200);
      });
    });

    it("says in plain words why money can't move, that it changed, and that a command was used", async () => {
      await inBooks(async (scene) => {
        const unsaid = moveFor(scene, 1050, { sameTerms: false });

        await expect(checked(unsaid)).resolves.toMatchObject({
          refusals: [{ reason: "terms_not_compared" }],
        });

        const refused = await post(await posting(unsaid));
        expect(refused.status).toBe(422);
        await expect(refused.json()).resolves.toMatchObject({
          code: "terms_not_compared",
          error: ENTRY_REFUSED.terms_not_compared,
        });

        const sent = await posting(moveFor(scene, 1050));
        const late = await post({ ...sent, previewSha256: "0".repeat(64) });
        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "stale",
          error: ENTRY_CHANGED,
        });

        expect((await post(sent)).status).toBe(200);
        await settleAll(db);

        const used = await post({
          ...(await posting(moveFor(scene, 2050))),
          commandId: sent.commandId,
        });

        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
      });
    });

    it("answers malformed requests and another organization's IDs without writing", async () => {
      await inBooks(async (scene) => {
        const { books, wells } = scene;
        const other = await startedOrg(db);
        const foreign = await addFund(db, other);
        const good = moveFor(scene, 1050);

        for (const bad of [
          { entryDate: "yesterday" },
          { entryKind: "reconciling" },
          { fromFundId: "relief" },
          { toFundId: wells.fund },
          { restrictionKey: "Wells" },
          { amountCents: 0 },
          { amountCents: 10.5 },
          { sameTerms: null },
          { donor: "Ada" },
        ]) {
          const response = await check({ ...good, ...bad });
          expect(response.status, JSON.stringify(bad)).toBe(400);
        }

        for (const scope of [
          { legalEntityId: other.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.tenant },
        ]) {
          expect((await check(good, scope)).status).toBe(404);
          expect((await post(await posting(good, scope))).status).toBe(404);
        }

        for (const ids of [{ toFundId: foreign }, { fromFundId: foreign }]) {
          const { refusals } = await checked({ ...good, ...ids });

          expect(refusals.map(({ reason }) => reason)).toContain(
            "fund_unknown",
          );
        }

        await expect(centsHeld(db, books.org, wells)).resolves.toBe(HELD);
        await expect(centsHeld(db, books.org, books.food)).resolves.toBe(
          FOOD_CENTS,
        );
      });
    });

    it("says when accounting setup has not started", async () => {
      await inTx(db, async () => {
        signIn((await oneEntityTenant(db)).finance);

        const transfer: JsonObject = {
          entryDate: month(0),
          entryKind: "ordinary",
          reason: "Both asked for the same wells.",
          reference: null,
          accountId: randomUUID(),
          fromFundId: randomUUID(),
          toFundId: randomUUID(),
          restrictionKey: null,
          amountCents: 1050,
          sameTerms: false,
        };

        await expect((await check(transfer)).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });

        const posted = await post({
          transfer,
          previewSha256: "0".repeat(64),
          commandId: randomUUID(),
        });

        expect(posted.status).toBe(409);
        await expect(posted.json()).resolves.toMatchObject({
          error: TRANSFER_BLOCKED.setup_not_started,
        });
      });
    });

    it("lets nobody move money who may only look, or who has no right at all", async () => {
      await inBooks(async (scene) => {
        const transfer = moveFor(scene, 1050);

        const body = await posting(transfer);
        await mayOnlyLook(db);

        expect((await check(transfer)).status).toBe(404);
        expect((await post(body)).status).toBe(404);

        signIn(await staff(db, scene.books.org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await check(transfer)).status).toBe(403);
        expect((await post({})).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
