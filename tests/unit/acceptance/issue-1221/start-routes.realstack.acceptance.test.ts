import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { GET, POST } from "../../../../packages/api/src/field-accounts/start";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";

import {
  callFieldAccounts,
  fieldAccountCallerOf,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { publish } from "../issue-1153/support-publication-harness";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  shadowOrg,
  scope,
  posted,
  withdrawn,
} from "../issue-1219/opening-shadow-harness";

import { reviewed, sampleSchedules } from "./start-harness";

const BASE = "https://admin.example.test/api/admin/field-accounts/start";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1221 authorized start and receipt routes",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: FieldAccountCaller | null = null;
    let broken: string | null = null;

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
        async (name, args) =>
          broken
            ? { data: null, error: { code: broken, message: "broken" } }
            : await callFieldAccounts(db, who, name, args),
      );
    });

    const signIn = (
      who: FieldAccountCaller,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      broken = null;
      requests.select(fieldAccountCallerOf(who, kind));
    };

    const read = async (query: string) =>
      await GET(
        new NextRequest(`${BASE}?${query}`, { headers: requests.headers() }),
      );

    const send = (address: string, body: JsonObject) =>
      new NextRequest(address, {
        method: "POST",
        headers: { ...requests.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const start = async (body: JsonObject, query = "") =>
      await POST(send(`${BASE}${query}`, body));

    const answered = async (response: Response): Promise<JsonObject> => {
      expect(response.headers.get("cache-control")).toBe("private, no-store");

      const { requestId, ...body } = jsonObjectSchema.parse(
        await response.json(),
      );

      expect(requestId).toBeTypeOf(response.ok ? "undefined" : "string");

      return { status: response.status, ...body };
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("names the withdrawn preparation when a start loses its opening", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await sampleSchedules(db);
        const { command } = await reviewed(db, org);
        await withdrawn(db, org);
        signIn(org.finance);
        const refusal = await answered(await start(command));
        expect(refusal.status).toBe(409);
        expect(refusal.error).toMatch(/prepare the opening again/iu);
      }));

    it("explains why a newly selected missionary view requires another review", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await sampleSchedules(db);
        const { command } = await reviewed(db, org);
        await publish(db, org.finance, org.entity, "balance_and_activity");
        signIn(org.finance);
        const refusal = await answered(await start(command));
        expect(refusal.status).toBe(409);
        expect(refusal.code).toBe("blocked");
        expect(refusal.error).toMatch(/missionar.*save a new review/iu);
        expect(JSON.stringify(refusal)).not.toMatch(/sha256|[a-f0-9]{64}/iu);
      }));

    it("returns only the receipt for the caller’s operation and withholds it on malformed or foreign requests", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await sampleSchedules(db);
        const { command } = await reviewed(db, org);

        const query = new URLSearchParams({
          ...scope(org),
          commandId: command.commandId,
        }).toString();

        signIn(org.finance);

        const refusal = await answered(await read(query));

        expect(refusal.status).toBe(404);
        await expect(
          answered(await start({ ...command, approved: true })),
        ).resolves.toEqual(refusal);
        await expect(
          answered(await start(command, "?currency=usd")),
        ).resolves.toEqual(refusal);

        const applied = await answered(await start(command));

        expect(applied).toMatchObject({
          status: 200,
          outcome: "applied",
          receipt: { commandId: command.commandId, proofClass: "synthetic" },
        });
        await expect(answered(await read(query))).resolves.toEqual({
          ...applied,
          outcome: "found",
        });
        await expect(
          answered(await read(`${query}&currency=usd`)),
        ).resolves.toEqual(refusal);
        await expect(answered(await start(command))).resolves.toEqual({
          ...applied,
          outcome: "exact_replay",
        });

        const other = await shadowOrg(db);
        signIn(other.finance);
        await expect(answered(await read(query))).resolves.toEqual(refusal);
        await expect(answered(await start(command))).resolves.toEqual(refusal);
      }));

    it("explains a changed gift to Finance, and hides both routes before any database call for other roles", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await sampleSchedules(db);
        const { command } = await reviewed(db, org);

        const query = new URLSearchParams({
          ...scope(org),
          commandId: command.commandId,
        }).toString();

        await posted(db, org, [{ amount: 2500, fund: org.water }]);
        signIn(org.finance);

        const changed = await answered(await start(command));
        expect(changed).toMatchObject({
          status: 409,
          code: "blocked",
        });
        expect(changed.error).toMatch(/gift.*compare/iu);
        broken = "08006";
        await expect(answered(await start(command))).resolves.toMatchObject({
          status: 503,
          code: "unavailable",
        });

        await role(db, null);
        const other = await staff(db, org, "development");
        signIn(other, "development");
        const before = await storedRows(db, [org.tenant]);
        const calls = scopedClient.mock.calls.length;

        for (const status of [403, 401]) {
          expect((await start(command)).status).toBe(status);
          expect((await read(query)).status).toBe(status);
          requests.select(null);
        }

        expect(scopedClient).toHaveBeenCalledTimes(calls);
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
      }));
  },
);
