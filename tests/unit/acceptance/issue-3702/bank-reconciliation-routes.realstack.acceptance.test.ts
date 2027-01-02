import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  POST as POST_ENTRY,
  PREVIEW,
} from "../../../../packages/api/src/admin/accounting/entries";
import {
  balanceIsReconciled,
  entryPreviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/entries-answer";
import {
  FINISHED,
  GET,
  LINK,
  LIST,
  MATCHES,
  ONE,
  SETTLEMENT,
  STATEMENT,
} from "../../../../packages/api/src/admin/accounting/reconciliation";
import {
  RECONCILIATION_CHANGED,
  RECONCILIATION_REFUSED,
  finishedReconciliationAnswerSchema,
  reconciliationAnswerSchema,
  reconciliationChangedSchema,
  reconciliationListAnswerSchema,
  reconciliationsAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/reconciliation-answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import {
  ADMIN_URL,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { callEntries } from "./accounting-entries-harness";
import {
  FIRST,
  begun as startedOn,
  callReconciliation,
  day,
  imported,
  kept,
  lastDay,
  match,
  moved,
  plainDesk,
  sample,
  settle,
  together,
} from "./bank-reconciliation-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/reconciliation";

const CHECKED = "Checked against the paper statement.";

const OPENING_LIST = [
  {
    openItemId: null,
    date: day(-4, 25),
    reference: "Check 501",
    amountCents: -30_000,
    missingFrom: null,
  },
  {
    openItemId: null,
    date: day(-4, 27),
    reference: "Check 502",
    amountCents: -20_000,
    missingFrom: null,
  },
];

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a bank reconciliation through its routes",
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
          name.endsWith("_accounting_entry")
            ? await callEntries(db, who, name, args)
            : await callReconciliation(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const get = async (read: typeof GET, query: Record<string, string> = {}) =>
      await read(
        new NextRequest(`${ROUTE}?${new URLSearchParams(query)}`, {
          headers: caller.headers(),
        }),
      );

    const post = async (write: typeof LINK, body: JsonObject) =>
      await write(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    async function found<Found>(
      schema: z.ZodType<
        { state: "found"; found: Found } | { state: "blocked"; reason: string }
      >,
      response: Response,
    ) {
      expect(response.headers.get("cache-control")).toContain("no-store");
      const answer = schema.parse(await response.json());

      if (answer.state !== "found") {
        throw new Error(answer.reason);
      }

      return answer.found;
    }

    const overview = async () =>
      await found(reconciliationsAnswerSchema, await get(GET));

    const one = async (reconciliationId: string) =>
      await found(
        reconciliationAnswerSchema,
        await get(ONE, { reconciliationId }),
      );

    const listed = async (
      reconciliationId: string,
      list: "bank" | "books" | "matches",
      extra: Record<string, string> = {},
    ) =>
      await found(
        reconciliationListAnswerSchema,
        await get(LIST, { reconciliationId, list, ...extra }),
      );

    const statement = (
      bankAccountId: string,
      extra: JsonObject = {},
    ): JsonObject => ({
      bankAccountId,
      reconciliationId: null,
      endDate: FIRST.end_date,
      closingCents: FIRST.closing_balance,
      openingCents: 1_050_000,
      openingList: OPENING_LIST,
      expectedRevision: 0,
      commandId: randomUUID(),
      ...extra,
    });

    const changed = async (response: Response) => {
      expect(response.status).toBe(200);

      return reconciliationChangedSchema.parse(await response.json());
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inSample = async (
      run: (given: Awaited<ReturnType<typeof sample>>) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const given = await sample(db);
        await role(db, null);
        signIn(given.books.org.finance);
        await run(given);
      });
    };

    it("saves, reads and replays a statement from before opening items named the missing side", async () => {
      await inSample(async ({ books }) => {
        const openingList = OPENING_LIST.map(
          ({ missingFrom: _side, ...item }) => item,
        );

        const command = statement(books.bank, { openingList });
        const saved = await changed(await post(STATEMENT, command));

        await expect(
          changed(await post(STATEMENT, command)),
        ).resolves.toMatchObject({
          ...saved,
          outcome: "exact_replay",
        });

        const shown = await one(saved.reconciliationId);
        expect(
          shown.openingList.map((item) => item.missingFrom ?? null),
        ).toEqual([null, null]);
        expect(shown.openingList.map((item) => item.amountCents)).toEqual([
          -30_000, -20_000,
        ]);

        await expect(overview()).resolves.toMatchObject({
          bankAccounts: [
            { reconciliations: [{ reconciliationId: saved.reconciliationId }] },
          ],
        });
      });
    });

    it("asks which side is missing when the books started from nothing", async () => {
      await inTx(db, async () => {
        const { org, bank, ledger } = await plainDesk(db);
        await role(db, null);
        signIn(org.finance);

        const item = {
          openItemId: null,
          date: day(-5, 1),
          reference: "Earlier deposit",
          amountCents: 400,
        };

        const save = (list: JsonObject[]) =>
          post(
            STATEMENT,
            statement(bank, {
              endDate: lastDay(-4),
              closingCents: 400,
              openingCents: 400,
              openingList: list,
            }),
          );

        const refused = await save([item]);
        expect(refused.status).toBe(422);
        await expect(refused.json()).resolves.toMatchObject({
          code: "open_item_kind_missing",
          error: RECONCILIATION_REFUSED.open_item_kind_missing,
        });
        expect((await save([{ ...item, missingFrom: "other" }])).status).toBe(
          400,
        );

        const saved = await changed(
          await save([{ ...item, missingFrom: "books" }]),
        );

        await expect(one(saved.reconciliationId)).resolves.toMatchObject({
          openingList: [{ missingFrom: "books" }],
        });
        const current = await overview();
        expect(current.ledgerAccounts).toContainEqual(
          expect.objectContaining({ accountId: ledger.id, hasLines: false }),
        );
        expect(current.bankAccounts).toMatchObject([
          { reconciliations: [{ evidenceAccepted: false }] },
        ]);
      });
    });

    it("takes a month from the statement to a finished reconciliation, and back", async () => {
      await inSample(async ({ books, entries }) => {
        const fee = await moved(db, books, books.general, day(-3, 28), -1500);
        const cent = await moved(db, books, books.general, day(-3, 20), 1);

        const back = await moved(db, books, books.general, day(-3, 16), 8000);

        const before = await overview();
        expect(before).toMatchObject({
          legalEntityId: books.org.entity,
          openingDate: day(-3, 1),
          hasOpening: true,
          mayWork: true,
          twoPeople: false,
          twoPeopleOverCents: null,
        });
        expect(before.bankAccounts).toMatchObject([
          {
            bankAccountId: books.bank,
            accountId: books.ledger.id,
            reconciliations: [],
          },
        ]);

        const begun = await changed(
          await post(STATEMENT, statement(books.bank)),
        );

        const id = begun.reconciliationId;
        const fresh = await one(id);
        expect(fresh).toMatchObject({
          number: 1,
          state: "working",
          revision: begun.revision,
          figures: {
            beforeCents: 1_050_000,
            openingItemsCents: -50_000,
            openingOffCents: 0,
            bankOffCents: 0,
            rows: 5,
            refusals: ["rows_open", "books_off"],
          },
          openingList: [
            { reference: "Check 501", amountCents: -30_000 },
            { reference: "Check 502", amountCents: -20_000 },
          ],
        });
        expect(fresh.proposals.shown).toContainEqual(
          expect.objectContaining({
            entryId: entries.rent,
            amountCents: -125_000,
            sameReference: true,
            bankText: "Rent",
            bankReference: "CHK 503",
          }),
        );

        const { items: bank } = await listed(id, "bank", { open: "only" });
        expect(bank).toHaveLength(5);

        const exact = await listed(id, "bank", { amountCents: "7500" });
        expect(exact).toMatchObject({
          total: 1,
          items: [{ description: "Printing", amountCents: -7500 }],
        });

        const row = (cents: number) => {
          const item = bank.find(
            (each) => "amountCents" in each && each.amountCents === cents,
          );

          if (!item || !("observationId" in item)) {
            throw new Error(`No row of ${cents}`);
          }

          return item.observationId;
        };

        const item = fresh.openingList[0]?.openItemId ?? "";

        const lines = (...ids: string[]) =>
          ids.map((entryId) => ({ entryId, ordinal: 1 }));

        const matched = await changed(
          await post(MATCHES, {
            reconciliationId: id,
            expectedRevision: begun.revision,
            commandId: randomUUID(),
            undo: [],
            matches: [
              {
                bank: [row(39_975)],
                books: lines(entries.first, entries.second, entries.third),
              },
              { bank: [row(-30_000)], books: [{ openItemId: item }] },
              { bank: [row(-125_000)], books: lines(entries.rent) },
              { bank: [row(-7500)], books: lines(entries.wrong, cent) },
              { bank: [row(-1500)], books: lines(fee) },
              { bank: [], books: lines(entries.twice, back) },
            ],
          }),
        );

        await expect(listed(id, "matches")).resolves.toMatchObject({
          total: 6,
          revision: matched.revision,
        });

        const finished = await changed(
          await post(SETTLEMENT, {
            reconciliationId: id,
            action: "finish",
            reason: CHECKED,
            expectedRevision: matched.revision,
            commandId: randomUUID(),
          }),
        );

        await expect(one(id)).resolves.toMatchObject({
          state: "finished",
          canReopen: true,
          figures: { bankOffCents: 0, booksOffCents: 0, refusals: [] },
          events: [{ sequence: 1, event: "finished", reason: CHECKED }],
        });

        const held = await found(
          finishedReconciliationAnswerSchema,
          await get(FINISHED, { reconciliationId: id, sequence: "1" }),
        );

        expect(held).toMatchObject({
          openTotal: 2,
          matchesTotal: 6,
          figures: { bookCents: 863_975 },
        });
        await changed(
          await post(SETTLEMENT, {
            reconciliationId: id,
            action: "reopen",
            reason: "The fee belongs to relief.",
            expectedRevision: finished.revision,
            commandId: randomUUID(),
          }),
        );
        await expect(one(id)).resolves.toMatchObject({
          state: "working",
          events: [
            { event: "reopened", reason: "The fee belongs to relief." },
            { event: "finished" },
          ],
        });
      });
    });

    it("takes the second and the third statement as it takes the first", async () => {
      await inSample(async ({ books }) => {
        const finish = async (reconciliationId: string, revision: number) =>
          await changed(
            await post(SETTLEMENT, {
              reconciliationId,
              action: "finish",
              reason: CHECKED,
              expectedRevision: revision,
              commandId: randomUUID(),
            }),
          );

        const matchAll = async (id: string, revision: number) => {
          const { items: bank } = await listed(id, "bank", { open: "only" });
          const { items: lines } = await listed(id, "books", { open: "only" });

          const matches = bank.flatMap((row) => {
            if (!("observationId" in row)) {
              return [];
            }

            const line = lines.find(
              (each) =>
                "openItemId" in each && each.amountCents === row.amountCents,
            );

            if (!line || !("openItemId" in line)) {
              throw new Error(`No line of ${row.amountCents}`);
            }

            return [
              {
                bank: [row.observationId],
                books: [
                  line.openItemId === null
                    ? { entryId: line.entryId, ordinal: line.ordinal }
                    : { openItemId: line.openItemId },
                ],
              },
            ];
          });

          return await changed(
            await post(MATCHES, {
              reconciliationId: id,
              expectedRevision: revision,
              commandId: randomUUID(),
              undo: [],
              matches,
            }),
          );
        };

        for (const cents of [39_975, -7500, -1500]) {
          await moved(db, books, books.general, day(-3, 4), cents);
        }

        await imported(db, books, [
          bankRow(day(-2, 4), -20_000, "Check 502"),
          bankRow(day(-1, 4), -42_000, "Check 504"),
        ]);

        const months = [
          { offset: -3, closing: FIRST.closing_balance, rows: 5 },
          { offset: -2, closing: FIRST.closing_balance - 20_000, rows: 1 },
          { offset: -1, closing: FIRST.closing_balance - 62_000, rows: 1 },
        ];

        const ids: string[] = [];

        for (const [index, { offset, closing, rows }] of months.entries()) {
          const begun = await changed(
            await post(
              STATEMENT,
              statement(books.bank, {
                endDate: lastDay(offset),
                closingCents: closing,
                ...(index > 0 && { openingCents: null, openingList: [] }),
              }),
            ),
          );

          const id = begun.reconciliationId;
          ids.push(id);
          await expect(one(id)).resolves.toMatchObject({
            number: index + 1,
            figures: {
              closingCents: closing,
              openingBookCents: index === 0 ? 1_000_000 : 0,
              openingItemsCents: index === 0 ? -50_000 : 0,
              openingOffCents: 0,
              rowsOpen: rows,
            },
          });
          const matched = await matchAll(id, begun.revision);
          await expect(listed(id, "matches")).resolves.toMatchObject({
            total: rows,
          });
          await finish(id, matched.revision);
          await expect(one(id)).resolves.toMatchObject({ state: "finished" });

          const held = await found(
            finishedReconciliationAnswerSchema,
            await get(FINISHED, { reconciliationId: id, sequence: "1" }),
          );

          expect(held).toMatchObject({
            matchesTotal: rows,
            figures: { closingCents: closing, bankOffCents: 0 },
          });
        }

        expect((await overview()).bankAccounts).toMatchObject([
          {
            reconciliations: ids
              .map((reconciliationId, index) => ({
                reconciliationId,
                number: index + 1,
                state: "finished",
              }))
              .toReversed(),
          },
        ]);
      });
    });

    it("says which account is reconciled, and to when, to whoever posts before that day", async () => {
      await inTx(db, async () => {
        const books = await plainDesk(db);
        const { org, bank, ledger, other, general } = books;
        const rent = await moved(db, books, general, day(-4, 5), -700);
        const back = await moved(db, books, general, day(-4, 5), 700);

        await role(db, null);
        await db.query(
          "SET CONSTRAINTS private.accounting_entry_lines_reconciled IMMEDIATE",
        );

        const id = await startedOn(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        await match(db, org, id, [
          together([], [{ entry: rent }, { entry: back }]),
        ]);
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject({
          outcome: "applied",
        });
        await role(db, null);

        const { rows } = await db.query(
          "SELECT label FROM private.tenant_bank_accounts WHERE id = $1",
          [bank],
        );

        const label = readText(readRow(rows[0]).label);
        signIn(org.finance);

        const words = {
          entryDate: lastDay(-4),
          entryKind: "ordinary",
          reason: "A late bill.",
          reference: null,
          correction: null,
        };

        const side = {
          fundId: general,
          donorRestriction: null,
          expenseFunction: null,
          activityRegion: null,
        };

        const answered = async (entry: JsonObject) => {
          const preview = entryPreviewAnswerSchema.parse(
            await (await post(PREVIEW, { entry })).json(),
          );

          if (preview.state !== "found") {
            throw new Error("Expected a preview");
          }

          const response = await post(POST_ENTRY, {
            entry,
            previewSha256: preview.preview.previewSha256,
            commandId: randomUUID(),
          });

          const body: unknown = await response.json();

          return {
            status: response.status,
            body,
            said: preview.preview.refusals.map(
              ({ reason, reconciled }) =>
                reconciled && [reason, balanceIsReconciled(reconciled)],
            ),
          };
        };

        const protectedWords = `“${label}” is reconciled to ${new Intl.DateTimeFormat(
          "en-US",
          { dateStyle: "long", timeZone: "UTC" },
        ).format(
          new Date(lastDay(-4)),
        )}, so nothing dated on or before that day can change its balance. Reopen that reconciliation first, or use a later date.`;

        const refusal = {
          status: 422,
          body: { code: "balance_is_reconciled", error: protectedWords },
          said: [["balance_is_reconciled", protectedWords]],
        };

        const bill = {
          ...words,
          lines: [
            {
              ...side,
              accountId: other.id,
              debitCents: 700,
              creditCents: null,
              expenseFunction: "program",
              activityRegion: "united_states",
            },
            {
              ...side,
              accountId: ledger.id,
              debitCents: null,
              creditCents: 700,
            },
          ],
        };

        await expect(answered(bill)).resolves.toMatchObject(refusal);
        await expect(
          answered({
            ...words,
            correction: "reversal",
            correctsEntryId: rent,
          }),
        ).resolves.toMatchObject(refusal);
        await expect(
          answered({ ...bill, entryDate: day(-3, 1) }),
        ).resolves.toMatchObject({ status: 200, said: [] });
      });
    });

    it("answers a repeat once, and a second person with what stopped it", async () => {
      await inSample(async ({ books }) => {
        const command = statement(books.bank);
        const first = await changed(await post(STATEMENT, command));
        await expect(
          changed(await post(STATEMENT, command)),
        ).resolves.toMatchObject({ ...first, outcome: "exact_replay" });

        const used = await post(STATEMENT, { ...command, closingCents: 1 });
        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });

        const again = {
          reconciliationId: first.reconciliationId,
          openingList: [],
          openingCents: 1_000_000,
        };

        await changed(
          await post(
            STATEMENT,
            statement(books.bank, {
              ...again,
              expectedRevision: first.revision,
            }),
          ),
        );

        const late = await post(
          STATEMENT,
          statement(books.bank, { ...again, expectedRevision: first.revision }),
        );

        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "stale",
          error: RECONCILIATION_CHANGED,
        });
      });
    });

    it("says in words what stops a request", async () => {
      await inSample(async ({ books }) => {
        for (const [extra, code] of [
          [{ endDate: day(-4, 27) }, "end_date_too_early"],
          [{ endDate: lastDay(1) }, "end_date_in_future"],
          [{ openingCents: null }, "opening_balance_missing"],
        ] as const) {
          const response = await post(STATEMENT, statement(books.bank, extra));
          expect(response.status, code).toBe(422);
          await expect(response.json()).resolves.toMatchObject({
            code,
            error: RECONCILIATION_REFUSED[code],
          });
        }

        const begun = await changed(
          await post(STATEMENT, statement(books.bank)),
        );

        const early = await post(SETTLEMENT, {
          reconciliationId: begun.reconciliationId,
          action: "finish",
          reason: CHECKED,
          expectedRevision: begun.revision,
          commandId: randomUUID(),
        });

        expect(early.status).toBe(422);
        await expect(early.json()).resolves.toMatchObject({
          code: "rows_open",
          error: RECONCILIATION_REFUSED.rows_open,
        });
      });
    });

    it("answers a malformed request and another organization's IDs without writing", async () => {
      await inSample(async ({ books }) => {
        const begun = await changed(
          await post(STATEMENT, statement(books.bank)),
        );

        const other = await startedOrg(db);
        const before = await kept(db, books.org.tenant);

        for (const extra of [
          { endDate: "2026-02-30" },
          { closingCents: 0.5 },
          { openingList: [{ ...OPENING_LIST[0], reference: "a\nb" }] },
          { openingList: [{ ...OPENING_LIST[0], amountCents: 0 }] },
          { expectedRevision: -1 },
          { expectedRevision: 1 },
          { reconciliationId: randomUUID() },
          { commandId: "1" },
        ]) {
          expect(
            (await post(STATEMENT, statement(books.bank, extra))).status,
            JSON.stringify(extra),
          ).toBe(400);
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { bankAccountId: randomUUID() },
          { reconciliationId: randomUUID(), expectedRevision: 1 },
          { tenantId: other.tenant },
        ]) {
          expect(
            (await post(STATEMENT, statement(books.bank, extra))).status,
            JSON.stringify(extra),
          ).toBe(404);
        }

        const { reconciliationId } = begun;

        for (const [read, query] of [
          [GET, { legalEntityId: other.entity }],
          [GET, { kind: "xero" }],
          [ONE, {}],
          [ONE, { reconciliationId: randomUUID() }],
          [LIST, { reconciliationId, list: "everything" }],
          [LIST, { reconciliationId, list: "bank", amountCents: "-5" }],
          [LIST, { reconciliationId, list: "bank", from: "2026-02-30" }],
          [FINISHED, { reconciliationId, sequence: "0" }],
          [FINISHED, { reconciliationId, sequence: "1" }],
        ] as const) {
          expect(
            (await get(read, { ...query })).status,
            JSON.stringify(query),
          ).toBe(404);
        }

        signIn(other.finance);
        await expect(
          (await get(ONE, { reconciliationId })).json(),
        ).resolves.toEqual({ state: "blocked", reason: "books_not_started" });
        await expect(kept(db, books.org.tenant)).resolves.toEqual(before);
      });
    });

    it("says why there is nothing to reconcile before the books start", async () => {
      await inTx(db, async () => {
        signIn((await oneEntityTenant(db)).finance);
        await expect((await get(GET)).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });
        signIn((await startedOrg(db)).finance);
        await expect((await get(GET)).json()).resolves.toEqual({
          state: "blocked",
          reason: "books_not_started",
        });
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inSample(async ({ books }) => {
        signIn(await staff(db, books.org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;

        for (const read of [GET, ONE, LIST, FINISHED]) {
          expect((await get(read)).status).toBe(403);
        }

        for (const write of [LINK, STATEMENT, MATCHES, SETTLEMENT]) {
          expect((await post(write, {})).status).toBe(403);
        }

        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
