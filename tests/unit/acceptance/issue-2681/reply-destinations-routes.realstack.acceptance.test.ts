import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import type { NextResponse } from "next/server";
import { describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import { callerFetch } from "../../packages/api/admin/organization-funds-fixture";
import {
  codeIn,
  fetchOver,
  newMailbox,
  OUTSIDE,
} from "./reply-destination-harness";
import type { Person } from "./reply-destination-harness";
import { useReplyRoutes } from "./reply-route-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const SERVICE_KEY = "fixture-service-role-key";

const answerSchema = z.record(z.string(), z.json());

type Door = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> },
) => Promise<NextResponse>;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 the addresses that a page calls",
  { timeout: 120_000 },
  () => {
    const routes = useReplyRoutes("Doors");

    const {
      calls,
      countOf,
      forgetMail,
      newHome,
      newRoute,
      person,
      provider,
      replies,
      server,
      steps,
      writes,
    } = routes;

    const answering = (who: Person): typeof fetch => {
      const asPerson = callerFetch(
        {
          tenantId: who.ports.tenantId,
          assignmentId: who.assignment,
          userId: who.login,
          profileId: who.login,
          email: "ada@staff.example.test",
          role: "staff",
          staffRole: "development",
          isTenantAdmin: true,
          revision: "1",
        },
        async (_url, request) => await fetchOver(who.call)(request),
      );

      return async (input, init) => {
        const request = new Request(input, init);

        if (new URL(request.url).hostname === "api.resend.com") {
          return await provider(input, init);
        }

        return request.headers.get("apikey") === SERVICE_KEY
          ? await fetchOver(server.rpc)(request)
          : await asPerson(request);
      };
    };

    async function openDoors(enabled = true) {
      vi.resetModules();
      vi.stubEnv("REPLY_CHECK_SENDING_ENABLED", String(enabled));
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);

      const page =
        await import("../../../../apps/admin/app/api/email/reply-destinations/route");

      const mailboxChecks =
        await import("../../../../apps/admin/app/api/email/reply-destinations/mailbox-checks/route");

      const code =
        await import("../../../../apps/admin/app/api/email/reply-destinations/mailbox-checks/[id]/confirm/route");

      const routeChecks =
        await import("../../../../apps/admin/app/api/email/reply-destinations/route-checks/route");

      const acceptance =
        await import("../../../../apps/admin/app/api/email/reply-destinations/route-checks/[id]/accept/route");

      const ask = async (
        who: Person,
        door: Door,
        {
          query = "",
          checkId = "",
          body,
        }: { query?: string; checkId?: string; body?: JsonObject },
      ) => {
        vi.stubGlobal("fetch", answering(who));

        const answer = await door(
          new NextRequest(
            `https://admin.example.test/api/email/reply-destinations${query}`,
            {
              method: body === undefined ? "GET" : "POST",
              headers: {
                authorization: "Bearer fixture",
                "x-asym-role-class": "staff",
                "content-type": "application/json",
                "sec-fetch-site": "same-origin",
              },
              ...(body !== undefined && { body: JSON.stringify(body) }),
            },
          ),
          { params: Promise.resolve({ id: checkId }) },
        );

        return {
          status: answer.status,
          body: answerSchema.parse(await answer.json()),
        };
      };

      return {
        read: (who: Person, setupId?: string) =>
          ask(who, page.GET, {
            query: setupId === undefined ? "" : `?setupId=${setupId}`,
          }),
        askCode: (who: Person, body: JsonObject) =>
          ask(who, mailboxChecks.POST, { body }),
        typeCode: (who: Person, checkId: string, code_: string) =>
          ask(who, code.POST, { checkId, body: { code: code_ } }),
        askTest: (who: Person, body: JsonObject) =>
          ask(who, routeChecks.POST, { body }),
        accept: (who: Person, checkId: string, body: JsonObject) =>
          ask(who, acceptance.POST, { checkId, body }),
      };
    }

    const done = (body: Json) => ({ status: 200, body });

    it("prove a mailbox outside Asym, from the request to the page", async () => {
      const { ada } = routes.home();
      const doors = await openDoors();
      const mailbox = newMailbox();
      const requestId = randomUUID();

      await expect(doors.read(ada)).resolves.toStrictEqual(
        done({ enabled: true, mailboxes: [], check: null, route: null }),
      );
      await expect(
        doors.askCode(ada, { requestId, mailbox, label: "Office" }),
      ).resolves.toStrictEqual(
        done({ outcome: "started", checkId: requestId }),
      );
      expect(calls).toMatchObject([
        {
          to: mailbox,
          subject: "Confirm that you can read this mailbox",
          headers: { "Auto-Submitted": "auto-generated" },
        },
      ]);
      await expect(doors.read(ada)).resolves.toMatchObject(
        done({
          mailboxes: [],
          check: { id: requestId, mailbox, state: "open", mail: "sent" },
        }),
      );
      await expect(
        doors.typeCode(ada, requestId, codeIn(calls[0])),
      ).resolves.toStrictEqual(done({ outcome: "confirmed" }));
      await expect(doors.read(ada)).resolves.toMatchObject(
        done({
          mailboxes: [{ mailbox: `J•••@${OUTSIDE}`, label: "Office" }],
          check: null,
        }),
      );
    });

    it("prove a public address, from the test message to its acceptance", async () => {
      const route = await newRoute();
      const { ada } = route.home;
      const doors = await openDoors();
      const requestId = randomUUID();

      const shown = async () => (await doors.read(ada, route.setup)).body.route;

      await expect(shown()).resolves.toBeNull();
      await expect(
        doors.askTest(ada, {
          requestId,
          setupId: route.setup,
          generation: route.generation,
          testMailboxId: route.mailboxId,
        }),
      ).resolves.toStrictEqual(
        done({ outcome: "started", checkId: requestId }),
      );
      expect(calls).toMatchObject([
        {
          to: route.mailbox,
          reply_to: route.publicAddress,
          headers: { "Auto-Submitted": "auto-generated" },
        },
      ]);

      const check = z.object({ reference: z.string() }).parse(await shown());

      const canary = await routes.named(await routes.mailOf(route, requestId));
      const answer = { requestId: randomUUID(), monitoredBy: ada.login };

      await expect(doors.accept(ada, requestId, answer)).resolves.toMatchObject(
        done({
          outcome: "unmet",
          unmet: [{ code: "new_message_missing" }, { code: "reply_missing" }],
        }),
      );

      await writes(route, check.reference);
      await replies(route, canary);

      await expect(shown()).resolves.toMatchObject({
        state: "open",
        mail: "sent",
        newMessage: { problem: null },
        reply: { problem: null },
        unmet: [],
      });
      await expect(doors.accept(ada, requestId, answer)).resolves.toStrictEqual(
        done({ outcome: "accepted" }),
      );
      await expect(shown()).resolves.toMatchObject({
        state: "accepted",
        monitoredBy: ada.login,
      });
    });

    it("say so when the email service refuses a message", async () => {
      const { ada } = routes.home();
      const doors = await openDoors();
      const requestId = randomUUID();
      steps.push(
        Response.json(
          { name: "invalid_from_address", message: "No.", statusCode: 422 },
          { status: 422 },
        ),
      );

      await expect(
        doors.askCode(ada, { requestId, mailbox: newMailbox(), label: null }),
      ).resolves.toMatchObject(done({ outcome: "started" }));
      await expect(doors.read(ada)).resolves.toMatchObject(
        done({
          check: {
            mail: "not_sent",
            reason: "The email service didn’t take the email.",
          },
        }),
      );
    });

    it("take a code that was mailed before, but send nothing, while the switch is off", async () => {
      const { ada, tenant } = routes.home();
      const doors = await openDoors();
      const requestId = randomUUID();
      await doors.askCode(ada, {
        requestId,
        mailbox: newMailbox(),
        label: null,
      });
      const code = codeIn(calls[0]);
      forgetMail();

      const closed = await openDoors(false);

      await expect(
        closed.askCode(ada, {
          requestId: randomUUID(),
          mailbox: newMailbox(),
          label: null,
        }),
      ).resolves.toMatchObject({
        status: 409,
        body: { code: "sending_off", error: "Codes can’t be sent yet." },
      });
      expect(calls).toStrictEqual([]);
      await expect(
        countOf("private.reply_mailbox_checks WHERE tenant_id = $1", [tenant]),
      ).resolves.toBe(1);
      await expect(
        closed.typeCode(ada, requestId, code),
      ).resolves.toStrictEqual(done({ outcome: "confirmed" }));
      await expect(closed.read(ada)).resolves.toMatchObject(
        done({ enabled: false, mailboxes: [{}] }),
      );
    });

    it("change nothing for a person whose password is not fresh", async () => {
      const { tenant } = routes.home();
      const bob = await person(tenant, { proved: false });
      const doors = await openDoors();
      const requestId = randomUUID();

      await expect(
        doors.askCode(bob, { requestId, mailbox: newMailbox(), label: null }),
      ).resolves.toMatchObject({
        status: 403,
        body: { code: "FRESH_PROOF_REQUIRED" },
      });
      expect(calls).toStrictEqual([]);
      await expect(doors.read(bob)).resolves.toMatchObject(
        done({ mailboxes: [], check: null }),
      );
    });

    it("tell another organization nothing about a check", async () => {
      const route = await newRoute();
      const { ada } = route.home;
      const away = await newHome("Away");
      const doors = await openDoors();
      const requestId = randomUUID();
      await doors.askTest(ada, {
        requestId,
        setupId: route.setup,
        generation: route.generation,
        testMailboxId: route.mailboxId,
      });

      const mailboxCheck = randomUUID();
      forgetMail();
      await doors.askCode(ada, {
        requestId: mailboxCheck,
        mailbox: newMailbox(),
        label: null,
      });

      await expect(doors.read(away.ada, route.setup)).resolves.toStrictEqual(
        done({ enabled: true, mailboxes: [], check: null, route: null }),
      );
      await expect(
        doors.accept(away.ada, requestId, {
          requestId: randomUUID(),
          monitoredBy: away.ada.login,
        }),
      ).resolves.toStrictEqual(done({ outcome: "ended" }));
      await expect(
        doors.typeCode(away.ada, mailboxCheck, codeIn(calls[0])),
      ).resolves.toStrictEqual(done({ outcome: "ended" }));
    });
  },
);
