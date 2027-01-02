import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ENTRY,
  IMPORT,
  GET,
  POST,
  PREVIEW,
} from "../../../../packages/api/src/admin/accounting/entries";
import {
  ENTRY_CHANGED,
  ENTRY_REFUSED,
  accountingEntriesAnswerSchema,
  entryDetailAnswerSchema,
  entryPostedSchema,
  entryPreviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/entries-answer";
import type { EntryRefusal } from "../../../../packages/api/src/admin/accounting/entries-answer";
import { journalAnswerSchema } from "../../../../packages/api/src/admin/accounting/journal-answer";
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
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  callEntries,
  entriesServiceFor,
  entryBooks,
  entryOf,
  posted,
  postFromSource,
  stored,
} from "./accounting-entries-harness";
import type { Books } from "./accounting-entries-harness";
import { month, softClose } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/entries";

const LAST = month(-1);

const LINE_OF: Partial<Record<EntryRefusal, string>> = {
  gift_account: "Line 2: ",
  expense_function_needed: "Line 1: ",
  activity_region_needed: "Line 1: ",
  expense_answers_not_taken: "Line 2: ",
  activity_rule_not_decided: "Line 1: ",
};

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the entries through the routes and the service",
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
        async (name, args) => await callEntries(db, who, name, args),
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

    const getOne = async (entryId: string, query = "") =>
      await ENTRY(
        new NextRequest(`${ROUTE}/${entryId}${query}`, {
          headers: caller.headers(),
        }),
        { params: Promise.resolve({ entryId }) },
      );

    const sending = (url: string, body: JsonObject) =>
      new NextRequest(url, {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const check = async (entry: JsonObject, extra: JsonObject = {}) =>
      await PREVIEW(sending(`${ROUTE}/preview`, { entry, ...extra }));

    const post = async (body: JsonObject) => await POST(sending(ROUTE, body));

    const shown = async (query = "") => {
      const response = await get(query);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = accountingEntriesAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected the entries");
      }

      return body.entries;
    };

    const previewed = async (entry: JsonObject) => {
      const body = entryPreviewAnswerSchema.parse(
        await (await check(entry)).json(),
      );

      if (body.state !== "found") {
        throw new Error("Expected a preview");
      }

      return body.preview;
    };

    const posting = async (entry: JsonObject): Promise<JsonObject> => ({
      entry,
      previewSha256: (await previewed(entry)).previewSha256,
      commandId: randomUUID(),
    });

    const spending = (
      {
        bank,
        expense,
        general,
      }: { bank: { id: string }; expense: { id: string }; general: string },
      extra: JsonObject = {},
    ): JsonObject => ({
      entryDate: LAST,
      entryKind: "ordinary",
      reason: "Rent for the office.",
      reference: null,
      correction: null,
      lines: [
        {
          accountId: expense.id,
          fundId: general,
          debitCents: 12_500,
          creditCents: null,
          donorRestriction: null,
          expenseFunction: "program",
          activityRegion: "united_states",
        },
        {
          accountId: bank.id,
          fundId: general,
          debitCents: null,
          creditCents: 12_500,
          donorRestriction: null,
          expenseFunction: null,
          activityRegion: null,
        },
      ],
      ...extra,
    });

    const spentAs = (
      books: Books,
      expense: JsonObject,
      bank: JsonObject = {},
    ): JsonObject => {
      const { lines } = spending(books);

      const [first, second] = z
        .array(z.record(z.string(), z.json()))
        .parse(lines);

      return spending(books, {
        lines: [
          { ...first, ...expense },
          { ...second, ...bank },
        ],
      });
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inBooks = async (run: (books: Books) => Promise<void>) => {
      await inTx(db, async () => {
        const books = await entryBooks(db);
        signIn(books.org.finance);
        await run(books);
      });
    };

    it("checks, posts and reopens a whole journal through the staff route and never accepts extra columns", async () => {
      await inBooks(async (b) => {
        const submit = async (request: JsonObject) =>
          await IMPORT(
            sending(`${ROUTE}/import`, {
              legalEntityId: b.org.entity,
              commandId: randomUUID(),
              request:
                request.action === "sources" || request.action === "payments"
                  ? request
                  : { source: "Rent", ...request },
            }),
          );

        const sendImport = async (request: JsonObject) => {
          const response = await submit(request);
          expect(response.status).toBe(200);
          expect(response.headers.get("cache-control")).toContain("no-store");

          return journalAnswerSchema.parse(await response.json());
        };

        const file = {
          size: 120,
          sha256: "b".repeat(64),
          version: 0,
          mapping: {
            columns: {
              account: "Code",
              fund: "Fund",
              purpose: "Purpose",
              amount: "Amount",
              date: "Date",
              reference: "Ref",
            },
            accounts: { cost: b.expense.id, bank: b.bank.id },
            funds: { F: b.general },
            functions: { P: "program" },
          },
          journals: [
            {
              date: LAST,
              reference: "42",
              reverse: false,
              reason: "",
              lines: [
                {
                  row: 2,
                  account: "cost",
                  fund: "F",
                  purpose: "P",
                  region: "united_states",
                  cents: 5000,
                },
                {
                  row: 3,
                  account: "bank",
                  fund: "F",
                  purpose: "",
                  region: "",
                  cents: -5000,
                },
              ],
            },
          ],
        };

        await expect(sendImport({ action: "mapping" })).resolves.toMatchObject({
          version: 0,
          mapping: null,
        });
        expect(
          (
            await submit({
              action: "preview",
              file: { ...file, worker: "do not send" },
            })
          ).status,
        ).toBe(400);
        const plan = await sendImport({ action: "preview", file });

        if (plan.outcome !== "ready") {
          throw new Error("Expected a journal preview ready to post");
        }

        await expect(
          sendImport({ action: "post", file, preview: plan.preview }),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });
        await expect(
          sendImport({ action: "preview", file }),
        ).resolves.toMatchObject({
          outcome: "exact_replay",
          entries: [{ reference: "42" }],
        });
        await expect(sendImport({ action: "mapping" })).resolves.toMatchObject({
          version: 1,
          setBy: b.org.finance.user,
          mapping: file.mapping,
        });
        const journal = (await shown()).entries[0];

        if (!journal) {
          throw new Error("Missing posting");
        }

        const { entry } = entryDetailAnswerSchema.parse(
          await (await getOne(journal.entryId)).json(),
        );

        expect(entry.journalImport).toMatchObject({
          source: "Rent",
          version: 1,
        });
        expect(entry.journalImport?.importedAt).toBeTypeOf("string");
        await expect(sendImport({ action: "sources" })).resolves.toMatchObject({
          outcome: "sources",
          sources: ["Rent"],
        });
        await expect(
          sendImport({
            action: "payments",
            lines: [{ date: LAST, cents: 5000 }],
          }),
        ).resolves.toMatchObject({ outcome: "payments", payments: [] });

        for (const rejected of [
          { ...file, name: "Anna.csv" },
          { ...file, mapping: { ...file.mapping, columns: { note: "Note" } } },
        ]) {
          expect(
            (await submit({ action: "preview", file: rejected })).status,
          ).toBe(400);
        }

        expect((await shown()).entries).toHaveLength(1);
      });
    });

    it("reads the same entries and the same entry as the service", async () => {
      await inBooks(async (books) => {
        const { org, general, relief, bank } = books;
        const id = await posted(db, org, entryOf(books));
        const entries = await shown();
        const service = entriesServiceFor(db, org.finance);
        await expect(service.getEntries({})).resolves.toEqual({
          outcome: "found",
          entries,
        });
        expect(entries).toMatchObject({
          legalEntityId: org.entity,
          state: "native",
          more: false,
          activityLocation: "not_decided",
          entries: [
            {
              entryId: id,
              amountCents: 12_500,
              reference: "INV-204",
              expenses: [
                { expenseFunction: "program", activityRegion: "united_states" },
              ],
            },
          ],
        });
        expect(entries.rolesByHand).toContainEqual({
          accountRole: "expense",
          donorRestrictions: ["without_donor_restrictions"],
        });

        for (const [query, count] of [
          [`?periodStart=${LAST}`, 1],
          [`?periodStart=${month(-2)}`, 0],
          [`?fundId=${general}&accountId=${bank.id}`, 1],
          [`?fundId=${relief}`, 0],
          [`?afterEntryId=${id}`, 0],
        ] as const) {
          expect((await shown(query)).entries, query).toHaveLength(count);
        }

        const { entry } = entryDetailAnswerSchema.parse(
          await (await getOne(id)).json(),
        );

        await expect(service.getEntry({ entryId: id })).resolves.toEqual({
          outcome: "found",
          entry,
        });
        expect(entry).toMatchObject({
          entryId: id,
          correctedBy: null,
          lines: [
            {
              ordinal: 1,
              debitCents: 12_500,
              creditCents: null,
              expenseFunction: "program",
              activityRegion: "united_states",
            },
            {
              ordinal: 2,
              debitCents: null,
              creditCents: 12_500,
              expenseFunction: null,
              activityRegion: null,
            },
          ],
          funds: [{ fundId: general, debitCents: 12_500, creditCents: 12_500 }],
        });
      });
    });

    it("previews without storing, posts what was previewed, and answers a repeat once", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        const command = await posting(spending(books));
        await expect(stored(db, org)).resolves.toEqual({
          entries: 0,
          lines: 0,
        });
        const first = await post(command);
        expect(first.status).toBe(200);
        const answer = entryPostedSchema.parse(await first.json());
        expect(answer).toMatchObject({
          outcome: "applied",
          legalEntityId: org.entity,
        });
        await expect((await post(command)).json()).resolves.toEqual({
          ...answer,
          outcome: "exact_replay",
        });
        await expect(stored(db, org)).resolves.toEqual({
          entries: 1,
          lines: 2,
        });
      });
    });

    it("reverses an entry, links a further one, and shows each from the other", async () => {
      await inBooks(async (books) => {
        const id = await posted(db, books.org, entryOf(books));

        const words = {
          entryDate: LAST,
          entryKind: "ordinary",
          reason: "Booked twice.",
          reference: null,
        };

        const reversal = await posting({
          ...words,
          correction: "reversal",
          correctsEntryId: id,
        });

        const reversed = entryPostedSchema.parse(
          await (await post(reversal)).json(),
        );

        const again = {
          ...spending(books),
          correction: "adjustment",
          correctsEntryId: id,
        };

        expect((await previewed(again)).refusals).toEqual([
          {
            reason: "entry_already_corrected",
            amountCents: null,
            reconciled: null,
            line: null,
            fundId: null,
            entryId: reversed.entryId,
          },
        ]);

        const further = await post(
          await posting({ ...again, correctsEntryId: reversed.entryId }),
        );

        expect(further.status).toBe(200);
        await expect((await getOne(id)).json()).resolves.toMatchObject({
          entry: {
            correctedBy: { entryId: reversed.entryId, correction: "reversal" },
          },
        });
        const { entries } = await shown();
        expect(
          entries.find(({ entryId }) => entryId === reversed.entryId),
        ).toMatchObject({ correction: "reversal", correctsEntryId: id });
      });
    });

    it("says in words everything that would refuse an entry, and posts none of it", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        const gifts = await accountFor(db, org, "contribution_income");

        const source = readText(
          readRow(
            await postFromSource(
              db,
              org,
              "source_fact",
              entryOf(books, { reason: null }),
              null,
            ),
          ).entry_id,
        );

        await softClose(db, org, month(-4));
        await role(db, null);

        for (const [entry, code] of [
          [spending(books, { reason: " " }), "reason_missing"],
          [spending(books, { reference: "a\nb" }), "reference_malformed"],
          [spending(books, { entryDate: "2126-01-01" }), "date_in_future"],
          [spending(books, { entryDate: month(-4) }), "period_soft_closed"],
          [spending(books, { lines: [] }), "lines_missing"],
          [spending({ ...books, bank: gifts }), "gift_account"],
          [
            spentAs(books, { expenseFunction: null }),
            "expense_function_needed",
          ],
          [spentAs(books, { activityRegion: null }), "activity_region_needed"],
          [
            spentAs(books, {}, { expenseFunction: "program" }),
            "expense_answers_not_taken",
          ],
          [
            spentAs(books, { activityRegion: "south_asia" }),
            "activity_rule_not_decided",
          ],
          [
            {
              entryDate: LAST,
              entryKind: "ordinary",
              reason: "Not by hand.",
              reference: null,
              correction: "reversal",
              correctsEntryId: source,
            },
            "entry_from_source",
          ],
        ] as const) {
          const { refusals, previewSha256 } = await previewed(entry);
          expect(refusals[0]?.reason).toBe(code);

          const response = await post({
            entry,
            previewSha256,
            commandId: randomUUID(),
          });

          expect(response.status, code).toBe(422);
          await expect(response.json()).resolves.toMatchObject({
            code,
            error: `${LINE_OF[code] ?? ""}${ENTRY_REFUSED[code]}`,
          });
        }

        await expect(stored(db, org)).resolves.toMatchObject({ entries: 1 });
      });
    });

    it("says that something changed since the preview, and that a request was already used", async () => {
      await inBooks(async (books) => {
        const command = await posting(spending(books));
        await role(db, null);
        await db.query("UPDATE public.funds SET name = 'Wells' WHERE id = $1", [
          books.general,
        ]);
        const stale = await post(command);
        expect(stale.status).toBe(409);
        await expect(stale.json()).resolves.toMatchObject({
          code: "stale",
          error: ENTRY_CHANGED,
        });
        const fresh = await posting(spending(books));
        expect((await post(fresh)).status).toBe(200);

        const used = await post({
          ...fresh,
          entry: spending(books, { reason: "Another." }),
        });

        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
      });
    });

    it("answers a malformed request, a foreign entity and an unknown entry without writing", async () => {
      await inBooks(async (books) => {
        const other = await startedOrg(db);
        const entry = spending(books);

        const line = {
          accountId: books.bank.id,
          fundId: books.general,
          debitCents: 1,
          creditCents: null,
          donorRestriction: null,
          expenseFunction: null,
          activityRegion: null,
        };

        const { activityRegion: _, ...withoutPlace } = line;

        for (const extra of [
          { entryKind: "release" },
          { entryDate: "2026-02-30" },
          { reason: null },
          { correction: "reversal", correctsEntryId: randomUUID() },
          { correctsEntryId: randomUUID() },
          { origin: "opening" },
          { lines: [{ ...line, creditCents: 1 }] },
          { lines: [{ ...line, debitCents: null }] },
          { lines: [{ ...line, debitCents: 0 }] },
          { lines: [{ ...line, debitCents: 1.5 }] },
          { lines: [{ ...line, debitCents: 10_000_000_000_000 }] },
          { lines: [{ ...line, expenseFunction: "care" }] },
          { lines: [{ ...line, activityRegion: "France" }] },
          { lines: [withoutPlace] },
          { lines: Array.from({ length: 201 }, () => line) },
        ]) {
          const wrong = { ...entry, ...extra };
          expect((await check(wrong)).status, JSON.stringify(extra)).toBe(400);
          expect(
            (
              await post({
                entry: wrong,
                previewSha256: "0".repeat(64),
                commandId: randomUUID(),
              })
            ).status,
          ).toBe(400);
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { tenantId: other.tenant },
        ]) {
          expect((await check(entry, extra)).status).toBe(404);
        }

        expect((await get(`?legalEntityId=${other.entity}`)).status).toBe(404);
        expect((await get("?reason=rent")).status).toBe(404);
        expect((await get(`?afterEntryId=${randomUUID()}`)).status).toBe(404);
        expect((await getOne("1")).status).toBe(404);
        const unknown = await getOne(randomUUID());
        expect(unknown.status).toBe(404);
        await expect(unknown.json()).resolves.toMatchObject({
          code: "entry_unknown",
        });
        await expect(stored(db, books.org)).resolves.toEqual({
          entries: 0,
          lines: 0,
        });
      });
    });

    it("posts nothing before setup or before the books start", async () => {
      await inTx(db, async () => {
        const fresh = await oneEntityTenant(db);
        signIn(fresh.finance);
        const id = randomUUID();

        const entry = spending({
          bank: { id },
          expense: { id },
          general: id,
        });

        const blocked = { state: "blocked", reason: "setup_not_started" };
        await expect((await get()).json()).resolves.toEqual(blocked);
        await expect((await check(entry)).json()).resolves.toEqual(blocked);

        const org = await startedOrg(db);
        signIn(org.finance);
        await expect(shown()).resolves.toMatchObject({
          state: "not_managed",
          entries: [],
        });
        await expect(previewed(entry)).resolves.toMatchObject({
          refusals: [{ reason: "books_not_started" }],
        });
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        const entry = spending(books);
        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);
        expect((await getOne(randomUUID())).status).toBe(403);
        expect((await check(entry)).status).toBe(403);
        expect((await post({ entry })).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
