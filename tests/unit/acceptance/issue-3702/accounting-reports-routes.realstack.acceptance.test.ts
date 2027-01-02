import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  GAPS,
  GET,
  LINES,
} from "../../../../packages/api/src/admin/accounting/reports";
import {
  REPORT_REFUSED,
  linesQuery,
  reportAnswerSchema,
  reportGapsAnswerSchema,
  reportLinesAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/reports-answer";
import { financialPosition } from "../../../../packages/api/src/admin/accounting/reports-figures";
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
import { month } from "./accounting-periods-harness";
import { LAST_MONTH, OPENED, sampleBook } from "./accounting-reports-book";
import type { Book } from "./accounting-reports-book";
import { callReports, reportsServiceFor } from "./accounting-reports-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/reports";

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the reports through the routes and the service",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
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
        async (name, args) => await callReports(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const requestFor = (
      path: string,
      given: Record<string, string | undefined>,
    ) => {
      const url = new URL(`${ROUTE}${path}`);

      for (const [name, value] of Object.entries(given)) {
        if (value !== undefined) {
          url.searchParams.set(name, value);
        }
      }

      return new NextRequest(url, { headers: caller.headers() });
    };

    type Given = Record<string, string | undefined>;

    const report = async (given: Given = {}) =>
      await GET(requestFor("", given));

    const lines = async (given: Given) =>
      await LINES(requestFor("/lines", given));

    const gaps = async (given: Given) => await GAPS(requestFor("/gaps", given));

    const found = async (given: Given = {}) => {
      const response = await report(given);
      expect(response.headers.get("cache-control")).toContain("no-store");
      const body = reportAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error(`Expected a report: ${body.state}`);
      }

      return body.report;
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inSample = async (run: (book: Book) => Promise<void>) => {
      await inTx(db, async () => {
        const book = await sampleBook(db);
        signIn(book.org.finance);
        await run(book);
      });
    };

    it("reads the same report, lines and gaps as the service", async () => {
      await inSample(async ({ org }) => {
        const service = reportsServiceFor(db, org.finance);
        const shown = await found({ lastMonth: LAST_MONTH });
        await expect(
          service.getReport({ lastMonth: LAST_MONTH }),
        ).resolves.toEqual({ outcome: "found", report: shown });

        const { cents, behind } = financialPosition(shown).cashTotal;
        const response = await lines(linesQuery(shown, behind));
        expect(response.headers.get("cache-control")).toContain("no-store");

        const { page } = reportLinesAnswerSchema.parse(await response.json());

        expect(page.debitCents - page.creditCents).toBe(cents);
        await expect(
          service.getReportLines(linesQuery(shown, behind)),
        ).resolves.toEqual({ outcome: "found", page });

        const last = page.lines.at(-1);

        const afterLast = reportLinesAnswerSchema.parse(
          await (await lines(linesQuery(shown, behind, last))).json(),
        );

        expect(afterLast.page).toMatchObject({
          count: page.count,
          lines: [],
          more: false,
        });

        const missing = reportGapsAnswerSchema.parse(
          await (await gaps({ lastMonth: LAST_MONTH })).json(),
        );

        expect(missing.gaps).toMatchObject({
          entries: shown.mark.entries,
          sharedCostMonths: 1,
          sharedCostMonthStarts: [month(-5)],
          currency: "usd",
        });
      });
    });

    it("says in words why it gives no report, and why it gives no lines", async () => {
      await inSample(async () => {
        const early = reportAnswerSchema.parse(
          await (await report({ lastMonth: month(-21) })).json(),
        );

        expect(early).toMatchObject({
          state: "before_opening",
          books: { openingDate: OPENED },
        });

        for (const [given, code] of [
          [{ lastMonth: month(400) }, "month_unknown"],
          [
            { firstMonth: month(-10), lastMonth: month(-7) },
            "months_not_in_one_year",
          ],
        ] as const) {
          const response = await report(given);
          expect(response.status, code).toBe(422);
          await expect(response.json()).resolves.toMatchObject({
            code,
            error: REPORT_REFUSED[code],
          });
        }

        const earlyGaps = await gaps({ lastMonth: month(-21) });
        expect(earlyGaps.status).toBe(422);
        await expect(earlyGaps.json()).resolves.toMatchObject({
          code: "before_opening",
          error: `Your books start on ${new Date(OPENED).toLocaleDateString("en-GB", { dateStyle: "long", timeZone: "UTC" })}. Choose that month or a later one.`,
        });

        const shown = await found();

        const moved = await lines(
          linesQuery(
            {
              ...shown,
              mark: { ...shown.mark, entries: shown.mark.entries - 1 },
            },
            {},
          ),
        );

        expect(moved.status).toBe(409);
        await expect(moved.json()).resolves.toMatchObject({
          code: "report_changed",
          error: REPORT_REFUSED.report_changed,
        });
      });
    });

    it("answers a malformed address and a foreign entity with nothing", async () => {
      await inSample(async () => {
        const other = await startedOrg(db);
        const shown = await found();
        const whole = linesQuery(shown, {});

        for (const given of [
          { lastMonth: "2026-02-30" },
          { lastMonth: "soon" },
          { month: LAST_MONTH },
          { legalEntityId: "1" },
          { legalEntityId: other.entity },
          { tenantId: other.tenant },
        ]) {
          expect((await report(given)).status, JSON.stringify(given)).toBe(404);
        }

        for (const extra of [
          { markEntries: undefined },
          { markEntries: "-1" },
          { accountRoles: "bank,vault" },
          { accountId: "1" },
          { fundName: "Relief" },
          { afterOrdinal: "1" },
          { legalEntityId: other.entity },
        ]) {
          expect(
            (await lines({ ...whole, ...extra })).status,
            JSON.stringify(extra),
          ).toBe(404);
        }

        expect((await gaps({})).status).toBe(404);
        expect(
          (await gaps({ lastMonth: LAST_MONTH, legalEntityId: other.entity }))
            .status,
        ).toBe(404);
      });
    });

    it("has no report before setup or before the books start", async () => {
      await inTx(db, async () => {
        signIn((await oneEntityTenant(db)).finance);
        await expect((await report()).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });

        signIn((await startedOrg(db)).finance);
        await expect((await report()).json()).resolves.toEqual({
          state: "books_not_started",
        });
        expect((await gaps({ lastMonth: LAST_MONTH })).status).toBe(404);
        expect(
          (await lines({ lastMonth: LAST_MONTH, markEntries: "0" })).status,
        ).toBe(404);
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inSample(async ({ org }) => {
        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await report()).status).toBe(403);
        expect((await lines({ chartEntryId: randomUUID() })).status).toBe(403);
        expect((await gaps({ lastMonth: LAST_MONTH })).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
