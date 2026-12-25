import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/admin/accounting/corrections";
import {
  BEFORE_OPENING_ANSWERS,
  CORRECTION_CAUSES,
  HARD_CLOSED_ANSWERS,
  correctionSetupAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/corrections-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  callAccounting,
  startedOrg,
} from "../issue-1041/accounting-policy-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { booksSince } from "../issue-3702/accounting-periods-harness";
import {
  closedBooks,
  confirmCorrections,
  correctionVersions,
} from "./correction-policy-harness";

const ROUTE =
  "https://admin.example.test/api/admin/accounting/policy/corrections";

const CHOSEN = {
  hardClosedMonth: "first_open_month",
  beforeOpening: "accountant_decides",
};

describe.skipIf(!ADMIN_URL)(
  "AL-1090: the correction rules through the route and the service",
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
        async (name, args) => await callAccounting(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const get = async (query: Record<string, string> = {}) =>
      await GET(
        new NextRequest(`${ROUTE}?${new URLSearchParams(query)}`, {
          headers: caller.headers(),
        }),
      );

    const post = async (body: JsonObject) =>
      await POST(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: { ...caller.headers(), "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const shown = async (query: Record<string, string> = {}) => {
      const response = await get(query);
      expect(response.headers.get("cache-control")).toContain("no-store");
      const body = correctionSetupAnswerSchema.parse(await response.json());

      if (body.state !== "found") {
        throw new Error("Expected the rules for corrections");
      }

      return body.setup;
    };

    const command = async (extra: JsonObject = {}) => ({
      choices: CHOSEN,
      expectedVersion: 0,
      contentSha256: (await shown(CHOSEN)).proposed?.contentSha256 ?? "",
      accepted: true,
      reason: null,
      commandId: randomUUID(),
      ...extra,
    });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("keeps the causes and the answers equal in the page's code and the database", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          "SELECT cause, settled_by FROM private.correction_causes() ORDER BY place",
        );

        expect(
          readRows(rows).map(({ cause, settled_by: by }) => [cause, by]),
        ).toEqual(Object.entries(CORRECTION_CAUSES));

        const { rows: choices } = await db.query(
          "SELECT answers FROM private.accounting_policy_choices() WHERE source_family = 'corrections'",
        );

        expect(readRows(choices).map(({ answers }) => answers)).toEqual([
          [...HARD_CLOSED_ANSWERS],
          [...BEFORE_OPENING_ANSWERS],
        ]);
      });
    });

    it("reads every answer the page can choose, confirms one, and shows both beside each other", async () => {
      await inTx(db, async () => {
        const org = await closedBooks(db);
        signIn(org.finance);
        await expect(shown()).resolves.toMatchObject({
          version: 0,
          proposed: null,
          versions: [],
        });

        for (const hardClosedMonth of HARD_CLOSED_ANSWERS) {
          for (const beforeOpening of BEFORE_OPENING_ANSWERS) {
            const choices = { hardClosedMonth, beforeOpening };
            const setup = await shown(choices);
            expect(setup.proposed?.choices).toEqual(choices);
            expect(setup.preview).toHaveLength(6);
          }
        }

        const confirmed = await post(await command());
        expect(confirmed.status).toBe(200);
        await expect(confirmed.json()).resolves.toMatchObject({
          outcome: "applied",
          version: 1,
        });

        const setup = await shown({
          ...CHOSEN,
          hardClosedMonth: "reopen_own_month",
        });

        expect(setup.versions).toMatchObject([{ version: 1, choices: CHOSEN }]);

        const closed = setup.preview.find(
          ({ example }) => example === "refund_hard_closed",
        );

        expect(closed).toMatchObject({
          active: { status: "recommended", treatments: ["first_open_month"] },
          proposed: {
            status: "waits_for_person",
            because: "month_must_be_reopened",
          },
        });
      });
    });

    it("refuses an old digest, a missing tick and a missing reason, in words", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        signIn(org.finance);

        for (const [extra, status, code] of [
          [{ contentSha256: "0".repeat(64) }, 409, "stale"],
          [{ accepted: false }, 422, "acceptance_missing"],
          [{ reason: "Because." }, 422, "reason_not_expected"],
          [{ choices: { hardClosedMonth: "own_date" } }, 400, "invalid"],
          [{ commandId: "no" }, 400, "invalid"],
          [{ legalEntityId: "no" }, 404, "not_permitted_or_not_found"],
          [{ tenantId: org.tenant }, 404, "not_permitted_or_not_found"],
        ] as const) {
          const response = await post(await command(extra));
          expect({ extra, status: response.status }).toEqual({ extra, status });
          await expect(response.json()).resolves.toMatchObject({ code });
        }

        await confirmCorrections(db, org);
        const response = await post(await command({ expectedVersion: 1 }));
        expect(response.status).toBe(422);
        await expect(response.json()).resolves.toMatchObject({
          code: "reason_missing",
          error: "Say why the rules are changing.",
        });
        await expect(correctionVersions(db, org.tenant)).resolves.toHaveLength(
          1,
        );
      });
    });

    it("refuses half an answer, an unknown one, and a question it doesn't know", async () => {
      await inTx(db, async () => {
        signIn((await booksSince(db, 1)).finance);

        for (const [query, status] of [
          [{ hardClosedMonth: "first_open_month" }, 400],
          [{ ...CHOSEN, beforeOpening: "reopen_own_month" }, 400],
          [{ legalEntityId: "no" }, 404],
          [{ refunds: "within_contribution_income" }, 404],
        ] as const) {
          const response = await get(query);
          expect({ query, status: response.status }).toEqual({ query, status });
        }
      });
    });

    it("says why there is nothing to confirm without books in Asym or without a setup", async () => {
      await inTx(db, async () => {
        signIn((await startedOrg(db)).finance);
        const outside = await get(CHOSEN);
        expect(outside.status).toBe(422);
        await expect(outside.json()).resolves.toMatchObject({
          code: "books_not_covered",
          error:
            "These rules are for books kept in Asym, and yours aren’t. Reload the page.",
        });
        signIn((await oneEntityTenant(db)).finance);
        await expect((await get()).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });
      });
    });

    it("lets nobody without the right read or confirm", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        signIn(org.finance);
        const body = await command();
        signIn(await staff(db, org, "development"), "development");
        expect((await get()).status).toBe(403);
        expect((await post(body)).status).toBe(403);
        await expect(correctionVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("gives no other organization's rules for its legal entity", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        const other = await booksSince(db, 1);
        signIn(other.finance);
        expect((await get({ legalEntityId: org.entity })).status).toBe(404);
        expect(
          (await post(await command({ legalEntityId: org.entity }))).status,
        ).toBe(404);
      });
    });
  },
);

test.runIf(IN_MIGRATE_JOB)(
  "the migrate job's database is there for the correction routes",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);
