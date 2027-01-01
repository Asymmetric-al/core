import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/field-accounts/expenses/program";
import {
  expenseProgramAnswerSchema,
  expenseProgramSavedSchema,
} from "../../../../packages/api/src/field-accounts/expenses/program-answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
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
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ZONE,
  auditsOf,
  dayIn,
  environment,
  expenseOrg,
  save,
  setZone,
  setupOf,
  storedVersions,
  turningOff,
  turningOn,
} from "./expense-program-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184: what the Expense Program routes answer, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: FieldAccountCaller | null = null;

    const requests = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a person first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => await callFieldAccounts(db, who, name, args),
      );
    });

    const signIn = (
      who: FieldAccountCaller,
      kind: "finance" | "admin" | "development" = "finance",
    ) => {
      signedIn = who;
      requests.select(fieldAccountCallerOf(who, kind));
    };

    const URL =
      "https://admin.example.test/api/admin/field-accounts/expense-program";

    const read = async (query = "") =>
      await GET(
        new NextRequest(`${URL}?${query}`, { headers: requests.headers() }),
      );

    const send = async (body: JsonObject) =>
      await POST(
        new NextRequest(URL, {
          method: "POST",
          headers: {
            ...requests.headers(),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("requires both reviewed values only for on and never normalizes them", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        signIn(org.finance);

        const legacy = {
          legalEntityId: org.entity,
          expectedVersion: 0,
          state: "on",
          startsOn: await dayIn(db, ZONE, 1),
          reviewerId: org.reviewer.assignment,
          commandId: randomUUID(),
        };

        for (const body of [
          legacy,
          { ...legacy, expectedCurrency: "usd" },
          { ...legacy, expectedTimeZone: ZONE },
          { ...legacy, expectedTimeZone: "", expectedCurrency: "usd" },
          { ...legacy, expectedTimeZone: ZONE, expectedCurrency: "USD" },
          turningOff(org, 0, { expectedTimeZone: ZONE }),
          turningOff(org, 0, { expectedCurrency: "usd" }),
        ]) {
          expect((await send(body)).status).toBe(400);
        }

        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
        await expect(auditsOf(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("requires a fresh review when the first day would move across the date line", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db, "Pacific/Honolulu");
        signIn(org.finance);
        const preview = await setupOf(db, org.finance);
        const start = await dayIn(db, "Pacific/Kiritimati");

        const command = turningOn(org, start, {
          expectedTimeZone: preview.timeZone,
          expectedCurrency: preview.currency,
        });

        await setZone(db, org.entity, "Pacific/Kiritimati");

        const refusal = await send(command);
        expect(refusal.status).toBe(409);
        await expect(refusal.json()).resolves.toMatchObject({ code: "stale" });
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
        await expect(auditsOf(db, org.tenant)).resolves.toEqual([]);
        const current = await setupOf(db, org.finance);
        expect(current).toMatchObject({
          version: 0,
          timeZone: "Pacific/Kiritimati",
        });
        await expect(
          save(
            db,
            org.finance,
            turningOn(org, await dayIn(db, "Pacific/Kiritimati", 1), {
              expectedTimeZone: current.timeZone,
              expectedCurrency: current.currency,
            }),
          ),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });
      });
    });

    it("gives the routes and the service the same answers, never stored by a cache", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        signIn(org.finance);

        const command = turningOn(org, await dayIn(db, ZONE));
        const saved = await send(command);
        expect(saved.status).toBe(200);
        expect(saved.headers.get("cache-control")).toBe("private, no-store");
        const body: unknown = await saved.json();
        expect(expenseProgramSavedSchema.parse(body)).toEqual(body);
        expect(body).toMatchObject({ outcome: "applied", version: 1 });
        await expect((await send(command)).json()).resolves.toMatchObject({
          outcome: "exact_replay",
        });

        for (const query of ["", `legalEntityId=${org.entity}`]) {
          const shown = await read(query);
          expect(shown.status).toBe(200);
          expect(shown.headers.get("cache-control")).toBe("private, no-store");
          const answer: unknown = await shown.json();
          expect(expenseProgramAnswerSchema.parse(answer)).toEqual(answer);
          expect(answer).toMatchObject({
            setup: { version: 1, current: { state: "on" } },
          });
        }
      });
    });

    it("tells finance in plain words why nothing was saved", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const today = await dayIn(db, ZONE);
        signIn(org.finance);

        const refusal = async (body: JsonObject) => {
          const response = await send(body);
          const { code, error } = readRow(await response.json());

          return [response.status, code, error];
        };

        await expect(refusal(turningOff(org, 0))).resolves.toEqual([
          409,
          "already_off",
          "Expenses are already off. Nothing changed.",
        ]);
        await expect(refusal(turningOff(org, 4))).resolves.toEqual([
          409,
          "stale",
          "Somebody changed this setup in the meantime. Nothing was saved. Look at what it says now, then try again.",
        ]);
        await expect(refusal(turningOn(org, "2026-02-30"))).resolves.toEqual([
          400,
          "invalid",
          "Check your answers, then try again.",
        ]);
        await environment(db, "production");
        await expect(refusal(turningOn(org, today))).resolves.toEqual([
          409,
          "not_available_yet",
          "Not available yet. Expenses can be turned on once an approved expense also lowers the support balance. Nothing was saved.",
        ]);
      });
    });

    it("stops everyone without the right at the route, before any database call, and answers unknown legal entities alike", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const command = turningOn(org, await dayIn(db, ZONE));
        const who = await missionary(db, org);
        const sessions = scopedClient.mock.calls.length;

        signIn(await staff(db, org, "development"), "development");
        expect((await read()).status).toBe(403);
        expect((await send(command)).status).toBe(403);
        signedIn = who;
        requests.select({
          ...fieldAccountCallerOf(who, "finance"),
          role: "missionary",
          staffRole: null,
        });
        expect((await read()).status).toBe(403);
        expect((await send(command)).status).toBe(403);
        requests.select(null);
        expect((await read()).status).toBe(401);
        expect((await send(command)).status).toBe(401);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);

        signIn(org.finance);
        const said = new Set<string>();

        for (const response of [
          await read(`legalEntityId=${randomUUID()}`),
          await read("legalEntityId=1"),
          await read(`tenantId=${org.tenant}`),
          await send({ ...command, legalEntityId: randomUUID() }),
        ]) {
          expect(response.status).toBe(404);

          const { requestId: _requestId, ...body } = readRow(
            await response.json(),
          );

          said.add(JSON.stringify(body));
        }

        expect([...said]).toEqual([
          JSON.stringify({
            code: "not_permitted_or_not_found",
            error: "Expenses weren’t found.",
          }),
        ]);
      });
    });
  },
);
