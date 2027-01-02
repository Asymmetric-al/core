import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { GET as readChecks } from "../../../../packages/api/src/field-accounts/checks";
import { POST as addGift } from "../../../../packages/api/src/field-accounts/checks/repair";
import type { Caller } from "../../packages/api/admin/organization-funds-fixture";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { missionary } from "../issue-1133/people-harness";
import { flush, startedOrg } from "../issue-1148/support-cycle-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  check,
  missedGift,
  occurrencesOf,
  refusingGifts,
} from "./integrity-harness";

const PAGE = "https://admin.example.test/api/admin/field-accounts/checks";

const PRIVATE = "private, no-store";

const REQUEST_ID: unknown = expect.any(String);

const NO_STORE: unknown = expect.stringContaining("no-store");

const REPAIR = "repair_field_account_integrity_case";

const BLOCKED = [
  [
    "other_cause",
    "Only Asym support can repair this problem. Nothing was changed.",
  ],
  [
    "repaired",
    "What was missing has been added already. Nothing changed now. The next check confirms it.",
  ],
  ["cleared", "This problem is solved already. Nothing changed now."],
  [
    "gift_counted",
    "Everything about this gift is in the accounts already. Nothing was added. The next check closes this problem.",
  ],
  [
    "opening_differs",
    "The starting position has a problem, so this gift could be in it already. Nothing was added. Contact support: the starting position has to be right first.",
  ],
  [
    "gift_busy",
    "Asym is working on this gift right now. Nothing was added. Try again in a minute.",
  ],
  [
    "link_busy",
    "Asym is working on this gift right now. Nothing was added. Try again in a minute.",
  ],
  [
    "start_busy",
    "Asym is working on this gift right now. Nothing was added. Try again in a minute.",
  ],
  [
    "no_link",
    "This gift is for a fund or missionary that counts for no support assignment. Nothing was added. Once it counts for one, Asym adds the gift by itself.",
  ],
  [
    "no_account_in_currency",
    "The support assignment of this gift has no field account in the gift’s currency. Nothing was added. Contact support if this gift should count.",
  ],
  [
    "needs_opening",
    "This gift is from before Field Accounts started, so it belongs to the starting position. Nothing was added. Contact support.",
  ],
  [
    "error",
    "Asym tried to add what’s missing, and that failed. Nothing was added. Contact support.",
  ],
  [
    "a reason that this release doesn't know",
    "What’s missing couldn’t be added. Nothing was changed. Contact support.",
  ],
] as const;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 the staff routes of the checks", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";
  let actor: FieldAccountCaller;
  let asked: string[] = [];
  let lost = false;
  let said: JsonObject | null = null;

  const requests = staffRequests(
    "caller-token",
    async (url, request) =>
      await staffRpc(
        url,
        request,
        actor.user,
        actor.tenant,
        async (name, args) => {
          asked.push(name);

          if (said && name === REPAIR) {
            return { data: said, error: null };
          }

          const answer = await callFieldAccounts(db, actor, name, args);

          return lost && name.includes("field_account")
            ? { data: null, error: { code: "57P01", message: "private words" } }
            : answer;
        },
      ),
  );

  const actAs = (who: FieldAccountCaller, changes: Partial<Caller> = {}) => {
    actor = who;
    asked = [];
    lost = false;
    said = null;
    requests.select({ ...fieldAccountCallerOf(who, "finance"), ...changes });
  };

  const answerOf = async (response: Response) => ({
    status: response.status,
    cache: response.headers.get("cache-control"),
    body: readRow(await response.json()),
  });

  const read = async (query = "") => {
    await flush(db);

    return await answerOf(
      await readChecks(
        new NextRequest(`${PAGE}${query}`, { headers: requests.headers() }),
      ),
    );
  };

  const repair = async (body: JsonObject) => {
    await flush(db);

    return await answerOf(
      await addGift(
        new NextRequest(`${PAGE}/repair`, {
          method: "POST",
          headers: {
            ...requests.headers(),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      ),
    );
  };

  const missing = async () => {
    const started = await startedOrg(db, from);
    const { gift } = await missedGift(db, started);
    await check(db, started.org);
    actAs(started.org.finance);
    const { body } = await read();
    const first = readRow(Array.isArray(body.cases) ? body.cases[0] : null);

    return {
      ...started,
      gift,
      command: {
        caseId: readText(first.id),
        expectedVersion: readInteger(first.version),
        commandId: randomUUID(),
      },
    };
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("shows a missing gift, adds it once and later shows it as solved, each answer private", () =>
    inTx(db, async () => {
      const { org, ana, gift, command } = await missing();

      await expect(read()).resolves.toMatchObject({
        status: 200,
        cache: PRIVATE,
        body: {
          scopes: [
            {
              legalEntityId: org.entity,
              currency: "usd",
              state: "checked",
              open: 1,
            },
          ],
          cases: [
            {
              id: command.caseId,
              version: 1,
              state: "open",
              cause: "gift_not_counted",
              repairable: true,
              gift: { giftId: gift },
            },
          ],
          hasMore: false,
        },
      });

      for (const outcome of ["applied", "exact_replay"]) {
        await expect(repair(command)).resolves.toEqual({
          status: 200,
          cache: PRIVATE,
          body: { outcome, version: 2 },
        });
      }

      await expect(occurrencesOf(db, gift)).resolves.toEqual([
        `gift 2026-01-07 ${ana.account} 700`,
      ]);

      await check(db, org);
      await expect(read()).resolves.toMatchObject({ body: { cases: [] } });
      await expect(read("?list=cleared")).resolves.toMatchObject({
        status: 200,
        cache: PRIVATE,
        body: { cases: [{ id: command.caseId, state: "cleared" }] },
      });
    }));

  it("says in words why nothing was added", () =>
    inTx(db, async () => {
      const { gift, command } = await missing();

      const refused = async (changes: JsonObject) => {
        const { status, cache, body } = await repair({
          ...command,
          commandId: randomUUID(),
          ...changes,
        });

        expect(cache).toBe(PRIVATE);

        return `${status} ${readText(body.code)}: ${readText(body.error)}`;
      };

      await expect(refused({ expectedVersion: 2 })).resolves.toBe(
        "409 stale: This problem changed after you opened it. Nothing was added. Look at it again before you try once more.",
      );
      await expect(refused({ expectedVersion: 0 })).resolves.toBe(
        "400 invalid: This request isn’t complete. Nothing was added. Reload the page and try again.",
      );
      await expect(refused({ caseId: randomUUID() })).resolves.toBe(
        "404 not_permitted_or_not_found: This problem wasn’t found. Reload the page and try again.",
      );

      for (const [reason, words] of BLOCKED) {
        said = { outcome: "blocked", reason };
        const code = reason.includes(" ") ? "unknown" : reason;
        await expect(refused({})).resolves.toBe(`409 ${code}: ${words}`);
      }

      said = { outcome: "semantic_conflict" };
      await expect(refused({})).resolves.toBe(
        "409 semantic_conflict: This request was already used for something else. Reload the page and try again.",
      );
      await expect(occurrencesOf(db, gift)).resolves.toEqual([]);
    }));

  it("keeps the code of a failed attempt in the server's log, not in the answer", () =>
    inTx(db, async () => {
      const { command } = await missing();
      const log = vi.spyOn(console, "error").mockReturnValue();

      try {
        const answer = await refusingGifts(db, () => repair(command));

        expect(answer).toMatchObject({ status: 409, body: { code: "error" } });
        expect(JSON.stringify(answer)).not.toContain("23514");
        expect(log.mock.calls).toEqual([
          [
            "[admin.field_accounts.checks.repair] field_account_gift_failed",
            { requestId: readText(answer.body.requestId), code: "23514" },
          ],
        ]);
      } finally {
        log.mockRestore();
      }
    }));

  it("says when it can't tell, without the database's words, and the same request then answers", () =>
    inTx(db, async () => {
      const { command } = await missing();
      const log = vi.spyOn(console, "error").mockReturnValue();

      const unavailable = (error: string) => ({
        status: 503,
        cache: PRIVATE,
        body: { code: "unavailable", error, requestId: REQUEST_ID },
      });

      try {
        lost = true;
        await expect(read()).resolves.toEqual(
          unavailable("The account checks couldn’t be read. Try again."),
        );
        await expect(repair(command)).resolves.toEqual(
          unavailable(
            "We couldn’t confirm that this was added. Try again: it won’t be added twice.",
          ),
        );
        expect(JSON.stringify(log.mock.calls)).not.toContain("private words");
      } finally {
        log.mockRestore();
      }

      lost = false;
      await expect(repair(command)).resolves.toMatchObject({
        status: 200,
        body: { outcome: "exact_replay" },
      });
    }));

  it("opens to nobody but finance staff, and finds nothing for a question it doesn't know", () =>
    inTx(db, async () => {
      const { org, gift, command } = await missing();
      const worker = await missionary(db, org);
      const fundraiser = await staff(db, org, "development");

      for (const [who, changes] of [
        [worker, { role: "missionary", staffRole: null }],
        [fundraiser, { staffRole: "development" }],
      ] as const) {
        actAs(who, changes);

        for (const { status, cache } of [await read(), await repair(command)]) {
          expect({ status, cache }).toEqual({
            status: 403,
            cache: NO_STORE,
          });
        }

        expect(asked.filter((name) => name.includes("field_account"))).toEqual(
          [],
        );
      }

      actAs(org.finance);

      for (const query of [
        `?tenantId=${org.tenant}`,
        "?list=all",
        "?list=open&list=cleared",
        `?before=${randomUUID()}`,
      ]) {
        await expect(read(query)).resolves.toEqual({
          status: 404,
          cache: PRIVATE,
          body: {
            code: "not_permitted_or_not_found",
            error: "Account checks weren’t found.",
            requestId: REQUEST_ID,
          },
        });
      }

      await expect(occurrencesOf(db, gift)).resolves.toEqual([]);
    }));
});
