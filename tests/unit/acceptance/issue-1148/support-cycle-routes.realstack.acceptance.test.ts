import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import type { JsonObject } from "@asym/database/types";

import { GET as readCycles } from "../../../../packages/api/src/field-accounts/cycles";
import { supportCyclesAnswerSchema } from "../../../../packages/api/src/field-accounts/cycles/answer";
import { POST as chooseCadence } from "../../../../packages/api/src/field-accounts/cycles/cadence";
import { POST as closeCycle } from "../../../../packages/api/src/field-accounts/cycles/close";
import { GET as readStatements } from "../../../../packages/api/src/field-accounts/cycles/statements";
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
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  changedReview,
  flush,
  frozen,
  give,
  startedOrg,
} from "./support-cycle-harness";
import type { CycleOrg } from "./support-cycle-harness";

const PAGE = "https://admin.example.test/api/admin/field-accounts/cycles";

const PRIVATE = "private, no-store";

type Handler = (request: NextRequest) => Promise<Response>;

const BLOCKED = [
  [
    "not_started",
    "Field Accounts haven’t started for this legal entity, so there is no cycle to close.",
  ],
  [
    "collecting",
    "This cycle hasn’t ended yet. Nothing was closed. You can close it after its last day.",
  ],
  [
    "waiting_for_evidence",
    "Asym is still adding gifts of this cycle to the accounts. Nothing was closed. Check again in a few minutes.",
  ],
  [
    "needs_finance_review",
    "Gifts of this cycle need a decision first. Nothing was closed. The cycle says which.",
  ],
  [
    "blocked_by_integrity",
    "The figures of this cycle don’t pass every check. Nothing was closed, and no gift or balance changed. Contact support.",
  ],
] as const;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1149 the staff routes of a cycle", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";
  let actor: FieldAccountCaller;
  let asked: string[] = [];
  let lost = new Set<string>();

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
          const answer = await callFieldAccounts(db, actor, name, args);

          return lost.has(name)
            ? { data: null, error: { code: "57P01", message: "private words" } }
            : answer;
        },
      ),
  );

  const actAs = (who: FieldAccountCaller, changes: Partial<Caller> = {}) => {
    actor = who;
    asked = [];
    lost = new Set();
    requests.select({ ...fieldAccountCallerOf(who, "finance"), ...changes });
  };

  const answerOf = async (response: Response) => ({
    status: response.status,
    cache: response.headers.get("cache-control"),
    body: readRow(await response.json()),
  });

  const get = async (
    handler: Handler,
    path: string,
    query: Record<string, string> = {},
  ) => {
    await flush(db);

    const url = new URL(`${PAGE}${path}`);

    for (const [name, value] of Object.entries(query)) {
      url.searchParams.append(name, value);
    }

    return await answerOf(
      await handler(new NextRequest(url, { headers: requests.headers() })),
    );
  };

  const post = async (handler: Handler, path: string, body: JsonObject) => {
    await flush(db);

    return await answerOf(
      await handler(
        new NextRequest(`${PAGE}${path}`, {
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

  const reviewed = async () => {
    const { body } = await get(readCycles, "");
    const { scope, cycle } = supportCyclesAnswerSchema.parse(body);

    if (!scope || !cycle?.review || !cycle.reviewedSha256) {
      throw new Error("There is no cycle to close");
    }

    return {
      legalEntityId: scope.legalEntityId,
      currency: scope.currency,
      number: cycle.review.number,
      reviewedSha256: cycle.reviewedSha256,
      commandId: randomUUID(),
    };
  };

  const scopeOf = (org: CycleOrg) => ({
    legalEntityId: org.entity,
    currency: "usd",
  });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("closes a cycle once, shows it with its statements and takes a cadence, each answer private", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      actAs(org.finance);
      const open = await get(readCycles, "");

      expect(open).toMatchObject({
        status: 200,
        cache: PRIVATE,
        body: {
          scope: { legalEntityId: org.entity, currency: "usd", exponent: 2 },
          cycle: { state: "ready_for_close", review: { number: 1 } },
          closed: [],
        },
      });

      const command = await reviewed();
      const closed = { number: 1, through: "2026-01-31" };

      await expect(post(closeCycle, "/close", command)).resolves.toEqual({
        status: 200,
        cache: PRIVATE,
        body: { outcome: "applied", ...closed },
      });
      await expect(post(closeCycle, "/close", command)).resolves.toEqual({
        status: 200,
        cache: PRIVATE,
        body: { outcome: "exact_replay", ...closed },
      });
      await expect(
        get(readCycles, "", { ...scopeOf(org), before: "2" }),
      ).resolves.toMatchObject({
        status: 200,
        body: { closed: [{ review: { number: 1 } }] },
      });
      await expect(
        get(readStatements, "/statements", { ...scopeOf(org), number: "1" }),
      ).resolves.toMatchObject({
        status: 200,
        cache: PRIVATE,
        body: {
          close: { review: { number: 1 } },
          statements: [
            { label: "Ana and Bo", closing: "5000" },
            { label: "Clean water", closing: "0" },
          ],
        },
      });

      const choice = {
        cadence: "biweekly",
        expectedVersion: 0,
        commandId: randomUUID(),
      };

      await expect(post(chooseCadence, "/cadence", choice)).resolves.toEqual({
        status: 200,
        cache: PRIVATE,
        body: { outcome: "applied", version: 1 },
      });
      await expect(
        post(chooseCadence, "/cadence", { ...choice, commandId: randomUUID() }),
      ).resolves.toMatchObject({
        status: 409,
        body: {
          code: "stale",
          error: expect.stringContaining("Nothing was changed.") as unknown,
        },
      });
    }));

  it("says in words why nothing was closed, and closes nothing", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      actAs(org.finance);

      const refused = async (body: JsonObject) => {
        const answer = await post(closeCycle, "/close", {
          ...body,
          commandId: randomUUID(),
        });

        expect(answer.cache).toBe(PRIVATE);

        return `${answer.status} ${readText(answer.body.code)}: ${readText(answer.body.error)}`;
      };

      const earlier = await reviewed();
      await give(db, org, ana.fund, 100, "2026-01-06");
      const command = await reviewed();
      await expect(refused(earlier)).resolves.toBe(
        "409 stale: This cycle changed after you opened it. Nothing was closed. Review it again, then close it.",
      );
      await expect(
        refused({ ...command, reviewedSha256: "not a digest" }),
      ).resolves.toBe(
        "400 invalid: This request isn’t complete. Nothing was closed. Reload the page and review the cycle again.",
      );
      await expect(
        refused({ ...command, legalEntityId: randomUUID() }),
      ).resolves.toBe(
        "404 not_permitted_or_not_found: This support cycle wasn’t found. Reload the page and try again.",
      );

      for (const [state, words] of BLOCKED) {
        await changedReview(db, `r.state := '${state}'`);
        await expect(refused(command)).resolves.toBe(`409 ${state}: ${words}`);
      }

      await expect(frozen(db, org.tenant)).resolves.toEqual([]);
    }));

  it("keeps what its own check found in the server's log, not in the answer", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      actAs(org.finance);
      await changedReview(
        db,
        `r.review := jsonb_set(r.review, '{ends_on}', '"2026-01-31"')`,
      );
      const command = await reviewed();
      const log = vi.spyOn(console, "error").mockReturnValue();

      try {
        const answer = await post(closeCycle, "/close", command);
        expect(answer).toEqual({
          status: 409,
          cache: PRIVATE,
          body: {
            code: "blocked_by_integrity",
            error: BLOCKED[4][1],
            requestId: expect.any(String) as unknown,
          },
        });
        expect(log.mock.calls).toEqual([
          [
            "[admin.field_accounts.cycles.close] support_cycle_unproved",
            {
              requestId: answer.body.requestId,
              unproved: expect.stringContaining("1:boundary") as unknown,
            },
          ],
        ]);
      } finally {
        log.mockRestore();
      }
    }));

  it("says when it can't tell, without the database's words, and the same request then answers", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      actAs(org.finance);
      const command = await reviewed();
      const log = vi.spyOn(console, "error").mockReturnValue();

      try {
        lost = new Set([
          "read_field_account_cycles",
          "read_field_account_close",
          "close_field_account_cycle",
          "choose_field_account_cadence",
        ]);

        for (const [answer, error] of [
          [
            await get(readCycles, ""),
            "The support cycles couldn’t be read. Try again.",
          ],
          [
            await get(readStatements, "/statements", {
              ...scopeOf(org),
              number: "1",
            }),
            "The statements of this cycle couldn’t be read. Try again.",
          ],
          [
            await post(closeCycle, "/close", command),
            "We couldn’t confirm that this cycle was closed. Try again: it won’t be closed twice.",
          ],
          [
            await post(chooseCadence, "/cadence", {
              cadence: "biweekly",
              expectedVersion: 0,
              commandId: command.commandId,
            }),
            "We couldn’t confirm that your choice was saved. Try again: it won’t be saved twice.",
          ],
        ] as const) {
          expect(answer).toEqual({
            status: 503,
            cache: PRIVATE,
            body: {
              code: "unavailable",
              error,
              requestId: expect.any(String) as unknown,
            },
          });
        }

        expect(JSON.stringify(log.mock.calls)).not.toContain("private words");
      } finally {
        log.mockRestore();
      }

      lost = new Set();
      await expect(post(closeCycle, "/close", command)).resolves.toMatchObject({
        body: { outcome: "exact_replay" },
      });
    }));

  it("opens to nobody but finance staff, and finds nothing for a question it doesn't know", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      actAs(org.finance);
      const command = await reviewed();

      const choice = {
        cadence: "biweekly",
        expectedVersion: 0,
        commandId: randomUUID(),
      };

      const worker = await missionary(db, org);
      const fundraiser = await staff(db, org, "development");

      for (const [who, changes] of [
        [worker, { role: "missionary", staffRole: null }],
        [fundraiser, { staffRole: "development" }],
      ] as const) {
        actAs(who, changes);

        for (const { status, cache } of [
          await get(readCycles, ""),
          await get(readStatements, "/statements", {
            ...scopeOf(org),
            number: "1",
          }),
          await post(closeCycle, "/close", command),
          await post(chooseCadence, "/cadence", choice),
        ]) {
          expect({ status, cache }).toEqual({
            status: 403,
            cache: expect.stringContaining("no-store") as unknown,
          });
        }

        expect(asked.filter((name) => name.includes("field_account"))).toEqual(
          [],
        );
      }

      actAs(org.finance);

      for (const answer of [
        await get(readCycles, "", { tenantId: org.tenant }),
        await get(readCycles, "", { legalEntityId: org.entity }),
        await get(readCycles, "", { ...scopeOf(org), before: "0" }),
        await get(readCycles, "", {
          legalEntityId: randomUUID(),
          currency: "usd",
        }),
        await get(readStatements, "/statements", scopeOf(org)),
        await get(readStatements, "/statements", {
          ...scopeOf(org),
          number: "1",
        }),
      ]) {
        expect(answer).toMatchObject({
          status: 404,
          cache: PRIVATE,
          body: { code: "not_permitted_or_not_found" },
        });
      }

      await expect(frozen(db, org.tenant)).resolves.toEqual([]);
    }));
});
