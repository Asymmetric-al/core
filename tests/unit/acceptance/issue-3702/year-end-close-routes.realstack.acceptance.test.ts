import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  GET as GET_CLOSE,
  POST as POST_CLOSE,
} from "../../../../packages/api/src/admin/accounting/close";
import {
  CLOSE_REFUSED,
  accountingCloseAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/close-answer";
import {
  ACCEPTANCE,
  EVIDENCE,
  GET as OVERVIEW,
  SETTLEMENT,
} from "../../../../packages/api/src/admin/accounting/reconciliation";
import {
  EVIDENCE_CHANGED_AGAIN,
  RECONCILIATION_REFUSED,
  bankEvidenceAnswerSchema,
  reconciliationsAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/reconciliation-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { month, periodAt, softClose } from "./accounting-periods-harness";
import {
  callReconciliation,
  day,
  desk,
  imported,
  lastDay,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import {
  CONFIRMED,
  NO_CARDS,
  callClose,
  fillSlots,
  settleClose,
} from "./hard-close-harness";
import { withoutFinanceAuthority } from "./restrictions-harness";
import {
  EVIDENCE_CALLS,
  OPENED_WITH,
  begunMonth,
  callEvidence,
  finish,
  finishedMonth,
  yearEndsWith,
} from "./year-end-harness";

const THIRD = month(-3);

const REASON = "The bank only changed the wording.";

const ADDRESS = "https://admin.example.test/api/admin/accounting";

type Handler = (request: NextRequest) => Promise<Response>;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: bank accounts of a close, and changed bank evidence, through the routes",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;
    let signedIn: Staff | null = null;

    const caller = staffRequests("caller-token", async (url, request) => {
      const who = signedIn;

      if (!who) {
        throw new Error("Select a staff member first");
      }

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => {
          if (EVIDENCE_CALLS.some((call) => call === name)) {
            return await callEvidence(db, who, name, args);
          }

          return name.includes("accounting")
            ? await callClose(db, who, name, args)
            : await callReconciliation(db, who, name, args);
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

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db, ["close_bank_accounts"]);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const atDesk = (run: (books: Desk) => Promise<void>) =>
      inTx(db, async () => {
        const books = await desk(db);
        signIn(books.org.finance);
        await run(books);
      });

    const get = async (read: Handler, query: Record<string, string>) =>
      await read(
        new NextRequest(`${ADDRESS}?${new URLSearchParams(query)}`, {
          headers: caller.headers(),
        }),
      );

    const post = async (write: Handler, body: JsonObject) =>
      await write(
        new NextRequest(ADDRESS, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const saidIn = async (response: Response) => ({
      status: response.status,
      ...z
        .object({ code: z.string(), error: z.string() })
        .parse(await response.json()),
    });

    const needs = async () => {
      const response = await get(GET_CLOSE, { periodStart: THIRD });
      const body = accountingCloseAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected what the month still needs");
      }

      return body.found;
    };

    const closing = async (extra: JsonObject = {}): Promise<JsonObject> => {
      const { revision, viewSha256 } = await needs();

      return {
        periodStart: THIRD,
        expectedRevision: revision,
        viewSha256,
        confirmed: CONFIRMED,
        cards: [],
        cardsText: NO_CARDS,
        reason: "The bank agrees.",
        commandId: randomUUID(),
        ...extra,
      };
    };

    const evidenceOf = async (reconciliationId: string) => {
      const response = await get(EVIDENCE, { reconciliationId });
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = bankEvidenceAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected the bank evidence");
      }

      return body.found;
    };

    const accepting = async (
      reconciliationId: string,
      extra: JsonObject = {},
    ): Promise<JsonObject> => {
      const { revision, changesSha256 } = await evidenceOf(reconciliationId);

      return {
        reconciliationId,
        changesSha256,
        expectedRevision: revision,
        reason: REASON,
        commandId: randomUUID(),
        ...extra,
      };
    };

    const changed = async (books: Desk) => {
      const third = await finishedMonth(db, books, -3, OPENED_WITH);
      await softClose(db, books.org, THIRD);
      expect((await post(POST_CLOSE, await closing())).status).toBe(200);
      await settleClose(db);
      await imported(db, books, [
        bankRow(day(-3, 27), -40, "A fee"),
        bankRow(day(-3, 28), 40, "Given back"),
      ]);

      return third;
    };

    it("shows how every bank account stands, and closes with a reason for the one that is open", () =>
      atDesk(async (books) => {
        const { org, ledger } = books;
        await finishedMonth(db, books, -3, OPENED_WITH);
        await imported(db, books, [
          bankRow(day(-3, 27), -40, "A fee"),
          bankRow(day(-3, 28), 40, "Given back"),
        ]);
        await softClose(db, org, THIRD);
        const found = await needs();
        expect(found).toMatchObject({
          mayAcceptExceptions: true,
          yearEndExceptionCents: null,
          bankAccounts: [
            {
              accountId: ledger.id,
              number: "1000",
              status: "evidence_changed",
              reconciledThrough: null,
              differenceCents: 80,
              changes: [
                {
                  change: "added",
                  date: day(-3, 27),
                  description: "A fee",
                  amountCents: -40,
                },
                {
                  change: "added",
                  date: day(-3, 28),
                  description: "Given back",
                  amountCents: 40,
                },
              ],
              mayAccept: true,
            },
          ],
        });
        await expect(
          saidIn(await post(POST_CLOSE, await closing())),
        ).resolves.toStrictEqual({
          status: 422,
          code: "close_unfinished",
          error: CLOSE_REFUSED.close_unfinished,
        });

        const accepted = { accountId: ledger.id, reason: REASON };

        for (const [exceptions, code] of [
          [[{ ...accepted, reason: " " }], "exception_reason_missing"],
          [
            [{ ...accepted, reason: "x".repeat(501) }],
            "exception_reason_too_long",
          ],
          [
            [accepted, { accountId: randomUUID(), reason: REASON }],
            "exception_not_possible",
          ],
        ] as const) {
          await expect(
            saidIn(
              await post(
                POST_CLOSE,
                await closing({ exceptions: [...exceptions] }),
              ),
            ),
          ).resolves.toStrictEqual({
            status: 422,
            code,
            error: CLOSE_REFUSED[code],
          });
        }

        for (const exceptions of [
          [{ accountId: "x", reason: REASON }],
          [{ ...accepted, more: 1 }],
          "all",
        ]) {
          const response = await post(
            POST_CLOSE,
            await closing({ exceptions }),
          );

          expect(response.status).toBe(400);
        }

        const response = await post(
          POST_CLOSE,
          await closing({ exceptions: [accepted] }),
        );

        expect(response.status).toBe(200);
        await expect(periodAt(db, org, THIRD)).resolves.toMatchObject({
          state: "hard_closed",
        });
      }));

    it("says who may accept a bank account as it is, and what the policy allows at the end of a year", () =>
      atDesk(async (books) => {
        await yearEndsWith(db, books.org, THIRD);
        await softClose(db, books.org, THIRD);
        await expect(needs()).resolves.toMatchObject({
          closesYear: true,
          bankAccounts: [{ status: "not_reconciled", mayAccept: false }],
        });
        await withoutFinanceAuthority(db);
        await expect(needs()).resolves.toMatchObject({
          mayAcceptExceptions: false,
        });
      }));

    it("accepts changed evidence of a closed month once, so that the next one can finish", () =>
      atDesk(async (books) => {
        const { org } = books;
        const third = await changed(books);
        const second = await begunMonth(db, books, -2, third.after);

        const waiting = await post(SETTLEMENT, {
          reconciliationId: third.id,
          action: "reopen",
          reason: REASON,
          expectedRevision: (await evidenceOf(third.id)).revision,
          commandId: randomUUID(),
        });

        await expect(saidIn(waiting)).resolves.toMatchObject({
          code: "period_hard_closed",
        });
        await expect(evidenceOf(third.id)).resolves.toMatchObject({
          legalEntityId: org.entity,
          reconciliationId: third.id,
          state: "finished",
          closedMonth: THIRD,
          mayAccept: true,
          isAccepted: false,
          found: 2,
          items: [{ change: "added" }, { change: "added" }],
          exceptions: [],
        });

        const body = await accepting(third.id);
        const first = await post(ACCEPTANCE, body);
        expect(first.status).toBe(200);
        await expect(first.json()).resolves.toMatchObject({
          outcome: "applied",
          reconciliationId: third.id,
          matchesUndone: 0,
        });
        await expect(
          (await post(ACCEPTANCE, body)).json(),
        ).resolves.toMatchObject({ outcome: "exact_replay" });
        expect(
          (await post(ACCEPTANCE, { ...body, reason: "Another." })).status,
        ).toBe(409);
        await expect(evidenceOf(third.id)).resolves.toMatchObject({
          isAccepted: true,
          exceptions: [
            {
              sequence: 1,
              reason: REASON,
              commandId: body.commandId,
              countsNow: true,
            },
          ],
        });

        const overview = reconciliationsAnswerSchema.parse(
          await (await get(OVERVIEW, {})).json(),
        );

        if (overview.state !== "found") {
          throw new Error("Expected the bank overview after acceptance.");
        }

        expect(overview.found.bankAccounts).toHaveLength(1);
        expect(overview.found.bankAccounts[0]?.reconciliations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              endDate: lastDay(-3),
              evidenceChanged: true,
              evidenceAccepted: true,
            }),
            expect.objectContaining({
              endDate: lastDay(-2),
              earlierChangedTo: null,
              evidenceAccepted: false,
            }),
          ]),
        );
        await finish(db, org, second);
      }));

    it("says why it did not accept, and reads no request it does not know", () =>
      atDesk(async (books) => {
        const { org } = books;
        const third = await changed(books);

        for (const [extra, status, code, error] of [
          [
            { reason: " " },
            422,
            "reason_missing",
            RECONCILIATION_REFUSED.reason_missing,
          ],
          [
            { changesSha256: "0".repeat(64) },
            409,
            "stale",
            EVIDENCE_CHANGED_AGAIN,
          ],
        ] as const) {
          await expect(
            saidIn(await post(ACCEPTANCE, await accepting(third.id, extra))),
          ).resolves.toStrictEqual({ status, code, error });
        }

        const body = await accepting(third.id);

        for (const extra of [
          { changesSha256: "x" },
          { reconciliationId: "x" },
          { expectedRevision: -1 },
        ]) {
          expect((await post(ACCEPTANCE, { ...body, ...extra })).status).toBe(
            400,
          );
        }

        for (const reconciliationId of ["", "x", randomUUID()]) {
          expect((await get(EVIDENCE, { reconciliationId })).status).toBe(404);
        }

        await withoutFinanceAuthority(db);
        await expect(evidenceOf(third.id)).resolves.toMatchObject({
          mayAccept: false,
        });
        expect((await post(ACCEPTANCE, body)).status).toBe(404);
        signIn(await staff(db, org, "development"), "development");
        expect((await post(ACCEPTANCE, body)).status).toBe(403);
        expect(
          (await get(EVIDENCE, { reconciliationId: third.id })).status,
        ).toBe(403);
      }));
  },
);
