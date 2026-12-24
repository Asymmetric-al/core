import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createConnectionRoutes } from "../../../../packages/api/src/admin/accounting/connection";
import {
  accountingConnectionAnswerSchema,
  connectionBegunSchema,
} from "../../../../packages/api/src/admin/accounting/connection-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  addEntity,
  callerOf,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import { rowsOf, startSetup } from "../issue-3702/native-books-harness";
import {
  CONNECTIONS,
  KEYS,
  callConnection,
  connectionWorld,
  letBooksConnect,
} from "./connection-harness";
import type { SignedIn, World } from "./connection-harness";
import { createFakeXero } from "./fake-xero";
import type { FakeXero } from "./fake-xero";

const ORIGIN = "https://admin.example.test";

const ROUTE = `${ORIGIN}/api/admin/accounting/connection`;

type XeroWorld = World & { xero: FakeXero };

describe.skipIf(!ADMIN_URL)(
  "AL-1048: connecting a Xero organization through the routes",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let now: XeroWorld | null = null;

    const routes = createConnectionRoutes(() =>
      now
        ? { providers: [now.intuit.provider, now.xero.provider], keys: KEYS }
        : null,
    );

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!now) {
        throw new Error("Select a staff member first");
      }

      const signedIn: SignedIn = now.signedIn;

      return await staffRpc(
        url,
        request,
        signedIn.who.user,
        signedIn.who.tenant,
        async (name, args) => await callConnection(db, signedIn, name, args),
      );
    });

    const post = (path: string, body: JsonObject) =>
      new NextRequest(`${ROUTE}/${path}`, {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const comeBack = async (
      query: Record<string, string>,
      cookie = "",
      from = "xero",
    ) => {
      const response = await routes.CALLBACK(
        new NextRequest(
          `${ROUTE}/${from}/callback?${new URLSearchParams(query)}`,
          { headers: { ...caller.headers(), cookie } },
        ),
      );

      expect(response.status).toBe(303);
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.origin).toBe(ORIGIN);

      return { response, address: `${location.pathname}${location.search}` };
    };

    const shown = async (legalEntityId: string) => {
      const response = await routes.GET(
        new NextRequest(`${ROUTE}?legalEntityId=${legalEntityId}`, {
          headers: caller.headers(),
        }),
      );

      const answer = accountingConnectionAnswerSchema.parse(
        await response.json(),
      );

      if (answer.state !== "found") {
        throw new Error("Expected the connection to be read");
      }

      return answer.connection;
    };

    const signInAtXero = async (
      world: XeroWorld,
      login: string,
      tenants: string[],
      legalEntityId: string,
    ) => {
      const begun = await routes.BEGIN(
        post("begin", { provider: "xero", legalEntityId }),
      );

      expect(begun.status).toBe(200);
      const cookie = begun.headers.get("set-cookie") ?? "";

      const { authorizationUrl } = connectionBegunSchema.parse(
        await begun.json(),
      );

      const answer = world.xero.allow(authorizationUrl, login, tenants);

      return {
        cookie,
        answer,
        ...(await comeBack(answer, cookie.split(";")[0])),
      };
    };

    const confirm = async (legalEntityId: string, extra: JsonObject = {}) => {
      const { choice } = await shown(legalEntityId);

      return await routes.CONFIRM(
        post("confirm", {
          provider: "xero",
          legalEntityId,
          attemptId: choice?.attemptId ?? "",
          candidateId: choice?.companies[0]?.candidateId ?? "",
          commandId: randomUUID(),
          ...extra,
        }),
      );
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = async (run: (world: XeroWorld) => Promise<void>) => {
      await inTx(db, async () => {
        const world = {
          ...(await connectionWorld(db)),
          xero: createFakeXero(),
        };

        await letBooksConnect(db, "yes");
        now = world;
        caller.select(callerOf(world.finance, "finance"));
        await run(world);
      });
    };

    it("leaves for Xero, returns to a clean page, shows the choice and connects once", async () => {
      await inWorld(async (world) => {
        const login = world.xero.addLogin();
        const tenant = world.xero.addOrganization({ name: "Hope Mission" });

        const { cookie, address, response } = await signInAtXero(
          world,
          login,
          [tenant],
          world.entity,
        );

        expect(cookie).toContain(
          "Path=/api/admin/accounting/connection/xero/callback",
        );
        expect(address).toBe(
          `/${world.tenant}~finance/accounting?connect=review&provider=xero`,
        );
        expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
        const headers = JSON.stringify([...response.headers]);
        const review = await shown(world.entity);
        expect(review).toMatchObject({
          providers: ["quickbooks_online", "xero"],
          candidate: null,
          choice: { companies: [{ companyName: "Hope Mission" }] },
        });

        for (const secret of [...world.xero.secrets, tenant]) {
          expect(headers).not.toContain(secret);
          expect(JSON.stringify(review)).not.toContain(secret);
        }

        for (const wrong of [
          { candidateId: "one" },
          { provider: "sage" },
          { provider: "quickbooks_online" },
        ]) {
          expect((await confirm(world.entity, wrong)).status).toBe(400);
        }

        expect((await confirm(world.entity)).status).toBe(200);
        await expect(
          rowsOf(db, CONNECTIONS, [world.tenant]),
        ).resolves.toMatchObject([{ external_id: tenant }]);
      });
    });

    it("comes back with Xero's own words when Xero fails, and logs no secret", async () => {
      await inWorld(async (world) => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        world.xero.breakWith("organization_down");

        const { address } = await signInAtXero(
          world,
          world.xero.addLogin(),
          [world.xero.addOrganization({ name: "Hope Mission" })],
          world.entity,
        );

        const said = JSON.stringify(logged.mock.calls);
        logged.mockRestore();
        expect(address).toContain("connect=provider_error&provider=xero");
        expect(said).toContain("admin.accounting.finish_connection");

        for (const secret of world.xero.secrets) {
          expect(said).not.toContain(secret);
        }
      });
    });

    it("lets nobody name the provider in the return's address", async () => {
      await inWorld(async () => {
        const { address } = await comeBack({
          state: "n".repeat(43),
          code: "one",
          provider: "quickbooks_online",
        });

        expect(address).toContain("connect=unknown_sign_in&provider=xero");
      });
    });

    it("names the legal entity whose organization the sign-in no longer reaches", async () => {
      await inWorld(async (world) => {
        const second = await addEntity(db, world.tenant);
        await grantAllEntities(db, world.finance);
        await startSetup(db, world.tenant, second, world.finance);
        const login = world.xero.addLogin();
        const hope = world.xero.addOrganization({ name: "Hope" });
        await signInAtXero(world, login, [hope], second);
        expect((await confirm(second)).status).toBe(200);
        world.xero.takeAway(login, hope);
        await signInAtXero(
          world,
          login,
          [world.xero.addOrganization({ name: "Peace" })],
          world.entity,
        );

        const refused = await confirm(world.entity);
        expect(refused.status).toBe(409);
        await expect(refused.json()).resolves.toMatchObject({
          code: "connected_company_unreached",
          error:
            "The organization connected for Second Inc. is no longer reached by this Xero sign-in. Allow both organizations in Xero, then start again.",
        });
      });
    });

    it("refuses a provider this deployment doesn't run with, in that provider's words", async () => {
      await inWorld(async (world) => {
        await letBooksConnect(db, "no");

        const refused = await routes.BEGIN(
          post("begin", { provider: "xero", legalEntityId: world.entity }),
        );

        expect(refused.status).toBe(409);
        await expect(refused.json()).resolves.toMatchObject({
          code: "not_available",
          error: "Connecting Xero isn’t available yet.",
        });
        expect(
          (await routes.BEGIN(post("begin", { provider: "sage" }))).status,
        ).toBe(400);
      });
    });
  },
);
