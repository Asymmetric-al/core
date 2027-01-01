import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  BOOKS_REFUSED,
  accountingBooksAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/answer";
import {
  ABANDON,
  APPROVE,
  GET,
  POST,
} from "../../../../packages/api/src/admin/accounting/books";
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
import type { Org } from "../issue-1041/accounting-policy-harness";
import { ADMIN_URL, inTx, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { CHART, OPENING, OPENING_MONTH } from "./native-books-answers";
import {
  NOTHING,
  bookEffects,
  booksServiceFor,
  callBooks,
  confirmNativePolicy,
  whileBooksCanStart,
} from "./native-books-harness";

const ANSWERS = {
  outsideBooks: "none",
  basis: "accrual",
  currency: "usd",
  foreignItems: "none",
  fieldOffices: "none",
  fiscalYearFirstMonth: OPENING_MONTH,
  openingDate: OPENING,
  chart: CHART.map(({ account_role: accountRole, ...words }) => ({
    accountRole,
    ...words,
  })),
};

describe.skipIf(!ADMIN_URL)(
  "AL-3702: Native books through the route and the service",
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
        async (name, args) => await callBooks(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const ROUTE = "https://admin.example.test/api/admin/accounting/books";

    const get = async (query = "") =>
      await GET(
        new NextRequest(`${ROUTE}${query}`, { headers: caller.headers() }),
      );

    const send = async (handler: typeof POST, body: JsonObject) =>
      await handler(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const booksShown = async () => {
      const response = await get();
      expect(response.headers.get("cache-control")).toContain("no-store");
      const body = accountingBooksAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected the books");
      }

      return body.books;
    };

    const preparing = async (extra: JsonObject = {}) => {
      const books = await booksShown();

      return {
        answers: ANSWERS,
        expectedPreparation: books.preparations[0]?.preparation ?? 0,
        attested: true,
        attestationSha256: books.attestation.sha256,
        commandId: randomUUID(),
        ...extra,
      };
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inOrg = async (run: (org: Org) => Promise<void>) => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        signIn(org.finance);
        await run(org);
      });
    };

    it("prepares, refuses today, starts once it can, and reads the same as the service", async () => {
      await inOrg(async (org) => {
        await expect(booksShown()).resolves.toMatchObject({
          legalEntityId: org.entity,
          state: "not_managed",
          canStart: false,
          refusal: null,
          preparations: [],
        });
        const command = await preparing();
        const first = await send(POST, command);
        expect(first.status).toBe(200);
        await expect(first.json()).resolves.toEqual({
          outcome: "applied",
          legalEntityId: org.entity,
          preparation: 1,
        });
        await expect((await send(POST, command)).json()).resolves.toMatchObject(
          { outcome: "exact_replay" },
        );

        const books = await booksShown();
        const [prepared] = books.preparations;
        await expect(
          booksServiceFor(db, org.finance).getBooks({}),
        ).resolves.toEqual({ outcome: "found", books });
        expect(prepared).toMatchObject({
          answers: ANSWERS,
          attestation: books.attestation.text,
          waitingFor: ["policy_not_confirmed", "books_not_usable_yet"],
          decision: null,
        });
        await confirmNativePolicy(db, org);

        const approval = {
          legalEntityId: org.entity,
          preparation: 1,
          contentSha256: prepared?.contentSha256 ?? "",
          accepted: true,
          reason: "We start our books here.",
          commandId: randomUUID(),
        };

        const early = await send(APPROVE, approval);
        expect(early.status).toBe(422);
        await expect(early.json()).resolves.toMatchObject({
          code: "books_not_usable_yet",
          error: BOOKS_REFUSED.books_not_usable_yet,
        });

        await whileBooksCanStart(db, async () => {
          expect((await send(APPROVE, approval)).status).toBe(200);
        });
        await expect(booksShown()).resolves.toMatchObject({
          state: "native",
          kind: "core_ledger",
          preparations: [
            { decision: { outcome: "approved", reason: approval.reason } },
          ],
        });
      });
    });

    it("abandons a preparation, and says when the page is behind or the request was used", async () => {
      await inOrg(async (org) => {
        const old = await preparing();
        await send(POST, old);

        const command = {
          preparation: 1,
          reason: "The wrong year.",
          commandId: randomUUID(),
        };

        expect((await send(ABANDON, command)).status).toBe(200);
        const used = await send(ABANDON, { ...command, reason: "Other" });
        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });

        const stale = await send(POST, { ...old, commandId: randomUUID() });
        expect(stale.status).toBe(409);
        await expect(stale.json()).resolves.toMatchObject({ code: "stale" });
        await expect(bookEffects(db, [org.tenant])).resolves.toMatchObject({
          preparations: 1,
          decisions: 1,
        });
      });
    });

    it("says in plain words why an answer stops the preparation", async () => {
      await inOrg(async (org) => {
        const response = await send(
          POST,
          await preparing({ answers: { ...ANSWERS, foreignItems: "exist" } }),
        );

        expect(response.status).toBe(422);
        await expect(response.json()).resolves.toMatchObject({
          code: "foreign_items",
          error: BOOKS_REFUSED.foreign_items,
        });
        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("says in plain words what is wrong with the chart", async () => {
      await inOrg(async (org) => {
        const chart = ANSWERS.chart.filter(
          ({ accountRole }) => accountRole !== "bank",
        );

        const response = await send(
          POST,
          await preparing({ answers: { ...ANSWERS, chart } }),
        );

        expect(response.status).toBe(422);
        await expect(response.json()).resolves.toMatchObject({
          code: "role_needs_account",
          error: BOOKS_REFUSED.role_needs_account,
        });
        await expect(bookEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("answers a malformed request, a foreign entity and an unknown field without writing", async () => {
      await inOrg(async (org) => {
        const other = await startedOrg(db);
        const command = await preparing();

        for (const bad of [
          { answers: { ...ANSWERS, basis: "cash" } },
          { answers: { ...ANSWERS, openingDate: "2026-02-30" } },
          { answers: { ...ANSWERS, rate: 1 } },
          { answers: { ...ANSWERS, chart: undefined } },
          { answers: { ...ANSWERS, chart: [{ accountRole: "cash" }] } },
          { expectedPreparation: -1 },
          { attested: "yes" },
          { attestationSha256: "short" },
          { commandId: "1" },
        ]) {
          const response = await send(POST, { ...command, ...bad });
          expect(response.status, JSON.stringify(bad)).toBe(400);
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.tenant },
          { destination: "xero" },
        ]) {
          const response = await send(POST, { ...command, ...extra });
          expect(response.status, JSON.stringify(extra)).toBe(404);
        }

        expect((await get(`?legalEntityId=${other.entity}`)).status).toBe(404);
        expect((await get("?kind=xero")).status).toBe(404);
        await expect(
          bookEffects(db, [org.tenant, other.tenant]),
        ).resolves.toEqual(NOTHING);
      });
    });

    it("says at the route that setup has not started", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        signIn(org.finance);
        await expect((await get()).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });

        const response = await send(ABANDON, {
          preparation: 1,
          reason: "x",
          commandId: randomUUID(),
        });

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          code: "setup_not_started",
        });
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inOrg(async (org) => {
        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);

        for (const handler of [POST, ABANDON, APPROVE]) {
          expect((await send(handler, {})).status).toBe(403);
        }

        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
