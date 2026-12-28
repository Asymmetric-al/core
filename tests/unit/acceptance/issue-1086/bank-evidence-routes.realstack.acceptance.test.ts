import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ACCOUNT,
  CONFIRMATION,
  GET,
  STATEMENT_WITHDRAWAL,
  WITHDRAWAL,
} from "../../../../packages/api/src/admin/accounting/bank";
import {
  BANK_CHANGED,
  BANK_REFUSED,
  bankAccountAddedSchema,
  bankEvidenceAnswerSchema,
  bankEvidenceChangedSchema,
  bankStatementWithdrawnSchema,
} from "../../../../packages/api/src/admin/accounting/bank-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  addAccount,
  admitted,
  bankRow,
  callBank,
  countsOf,
} from "./bank-evidence-harness";
import type { Org } from "./bank-evidence-harness";

const ROUTE = "https://admin.example.test/api/admin/accounting/bank";

const PRIVATE = "Deposit from Vesna Brandvold 4417889912";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1086: bank activity through the routes", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let signedIn: Staff | null = null;
  let failure: JsonObject | null = null;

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
        failure === null
          ? await callBank(db, who, name, args)
          : { data: null, error: failure },
    );
  });

  const signIn = (who: Staff, kind: "finance" | "development" = "finance") => {
    signedIn = who;
    caller.select(callerOf(who, kind));
  };

  const get = async (query = "") =>
    await GET(
      new NextRequest(`${ROUTE}${query}`, { headers: caller.headers() }),
    );

  const send = async (handler: typeof ACCOUNT, body: JsonObject) =>
    await handler(
      new NextRequest(ROUTE, {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  const shown = async (query = "") => {
    const response = await get(query);
    expect(response.headers.get("cache-control")).toContain("no-store");

    const body = bankEvidenceAnswerSchema.parse(await response.json());

    if (body.state !== "found") {
      throw new Error("Expected bank activity");
    }

    return body.evidence;
  };

  const confirming = (
    bankAccountId: string,
    extra: JsonObject = {},
  ): JsonObject => ({
    bankAccountId,
    bankDate: "2026-03-02",
    direction: "money_in",
    amountMinor: 5000,
    explanation: PRIVATE,
    replacesObservationId: null,
    commandId: randomUUID(),
    ...extra,
  });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const inBank = async (run: (org: Org, account: string) => Promise<void>) => {
    await inTx(db, async () => {
      const org = await oneEntityTenant(db);
      const account = await addAccount(db, org);
      failure = null;
      signIn(org.finance);
      await run(org, account);
    });
  };

  it("adds an account, confirms by hand, replaces and withdraws, and shows each step", async () => {
    await inBank(async () => {
      const added = await send(ACCOUNT, {
        label: "Savings",
        last4: "9021",
        currency: "usd",
        commandId: randomUUID(),
      });

      expect(added.status).toBe(200);

      const { bankAccountId } = bankAccountAddedSchema.parse(
        await added.json(),
      );

      const first = await send(CONFIRMATION, confirming(bankAccountId));
      expect(first.status).toBe(200);

      const { observationId } = bankEvidenceChangedSchema.parse(
        await first.json(),
      );

      await expect(shown()).resolves.toMatchObject({
        filesCanBeAdded: false,
        observations: [
          {
            observationId,
            sourceLane: "staff_confirmed",
            amountMinor: 5000,
            explanation: PRIVATE,
          },
        ],
      });

      const second = await send(
        CONFIRMATION,
        confirming(bankAccountId, {
          amountMinor: 7000,
          replacesObservationId: observationId,
        }),
      );

      const replaced = bankEvidenceChangedSchema.parse(await second.json());

      const late = await send(WITHDRAWAL, {
        observationId,
        reason: "Entered twice.",
        commandId: randomUUID(),
      });

      expect(late.status).toBe(409);
      await expect(late.json()).resolves.toMatchObject({
        code: "stale",
        error: BANK_CHANGED,
      });

      const withdrawn = await send(WITHDRAWAL, {
        observationId: replaced.observationId,
        reason: "Entered twice.",
        commandId: randomUUID(),
      });

      expect(withdrawn.status).toBe(200);
      expect((await shown()).observations).toEqual([]);
      expect(
        (await shown("?earlier=shown")).observations.map(
          ({ standing }) => standing,
        ),
      ).toContain("withdrawn");
    });
  });

  it("withdraws a statement with all its rows", async () => {
    await inBank(async (org, account) => {
      const statementId = await admitted(db, org, {
        account,
        rows: [bankRow("2026-03-02", 5000, PRIVATE)],
      });

      expect((await shown()).observations).toMatchObject([
        { sourceLane: "statement_import", description: PRIVATE, statementId },
      ]);

      const response = await send(STATEMENT_WITHDRAWAL, {
        statementId,
        reason: "The wrong account.",
        commandId: randomUUID(),
      });

      expect(response.status).toBe(200);
      expect(
        bankStatementWithdrawnSchema.parse(await response.json()),
      ).toMatchObject({ statementId, withdrawnCount: 1 });
      expect((await shown()).observations).toEqual([]);
    });
  });

  it("refuses with words for the person and keeps nothing", async () => {
    await inBank(async (org, account) => {
      const before = await countsOf(db, org.tenant);

      const account16 = await send(ACCOUNT, {
        label: "Checking 1234567890123456",
        last4: null,
        currency: "usd",
        commandId: randomUUID(),
      });

      expect(account16.status).toBe(422);
      await expect(account16.json()).resolves.toMatchObject({
        code: "account_label_has_number",
        error: BANK_REFUSED.account_label_has_number,
      });

      for (const body of [
        confirming(account, { amountMinor: 12.5 }),
        confirming(account, { direction: "sideways" }),
        confirming(account, { commandId: "not-an-id" }),
      ]) {
        const response = await send(CONFIRMATION, body);
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
          code: "invalid",
        });
      }

      const elsewhere = await send(CONFIRMATION, confirming(randomUUID()));
      expect(elsewhere.status).toBe(404);
      await expect(countsOf(db, org.tenant)).resolves.toEqual(before);
    });
  });

  it("answers a caller without the right as if nothing were there", async () => {
    await inBank(async (org, account) => {
      signIn(org.finance, "development");

      const answers = [
        await get(),
        await send(ACCOUNT, {
          label: "Savings",
          last4: null,
          currency: "usd",
          commandId: randomUUID(),
        }),
        await send(CONFIRMATION, confirming(account)),
        await send(WITHDRAWAL, {
          observationId: randomUUID(),
          reason: "No longer true.",
          commandId: randomUUID(),
        }),
        await send(STATEMENT_WITHDRAWAL, {
          statementId: randomUUID(),
          reason: "No longer true.",
          commandId: randomUUID(),
        }),
      ];

      expect(answers.map(({ status }) => status)).toEqual([
        403, 403, 403, 403, 403,
      ]);
    });
  });

  it("puts nothing a bank or a person wrote into an error or a log when the database fails", async () => {
    await inBank(async (_org, account) => {
      const logged = vi.spyOn(console, "error").mockReturnValue(undefined);

      failure = {
        code: "XX000",
        message: `could not write ${PRIVATE}`,
        details: `Failing row contains (${PRIVATE})`,
        hint: null,
      };

      const read = await get();
      const written = await send(CONFIRMATION, confirming(account));
      expect([read.status, written.status]).toEqual([503, 503]);

      const answers = `${await read.text()}${await written.text()}`;
      expect(logged).toHaveBeenCalledTimes(2);

      const lines = JSON.stringify(logged.mock.calls);
      logged.mockRestore();
      expect(lines).toContain("XX000");
      expect(`${answers}${lines}`).not.toMatch(/Vesna|4417889912/u);
    });
  });
});
