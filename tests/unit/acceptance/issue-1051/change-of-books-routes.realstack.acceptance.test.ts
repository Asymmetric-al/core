import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { GET as CHANGES } from "../../../../packages/api/src/admin/accounting/book-changes";
import { bookChangesAnswerSchema } from "../../../../packages/api/src/admin/accounting/book-changes-answer";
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
  callerOf,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { KEYS, callConnection } from "../issue-1047/connection-harness";
import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import {
  REASON,
  changeWorld,
  companyIn,
  connected,
  dayAfter,
  keptBooks,
  startedWorld,
} from "./change-harness";
import type { ChangeWorld, Company } from "./change-harness";

const ORIGIN = "https://admin.example.test";

const ROUTE = `${ORIGIN}/api/admin/accounting/connection`;

describe.skipIf(!ADMIN_URL)(
  "AL-1051: moving the books to another company through the routes",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let now: ChangeWorld | null = null;
    let broken = false;

    const routes = createConnectionRoutes(() =>
      now
        ? { providers: [now.intuit.provider, now.xero.provider], keys: KEYS }
        : null,
    );

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!now) {
        throw new Error("Select a staff member first");
      }

      const { signedIn } = now;

      return await staffRpc(
        url,
        request,
        signedIn.who.user,
        signedIn.who.tenant,
        async (name, args) =>
          broken
            ? {
                data: null,
                error: {
                  code: "57014",
                  message: "canceling statement on private.accounting",
                  hint: null,
                  details: null,
                },
              }
            : await callConnection(db, signedIn, name, args),
      );
    });

    const post = (path: string, body: JsonObject) =>
      new NextRequest(`${ROUTE}/${path}`, {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const changesRequest = (query = "") =>
      new NextRequest(`${ROUTE}/changes${query}`, {
        headers: caller.headers(),
      });

    const askForBooks = async (query = "") => {
      const response = await CHANGES(changesRequest(query));

      expect(response.headers.get("cache-control")).toContain("no-store");

      return response;
    };

    const shownBooks = async () => {
      const answer = bookChangesAnswerSchema.parse(
        await (await askForBooks()).json(),
      );

      if (answer.state !== "found") {
        throw new Error("Expected the books to be read");
      }

      return answer.changes;
    };

    const attemptAt = async (
      { xero, login }: ChangeWorld,
      { id }: Company,
      asked: JsonObject,
    ) => {
      const begun = await routes.BEGIN(
        post("begin", {
          provider: "xero",
          ...asked,
        }),
      );

      if (begun.status !== 200) {
        return { begun, choice: null };
      }

      const { authorizationUrl } = connectionBegunSchema.parse(
        await begun.json(),
      );

      const [cookie = ""] = (begun.headers.get("set-cookie") ?? "").split(";");

      const returned = await routes.CALLBACK(
        new NextRequest(
          `${ROUTE}/xero/callback?${new URLSearchParams(
            xero.allow(authorizationUrl, login, [id]),
          )}`,
          { headers: { ...caller.headers(), cookie } },
        ),
      );

      expect(returned.headers.get("location")).toContain("connect=review");

      const read = accountingConnectionAnswerSchema.parse(
        await (
          await routes.GET(
            new NextRequest(ROUTE, { headers: caller.headers() }),
          )
        ).json(),
      );

      return {
        begun,
        choice: read.state === "found" ? read.connection.choice : null,
      };
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = async (run: (world: ChangeWorld) => Promise<void>) => {
      await inTx(db, async () => {
        const world = await startedWorld(db);
        now = world;
        broken = false;
        caller.select(callerOf(world.finance, "finance"));
        await run(world);
      });
    };

    it("plans the move for a person at the page, once, and shows both sets of books", async () => {
      await inWorld(async (world) => {
        const old = companyIn(world, "quickbooks_online", "Hope Mission");
        await connected(world, old);
        const { today, currentSequence } = await shownBooks();
        const next = companyIn(world, "xero", "Hope Mission 2027");

        const { choice } = await attemptAt(world, next, {
          replacesSequence: currentSequence,
        });

        expect(choice?.replacesSequence).toBe(currentSequence);

        const command = {
          provider: "xero",
          attemptId: choice?.attemptId ?? "",
          candidateId: choice?.companies[0]?.candidateId ?? "",
          commandId: randomUUID(),
        };

        const before = await keptBooks(db, world);

        for (const [given, status, code] of [
          [{ firstDay: "tomorrow", reason: REASON }, 400, "invalid"],
          [{ firstDay: today, reason: REASON }, 409, "first_day_not_offered"],
          [{ reason: REASON }, 409, "first_day_not_offered"],
          [{ firstDay: dayAfter(today, 1) }, 409, "reason_missing"],
          [
            { firstDay: dayAfter(today, 1), reason: "x".repeat(501) },
            409,
            "reason_too_long",
          ],
        ] as const) {
          const refused = await routes.CONFIRM(
            post("confirm", { ...command, ...given }),
          );

          expect([refused.status, await refused.json()]).toMatchObject([
            status,
            { code },
          ]);
        }

        await expect(keptBooks(db, world)).resolves.toEqual(before);

        const planned = {
          ...command,
          firstDay: dayAfter(today, 1),
          reason: REASON,
        };

        const applied = await routes.CONFIRM(post("confirm", planned));
        expect(applied.status).toBe(200);
        await expect(applied.json()).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(
          (await routes.CONFIRM(post("confirm", planned))).json(),
        ).resolves.toMatchObject({ outcome: "exact_replay" });

        const shown = await shownBooks();
        expect(shown.refusal).toBe("change_scheduled");
        expect(shown.books).toMatchObject([
          {
            state: "current",
            untilDay: planned.firstDay,
            company: { companyName: old.name },
          },
          {
            state: "next",
            firstDay: planned.firstDay,
            reason: REASON,
            company: { companyName: next.name },
          },
        ]);

        const said = JSON.stringify(shown);

        for (const secret of [
          ...world.xero.secrets,
          ...world.intuit.secrets,
          old.id,
          next.id,
        ]) {
          expect(said).not.toContain(secret);
        }

        const second = await attemptAt(world, next, {
          replacesSequence: currentSequence,
        });

        expect(second.begun.status).toBe(409);
        await expect(second.begun.json()).resolves.toMatchObject({
          code: "change_scheduled",
          error:
            "Another change of these books is already planned. The next one can be planned once its first day has come.",
        });
      });
    });

    it("needs the change to be asked for by name", async () => {
      await inWorld(async (world) => {
        await connected(
          world,
          companyIn(world, "quickbooks_online", "Hope Mission"),
        );
        const next = companyIn(world, "xero", "Hope Mission 2027");

        for (const [asked, code] of [
          [{}, "books_exist"],
          [{ replacesSequence: 9 }, "books_changed"],
        ] as const) {
          const { begun } = await attemptAt(world, next, asked);
          expect(begun.status).toBe(409);
          await expect(begun.json()).resolves.toMatchObject({ code });
        }

        for (const replacesSequence of [0, -1, 1.5, "1"]) {
          const answer = await routes.BEGIN(
            post("begin", { provider: "xero", replacesSequence }),
          );

          expect(answer.status).toBe(400);
        }
      });
    });

    it("shows the books only to staff who may see them", async () => {
      await inWorld(async (world) => {
        expect((await askForBooks()).status).toBe(200);

        for (const query of [
          `?legalEntityId=${randomUUID()}`,
          "?legalEntityId=one",
        ]) {
          const missing = await askForBooks(query);
          expect(missing.status).toBe(404);
          await expect(missing.json()).resolves.toMatchObject({
            code: "not_permitted_or_not_found",
          });
        }

        caller.select(callerOf(world.finance, "development"));
        expect((await CHANGES(changesRequest())).status).toBe(403);
        caller.select(null);
        expect((await CHANGES(changesRequest())).status).toBe(401);
      });
    });

    it("says when accounting hasn’t started, and when the books can’t be read", async () => {
      await inTx(db, async () => {
        now = await changeWorld(db, await oneEntityTenant(db));
        broken = false;
        caller.select(callerOf(now.finance, "finance"));

        await expect((await askForBooks()).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });

        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        broken = true;
        const failed = await askForBooks();
        logged.mockRestore();
        expect(failed.status).toBe(503);
        await expect(failed.json()).resolves.toMatchObject({
          code: "unavailable",
          error: "The books of this legal entity couldn’t be read. Try again.",
        });
      });
    });
  },
);
