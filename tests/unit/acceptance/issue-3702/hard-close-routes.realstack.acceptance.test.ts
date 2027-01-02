import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { GET, POST } from "../../../../packages/api/src/admin/accounting/close";
import {
  CLOSE_BLOCKED,
  CLOSE_CHANGED,
  CLOSE_CODES,
  CLOSE_NEEDS_SOMEONE_ELSE,
  CLOSE_REFUSED,
  accountingCloseAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/close-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { giftOn, refundBooks } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  act,
  month,
  periodAt,
  revisionOf,
  softClose,
} from "./accounting-periods-harness";
import type { Org } from "./chart-of-accounts-harness";
import {
  CONFIRMED,
  NO_CARDS,
  askForTwo,
  callClose,
  fillSlots,
} from "./hard-close-harness";
import { mayOnlyLook } from "./restrictions-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/close";

const THIRD = month(-3);

const SECOND = month(-2);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the final close of a month through the route",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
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
        async (name, args) => await callClose(db, who, name, args),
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
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const get = async (query = `?periodStart=${THIRD}`) =>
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

    const shown = async (start = THIRD) => {
      const response = await get(`?periodStart=${start}`);
      expect(response.headers.get("cache-control")).toContain("no-store");

      const body = accountingCloseAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected what the month still needs");
      }

      return body.found;
    };

    const closing = async (extra: JsonObject = {}): Promise<JsonObject> => {
      const { periodStart, revision, viewSha256 } = await shown();

      return {
        periodStart,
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

    const saidIn = async (response: Response) =>
      z
        .object({ code: z.string(), error: z.string() })
        .parse(await response.json());

    const inBooks = async (
      run: (org: Awaited<ReturnType<typeof refundBooks>>) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const org = await refundBooks(db);
        signIn(org.finance);
        await run(org);
      });
    };

    it("shows every reason in the order of the work, and gifts without a donor", async () =>
      await inBooks(async (org) => {
        const gift = await giftOn(db, org, `${THIRD.slice(0, 8)}12`);
        await softClose(db, org, THIRD);
        const found = await shown();
        expect(found.findings.map(({ code }) => code)).toStrictEqual(
          CLOSE_CODES.filter(
            (code) =>
              ![
                "card_debt",
                "attestation",
                found.closesYear
                  ? "bank_accounts"
                  : "bank_accounts_at_year_end",
              ].includes(code),
          ),
        );
        expect(
          found.findings.filter(({ state }) => state !== "clear"),
        ).toStrictEqual([
          {
            code: "gifts",
            state: "open",
            found: 1,
            amountCents: 10_000,
            items: [
              {
                kind: "gift",
                id: gift.gift,
                ordinal: null,
                date: `${THIRD.slice(0, 8)}12`,
                amountCents: 10_000,
                currency: "usd",
                state: "gift_posted",
                what: null,
                why: null,
                waitsFor: null,
                shortCents: null,
                differenceCents: null,
              },
            ],
          },
        ]);
        expect(found).toMatchObject({
          legalEntityId: org.entity,
          periodStart: THIRD,
          cardsLastMonth: [],
          giftsInIntake: 0,
          needsSomeoneElse: false,
        });
        const response = await post(await closing());
        expect(response.status).toBe(422);
        await expect(saidIn(response)).resolves.toStrictEqual({
          code: "close_unfinished",
          error: CLOSE_REFUSED.close_unfinished,
        });
      }));

    it("closes the month once, and answers a repeated request the same", async () =>
      await inBooks(async (org) => {
        await softClose(db, org, THIRD);
        const body = await closing();
        const first = await post(body);
        expect(first.status).toBe(200);
        await expect(first.json()).resolves.toStrictEqual({
          outcome: "applied",
          legalEntityId: org.entity,
          periodStart: THIRD,
          revision: await revisionOf(db, org),
        });
        const again = await post(body);
        await expect(again.json()).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        const other = await post({ ...body, reason: "Another." });
        expect(other.status).toBe(409);
        await expect(periodAt(db, org, THIRD)).resolves.toMatchObject({
          state: "hard_closed",
        });
      }));

    it("says why it did not close", async () =>
      await inBooks(async (org) => {
        await softClose(db, org, THIRD);
        const old = await closing();
        await act(db, org, "reopen_to_soft_closed", THIRD);
        await softClose(db, org, SECOND);

        const stale = await post(old);
        expect(stale.status).toBe(409);
        await expect(saidIn(stale)).resolves.toStrictEqual({
          code: "stale",
          error: CLOSE_CHANGED,
        });

        const wrong: [JsonObject, keyof typeof CLOSE_REFUSED][] = [
          [{ confirmed: [] }, "attestation_missing"],
          [{ cards: [randomUUID()] }, "card_account_unknown"],
          [{ cardsText: "None." }, "attestation_differs"],
          [{ reason: "  " }, "reason_missing"],
          [{ reason: "x".repeat(501) }, "reason_too_long"],
        ];

        for (const [extra, reason] of wrong) {
          const response = await post(await closing(extra));

          expect(response.status).toBe(422);
          await expect(saidIn(response)).resolves.toStrictEqual({
            code: reason,
            error: CLOSE_REFUSED[reason],
          });
        }

        await askForTwo(db, org.tenant, "separation_of_duties");
        expect((await shown()).needsSomeoneElse).toBe(true);
        const alone = await post(await closing());
        await expect(saidIn(alone)).resolves.toStrictEqual({
          code: "close_needs_second_person",
          error: CLOSE_NEEDS_SOMEONE_ELSE,
        });
      }));

    it("refuses a request it cannot read, and a month these books do not have", async () =>
      await inBooks(async (org) => {
        await softClose(db, org, THIRD);
        const body = await closing();

        for (const extra of [
          { viewSha256: "x" },
          { cards: ["x"] },
          { expectedRevision: -1 },
          { periodStart: "2026-13-01" },
        ]) {
          expect((await post({ ...body, ...extra })).status).toBe(400);
        }

        expect((await post({ ...body, tenantId: org.tenant })).status).toBe(
          404,
        );

        for (const query of [
          "",
          "?periodStart=soon",
          "?periodStart=2019-01-01",
          `?periodStart=${THIRD}&periodStart=${SECOND}`,
          `?periodStart=${THIRD}&legalEntityId=${randomUUID()}`,
        ]) {
          expect((await get(query)).status).toBe(404);
        }

        expect((await get(`?periodStart=${THIRD.slice(0, 8)}02`)).status).toBe(
          503,
        );
      }));

    it("lets a person without the right to change the books only look", async () =>
      await inBooks(async (org) => {
        await softClose(db, org, THIRD);
        const body = await closing();
        await mayOnlyLook(db);
        expect((await get()).status).toBe(200);
        expect((await post(body)).status).toBe(404);
      }));

    it("asks for the organization's own books", async () =>
      await inTx(db, async () => {
        const one = await oneEntityTenant(db);
        signIn(one.finance);
        const blocked = await get();
        await expect(blocked.json()).resolves.toStrictEqual({
          state: "blocked",
          reason: "setup_not_started",
        });

        const refused = await post({
          periodStart: THIRD,
          expectedRevision: 0,
          viewSha256: "0".repeat(64),
          confirmed: CONFIRMED,
          cards: [],
          cardsText: NO_CARDS,
          reason: "The bank agrees.",
          commandId: randomUUID(),
        });

        await expect(saidIn(refused)).resolves.toStrictEqual({
          code: "setup_not_started",
          error: CLOSE_BLOCKED.setup_not_started,
        });
        const org: Org = await startedOrg(db);
        signIn(org.finance);
        expect((await get()).status).toBe(404);
      }));
  },
);
