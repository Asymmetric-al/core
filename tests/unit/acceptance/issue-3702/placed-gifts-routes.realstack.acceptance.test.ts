import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/admin/accounting/placed-gifts";
import {
  PLACED_GIFTS_CHANGED,
  PLACED_GIFTS_REFUSED,
  placedGiftsAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/placed-gifts-answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { countOf } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { dayIn } from "../issue-1091/refunds-harness";

import { ADMIN_URL, inTx, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { callTerms } from "./donor-terms-harness";
import { lineKey, onlyLine, placed, placedBooks } from "./placed-gifts-harness";

const DAY = dayIn(-3, 10);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the gifts staff placed through the route and the service",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: Staff | null = null;
    let proven = true;

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const who = signedIn;

      if (!proven && url.pathname.endsWith("/check_staff_session")) {
        return Response.json({
          state: "active",
          user_id: who.user,
          session_id: "session",
          proof: null,
        });
      }

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => await callTerms(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const ROUTE =
      "https://admin.example.test/api/admin/accounting/terms/placed";

    const get = async (query = "") =>
      await GET(
        new NextRequest(`${ROUTE}${query}`, { headers: caller.headers() }),
      );

    const send = async (body: JsonObject) =>
      await POST(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const shown = async (query = "") => {
      const response = await get(query);
      expect(response.headers.get("cache-control")).toContain("no-store");

      return placedGiftsAnswerSchema.parse(await response.json());
    };

    const command = (
      fund: string,
      keys: string[],
      extra: JsonObject = {},
    ): JsonObject => ({
      fundId: fund,
      lines: keys.map((termsKey) => ({ termsKey, expectedVersion: 0 })),
      donorRestriction: "with_donor_restrictions",
      supportCondition: "unconditional",
      heldAs: "own",
      endsBy: "purpose",
      endsOn: null,
      reason: "The donor asked for this by e-mail.",
      commandId: randomUUID(),
      ...extra,
    });

    const stored = async (org: Pick<Books, "tenant">) =>
      await countOf(
        db,
        `select count(*)::int as n from private.accounting_terms_decisions
          where tenant_id='${org.tenant}'`,
      );

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = async (
      run: (world: {
        org: Books;
        relief: string;
        keys: string[];
      }) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const keys: string[] = [];

        for (const amount of [2550, 4000]) {
          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount }],
            [{ amount, fund: relief }],
          );

          keys.push(lineKey(await onlyLine(db, gift)));
        }

        signIn(org.finance);
        await run({ org, relief, keys });
      });
    };

    it("reads the funds and their gifts, saves one answer for two gifts, and repeats it", async () => {
      await inWorld(async ({ org, relief, keys }) => {
        await expect(shown()).resolves.toMatchObject({
          state: "found",
          found: {
            legalEntityId: org.entity,
            funds: [
              {
                fundId: relief,
                fundName: "Relief",
                fundState: "open",
                towardMissionaries: false,
                toDecide: 2,
                waiting: [{ currency: "usd", gifts: 2, amount: 6550 }],
                decided: 0,
              },
            ],
            more: false,
            lines: [],
          },
        });

        const page = await shown(`?fundId=${relief}`);
        expect(page).toMatchObject({
          found: {
            more: false,
            lines: [
              {
                giftDate: DAY,
                placed: "changed_in_review",
                waiting: true,
                inBooks: false,
                donorLinesKind: "given",
                donorLines: [{ towardMissionary: false, isFeeCover: false }],
                steps: [
                  { step: "changed", reason: null, reasonState: "not_kept" },
                ],
                decisions: [],
              },
              { giftDate: DAY, placed: "changed_in_review" },
            ],
          },
        });

        const sent = command(relief, keys, { legalEntityId: org.entity });
        const first = await send(sent);
        expect(first.status).toBe(200);
        await expect(first.json()).resolves.toMatchObject({
          outcome: "applied",
          fundId: relief,
          lines: [{ version: 1 }, { version: 1 }],
        });
        await expect((await send(sent)).json()).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        await expect(shown(`?fundId=${relief}`)).resolves.toMatchObject({
          found: {
            funds: [{ toDecide: 0, decided: 2 }],
            lines: [
              {
                decisions: [
                  {
                    version: 1,
                    donorRestriction: "with_donor_restrictions",
                    supportCondition: "unconditional",
                    heldAs: "own",
                    endsBy: "purpose",
                    endsOn: null,
                    reason: "The donor asked for this by e-mail.",
                  },
                ],
              },
              { decisions: [{ version: 1 }] },
            ],
          },
        });
        await expect(stored(org)).resolves.toBe(2);
      });
    });

    it("skips to a later page, and lists the gifts toward missionaries by themselves", async () => {
      await inWorld(async ({ relief }) => {
        await expect(shown(`?fundId=${relief}&skip=1`)).resolves.toMatchObject({
          found: { more: false, lines: [{ placed: "changed_in_review" }] },
        });
        await expect(
          shown(`?fundId=${relief}&toward=missionaries`),
        ).resolves.toMatchObject({ found: { lines: [] } });
      });
    });

    it("says in plain words why an answer was refused, was late, or was used before", async () => {
      await inWorld(async ({ org, relief, keys }) => {
        for (const [asked, reason] of [
          [command(relief, [lineKey(randomUUID())]), "terms_not_found"],
          [command(org.fund, keys), "terms_not_found"],
          [command(relief, keys, { reason: " " }), "reason_missing"],
          [command(relief, keys, { reason: "one\ntwo" }), "reason_not_plain"],
          [
            command(relief, keys, { reason: "a".repeat(501) }),
            "reason_too_long",
          ],
        ] as const) {
          const response = await send(asked);
          expect(response.status, reason).toBe(422);
          await expect(response.json()).resolves.toMatchObject({
            code: reason,
            error: PLACED_GIFTS_REFUSED[reason],
          });
        }

        const first = command(relief, keys.slice(0, 1));
        expect((await send(first)).status).toBe(200);

        const late = await send(command(relief, keys));
        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "stale",
          error: PLACED_GIFTS_CHANGED,
        });

        const used = await send({ ...first, heldAs: "agent" });
        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
        await expect(stored(org)).resolves.toBe(1);
      });
    });

    it("answers a malformed request, a foreign entity and an unknown field without writing", async () => {
      await inWorld(async ({ org, relief, keys }) => {
        const other = await startedOrg(db);
        const [key] = keys;

        for (const bad of [
          { fundId: "relief" },
          { lines: [] },
          { lines: [{ termsKey: "no_words_saved", expectedVersion: 0 }] },
          { lines: [{ termsKey: key, expectedVersion: -1 }] },
          { lines: [{ termsKey: key, expectedVersion: 0, amount: 1 }] },
          {
            lines: [key, key].map((termsKey) => ({
              termsKey,
              expectedVersion: 0,
            })),
          },
          {
            lines: Array.from({ length: 101 }, () => ({
              termsKey: lineKey(randomUUID()),
              expectedVersion: 0,
            })),
          },
          { donorRestriction: null },
          { endsBy: "date" },
          { donorRestriction: "without_donor_restrictions" },
          { supportCondition: "maybe" },
          { heldAs: "both" },
          { reason: null },
          { commandId: "1" },
        ] as JsonObject[]) {
          const response = await send(command(relief, keys, bad));
          expect(response.status, JSON.stringify(bad).slice(0, 80)).toBe(400);
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.tenant },
          { words: "Relief" },
        ]) {
          const response = await send(command(relief, keys, extra));
          expect(response.status, JSON.stringify(extra)).toBe(404);
        }

        for (const query of [
          `?legalEntityId=${other.entity}`,
          "?donor=1",
          "?fundId=relief",
          "?skip=-1",
          "?toward=everyone",
          `?fundId=${relief}&fundId=${relief}`,
        ]) {
          expect((await get(query)).status, query).toBe(404);
        }

        await expect(stored(org)).resolves.toBe(0);
      });
    });

    it("says when accounting setup has not started", async () => {
      await inTx(db, async () => {
        signIn((await oneEntityTenant(db)).finance);
        await expect(shown()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });

        const early = await send(
          command(randomUUID(), [lineKey(randomUUID())]),
        );

        expect(early.status).toBe(409);
        await expect(early.json()).resolves.toMatchObject({
          code: "setup_not_started",
        });
      });
    });

    it("stops staff without the right, and an answer without a fresh sign-in check, at the route", async () => {
      await inWorld(async ({ org, relief, keys }) => {
        proven = false;

        try {
          const response = await send(command(relief, keys));
          await expect(response.json()).resolves.toMatchObject({
            code: "FRESH_PROOF_REQUIRED",
          });
          expect((await get()).status).toBe(200);
        } finally {
          proven = true;
        }

        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);
        expect((await send({})).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
        await expect(stored(org)).resolves.toBe(0);
      });
    });
  },
);
