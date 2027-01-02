import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { postingSetupAnswerSchema } from "../../../../packages/api/src/admin/accounting/answer";
import {
  ACCOUNT,
  DESIGNATION,
  GET,
} from "../../../../packages/api/src/admin/accounting/chart";
import {
  CHART_CHANGED,
  CHART_REFUSED,
  accountingChartAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/chart-answer";
import {
  ACCOUNT_ROLES,
  CENTS_LIMIT,
  RATE_LIMIT,
  nativeChoiceSchema,
  nativeChoicesSchema,
} from "../../../../packages/api/src/admin/accounting/native-choices";
import {
  POST as CONFIRM,
  GET as READ_POLICY,
} from "../../../../packages/api/src/admin/accounting/policy";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  WITHIN,
  callAccounting,
  startedOrg,
} from "../issue-1041/accounting-policy-harness";
import type { Org } from "../issue-1041/accounting-policy-harness";
import { readRow } from "../issue-2681/postgres-result";
import { ADMIN_URL, inTx, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  addFund,
  auditsOf,
  bookkeeping,
  callChart,
  chartServiceFor,
} from "./chart-of-accounts-harness";
import { NATIVE } from "./native-books-answers";
import { prepare } from "./native-books-harness";

const CHART_NAMES = new Set([
  "read_accounting_chart",
  "change_accounting_account",
  "record_board_designation",
]);

const ROUTE = "https://admin.example.test/api/admin/accounting/chart";

const POLICY = "https://admin.example.test/api/admin/accounting/policy";

