import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ENTRY as READ_ENTRY,
  POST as POST_ENTRY,
  PREVIEW as PREVIEW_ENTRY,
} from "../../../../packages/api/src/admin/accounting/entries";
import {
  ENTRY_CHANGED,
  ENTRY_REFUSED,
  entryDetailAnswerSchema,
  entryPostedSchema,
  entryPreviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/entries-answer";
import {
  GET,
  POST,
  PREVIEW,
} from "../../../../packages/api/src/admin/accounting/named-entries";
import {
  NAMED_BLOCKED,
  namedChoicesAnswerSchema,
  namedPreviewAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/named-entries-answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import { ADMIN_URL, inTx, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRY_CALLS, callEntries } from "./accounting-entries-harness";
import { NO_WORDS_TO_A_FUND, decided } from "./missionary-gifts-harness";
import {
  CONDITION,
  OWN,
  askNamed,
  conditionalGift,
  entryOfGift,
  importedGift,
  namedBooks,
  settleNamed,
} from "./named-entries-harness";
import type { NamedBooks } from "./named-entries-harness";
import { mayOnlyLook } from "./restrictions-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting";

const WORDS = {
  entryDate: dayIn(-1, 5),
  entryKind: "ordinary",
  reason: "The donor's letter says so.",
  reference: "LETTER-7",
  fileId: null,
};

const UNRESTRICTED = {
  donorRestriction: "without_donor_restrictions",
  restrictionKey: null,
};

const met = (
  parts: { line: string; cents: number }[],
  extra: JsonObject = {},
): JsonObject => ({
  ...WORDS,
  act: "condition_met",
  parts: parts.map(({ line, cents }) => ({
    giftLineId: line,
    openingLine: null,
    amountCents: cents,
    donorRestriction: null,
    restrictionKey: null,
  })),
  ...extra,
});

const blankets = (
  { org, expense }: NamedBooks,
  extra: JsonObject = {},
): JsonObject => ({
  ...WORDS,
  act: "gift_in_kind",
  amountCents: 45_000,
  fundId: org.fund,
  accountId: expense.id,
  expenseFunction: "program",
  activityRegion: "united_states",
  given: "Two hundred blankets",
  valued: "The price of the same blankets in a shop that week",
  ...UNRESTRICTED,
  ...extra,
});

describe.skipIf(!ADMIN_URL)(
  "AL-3702: entries that name their gift, through the routes and the service",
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
          ENTRY_CALLS.some((call) => call === name)
            ? await callEntries(db, who, name, args)
            : await askNamed(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const sending = (path: string, body: Json) =>
      new NextRequest(`${ROUTE}${path}`, {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const reading = (path: string, query: Record<string, string> = {}) =>
      new NextRequest(`${ROUTE}${path}?${new URLSearchParams(query)}`, {
        headers: caller.headers(),
      });

    const check = async (act: JsonObject, extra: JsonObject = {}) =>
      await PREVIEW(sending("/named-entries/preview", { act, ...extra }));

    const post = async (body: JsonObject) =>
      await POST(sending("/named-entries", body));

    const checked = async (act: JsonObject) => {
      const response = await check(act);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = namedPreviewAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected a preview");
      }

      return body.preview;
    };

    const posting = async (act: JsonObject, extra: JsonObject = {}) => ({
      act,
      previewSha256: (await checked(act)).previewSha256,
      commandId: randomUUID(),
      ...extra,
    });

    const posted = async (act: JsonObject) => {
      const response = await post(await posting(act));
      expect(response.status).toBe(200);
      await settleNamed(db);

      return entryPostedSchema.parse(await response.json()).entryId;
    };

    const choices = async (query: Record<string, string> = {}) => {
      const response = await GET(reading("/named-entries", query));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = namedChoicesAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected the choices");
      }

      return body.choices;
    };

    const entry = async (entryId: string) => {
      const response = await READ_ENTRY(reading(`/entries/${entryId}`), {
        params: Promise.resolve({ entryId }),
      });

      return entryDetailAnswerSchema.parse(await response.json()).entry;
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inBooks = async (run: (books: NamedBooks) => Promise<void>) => {
      await inTx(db, async () => {
        const books = await namedBooks(db);
        signIn(books.org.finance);
        await run(books);
      });
    };

    it("shows what a gift still holds, says what will stand afterwards, posts once and names the gift on the entry", () =>
      inBooks(async (books) => {
        const { org } = books;

        const { gift, general, restricted } = await conditionalGift(db, books);

        const own = await entryOfGift(db, gift.gift);
        const { parts } = await choices({ entryId: own });

        expect(parts).toMatchObject([
          {
            act: "condition_met",
            giftLineId: general,
            openingLine: null,
            fundId: org.fund,
            standsCents: 6000,
            towardMissionary: false,
            termsKnown: true,
          },
          { giftLineId: restricted, standsCents: 4000 },
        ]);

        const act = met([{ line: general, cents: 2500 }]);

        await expect(checked(act)).resolves.toMatchObject({
          amountCents: 2500,
          refusals: [],
          standing: [
            {
              part: 1,
              kind: CONDITION,
              fundId: org.fund,
              nowCents: 6000,
              afterCents: 3500,
            },
          ],
          named: {
            act: "condition_met",
            gifts: [{ giftId: gift.gift, amountCents: 2500 }],
          },
        });

        const sent = await posting(act, { legalEntityId: org.entity });
        const first = await post(sent);
        expect(first.status).toBe(200);
        const { entryId } = entryPostedSchema.parse(await first.json());
        await settleNamed(db);
        await expect((await post(sent)).json()).resolves.toMatchObject({
          outcome: "exact_replay",
          entryId,
        });

        await expect(entry(entryId)).resolves.toMatchObject({
          origin: "by_hand",
          named: {
            act: "condition_met",
            given: null,
            valued: null,
            file: null,
            gifts: [
              { giftId: gift.gift, amountCents: 2500, openingLine: null },
            ],
          },
        });
        await expect(entry(own)).resolves.not.toHaveProperty("named");
        expect((await choices({ entryId: own })).parts).toMatchObject([
          { standsCents: 3500 },
          { standsCents: 4000 },
        ]);
      }));

    it("books a gift in kind, and an undo says why it can't post", () =>
      inBooks(async (books) => {
        const { org } = books;
        const act = blankets(books);

        await expect(checked(act)).resolves.toMatchObject({
          amountCents: 45_000,
          standing: [],
          refusals: [],
        });

        const id = await posted(act);

        await expect(entry(id)).resolves.toMatchObject({
          named: {
            act: "gift_in_kind",
            given: "Two hundred blankets",
            valued: "The price of the same blankets in a shop that week",
            gifts: [],
          },
        });

        const adjusting = await PREVIEW_ENTRY(
          sending("/entries/preview", {
            legalEntityId: org.entity,
            entry: {
              entryDate: dayIn(-1, 6),
              entryKind: "ordinary",
              reason: "It was worth less.",
              reference: null,
              correction: "adjustment",
              correctsEntryId: id,
              lines: [
                {
                  accountId: books.expense.id,
                  fundId: org.fund,
                  debitCents: null,
                  creditCents: 100,
                  donorRestriction: null,
                  expenseFunction: "program",
                  activityRegion: "united_states",
                },
              ],
            },
          }),
        );

        const answer = entryPreviewAnswerSchema.parse(await adjusting.json());

        const reasons =
          answer.state === "found"
            ? answer.preview.refusals.map(({ reason }) => reason)
            : [];

        expect(reasons).toContain("entry_is_named");
      }));

    it("lists gifts of another system with their donor terms, and books the chosen ones with the fee as an expense", () =>
      inBooks(async (books) => {
        const { org, relief, bank, expense } = books;

        const first = await importedGift(db, org, dayIn(-1, 3), [
          { amount: 5000, fund: org.fund },
          { amount: 1500, fund: relief },
        ]);

        const second = await importedGift(db, org, dayIn(-1, 4), [
          { amount: 2000, fund: org.fund },
        ]);

        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, OWN);
        const { gifts, nextGiftId } = await choices();
        expect(nextGiftId).toBeNull();
        expect(gifts).toMatchObject([
          {
            giftId: first,
            date: dayIn(-1, 3),
            amountCents: 6500,
            state: "gift_recorded_outside_asym",
            inKind: false,
          },
          { giftId: second, amountCents: 2000 },
        ]);
        expect(
          new Map(
            gifts[0]?.funds.map((fund) => [
              fund.fundId,
              [fund.termsKey, fund.termsDecided],
            ]),
          ),
        ).toStrictEqual(
          new Map([
            [org.fund, [NO_WORDS_TO_A_FUND, true]],
            [relief, [NO_WORDS_TO_A_FUND, false]],
          ]),
        );
        await expect(choices({ afterGiftId: first })).resolves.toMatchObject({
          gifts: [{ giftId: second }],
        });

        const act = {
          ...WORDS,
          act: "gift_from_history",
          giftIds: [first, second],
          accountId: bank.id,
          fee: {
            amountCents: 210,
            fundId: org.fund,
            accountId: expense.id,
            expenseFunction: "management",
            activityRegion: "united_states",
          },
          expenseFunction: null,
          activityRegion: null,
        };

        for (const fundId of [org.fund, relief]) {
          const { refusals } = await checked({
            ...act,
            fee: { ...act.fee, fundId },
          });

          expect(refusals).toMatchObject([
            { reason: "fund_terms_missing", fundId: relief },
          ]);
        }

        await decided(db, org, relief, NO_WORDS_TO_A_FUND, OWN);
        await expect(checked(act)).resolves.toMatchObject({
          refusals: [],
          amountCents: 8500,
          named: {
            act: "gift_from_history",
            gifts: [
              { giftId: first, date: dayIn(-1, 3), amountCents: 6500 },
              { giftId: second, date: dayIn(-1, 4), amountCents: 2000 },
            ],
          },
        });
        await posted(act);
        await expect(choices()).resolves.toMatchObject({ gifts: [] });
        await expect(checked(act)).resolves.toMatchObject({
          refusals: [
            { reason: "gift_already_booked", giftId: first },
            { reason: "gift_already_booked", giftId: second },
          ],
        });
      }));

    it("says in plain words why it can't post, that something changed, and that a command was used", () =>
      inBooks(async (books) => {
        const { general } = await conditionalGift(db, books);
        const over = met([{ line: general, cents: 6001 }]);

        await expect(checked(over)).resolves.toMatchObject({
          refusals: [
            { reason: "more_than_stands", part: 1, amountCents: 6000 },
          ],
        });

        const refused = await post(await posting(over));
        expect(refused.status).toBe(422);
        await expect(refused.json()).resolves.toMatchObject({
          code: "more_than_stands",
          error: ENTRY_REFUSED.more_than_stands,
        });

        const sent = await posting(met([{ line: general, cents: 1000 }]));
        const late = await post({ ...sent, previewSha256: "0".repeat(64) });
        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "stale",
          error: ENTRY_CHANGED,
        });

        expect((await post(sent)).status).toBe(200);
        await settleNamed(db);

        const used = await post({
          ...(await posting(met([{ line: general, cents: 1100 }]))),
          commandId: sent.commandId,
        });

        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
      }));

    it("reverses an entry that names its gift through the form for entries by hand", () =>
      inBooks(async (books) => {
        const { gift, general } = await conditionalGift(db, books);
        const id = await posted(met([{ line: general, cents: 2500 }]));

        const reversal = {
          entryDate: dayIn(-1, 6),
          entryKind: "ordinary",
          reason: "The letter was about another gift.",
          reference: null,
          correction: "reversal",
          correctsEntryId: id,
        };

        const { legalEntityId } = await entry(id);

        const preview = entryPreviewAnswerSchema.parse(
          await (
            await PREVIEW_ENTRY(
              sending("/entries/preview", { legalEntityId, entry: reversal }),
            )
          ).json(),
        );

        if (preview.state !== "found") {
          throw new Error("Expected a preview");
        }

        expect(preview.preview.refusals).toStrictEqual([]);

        const done = await POST_ENTRY(
          sending("/entries", {
            legalEntityId,
            entry: reversal,
            previewSha256: preview.preview.previewSha256,
            commandId: randomUUID(),
          }),
        );

        expect(done.status).toBe(200);
        await settleNamed(db);

        const { parts } = await choices({
          entryId: await entryOfGift(db, gift.gift),
        });

        expect(parts).toMatchObject([
          { standsCents: 6000 },
          { standsCents: 4000 },
        ]);
      }));

    it("answers malformed requests and another organization's IDs without writing", () =>
      inBooks(async (books) => {
        const { general } = await conditionalGift(db, books);
        const other = await namedBooks(db);
        const good = met([{ line: general, cents: 1000 }]);
        const [part = null] = Array.isArray(good.parts) ? good.parts : [];
        const kind = blankets(books);

        for (const bad of [
          { ...good, entryDate: "yesterday" },
          { ...good, entryKind: "reconciling" },
          { ...good, act: "gift_posted" },
          { ...good, parts: [] },
          { ...good, parts: [part, part] },
          { ...good, accountId: books.bank.id },
          { ...good, donor: "Ada" },
          { ...kind, amountCents: 0 },
          { ...kind, amountCents: 10.5 },
          { ...kind, donorRestriction: null },
          { ...kind, activityRegion: "the_moon" },
          {
            ...WORDS,
            act: "gift_from_history",
            giftIds: [randomUUID()],
            accountId: books.bank.id,
            fee: null,
            expenseFunction: null,
            activityRegion: null,
            funds: [{ fundId: books.org.fund, ...UNRESTRICTED }],
          },
          {
            ...kind,
            donorRestriction: UNRESTRICTED.donorRestriction,
            restrictionKey: "no_words_saved",
          },
        ]) {
          const response = await check(bad);
          expect(response.status, JSON.stringify(bad)).toBe(400);
        }

        for (const scope of [
          { legalEntityId: other.org.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.org.tenant },
        ]) {
          expect((await check(good, scope)).status).toBe(404);
          expect((await post(await posting(good, scope))).status).toBe(404);
        }

        const own = await entryOfGift(
          db,
          (await conditionalGift(db, other)).gift.gift,
        );

        signIn(books.org.finance);

        const strange: Record<string, string>[] = [
          { entryId: own },
          { entryId: "not-an-id" },
          { legalEntityId: other.org.entity },
        ];

        for (const query of strange) {
          const response = await GET(reading("/named-entries", query));
          expect(response.status, JSON.stringify(query)).toBe(404);
        }

        const foreign = blankets(books, {
          fundId: other.org.fund,
          accountId: other.expense.id,
          fileId: randomUUID(),
        });

        const { refusals } = await checked(foreign);

        expect(refusals.map(({ reason }) => reason)).toEqual(
          expect.arrayContaining(["account_unknown", "file_unknown"]),
        );
      }));

    it("says when accounting setup has not started", () =>
      inTx(db, async () => {
        signIn((await oneEntityTenant(db)).finance);

        const act = met([{ line: randomUUID(), cents: 1000 }]);

        await expect((await check(act)).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });

        const refused = await post({
          act,
          previewSha256: "0".repeat(64),
          commandId: randomUUID(),
        });

        expect(refused.status).toBe(409);
        await expect(refused.json()).resolves.toMatchObject({
          error: NAMED_BLOCKED.setup_not_started,
        });
      }));

    it("lets nobody read the choices or post who may only look, or who has no right at all", () =>
      inBooks(async (books) => {
        const act = blankets(books);
        const body = await posting(act);
        await mayOnlyLook(db);

        expect((await GET(reading("/named-entries"))).status).toBe(404);
        expect((await check(act)).status).toBe(404);
        expect((await post(body)).status).toBe(404);

        signIn(await staff(db, books.org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await GET(reading("/named-entries"))).status).toBe(403);
        expect((await check(act)).status).toBe(403);
        expect((await post({})).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      }));
  },
);
