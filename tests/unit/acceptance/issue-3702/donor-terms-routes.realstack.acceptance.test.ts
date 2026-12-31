import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET, POST } from "../../../../packages/api/src/admin/accounting/terms";
import {
  TERMS_CHANGED,
  TERMS_REFUSED,
  donorTermsAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/terms-answer";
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
import { listOf } from "../issue-1041/accounting-release-harness";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  NAMED,
  PERSON,
  missionaryWordsKit,
} from "../issue-2681/al695-missionary-words-harness";
import { readRow } from "../issue-2681/postgres-result";
import { ADMIN_URL, inTx, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  NO_WORDS,
  callTerms,
  termsKit,
  termsServiceFor,
} from "./donor-terms-harness";
import type { Terms, World } from "./donor-terms-harness";

const withoutKeptBack = (data: unknown) => {
  const { sets, ...answer } = readRow(data);

  return {
    ...answer,
    sets: listOf(sets).map(
      ({ words_kept_back: _unsaid, decisions, ...set }) => ({
        ...set,
        decisions: listOf(decisions).map(
          ({ reason_kept_back: _alsoUnsaid, ...decision }) => decision,
        ),
      }),
    ),
  };
};

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the donor terms through the route and the service",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = termsKit(db);
    let signedIn: Staff | null = null;
    let proven = true;
    let databaseBefore = false;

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
        async (name, args) => {
          const answer = await callTerms(db, who, name, args);

          return databaseBefore
            ? { ...answer, data: withoutKeptBack(answer.data) }
            : answer;
        },
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const ROUTE = "https://admin.example.test/api/admin/accounting/terms";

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

    const shown = async () => {
      const response = await get();
      expect(response.headers.get("cache-control")).toContain("no-store");

      return donorTermsAnswerSchema.parse(await response.json());
    };

    const command = (terms: Terms, extra: JsonObject = {}) => ({
      fundId: terms.fund,
      termsKey: terms.key,
      expectedVersion: 0,
      donorRestriction: "with_donor_restrictions",
      supportCondition: "unconditional",
      heldAs: "own",
      reason: "The words name one use.",
      commandId: randomUUID(),
      ...extra,
    });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = async (
      run: (world: World, terms: Terms) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        const world = await kit.books();
        const fund = await kit.fund(world);
        await kit.gift(world, [{ fund, amount: 2550 }]);
        signIn(world.finance);
        await run(world, await kit.shownTerms(world, fund));
      });
    };

    it("says that words are kept back without giving them, and takes a decision on them", () =>
      inTx(db, async () => {
        const world = await kit.books();
        const taylor = await addMissionary(db, world, PERSON);

        const fund = await kit.fund(world, {
          note: `Wells that ${PERSON} digs`,
        });

        await kit.gift(world, [{ fund, amount: 2550 }]);
        const terms = await kit.shownTerms(world, fund);
        await missionaryWordsKit(db).setLevel(taylor, "restricted");
        signIn(world.finance);
        const answer = await shown();
        expect(answer).toMatchObject({
          state: "found",
          terms: {
            sets: [
              {
                termsKey: terms.key,
                words: null,
                wordsState: "removed",
                wordsKeptBack: true,
              },
            ],
          },
        });
        expect(JSON.stringify(answer)).not.toMatch(NAMED);

        const decided = await send(
          command(terms, {
            legalEntityId: world.entity,
            reason: `The note names ${PERSON}.`,
          }),
        );

        expect(decided.status).toBe(200);
        await expect(decided.json()).resolves.toMatchObject({
          outcome: "applied",
          version: 1,
        });

        const after = await shown();
        expect(after).toMatchObject({
          terms: {
            sets: [
              {
                decisions: [{ version: 1, reason: null, reasonKeptBack: true }],
              },
            ],
          },
        });
        expect(JSON.stringify(after)).not.toMatch(NAMED);
      }));

    it("reads an answer from a database that doesn't say yet whether words or a reason are kept back", async () => {
      await inWorld(async (_world, terms) => {
        expect((await send(command(terms))).status).toBe(200);
        databaseBefore = true;
        const answer = await shown();
        databaseBefore = false;
        expect(answer).toMatchObject({
          terms: {
            sets: [
              {
                wordsState: "shown",
                wordsKeptBack: false,
                decisions: [
                  { reason: "The words name one use.", reasonKeptBack: false },
                ],
              },
            ],
          },
        });
      });
    });

    it("reads the terms, saves a decision, repeats it, and reads the same as the service", async () => {
      await inWorld(async (world, terms) => {
        await expect(shown()).resolves.toEqual({
          state: "found",
          terms: {
            legalEntityId: world.entity,
            waitingSince: null,
            sets: [
              {
                fundId: terms.fund,
                fundName: "Clean water",
                fundState: "open",
                termsKey: terms.key,
                towardMissionaries: false,
                words: "Clean water\nWells in the north",
                wordsState: "shown",
                wordsKeptBack: false,
                waiting: [{ currency: "usd", gifts: 1, amount: 2550 }],
                decisions: [],
              },
            ],
            otherWaiting: [],
          },
        });

        const sent = command(terms, { legalEntityId: world.entity });
        const first = await send(sent);
        expect(first.status).toBe(200);
        await expect(first.json()).resolves.toMatchObject({
          outcome: "applied",
          fundId: terms.fund,
          termsKey: terms.key,
          version: 1,
        });
        await expect((await send(sent)).json()).resolves.toMatchObject({
          outcome: "exact_replay",
          version: 1,
        });

        const now = await shown();
        expect(now).toMatchObject({
          terms: {
            sets: [
              {
                decisions: [
                  {
                    version: 1,
                    donorRestriction: "with_donor_restrictions",
                    supportCondition: "unconditional",
                    heldAs: "own",
                    reason: "The words name one use.",
                    reasonKeptBack: false,
                  },
                ],
              },
            ],
          },
        });
        await expect(
          termsServiceFor(db, world.finance).getDonorTerms({}),
        ).resolves.toEqual({
          outcome: "found",
          terms: now.state === "found" ? now.terms : null,
        });
      });
    });

    it("says in plain words why a decision was refused, was late, or was used before", async () => {
      await inWorld(async (_world, terms) => {
        for (const [extra, reason] of [
          [{ termsKey: "0".repeat(64) }, "terms_not_found"],
          [{ reason: " " }, "reason_missing"],
          [{ reason: "one\ntwo" }, "reason_not_plain"],
          [{ reason: "a".repeat(501) }, "reason_too_long"],
        ] as const) {
          const response = await send(command(terms, extra));
          expect(response.status, reason).toBe(422);
          await expect(response.json()).resolves.toMatchObject({
            code: reason,
            error: TERMS_REFUSED[reason],
          });
        }

        const first = command(terms);
        expect((await send(first)).status).toBe(200);

        const late = await send(command(terms));
        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "stale",
          error: TERMS_CHANGED,
        });

        const used = await send({ ...first, heldAs: "agent" });
        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
      });
    });

    it("answers a malformed request, a foreign entity and an unknown field without writing", async () => {
      await inWorld(async (world, terms) => {
        const other = await startedOrg(db);

        for (const bad of [
          { expectedVersion: -1 },
          { fundId: "water" },
          { termsKey: "Clean water" },
          { donorRestriction: null },
          { donorRestriction: "purpose_restricted" },
          { supportCondition: "maybe" },
          { heldAs: "both" },
          { reason: null },
          { commandId: "1" },
        ]) {
          const response = await send(command(terms, bad));
          expect(response.status, JSON.stringify(bad)).toBe(400);
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.tenant },
          { words: "Clean water" },
        ]) {
          const response = await send(command(terms, extra));
          expect(response.status, JSON.stringify(extra)).toBe(404);
        }

        expect((await get(`?legalEntityId=${other.entity}`)).status).toBe(404);
        expect((await get("?donor=1")).status).toBe(404);
        await expect(kit.stored(world.tenant)).resolves.toEqual([]);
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
          command({ fund: randomUUID(), key: NO_WORDS }),
        );

        expect(early.status).toBe(409);
        await expect(early.json()).resolves.toMatchObject({
          code: "setup_not_started",
        });
      });
    });

    it("stops staff without the right, and a decision without a fresh sign-in check, at the route", async () => {
      await inWorld(async (world, terms) => {
        proven = false;

        try {
          const response = await send(command(terms));
          await expect(response.json()).resolves.toMatchObject({
            code: "FRESH_PROOF_REQUIRED",
          });
          expect((await get()).status).toBe(200);
        } finally {
          proven = true;
        }

        signIn(await staff(db, world, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);
        expect((await send({})).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
        await expect(kit.stored(world.tenant)).resolves.toEqual([]);
      });
    });
  },
);
