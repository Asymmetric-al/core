import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/admin/accounting/mapping";
import {
  MAPPING_CHANGED,
  MAPPING_REFUSED,
  fundMappingAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/mapping-answer";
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
import {
  NOTHING,
  addMissionary,
  callMapping,
  mappingEffects,
  mappingServiceFor,
  preparedWorld,
} from "./fund-mapping-harness";
import type { World } from "./fund-mapping-harness";

describe.skipIf(!ADMIN_URL)(
  "AL-1055: the mapping through the route and the service",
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
        async (name, args) => await callMapping(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const ROUTE = "https://admin.example.test/api/admin/accounting/mapping";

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

      return fundMappingAnswerSchema.parse(await response.json());
    };

    const command = (extra: JsonObject = {}) => ({
      expectedVersion: 0,
      changes: [],
      reason: null,
      commandId: randomUUID(),
      ...extra,
    });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = async (run: (world: World) => Promise<void>) => {
      await inTx(db, async () => {
        const world = await preparedWorld(db);
        signIn(world.finance);
        await run(world);
      });
    };

    it("reads the mapping, uses a new one, repeats it, and reads the same as the service", async () => {
      await inWorld(async (world) => {
        const missionary = await addMissionary(db, world, "Ada Field");

        await expect(shown()).resolves.toMatchObject({
          state: "found",
          mapping: {
            legalEntityId: world.entity,
            books: "being_prepared",
            policyConfirmed: true,
            version: 0,
            missionaries: [
              { id: missionary, fundId: null, needs: "not_assigned" },
            ],
            funds: [
              {
                id: world.fund,
                restrictionClass: "unrestricted",
                isActive: true,
              },
            ],
            versions: [],
          },
        });

        const sent = command({
          legalEntityId: world.entity,
          changes: [{ missionaryId: missionary, fundId: world.fund }],
        });

        const first = await send(sent);
        expect(first.status).toBe(200);
        await expect(first.json()).resolves.toMatchObject({
          outcome: "applied",
          legalEntityId: world.entity,
          version: 1,
        });
        await expect((await send(sent)).json()).resolves.toMatchObject({
          outcome: "exact_replay",
          version: 1,
        });

        const now = await shown();
        expect(now).toMatchObject({
          state: "found",
          mapping: {
            version: 1,
            missionaries: [{ fundId: world.fund, needs: null }],
          },
        });
        await expect(
          mappingServiceFor(db, world.finance).getFundMapping({}),
        ).resolves.toEqual({
          outcome: "found",
          mapping: now.state === "found" ? now.mapping : null,
        });
      });
    });

    it("says in plain words why a change was refused, was late, or was used before", async () => {
      await inWorld(async (world) => {
        const missionary = await addMissionary(db, world, "Ada Field");

        const unknown = await send(
          command({
            changes: [{ missionaryId: missionary, fundId: randomUUID() }],
          }),
        );

        expect(unknown.status).toBe(422);
        await expect(unknown.json()).resolves.toMatchObject({
          code: "fund_not_allowed",
          error: MAPPING_REFUSED.fund_not_allowed,
        });

        const first = command();
        expect((await send(first)).status).toBe(200);

        const late = await send(command());
        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toMatchObject({
          code: "stale",
          error: MAPPING_CHANGED,
        });

        const used = await send({
          ...first,
          changes: [{ missionaryId: missionary, fundId: world.fund }],
        });

        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
      });
    });

    it("answers a malformed request, a foreign entity and an unknown field without writing", async () => {
      await inWorld(async (world) => {
        const other = await startedOrg(db);

        for (const bad of [
          { expectedVersion: -1 },
          { changes: null },
          { changes: [{ missionaryId: "ada", fundId: null }] },
          { changes: [{ missionaryId: randomUUID() }] },
          {
            changes: [
              { missionaryId: randomUUID(), fundId: null, name: "Ada" },
            ],
          },
          { reason: 1 },
          { commandId: "1" },
        ]) {
          const response = await send(command(bad));
          expect(response.status, JSON.stringify(bad)).toBe(400);
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.tenant },
          { destination: "xero" },
        ]) {
          const response = await send(command(extra));
          expect(response.status, JSON.stringify(extra)).toBe(404);
        }

        expect((await get(`?legalEntityId=${other.entity}`)).status).toBe(404);
        expect((await get("?destination=xero")).status).toBe(404);
        await expect(mappingEffects(db, world.tenant)).resolves.toEqual(
          NOTHING,
        );
      });
    });

    it("says when there is no setup, and nothing to choose when the books are not in Asym", async () => {
      await inTx(db, async () => {
        const unstarted = await oneEntityTenant(db);
        signIn(unstarted.finance);
        await expect(shown()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });

        const early = await send(command());
        expect(early.status).toBe(409);
        await expect(early.json()).resolves.toMatchObject({
          code: "setup_not_started",
        });

        signIn((await startedOrg(db)).finance);
        await expect(shown()).resolves.toEqual({ state: "not_needed" });

        const elsewhere = await send(command());
        expect(elsewhere.status).toBe(422);
        await expect(elsewhere.json()).resolves.toMatchObject({
          code: "books_not_in_core",
        });
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inWorld(async (world) => {
        signIn(await staff(db, world, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);
        expect((await send({})).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });
  },
);