const REASON = "Our accountant asked for this.";

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the chart of accounts through the route and the service",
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
        async (name, args) =>
          CHART_NAMES.has(name)
            ? await callChart(db, who, name, args)
            : await callAccounting(db, who, name, args),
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

    const send = async (handler: typeof ACCOUNT, body: JsonObject) =>
      await handler(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const chartShown = async () => {
      const response = await get();
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = accountingChartAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected the chart");
      }

      return body.chart;
    };

    const bankShown = async () => {
      const bank = (await chartShown()).accounts.find(
        ({ accountRole }) => accountRole === "bank",
      );

      if (!bank) {
        throw new Error("Expected a bank account");
      }

      return bank;
    };

    const adding = (extra: JsonObject = {}): JsonObject => ({
      action: "add",
      accountRole: "bank",
      number: "1010",
      name: "Savings account",
      reason: REASON,
      commandId: randomUUID(),
      ...extra,
    });

    const designating = (extra: JsonObject = {}): JsonObject => ({
      designationId: null,
      expectedRevision: 0,
      name: "Building repairs",
      amountCents: 2_500_000,
      decidedBy: "Board of directors",
      decidedOn: "2026-01-15",
      reason: "Minutes of 15 January.",
      commandId: randomUUID(),
      ...extra,
    });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inBooks = async (run: (org: Org) => Promise<void>) => {
      await inTx(db, async () => {
        const org = await bookkeeping(db);
        signIn(org.finance);
        await run(org);
      });
    };

    it("knows the same uses of an account as the database, in the same order", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          "SELECT account_role FROM private.accounting_account_roles() ORDER BY place",
        );

        expect(rows.map(({ account_role: use }) => String(use))).toEqual([
          ...ACCOUNT_ROLES,
        ]);
      });
    });

    it("knows the same policy choices, answers and limits as the database", async () => {
      const choiceRow = z.object({
        choice: nativeChoiceSchema,
        answers: z.array(z.string()),
        takes: z.enum(["rate", "amount"]).nullable(),
      });

      await inTx(db, async () => {
        const { rows } = await db.query(
          "SELECT choice, answers, takes FROM private.accounting_native_policy_choices() ORDER BY place",
        );

        const kept = rows.map((row) => choiceRow.parse(row));
        expect(kept.map(({ choice }) => choice)).toEqual(
          nativeChoiceSchema.options,
        );

        for (const { choice, answers, takes } of kept) {
          const field = nativeChoicesSchema.shape[choice];
          const limit = takes === "rate" ? RATE_LIMIT : CENTS_LIMIT;

          const options = "options" in field ? field.options : [];
          expect(takes === null ? options : answers, choice).toEqual(answers);

          for (const answer of answers) {
            expect(field.safeParse(answer).success, choice).toBe(true);
          }

          expect(field.safeParse(limit).success, choice).toBe(takes !== null);
          expect(field.safeParse(limit + 1).success, choice).toBe(false);

          for (const amount of [limit, limit + 1]) {
            const { rows: found } = await db.query(
              "SELECT private.accounting_native_choices_problem($1::jsonb) AS problem",
              [JSON.stringify({ ...NATIVE, [choice]: amount })],
            );

            expect(readRow(found[0]).problem, choice).toBe(
              takes !== null && amount === limit
                ? null
                : "choice_answer_unknown",
            );
          }
        }
      });
    });

    it("reads the same chart as the service, with Giving's Funds as they are now", async () => {
      await inBooks(async (org) => {
        const fund = await addFund(db, org);
        const chart = await chartShown();
        await expect(
          chartServiceFor(db, org.finance).getChart({}),
        ).resolves.toEqual({ outcome: "found", chart });
        expect(chart).toMatchObject({
          legalEntityId: org.entity,
          state: "native",
          designations: [],
          designatedCents: "0",
          funds: [
            {
              fundId: fund,
              restrictionClass: "unrestricted",
              isActive: true,
              holdsAddedFees: false,
            },
            { name: "Operations" },
          ],
          policy: { confirmed: true },
        });
        expect(chart.accounts).toHaveLength(ACCOUNT_ROLES.length);
        expect(chart.kinds.map(({ accountRole }) => accountRole)).toEqual([
          ...ACCOUNT_ROLES,
        ]);
      });
    });

    it("adds, renames and retires an account, and answers a repeat once", async () => {
      await inBooks(async (org) => {
        const command = adding();
        const first = await send(ACCOUNT, command);
        expect(first.status).toBe(200);
        await expect(first.json()).resolves.toEqual({
          outcome: "applied",
          legalEntityId: org.entity,
          accountId: command.commandId,
          revision: 1,
        });
        await expect(
          (await send(ACCOUNT, command)).json(),
        ).resolves.toMatchObject({ outcome: "exact_replay" });

        const bank = await bankShown();

        const renamed = {
          action: "change",
          accountId: bank.accountId,
          expectedRevision: bank.revision,
          accountRole: "bank",
          number: "1001",
          name: "Operating account",
          reason: REASON,
          commandId: randomUUID(),
        };

        expect((await send(ACCOUNT, renamed)).status).toBe(200);

        const retired = await send(ACCOUNT, {
          action: "retire",
          accountId: bank.accountId,
          expectedRevision: 2,
          reason: REASON,
          commandId: randomUUID(),
        });

        expect(retired.status).toBe(200);
        expect((await chartShown()).accounts).toContainEqual(
          expect.objectContaining({
            accountId: bank.accountId,
            number: "1001",
            name: "Operating account",
            revision: 3,
            kindIsFixed: true,
          }),
        );
        await expect(
          auditsOf(db, org.tenant, "accounting_account_%"),
        ).resolves.toHaveLength(3);
      });
    });

    it("records a designation, and says in words what stops one", async () => {
      await inBooks(async () => {
        const command = designating();
        expect((await send(DESIGNATION, command)).status).toBe(200);
        await expect(chartShown()).resolves.toMatchObject({
          designatedCents: "2500000",
          designations: [
            {
              designationId: command.commandId,
              revision: 1,
              amountCents: 2_500_000,
              decidedBy: "Board of directors",
              decidedOn: "2026-01-15",
              reason: "Minutes of 15 January.",
            },
          ],
        });

        for (const [extra, code] of [
          [{ amountCents: 0 }, "designation_amount_invalid"],
          [{ decidedBy: " " }, "decided_by_invalid"],
          [{ decidedOn: "2999-01-01" }, "decided_on_in_the_future"],
          [{ reason: " " }, "reason_missing"],
        ] as const) {
          const response = await send(DESIGNATION, designating(extra));
          expect(response.status, code).toBe(422);
          await expect(response.json()).resolves.toMatchObject({
            code,
            error: CHART_REFUSED[code],
          });
        }
      });
    });

    it("says that somebody else was first, and that a request was already used", async () => {
      await inBooks(async () => {
        const bank = await bankShown();

        const change = {
          action: "change",
          accountId: bank.accountId,
          expectedRevision: 1,
          accountRole: "bank",
          number: "1000",
          name: "Main account",
          reason: REASON,
          commandId: randomUUID(),
        };

        expect((await send(ACCOUNT, change)).status).toBe(200);

        const stale = await send(ACCOUNT, {
          ...change,
          name: "Other",
          commandId: randomUUID(),
        });

        expect(stale.status).toBe(409);
        await expect(stale.json()).resolves.toMatchObject({
          code: "stale",
          error: CHART_CHANGED,
        });

        const used = await send(ACCOUNT, { ...change, name: "Other" });
        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
      });
    });

    it("answers a malformed request, a foreign entity and an unknown field without writing", async () => {
      await inBooks(async (org) => {
        const other = await startedOrg(db);

        for (const [handler, bad] of [
          [ACCOUNT, adding({ accountRole: "cash" })],
          [ACCOUNT, adding({ action: "delete" })],
          [ACCOUNT, adding({ accountId: randomUUID() })],
          [ACCOUNT, adding({ commandId: "1" })],
          [ACCOUNT, adding({ action: "retire" })],
          [DESIGNATION, designating({ amountCents: 1.5 })],
          [DESIGNATION, designating({ amountCents: -1 })],
          [DESIGNATION, designating({ decidedOn: "2026-02-30" })],
          [DESIGNATION, designating({ expectedRevision: 1 })],
          [DESIGNATION, designating({ designationId: randomUUID() })],
        ] as const) {
          const response = await send(handler, bad);
          expect(response.status, JSON.stringify(bad)).toBe(400);
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.tenant },
        ]) {
          expect((await send(ACCOUNT, adding(extra))).status).toBe(404);
          expect((await send(DESIGNATION, designating(extra))).status).toBe(
            404,
          );
        }

        expect((await get(`?legalEntityId=${other.entity}`)).status).toBe(404);
        expect((await get("?kind=xero")).status).toBe(404);
        await expect(
          auditsOf(db, org.tenant, "accounting_account_%"),
        ).resolves.toEqual([]);
        await expect(
          auditsOf(db, org.tenant, "board_designation_%"),
        ).resolves.toEqual([]);
      });
    });

    it("refuses to change accounts before setup or before the books start", async () => {
      await inTx(db, async () => {
        const fresh = await oneEntityTenant(db);
        signIn(fresh.finance);
        await expect((await get()).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });
        await expect(
          (await send(ACCOUNT, adding())).json(),
        ).resolves.toMatchObject({ code: "setup_not_started" });

        const org = await startedOrg(db);
        signIn(org.finance);
        await expect(chartShown()).resolves.toMatchObject({
          state: "not_managed",
          accounts: [],
          policy: null,
        });

        for (const response of [
          await send(ACCOUNT, adding()),
          await send(DESIGNATION, designating()),
        ]) {
          expect(response.status).toBe(422);
          await expect(response.json()).resolves.toMatchObject({
            code: "books_not_started",
          });
        }
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inBooks(async (org) => {
        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);
        expect((await send(ACCOUNT, adding())).status).toBe(403);
        expect((await send(DESIGNATION, designating())).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });

    it("tells a reader who asks about Native books that no longer count, instead of failing", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        signIn(org.finance);

        const query = new URLSearchParams({
          refunds: WITHIN,
          lostDisputes: WITHIN,
          nativeBooks: JSON.stringify(NATIVE),
        });

        const response = await READ_POLICY(
          new NextRequest(`${POLICY}?${query}`, { headers: caller.headers() }),
        );

        expect(response.status).toBe(422);

        await expect(response.json()).resolves.toMatchObject({
          code: "native_choices_not_asked",
        });
      });
    });

    it("asks for the choices for Native books in the one policy, and confirms them with it", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        signIn(org.finance);

        const setupShown = async (query = "") => {
          const response = await READ_POLICY(
            new NextRequest(`${POLICY}${query}`, { headers: caller.headers() }),
          );

          expect(response.status).toBe(200);

          const body = postingSetupAnswerSchema.parse(await response.json());

          if (body.state !== "found") {
            throw new Error("Expected the rules");
          }

          return body.setup;
        };

        expect((await setupShown()).proposed.choices).toEqual({
          refunds: WITHIN,
          lostDisputes: WITHIN,
        });
        await prepare(db, org);

        const { proposed } = await setupShown();
        expect(proposed.choices.nativeBooks).toEqual(NATIVE);

        const choices = {
          refunds: WITHIN,
          lostDisputes: WITHIN,
          nativeBooks: {
            ...NATIVE,
            operations_in_usd: "confirmed",
            year_end_exception: 250_000,
          },
        };

        const asked = new URLSearchParams({
          refunds: WITHIN,
          lostDisputes: WITHIN,
          nativeBooks: JSON.stringify(choices.nativeBooks),
        });

        const reviewed = (await setupShown(`?${asked}`)).proposed;
        expect(reviewed.choices).toEqual(choices);
        expect(reviewed.acceptance).toContain("for our books in Asym");

        for (const broken of ["{", '{"wire_fee":"x"}', "[]"]) {
          asked.set("nativeBooks", broken);

          const response = await READ_POLICY(
            new NextRequest(`${POLICY}?${asked}`, {
              headers: caller.headers(),
            }),
          );

          expect(response.status, broken).toBe(400);
        }

        const confirmed = await send(CONFIRM, {
          choices,
          expectedVersion: 0,
          contentSha256: reviewed.contentSha256,
          accepted: true,
          reason: null,
          commandId: randomUUID(),
        });

        expect(confirmed.status).toBe(200);
        expect((await setupShown()).versions[0]?.choices).toEqual(choices);
        expect((await chartShown()).policy).toMatchObject({ confirmed: true });
      });
    });
  },
);
