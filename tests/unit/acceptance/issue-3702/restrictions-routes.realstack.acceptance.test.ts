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
  EVIDENCE,
  GET,
  POST,
  PREVIEW,
  REVIEW,
} from "../../../../packages/api/src/admin/accounting/restrictions";
import {
  REVIEW_REFUSED,
  donorRestrictionsAnswerSchema,
  releaseEvidenceAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/restrictions-answer";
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
import {
  askLines,
  figuresOf,
  linesOf,
  reportOf,
} from "./accounting-reports-harness";
import { accountFor, addFund } from "./chart-of-accounts-harness";
import {
  FOOD,
  FOOD_CENTS,
  callRestrictions,
  centsHeld,
  mayOnlyLook,
  restrictionBooks,
  restrictionsServiceFor,
  settleAll,
  spent,
} from "./restrictions-harness";
import type { Restricted } from "./restrictions-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/restrictions";

const SPENT_ON = month(-1);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the donor restrictions through the routes and the service",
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
        async (name, args) => await callRestrictions(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const reading = (path: string) =>
      new NextRequest(`${ROUTE}${path}`, { headers: caller.headers() });

    const sending = (path: string, body: JsonObject) =>
      new NextRequest(`${ROUTE}${path}`, {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const list = async (query = "") => await GET(reading(query));

    const evidence = async (query: string) =>
      await EVIDENCE(reading(`/evidence${query}`));

    const check = async (release: JsonObject, extra: JsonObject = {}) =>
      await PREVIEW(sending("/releases/preview", { release, ...extra }));

    const post = async (body: JsonObject) =>
      await POST(sending("/releases", body));

    const review = async (body: JsonObject) =>
      await REVIEW(sending("/reviews", body));

    const shown = async (query = "") => {
      const response = await list(query);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = donorRestrictionsAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected the restrictions");
      }

      return body.restrictions;
    };

    const checked = async (release: JsonObject) => {
      const body = entryPreviewAnswerSchema.parse(
        await (await check(release)).json(),
      );

      if (body.state !== "found") {
        throw new Error("Expected a preview");
      }

      return body.preview;
    };

    const releaseFor = (
      { relief }: Restricted,
      entryId: string,
      amountCents: number,
      extra: JsonObject = {},
    ): JsonObject => ({
      entryDate: month(0),
      entryKind: "ordinary",
      reason: "Food for the camp.",
      reference: null,
      fundId: relief,
      restrictionKey: FOOD,
      otherOrder: false,
      evidence: [{ entryId, ordinal: 1, placedOn: null, amountCents }],
      ...extra,
    });

    const posting = async (release: JsonObject, extra: JsonObject = {}) => ({
      release,
      previewSha256: (await checked(release)).previewSha256,
      commandId: randomUUID(),
      ...extra,
    });

    const reviewOf = (
      { relief }: Restricted,
      entryId: string,
      extra: JsonObject = {},
    ): JsonObject => ({
      finding: "not_released",
      restriction: { fundId: relief, restrictionKey: FOOD },
      line: { entryId, ordinal: 1 },
      reason: "This was for another camp.",
      ...extra,
    });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inBooks = async (
      run: (books: Restricted, cost: string) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const books = await restrictionBooks(db);
        const cost = await spent(db, books, books.relief, 20_050, SPENT_ON);
        signIn(books.org.finance);
        await run(books, cost);
      });
    };

    it("reads what is due, checks a release, posts it once, and reads the same as the service", async () => {
      await inBooks(async (books, cost) => {
        const { org, relief } = books;

        await expect(shown()).resolves.toMatchObject({
          legalEntityId: org.entity,
          dueCount: 1,
          dueCents: 20_050,
          restrictions: [
            {
              fundId: relief,
              restrictionKey: FOOD,
              purpose: "Emergency food",
              endsBy: "purpose",
              heldCents: FOOD_CENTS,
              due: [
                {
                  entryId: cost,
                  ordinal: 1,
                  amountCents: 20_050,
                  entryDate: SPENT_ON,
                },
              ],
            },
          ],
        });

        const release = releaseFor(books, cost, 1050);

        await expect(checked(release)).resolves.toMatchObject({
          amountCents: 1050,
          refusals: [],
          lines: [
            {
              donorRestriction: "with_donor_restrictions",
              debitCents: 1050,
              evidence: { entryId: cost, entryDate: SPENT_ON, day: null },
            },
            {
              donorRestriction: "without_donor_restrictions",
              creditCents: 1050,
            },
          ],
        });
        await expect(
          centsHeld(db, org, { fund: relief, key: FOOD }),
        ).resolves.toBe(FOOD_CENTS);

        const sent = await posting(release, { legalEntityId: org.entity });
        const first = await post(sent);
        expect(first.status).toBe(200);

        const answer = entryPostedSchema.parse(await first.json());
        await settleAll(db);
        await expect((await post(sent)).json()).resolves.toMatchObject({
          outcome: "exact_replay",
          entryId: answer.entryId,
        });
        await expect(
          centsHeld(db, org, { fund: relief, key: FOOD }),
        ).resolves.toBe(FOOD_CENTS - 1050);

        await expect(
          restrictionsServiceFor(db, org.finance).getRestrictions({}),
        ).resolves.toEqual({ outcome: "found", found: await shown() });
      });
    });

    it("reads the expenses of a Fund with what is left of each, and the next ones after a line", async () => {
      await inBooks(async (books, cost) => {
        const { relief } = books;
        await post(await posting(releaseFor(books, cost, 1050)));
        await settleAll(db);

        const query = `?fundId=${relief}`;

        const body = releaseEvidenceAnswerSchema.parse(
          await (await evidence(query)).json(),
        );

        expect(body).toMatchObject({
          state: "found",
          evidence: {
            fundId: relief,
            more: false,
            lines: [
              {
                entryId: cost,
                ordinal: 1,
                kind: "expense",
                amountCents: 20_050,
                releasedCents: 1050,
                remainingCents: 19_000,
              },
            ],
          },
        });
        await expect(
          (
            await evidence(`${query}&afterEntryId=${cost}&afterOrdinal=1`)
          ).json(),
        ).resolves.toMatchObject({ evidence: { lines: [] } });
      });
    });

    it("says in plain words why a release can't be posted, that it changed, and that a command was used", async () => {
      await inBooks(async (books, cost) => {
        const tooMuch = releaseFor(books, cost, 20_051);

        await expect(checked(tooMuch)).resolves.toMatchObject({
          refusals: [{ reason: "evidence_used_up", amountCents: 20_050 }],
        });

        const words: unknown = expect.stringContaining(
          ENTRY_REFUSED.evidence_used_up,
        );

        const refused = await post(await posting(tooMuch));
        expect(refused.status).toBe(422);
        await expect(refused.json()).resolves.toMatchObject({
          code: "evidence_used_up",
          error: words,
        });

        const sent = await posting(releaseFor(books, cost, 1050));

        const late = await post({ ...sent, previewSha256: "0".repeat(64) });
        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "stale",
          error: ENTRY_CHANGED,
        });

        expect((await post(sent)).status).toBe(200);
        await settleAll(db);

        const other = releaseFor(books, cost, 2050);

        const used = await post({
          ...(await posting(other)),
          commandId: sent.commandId,
        });

        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
      });
    });

    it("sets an expense aside with a reason, takes it back, and says why it can't", async () => {
      await inBooks(async (books, cost) => {
        const aside = await review({
          review: reviewOf(books, cost),
          commandId: randomUUID(),
        });

        expect(aside.status).toBe(200);
        await expect(shown()).resolves.toMatchObject({
          dueCount: 0,
          setAside: [
            {
              finding: "not_released",
              restrictionKey: FOOD,
              entryId: cost,
              ordinal: 1,
              reason: "This was for another camp.",
            },
          ],
        });

        const again = await review({
          review: reviewOf(books, cost),
          commandId: randomUUID(),
        });

        expect(again.status).toBe(422);
        await expect(again.json()).resolves.toMatchObject({
          code: "nothing_changed",
          error: REVIEW_REFUSED.nothing_changed,
        });

        const back = await review({
          review: reviewOf(books, cost, { finding: "open_again" }),
          commandId: randomUUID(),
        });

        expect(back.status).toBe(200);
        await expect(shown()).resolves.toMatchObject({
          dueCount: 1,
          setAside: [],
        });

        const unexplained = await review({
          review: reviewOf(books, cost, { reason: " " }),
          commandId: randomUUID(),
        });

        expect(unexplained.status).toBe(422);
        await expect(unexplained.json()).resolves.toMatchObject({
          code: "reason_missing",
        });
      });
    });

    it("answers malformed requests and another organization's IDs without writing", async () => {
      await inBooks(async (books, cost) => {
        const { org, relief } = books;
        const other = await startedOrg(db);
        const foreign = await addFund(db, other);
        const good = releaseFor(books, cost, 1050);

        for (const bad of [
          { entryDate: "yesterday" },
          { entryKind: "reconciling" },
          { fundId: "relief" },
          { restrictionKey: "Emergency food" },
          { evidence: [] },
          { evidence: [{ entryId: cost, ordinal: 1, amountCents: 1050 }] },
          {
            evidence: [
              { entryId: cost, ordinal: 1, placedOn: null, amountCents: 10.5 },
            ],
          },
          { otherOrder: null },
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
          expect(
            (
              await review({
                review: reviewOf(books, cost),
                commandId: randomUUID(),
                ...scope,
              })
            ).status,
          ).toBe(404);
        }

        for (const query of [
          `?legalEntityId=${other.entity}`,
          "?donor=1",
          "?skip=-1",
        ]) {
          expect((await list(query)).status, query).toBe(404);
        }

        for (const query of [
          "",
          `?fundId=${foreign}`,
          `?fundId=${relief}&afterEntryId=${cost}`,
        ]) {
          expect((await evidence(query)).status, query).toBe(404);
        }

        await expect(
          centsHeld(db, org, { fund: relief, key: FOOD }),
        ).resolves.toBe(FOOD_CENTS);
        await expect(shown()).resolves.toMatchObject({ setAside: [] });
      });
    });

    it("says when accounting setup has not started", async () => {
      await inTx(db, async () => {
        signIn((await oneEntityTenant(db)).finance);
        await expect((await list()).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });
      });
    });

    it("lets a person who may only look read, and change nothing", async () => {
      await inBooks(async (books, cost) => {
        const release = releaseFor(books, cost, 1050);
        const body = await posting(release);
        await mayOnlyLook(db);

        for (const [response, status] of [
          [await list(), 200],
          [await evidence(`?fundId=${books.relief}`), 200],
          [await check(release), 404],
          [await post(body), 404],
          [
            await review({
              review: reviewOf(books, cost),
              commandId: randomUUID(),
            }),
            404,
          ],
        ] as const) {
          expect(response.status).toBe(status);
        }

        await expect(shown()).resolves.toMatchObject({ setAsideCount: 0 });
      });
    });

    it("reads what was set aside from where it is asked to", async () => {
      await inBooks(async (books, cost) => {
        expect(
          (
            await review({
              review: reviewOf(books, cost),
              commandId: randomUUID(),
            })
          ).status,
        ).toBe(200);
        await expect(shown("?setAsideSkip=0")).resolves.toMatchObject({
          setAsideCount: 1,
          setAside: [{ entryId: cost }],
        });
        await expect(shown("?setAsideSkip=1")).resolves.toMatchObject({
          setAsideCount: 1,
          setAside: [],
        });
        expect((await list("?setAsideSkip=-1")).status).toBe(404);
      });
    });

    it("opens the lines behind every figure of a report after a release", async () => {
      await inBooks(async (books, cost) => {
        const { org } = books;

        const posted = await post(await posting(releaseFor(books, cost, 1050)));

        expect(posted.status).toBe(200);
        await settleAll(db);

        const report = await reportOf(db, org, {
          firstMonth: month(0),
          lastMonth: month(0),
        });

        const account = await accountFor(db, org, "release_from_restriction");

        const { lines } = await linesOf(db, org, report, {
          accountId: account.id,
        });

        expect(lines).toMatchObject([
          { origin: "restriction_release", debitCents: 1050 },
          { origin: "restriction_release", creditCents: 1050 },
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

    it("stops staff without the right at the route", async () => {
      await inBooks(async (books, cost) => {
        signIn(await staff(db, books.org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;

        for (const response of [
          await list(),
          await evidence(`?fundId=${books.relief}`),
          await check(releaseFor(books, cost, 1050)),
          await post({}),
          await review({}),
        ]) {
          expect(response.status).toBe(403);
        }

        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
