import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  GET as UNCONFIGURED_GET,
  BEGIN as UNCONFIGURED_BEGIN,
  CONFIRM as UNCONFIGURED_CONFIRM,
  createConnectionRoutes,
} from "../../../../packages/api/src/admin/accounting/connection";
import {
  CONNECTION_REFUSED,
  accountingConnectionAnswerSchema,
  connectionBegunSchema,
} from "../../../../packages/api/src/admin/accounting/connection-answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, inTx, role } from "../issue-2681/wp8a-rest2a-harness";
import {
  EVERYTHING,
  KEYS,
  NOTHING,
  callConnection,
  connectionEffects,
  connectionWorld,
  letBooksConnect,
  reviewed,
  signIn,
} from "./connection-harness";
import type { SignedIn, World } from "./connection-harness";
import type { FakeIntuit } from "./fake-intuit";

const ORIGIN = "https://admin.example.test";

const assignmentsSchema = z.array(z.record(z.string(), z.json()));

const isAssignments = (asked: Parameters<typeof fetch>) =>
  new Request(...asked).url.endsWith("/rest/v1/rpc/current_user_assignments");

const ROUTE = `${ORIGIN}/api/admin/accounting/connection`;

describe.skipIf(!ADMIN_URL)(
  "AL-1047: connecting a company through the routes",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: SignedIn | null = null;
    let intuit: FakeIntuit | null = null;

    const routes = createConnectionRoutes(() =>
      intuit ? { providers: [intuit.provider], keys: KEYS } : null,
    );

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const now = signedIn;

      return await staffRpc(
        url,
        request,
        now.who.user,
        now.who.tenant,
        async (name, args) => await callConnection(db, now, name, args),
      );
    });

    const post = (path: string, body: JsonObject) =>
      new NextRequest(`${ROUTE}/${path}`, {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const returning = (query: Record<string, string>, cookie = "") =>
      new NextRequest(
        `${ROUTE}/quickbooks/callback?${new URLSearchParams(query)}`,
        { headers: { ...caller.headers(), cookie } },
      );

    const locationOf = (response: Response) => {
      expect(response.status).toBe(303);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.origin).toBe(ORIGIN);

      return `${location.pathname}${location.search}`;
    };

    const shown = async () => {
      const response = await routes.GET(
        new NextRequest(ROUTE, { headers: caller.headers() }),
      );

      expect(response.headers.get("cache-control")).toContain("no-store");

      return accountingConnectionAnswerSchema.parse(await response.json());
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = async (run: (world: World) => Promise<void>) => {
      await inTx(db, async () => {
        const world = await connectionWorld(db);
        await letBooksConnect(db, "yes");
        ({ signedIn, intuit } = world);
        caller.select(callerOf(world.finance, "finance"));
        await run(world);
      });
    };

    const beginSignIn = async () => {
      const response = await routes.BEGIN(post("begin", {}));
      expect(response.status).toBe(200);

      return {
        cookie: response.headers.get("set-cookie") ?? "",
        ...connectionBegunSchema.parse(await response.json()),
      };
    };

    it("leaves for QuickBooks, returns to a clean page, and connects once", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { authorizationUrl, cookie } = await beginSignIn();
        expect(cookie.split(";")[0]).toMatch(
          new RegExp(
            `^asym-accounting-connect-[0-9a-f]{16}=${world.tenant}\\.${world.finance.assignment}$`,
            "u",
          ),
        );
        expect(cookie).toMatch(/HttpOnly/iu);
        expect(cookie).toMatch(/Secure/iu);
        expect(cookie).toMatch(/SameSite=lax/iu);
        expect(cookie).toContain(
          "Path=/api/admin/accounting/connection/quickbooks/callback",
        );

        const answer = world.intuit.allow(authorizationUrl, realm);

        const response = await routes.CALLBACK(
          returning(answer, cookie.split(";")[0]),
        );

        expect(locationOf(response)).toBe(
          `/${world.tenant}~finance/accounting?connect=review`,
        );
        expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
        const headers = JSON.stringify([...response.headers]);

        for (const secret of [...world.intuit.secrets, realm]) {
          expect(headers).not.toContain(secret);
        }

        const review = await shown();

        const candidate =
          review.state === "found" ? review.connection.candidate : null;

        expect(candidate).toMatchObject({ companyName: "Hope Mission" });
        expect(JSON.stringify(review)).not.toContain(realm);

        const command = {
          legalEntityId: world.entity,
          attemptId: candidate?.attemptId ?? "",
          commandId: randomUUID(),
        };

        const confirmed = await routes.CONFIRM(post("confirm", command));
        expect(confirmed.status).toBe(200);
        await expect(confirmed.json()).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(
          (await routes.CONFIRM(post("confirm", command))).json(),
        ).resolves.toMatchObject({ outcome: "exact_replay" });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          EVERYTHING,
        );
      });
    });

    it("uses the scope the sign-in began with, and never a scope the person does not have", async () => {
      await inWorld(async (world) => {
        const { authorizationUrl, cookie } = await beginSignIn();
        const answer = world.intuit.allow(authorizationUrl, "1");
        const [name] = cookie.split("=");
        scopedClient.mockClear();
        expect(
          locationOf(
            await routes.CALLBACK(
              returning(answer, `${name}=${randomUUID()}.${randomUUID()}`),
            ),
          ),
        ).toBe("/accounting?connect=wrong_session");
        expect(scopedClient).not.toHaveBeenCalled();
        expect(world.intuit.calls).toEqual([]);
      });
    });

    it("returns to the assignment that began, for a person who has two", async () => {
      await inWorld(async (world) => {
        const other = await startedOrg(db);
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { authorizationUrl, cookie } = await beginSignIn();
        const answer = world.intuit.allow(authorizationUrl, realm);
        const only = globalThis.fetch;

        vi.stubGlobal("fetch", async (...asked: Parameters<typeof fetch>) => {
          const response = await only(...asked);

          if (isAssignments(asked)) {
            const [began] = assignmentsSchema.parse(await response.json());

            return Response.json([
              {
                ...began,
                id: other.finance.assignment,
                tenant_id: other.tenant,
              },
              began,
            ]);
          }

          return response;
        });

        expect(locationOf(await routes.CALLBACK(returning(answer)))).toBe(
          "/accounting?connect=wrong_session",
        );
        expect(world.intuit.calls).toEqual([]);
        expect(
          locationOf(
            await routes.CALLBACK(returning(answer, cookie.split(";")[0])),
          ),
        ).toBe(`/${world.tenant}~finance/accounting?connect=review`);
      });
    });

    it("tells a person who may connect that a sign-in is unknown, in the same words for another organization's", async () => {
      await inWorld(async (world) => {
        const other = await startedOrg(db);
        const theirs = await signIn(db, other.finance);
        const { signedIn: ours } = world;
        signedIn = theirs;
        caller.select(callerOf(other.finance, "finance"));
        const { authorizationUrl } = await beginSignIn();
        const answer = world.intuit.allow(authorizationUrl, "1");
        signedIn = ours;
        caller.select(callerOf(world.finance, "finance"));

        const said = await Promise.all(
          [answer, { ...answer, state: "n".repeat(43) }].map(async (query) =>
            locationOf(await routes.CALLBACK(returning(query))),
          ),
        );

        expect(said).toEqual(
          said.map(
            () => `/${world.tenant}~finance/accounting?connect=unknown_sign_in`,
          ),
        );
        expect(world.intuit.calls).toEqual([]);
      });
    });

    it("brings two sign-ins of one person back to the organization each began in", async () => {
      await inWorld(async (world) => {
        const other = await startedOrg(db);

        const { user } = world.finance;

        await role(db, null);

        const { rows } = await db.query(
          `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, 'staff', 'finance', true, false) RETURNING id`,
          [user, other.tenant],
        );

        const elsewhere = await signIn(db, {
          user,
          assignment: readText(readRow(rows[0]).id),
          tenant: other.tenant,
        });

        await grantAllEntities(db, elsewhere.who);

        const only = globalThis.fetch;
        const scopes = [world.signedIn, elsewhere];

        vi.stubGlobal("fetch", async (...asked: Parameters<typeof fetch>) => {
          const tenant = new Request(...asked).headers.get("x-asym-tenant");
          const now = scopes.find(({ who }) => who.tenant === tenant);

          if (now) {
            signedIn = now;
            caller.select(callerOf(now.who, "finance"));
          }

          const response = await only(...asked);

          if (isAssignments(asked)) {
            const [one] = assignmentsSchema.parse(await response.json());

            return Response.json(
              scopes.map(({ who }) => ({
                ...one,
                id: who.assignment,
                tenant_id: who.tenant,
              })),
            );
          }

          return response;
        });

        const jar = new Map<string, string>();

        const keep = (response: Response) => {
          const [pair = "", ...attributes] = (
            response.headers.get("set-cookie") ?? ""
          ).split("; ");

          const [name = "", value = ""] = pair.split("=");

          if (attributes.includes("Max-Age=0")) {
            jar.delete(name);
          } else {
            jar.set(name, value);
          }
        };

        const answers = [];

        for (const { who } of scopes) {
          const response = await routes.BEGIN(
            new NextRequest(`${ROUTE}/begin`, {
              method: "POST",
              headers: {
                ...caller.headers(),
                "content-type": "application/json",
                "x-asym-tenant": who.tenant,
                "x-asym-assignment": who.assignment,
              },
              body: "{}",
            }),
          );

          expect(response.status).toBe(200);
          keep(response);

          const { authorizationUrl } = connectionBegunSchema.parse(
            await response.json(),
          );

          answers.push(
            world.intuit.allow(
              authorizationUrl,
              world.intuit.addCompany({ name: "Hope Mission" }),
            ),
          );
        }

        expect(jar.size).toBe(2);

        for (const [index, { who }] of scopes.entries()) {
          const response = await routes.CALLBACK(
            returning(
              answers[index] ?? {},
              [...jar].map((pair) => pair.join("=")).join("; "),
            ),
          );

          keep(response);
          expect(jar.size).toBe(1 - index);
          expect(locationOf(response)).toBe(
            `/${who.tenant}~finance/accounting?connect=review`,
          );
        }
      });
    });

    it("cleans the address when the person is signed out, refused, or the return is malformed", async () => {
      await inWorld(async (world) => {
        const { authorizationUrl } = await beginSignIn();
        const answer = world.intuit.allow(authorizationUrl, "1");
        const page = `/${world.tenant}~finance/accounting?connect=`;

        for (const [query, result] of [
          [{ ...answer, state: "short" }, "provider_error"],
          [{}, "provider_error"],
          [{ state: answer.state, error: "access_denied" }, "declined"],
          [answer, "replay"],
        ] as const) {
          expect(locationOf(await routes.CALLBACK(returning(query)))).toBe(
            `${page}${result}`,
          );
        }

        caller.select(callerOf(world.finance, "development"));
        expect(locationOf(await routes.CALLBACK(returning(answer)))).toBe(
          "/accounting?connect=not_permitted_or_not_found",
        );
        caller.select(null);
        expect(locationOf(await routes.CALLBACK(returning(answer)))).toBe(
          "/accounting?connect=wrong_session",
        );
      });
    });

    it("answers a refusal with its code and sentence, and reports a provider error without its content", async () => {
      await inWorld(async (world) => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { authorizationUrl } = await beginSignIn();
        const answer = world.intuit.allow(authorizationUrl, realm);
        world.intuit.breakWith("company_down");
        expect(locationOf(await routes.CALLBACK(returning(answer)))).toContain(
          "connect=provider_error",
        );
        const said = JSON.stringify(logged.mock.calls);
        logged.mockRestore();
        expect(said).toContain("admin.accounting.finish_connection");

        for (const secret of [...world.intuit.secrets, realm]) {
          expect(said).not.toContain(secret);
        }

        const missing = await routes.CONFIRM(
          post("confirm", { attemptId: randomUUID(), commandId: randomUUID() }),
        );

        expect(missing.status).toBe(404);

        for (const bad of [
          {},
          { attemptId: "one", commandId: randomUUID() },
          { attemptId: randomUUID() },
        ]) {
          expect((await routes.CONFIRM(post("confirm", bad))).status).toBe(400);
        }

        for (const typed of [{ realmId: realm }, { environment: "sandbox" }]) {
          expect((await routes.BEGIN(post("begin", typed))).status).toBe(404);
        }

        expect(
          (await routes.BEGIN(post("begin", { provider: "xero" }))).status,
        ).toBe(409);
      });
    });

    it("says connecting is not available while this deployment has no switch or keys", async () => {
      await inWorld(async (world) => {
        const read = await UNCONFIGURED_GET(
          new NextRequest(ROUTE, { headers: caller.headers() }),
        );

        await expect(read.json()).resolves.toMatchObject({
          state: "found",
          connection: { canConnect: false, connection: null, candidate: null },
        });

        const refused = await UNCONFIGURED_BEGIN(post("begin", {}));
        expect(refused.status).toBe(409);
        expect(refused.headers.get("set-cookie")).toBeNull();
        await expect(refused.json()).resolves.toMatchObject({
          code: "not_available",
          error: CONNECTION_REFUSED.not_available,
        });

        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);

        const unconfirmed = await UNCONFIGURED_CONFIRM(
          post("confirm", {
            attemptId: candidate.attemptId,
            commandId: randomUUID(),
          }),
        );

        expect(unconfirmed.status).toBe(409);
        await expect(unconfirmed.json()).resolves.toMatchObject({
          code: "not_available",
        });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          NOTHING,
        );
      });
    });
  },
);
