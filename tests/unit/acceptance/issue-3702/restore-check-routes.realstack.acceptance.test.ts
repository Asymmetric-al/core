import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CONFIRMATION,
  GET,
  PART,
} from "../../../../packages/api/src/admin/accounting/book-check";
import {
  BOOK_CHECK_CHANGED,
  BOOK_CHECK_REFUSED,
  bookCheckAnswerSchema,
  bookCheckEndedSchema,
  bookPartCheckedSchema,
} from "../../../../packages/api/src/admin/accounting/book-check-answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { ADMIN_URL, inTx, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  behindTheGuards,
  callChecks,
  checksServiceFor,
  countRows,
  exampleBook,
  holdBooks,
} from "./restore-check-harness";
import type { ExampleBook } from "./restore-check-harness";
import {
  TERMS_FAULT,
  changedDecision,
  onlyDecision,
} from "./restore-check-terms-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/book-check";

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the check of the books through the routes and the service",
  { timeout: 60_000 },
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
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
        async (name, args) => await callChecks(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const get = async (query = "") =>
      await GET(
        new NextRequest(`${ROUTE}${query}`, { headers: caller.headers() }),
      );

    const send = async (step: "parts" | "confirm", body: JsonObject) =>
      await (step === "parts" ? PART : CONFIRMATION)(
        new NextRequest(`${ROUTE}/${step}`, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const shown = async () => {
      const response = await get();
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = bookCheckAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected a check");
      }

      return body.check;
    };

    const part = (extra: JsonObject = {}): JsonObject => ({
      expectedSequence: 2,
      afterEntryId: null,
      commandId: randomUUID(),
      ...extra,
    });

    const confirmation = async (
      extra: JsonObject = {},
    ): Promise<JsonObject> => {
      const { progress, result } = await shown();

      return {
        expectedSequence: progress?.sequence ?? 0,
        resultSha256: result?.resultSha256 ?? "0".repeat(64),
        lookedAtMonths: true,
        settled: false,
        reason: "I looked at these months.",
        commandId: randomUUID(),
        ...extra,
      };
    };

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const inHeldBooks = async (run: (book: ExampleBook) => Promise<void>) => {
      await inTx(db, async () => {
        const book = await exampleBook(db);
        await holdBooks(db, { tenant: book.org.tenant });
        signIn(book.org.finance);
        await run(book);
      });
    };

    it("shows the hold, checks the entries and confirms the result", async () => {
      await inHeldBooks(async ({ org }) => {
        const held = await shown();
        expect(held).toMatchObject({
          legalEntityId: org.entity,
          state: "native",
          hold: "restore_check_due",
          mayCheck: true,
          progress: { sequence: 2, checked: 0, complete: false },
          result: null,
        });

        const command = part();
        const checked = await send("parts", command);
        expect(checked.status).toBe(200);
        expect(bookPartCheckedSchema.parse(await checked.json())).toMatchObject(
          {
            outcome: "applied",
            legalEntityId: org.entity,
            entries: held.progress?.entries,
            findings: 0,
            more: false,
          },
        );
        await expect(
          (await send("parts", command)).json(),
        ).resolves.toMatchObject({ outcome: "exact_replay" });

        const complete = await shown();
        expect(complete).toMatchObject({
          progress: { complete: true },
          result: { findings: [], canPass: true },
        });
        await expect(
          checksServiceFor(db, org.finance).getBookCheck({}),
        ).resolves.toEqual({ outcome: "found", check: complete });

        const ended = await send("confirm", await confirmation());
        expect(ended.status).toBe(200);
        expect(bookCheckEndedSchema.parse(await ended.json())).toMatchObject({
          outcome: "applied",
          ended: "passed",
        });
        await expect(shown()).resolves.toMatchObject({
          hold: null,
          progress: null,
          earlier: [{ ended: "passed", reason: "I looked at these months." }],
        });
      });
    });

    it("names the entry that is wrong and records that the check failed", async () => {
      await inHeldBooks(async (book) => {
        await behindTheGuards(
          db,
          ["private.accounting_entries"],
          "UPDATE private.accounting_entries SET reason = 'Another reason.' WHERE id = $1",
          [book.accrual],
        );
        await send("parts", part());
        await expect(shown()).resolves.toMatchObject({
          result: {
            canPass: false,
            findings: [
              {
                fault: "text_changed",
                entryId: book.accrual,
                canSettle: false,
              },
            ],
          },
        });

        const ended = await send(
          "confirm",
          await confirmation({ lookedAtMonths: false, reason: null }),
        );

        await expect(ended.json()).resolves.toMatchObject({ ended: "failed" });
        await expect(shown()).resolves.toMatchObject({
          hold: "restore_check_failed",
          earlier: [{ ended: "failed" }],
        });
      });
    });

    it("names a decision that differs from its audit record by its Fund and its own ID", async () => {
      await inHeldBooks(async ({ org, fund }) => {
        const { id } = await onlyDecision(db, org);
        await changedDecision(
          db,
          id,
          "donor_restriction = 'with_donor_restrictions'",
        );
        await send("parts", part());

        const { result } = await shown();
        expect(result?.canPass).toBe(false);
        expect(
          result?.findings.filter(({ entryId }) => entryId === null),
        ).toStrictEqual([
          {
            fault: TERMS_FAULT,
            canSettle: false,
            entryId: null,
            entryDate: null,
            amountCents: null,
            releaseId: null,
            postingIntentId: null,
            periodStart: null,
            toState: null,
            guard: null,
            fundId: fund,
            decisionId: id,
          },
        ]);
      });
    });

    it("says in words what stops a request", async () => {
      await inHeldBooks(async () => {
        const early = await send("confirm", await confirmation());
        expect(early.status).toBe(422);
        await expect(early.json()).resolves.toMatchObject({
          code: "check_not_complete",
          error: BOOK_CHECK_REFUSED.check_not_complete,
        });
        await send("parts", part());

        for (const [extra, code] of [
          [{ lookedAtMonths: false }, "months_not_looked_at"],
          [{ reason: " " }, "reason_missing"],
          [{ reason: null }, "reason_missing"],
          [{ reason: "a".repeat(501) }, "reason_too_long"],
        ] as const) {
          const response = await send("confirm", await confirmation(extra));
          expect(response.status, code).toBe(422);
          await expect(response.json()).resolves.toMatchObject({
            code,
            error: BOOK_CHECK_REFUSED[code],
          });
        }
      });
    });

    it("says that the check or the books changed, and that a request was already used", async () => {
      await inHeldBooks(async ({ org }) => {
        const command = part();
        expect((await send("parts", command)).status).toBe(200);
        const used = await send("parts", { ...command, expectedSequence: 1 });
        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
        const seen = await confirmation();
        await holdBooks(db, { tenant: org.tenant });

        for (const [step, body] of [
          ["parts", part()],
          ["confirm", seen],
        ] as const) {
          const stale = await send(step, body);
          expect(stale.status, step).toBe(409);
          await expect(stale.json()).resolves.toMatchObject({
            code: "stale",
            error: BOOK_CHECK_CHANGED,
          });
        }
      });
    });

    it("answers a malformed request, a foreign entity and an unknown field without writing", async () => {
      await inHeldBooks(async ({ org }) => {
        const other = await startedOrg(db);
        const before = await countRows(db, org.tenant);
        const seen = await confirmation();

        for (const [step, body] of [
          ["parts", part({ expectedSequence: -1 })],
          ["parts", part({ afterEntryId: "1" })],
          ["parts", part({ commandId: "1" })],
          ["confirm", { ...seen, resultSha256: "1" }],
          ["confirm", { ...seen, lookedAtMonths: "yes" }],
          ["confirm", { ...seen, settled: null }],
        ] as const) {
          expect(
            (await send(step, body)).status,
            `${step} ${JSON.stringify(body)}`,
          ).toBe(400);
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.tenant },
        ]) {
          expect((await send("parts", part(extra))).status).toBe(404);
          expect((await send("confirm", { ...seen, ...extra })).status).toBe(
            404,
          );
        }

        expect((await get(`?legalEntityId=${other.entity}`)).status).toBe(404);
        expect((await get("?part=1")).status).toBe(404);
        await expect(countRows(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("has nothing to check before setup or before the books start", async () => {
      await inTx(db, async () => {
        const fresh = await oneEntityTenant(db);
        signIn(fresh.finance);
        await expect((await get()).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });
        await expect(
          (await send("parts", part())).json(),
        ).resolves.toMatchObject({ code: "setup_not_started" });

        const org = await startedOrg(db);
        signIn(org.finance);
        await expect(shown()).resolves.toMatchObject({
          state: "not_managed",
          hold: null,
          progress: null,
          earlier: [],
        });
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inHeldBooks(async ({ org }) => {
        const seen = await confirmation();
        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);
        expect((await send("parts", part())).status).toBe(403);
        expect((await send("confirm", seen)).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
