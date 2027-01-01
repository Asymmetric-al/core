import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { PATCH as changeRoute } from "../../../../packages/api/src/admin/support-hub/inbound-route";
import { POST as saveRoute } from "../../../../packages/api/src/admin/support-hub/inbound-routes";
import { runChunkEvent } from "../../../../packages/api/src/workflows/chunk-job";
import { CHUNK_JOBS } from "../../../../packages/api/src/workflows/chunk-jobs";
import {
  EMAIL_INBOUND_PROCESS_EVENT,
  WORKFLOW_CHUNK_EVENT,
} from "../../../../packages/api/src/workflows/events";
import { databaseWorld } from "../issue-2547/database-world";
import { clientOf } from "../issue-2547/harness";
import { databaseRequests } from "../issue-2671/foreign-id-requests";
import { ADMIN_URL } from "../issue-2674/harness";
import { savedRoutes } from "./saved-routes-harness";
import type { Desk, Person } from "./saved-routes-harness";

const web = new Client({ connectionString: ADMIN_URL });
const requests = databaseRequests(web);

const sentSchema = z.array(
  z.object({ name: z.string(), data: z.record(z.string(), z.json()) }),
);

const subjectSchema = z.object({ subject: z.object({ id: z.string() }) });

const sent: z.output<typeof sentSchema> = [];

async function answer(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);

  if (new URL(request.url).origin !== "https://events.example.test") {
    return await requests.fetch(request);
  }

  sent.push(...sentSchema.parse(await request.json()));

  return Response.json({ status: 200, ids: ["event"] });
}

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "saved-routes");
  vi.stubEnv("INNGEST_EVENT_KEY", "saved-routes");
  vi.stubEnv("INNGEST_BASE_URL", "https://events.example.test");
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    answer(input, init),
  );
});

const ANY_TEXT: unknown = expect.any(String);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 a saved Support route over the API",
  { timeout: 120_000 },
  () => {
    const {
      addRoute,
      close,
      db,
      manyWaiting,
      newDesk,
      open,
      routeOf,
      stillWaiting,
      waiting,
    } = savedRoutes(ADMIN_URL ?? "");

    beforeAll(async () => {
      await Promise.all([open(), web.connect()]);
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await web.end();
      await close();
    });

    async function ask(
      who: Person,
      call: (request: NextRequest) => Promise<Response>,
      method: "PATCH" | "POST",
      body: Record<string, string | boolean>,
    ) {
      requests.actAs(who);
      await web.query("BEGIN");

      const response = await call(
        new NextRequest("https://core.example.test/api/admin/support-hub", {
          method,
          headers: {
            authorization: "Bearer caller",
            "content-type": "application/json",
            "x-asym-role-class": "staff",
          },
          body: JSON.stringify(body),
        }),
      );

      const answered = {
        status: response.status,
        body: z.record(z.string(), z.json()).parse(await response.json()),
      };

      await requests.settled();
      await web.query("COMMIT");
      expect(requests.unexpected).toEqual([]);

      return answered;
    }

    const save = async (
      who: Person,
      email: string,
      inbox: string,
      address: string,
    ) =>
      await ask(who, saveRoute, "POST", {
        inboundEmailRowId: email,
        inboxId: inbox,
        scope: "recipient",
        matchValue: address,
      });

    async function runJobs(desk: Desk) {
      const { world } = databaseWorld(db, desk.tenant, desk.tenant);

      for (const { name, data } of sent) {
        if (name === WORKFLOW_CHUNK_EVENT) {
          await runChunkEvent(
            { client: clientOf(world), jobs: CHUNK_JOBS },
            data,
            0,
          );
        }
      }
    }

    it("takes one save to every email that waits for the route", async () => {
      const desk = await newDesk();
      const address = `receipts@${desk.domain}`;
      const others = await manyWaiting(desk, 120, address);
      const email = await waiting(desk, address);
      sent.length = 0;

      await expect(save(desk.ana, email, desk.gifts, address)).resolves.toEqual(
        {
          status: 200,
          body: {
            status: "saved",
            routeId: ANY_TEXT,
            dispatch: "dispatched",
            resumedPendingReviews: 50,
            morePendingReviews: true,
          },
        },
      );
      await runJobs(desk);

      expect(
        sent
          .filter(({ name }) => name === EMAIL_INBOUND_PROCESS_EVENT)
          .map(({ data }) => subjectSchema.parse(data).subject.id),
      ).toEqual([email, ...others]);
      await expect(stillWaiting(desk)).resolves.toEqual([]);
    });

    it("keeps the route of the first person and tells the others", async () => {
      const desk = await newDesk();
      const address = `receipts@${desk.domain}`;
      const email = await waiting(desk, address);
      const later = await waiting(desk, "unknown@elsewhere.example.test");
      const { body } = await save(desk.ana, email, desk.gifts, address);
      const routeId = z.uuid().parse(body.routeId);
      const refused = { status: "conflict", error: ANY_TEXT };
      sent.length = 0;

      const { body: forStaff, status } = await save(
        desk.ben,
        later,
        desk.help,
        address,
      );

      expect(status).toBe(409);
      expect(forStaff).toMatchObject(refused);
      expect(forStaff).not.toHaveProperty("routeId");
      await expect(
        save(desk.admin, later, desk.help, address),
      ).resolves.toMatchObject({ status: 409, body: { ...refused, routeId } });

      const second = await addRoute(desk, address, desk.help, {
        scope: "alias",
        active: false,
      });

      await expect(
        ask(
          desk.admin,
          (request) =>
            changeRoute(request, {
              params: Promise.resolve({ routeId: second }),
            }),
          "PATCH",
          { isActive: true },
        ),
      ).resolves.toMatchObject({ status: 409 });
      await expect(routeOf(routeId)).resolves.toMatchObject({
        inbox_id: desk.gifts,
        is_active: true,
        created_by_profile_id: desk.ana.profile,
      });
      expect(sent).toEqual([]);
    });
  },
);
