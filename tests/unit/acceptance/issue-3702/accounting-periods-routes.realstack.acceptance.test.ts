import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  GET,
  POST,
} from "../../../../packages/api/src/admin/accounting/periods";
import {
  PERIODS_CHANGED,
  PERIOD_REFUSED,
  accountingPeriodsAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/periods-answer";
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
import { entryBooks, entryOf, posted } from "./accounting-entries-harness";
import {
  CHANGES,
  booksSince,
  callPeriods,
  hardClose,
  month,
  periodsServiceFor,
  softClose,
} from "./accounting-periods-harness";
import type { Org } from "./chart-of-accounts-harness";
import { rowsOf } from "./native-books-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/periods";

const SECOND = month(-2);

const LAST = month(-1);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the periods through the route and the service",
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
        async (name, args) => await callPeriods(db, who, name, args, proof),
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

    const post = async (body: JsonObject) =>
      await POST(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const shown = async () => {
      const response = await get();
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = accountingPeriodsAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected the periods");
      }

      return body.periods;
    };

    const closing = (extra: JsonObject = {}): JsonObject => ({
      action: "soft_close",
      periodStart: SECOND,
      expectedRevision: 0,
      reason: "The bank agrees.",
      commandId: randomUUID(),
      ...extra,
    });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inBooks = async (run: (org: Org) => Promise<void>) => {
      await inTx(db, async () => {
        const org = await booksSince(db, 2);
        signIn(org.finance);
        await run(org);
      });
    };

    it("reads the same periods as the service", async () => {
      await inBooks(async (org) => {
        await softClose(db, org, SECOND);
        const periods = await shown();
        await expect(
          periodsServiceFor(db, org.finance).getPeriods({}),
        ).resolves.toEqual({ outcome: "found", periods });
        expect(periods).toMatchObject({
          legalEntityId: org.entity,
          state: "native",
          revision: 1,
          twoPeople: false,
          mayOpenFully: false,
        });
        expect(periods.periods).toHaveLength(12);
        expect(periods.periods[0]).toMatchObject({
          periodStart: SECOND,
          state: "soft_closed",
          changes: [{ sequence: 1, toState: "soft_closed" }],
        });
      });
    });

    it("shows what a month still holds in a shared-cost pool", async () => {
      await inTx(db, async () => {
        const books = await entryBooks(db);
        const { org, expense, general } = books;
        signIn(org.finance);

        const lines = z
          .array(z.record(z.string(), z.json()))
          .parse(entryOf(books).lines);

        await posted(
          db,
          org,
          entryOf(books, {
            lines: lines.map((line) =>
              line.account_id === expense.id
                ? { ...line, expense_function: "shared_cost_pool" }
                : line,
            ),
          }),
        );
        const { periods } = await shown();
        expect(
          periods.filter(({ sharedCosts }) => sharedCosts.length > 0),
        ).toMatchObject([
          {
            periodStart: LAST,
            softCloseRefusal: "earlier_period_open",
            sharedCosts: [
              {
                fundId: general,
                accountId: expense.id,
                activityRegion: "united_states",
                amountCents: 12_500,
              },
            ],
          },
        ]);
      });
    });

    it("closes and reopens a period, and answers a repeat once", async () => {
      await inBooks(async (org) => {
        const command = closing();
        const first = await post(command);
        expect(first.status).toBe(200);

        const answer = {
          outcome: "applied",
          legalEntityId: org.entity,
          periodStart: SECOND,
          revision: 1,
        };

        await expect(first.json()).resolves.toEqual(answer);
        await expect((await post(command)).json()).resolves.toEqual({
          ...answer,
          outcome: "exact_replay",
        });
        expect(
          (
            await post(
              closing({ action: "reopen_to_open", expectedRevision: 1 }),
            )
          ).status,
        ).toBe(200);

        const { revision, periods } = await shown();
        expect(revision).toBe(2);
        expect(periods[0]).toMatchObject({
          periodStart: SECOND,
          state: "open",
        });
      });
    });

    it("says in words what stops a request", async () => {
      await inBooks(async (org) => {
        for (const [extra, code] of [
          [{ periodStart: LAST }, "earlier_period_open"],
          [{ periodStart: month(0) }, "period_not_over"],
          [{ periodStart: month(-3) }, "period_unknown"],
          [{ reason: " " }, "reason_missing"],
          [{ reason: "a".repeat(501) }, "reason_too_long"],
          [{ action: "reopen_to_open" }, "period_is_open"],
        ] as const) {
          const response = await post(closing(extra));
          expect(response.status, code).toBe(422);
          await expect(response.json()).resolves.toMatchObject({
            code,
            error: PERIOD_REFUSED[code],
          });
        }

        await softClose(db, org, SECOND);
        await hardClose(db, org, SECOND);

        const full = await post(
          closing({ action: "reopen_to_open", expectedRevision: 2 }),
        );

        expect(full.status).toBe(422);
        await expect(full.json()).resolves.toMatchObject({
          code: "full_opening_not_allowed",
        });
      });
    });

    it("asks for a fresh proof of identity before it reopens a hard closed month", async () => {
      await inBooks(async (org) => {
        await softClose(db, org, SECOND);
        await hardClose(db, org, SECOND);

        const command = closing({
          action: "reopen_to_soft_closed",
          expectedRevision: 2,
        });

        proof = "old";
        const refused = await post(command);
        expect(refused.status).toBe(403);
        expect(refused.headers.get("x-asym-fresh-proof")).toBe("required");
        await expect(refused.json()).resolves.toMatchObject({
          code: "FRESH_PROOF_REQUIRED",
        });
        proof = "fresh";
        expect((await post(command)).status).toBe(200);
      });
    });

    it("says that somebody else was first, and that a request was already used", async () => {
      await inBooks(async () => {
        const command = closing();
        expect((await post(command)).status).toBe(200);
        const stale = await post(closing({ periodStart: LAST }));
        expect(stale.status).toBe(409);
        await expect(stale.json()).resolves.toMatchObject({
          code: "stale",
          error: PERIODS_CHANGED,
        });
        const used = await post({ ...command, reason: "Another." });
        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
      });
    });

    it("answers a malformed request, a hard close, a foreign entity and an unknown field without writing", async () => {
      await inBooks(async (org) => {
        const other = await startedOrg(db);

        for (const extra of [
          { action: "hard_close" },
          { periodStart: "2026-02-30" },
          { expectedRevision: -1 },
          { reason: null },
          { commandId: "1" },
        ]) {
          expect(
            (await post(closing(extra))).status,
            JSON.stringify(extra),
          ).toBe(400);
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.tenant },
        ]) {
          expect((await post(closing(extra))).status).toBe(404);
        }

        expect((await get(`?legalEntityId=${other.entity}`)).status).toBe(404);
        expect((await get("?kind=xero")).status).toBe(404);
        await expect(rowsOf(db, CHANGES, [org.tenant])).resolves.toEqual([]);
      });
    });

    it("closes nothing before setup or before the books start", async () => {
      await inTx(db, async () => {
        const fresh = await oneEntityTenant(db);
        signIn(fresh.finance);
        await expect((await get()).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });
        await expect((await post(closing())).json()).resolves.toMatchObject({
          code: "setup_not_started",
        });

        const org = await startedOrg(db);
        signIn(org.finance);
        await expect(shown()).resolves.toMatchObject({
          state: "not_managed",
          periods: [],
        });
        await expect((await post(closing())).json()).resolves.toMatchObject({
          code: "books_not_started",
        });
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inBooks(async (org) => {
        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);
        expect((await post(closing())).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
