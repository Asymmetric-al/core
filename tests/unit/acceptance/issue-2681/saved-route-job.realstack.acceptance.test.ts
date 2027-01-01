import type { Client } from "pg";
import { Client as SecondClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSupportRouteResumeJob } from "../../../../packages/api/src/admin/support-hub/route-resume-job";
import {
  CHUNK_RETRIES,
  runChunkEvent,
} from "../../../../packages/api/src/workflows/chunk-job";
import { WORKFLOW_CHUNK_EVENT } from "../../../../packages/api/src/workflows/events";
import { databaseWorld } from "../issue-2547/database-world";
import {
  LEASE_LOST,
  claimArgs,
  clientOf,
  dataOf,
  outbox,
  recover,
  send,
} from "../issue-2547/harness";
import { readRowId, readRows, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL } from "../issue-2674/harness";
import { savedRoutes } from "./saved-routes-harness";
import type { Desk } from "./saved-routes-harness";

const LEASE_ENDED = new Date(Date.now() + 3_600_000);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 the job behind a saved Support route",
  { timeout: 120_000 },
  () => {
    const {
      afterWaiting,
      close,
      db,
      edit,
      judging,
      manyWaiting,
      newDesk,
      open,
      requestsOf,
      review,
      reviewsOf,
      save,
      stillWaiting,
      waiting,
    } = savedRoutes(ADMIN_URL ?? "");

    const second = new SecondClient({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await Promise.all([open(), second.connect()]);
    });

    afterAll(async () => {
      await second.end();
      await close();
    });

    function worker(desk: Desk, on: Client = db) {
      const { world } = databaseWorld(on, desk.tenant, desk.tenant);
      const box = outbox();

      const job = createSupportRouteResumeJob({ dispatcher: box.dispatcher });

      const page = async (
        event: (typeof box.events)[number] | undefined,
        attempt = 0,
      ) =>
        await runChunkEvent(
          { client: clientOf(world), dispatcher: box.dispatcher, jobs: [job] },
          event?.data,
          attempt,
        );

      const nextPage = () => {
        const at = box.events.findIndex(
          ({ name }) => name === WORKFLOW_CHUNK_EVENT,
        );

        return at === -1 ? undefined : box.events.splice(at, 1)[0];
      };

      return {
        box,
        nextPage,
        page,
        world,
        start: async (request: string | undefined) =>
          await send(world, box, request ?? ""),
        finish: async () => {
          const outcomes: Awaited<ReturnType<typeof page>>[] = [];

          for (
            let event = nextPage();
            event !== undefined;
            event = nextPage()
          ) {
            outcomes.push(await page(event));
          }

          return outcomes;
        },
        sent: () =>
          box.events.map(({ data }) => readText(data.dispatchRequestId)),
      };
    }

    async function bigSave(others: number) {
      const desk = await newDesk();
      const address = `receipts@${desk.domain}`;
      const emails = await manyWaiting(desk, others, address);

      const saved = await save(desk.ana, desk, {
        email: await waiting(desk, address),
        inbox: desk.gifts,
        value: address,
      });

      return { desk, address, emails, saved, left: emails.slice(50) };
    }

    async function claimedPage({
      desk,
      saved,
    }: Awaited<ReturnType<typeof bigSave>>) {
      const { world } = worker(desk, second);
      const request = saved.continuation_request?.id ?? "";

      const claim = dataOf(
        await world.rpc(
          "claim_workflow_chunk",
          claimArgs(desk.tenant, request),
        ),
      );

      return () =>
        world.rpc("support_resume_route_reviews", {
          p_expected_tenant_id: desk.tenant,
          p_dispatch_request_id: request,
          p_fencing_token: claim.fencing_token ?? null,
          p_limit: 50,
        });
    }

    async function onlyRequests(emails: string[]) {
      const { rows } = await db.query(
        `SELECT r.id, r.subject_id, m.initial_dispatch_request_id AS owner
           FROM public.workflow_dispatch_requests AS r
           JOIN public.email_inbound_messages AS m ON m.id::text = r.subject_id
          WHERE r.subject_id = ANY ($1)
          ORDER BY array_position($1, r.subject_id)`,
        [emails],
      );

      const requests = readRows(rows);

      expect(requests.map((row) => row.subject_id)).toEqual(emails);
      expect(requests.map((row) => row.owner)).toEqual(requests.map(readRowId));

      return requests.map(readRowId);
    }

    const organization = (desk: Desk, status: string) =>
      db.query("UPDATE public.tenants SET status = $2 WHERE id = $1", [
        desk.tenant,
        status,
      ]);

    it("lets everything go that waited, oldest first and each email once", async () => {
      const { desk, emails, saved, left } = await bigSave(170);
      const work = worker(desk);
      await work.start(saved.continuation_request?.id);

      await expect(work.finish()).resolves.toMatchObject([
        { outcome: "completed", result: { resumed: 50 }, next: "dispatched" },
        { outcome: "completed", result: { resumed: 50 }, next: "dispatched" },
        { outcome: "completed", result: { resumed: 20 }, next: "none" },
      ]);
      await expect(stillWaiting(desk)).resolves.toEqual([]);
      await onlyRequests(emails);
      await expect(onlyRequests(left)).resolves.toEqual(work.sent());
      await expect(reviewsOf(left.at(-1) ?? "")).resolves.toEqual([
        {
          status: "resolved",
          resolved_by_profile_id: desk.ana.profile,
          resolved_route_id: saved.route_id,
        },
      ]);
    });

    it("shares the emails with a second job at the same time", async () => {
      const { desk, address, emails, saved } = await bigSave(170);

      const again = await save(desk.ben, desk, {
        email: emails.at(-1) ?? "",
        inbox: desk.gifts,
        value: address,
      });

      const [one, two] = [worker(desk), worker(desk, second)];
      await one.start(saved.continuation_request?.id);
      await two.start(again.continuation_request?.id);
      await Promise.all([one.finish(), two.finish()]);

      expect(again.continuation_request?.id).not.toBe(
        saved.continuation_request?.id,
      );
      await expect(stillWaiting(desk)).resolves.toEqual([]);
      const requests = await onlyRequests(emails);
      expect([...one.sent(), ...two.sent()].toSorted()).toEqual(
        requests.slice(100, -1).toSorted(),
      );
    });

    it("makes the second job wait for the page of the first one", async () => {
      const started = await bigSave(110);
      const { desk, saved, left } = started;

      const { late } = await afterWaiting(
        (on) =>
          on.query(
            "SELECT tenant_guard.continue_route_mail($1, $2, NULL, 50, 'infinity') FROM (SELECT tenant_guard.enter($1)) AS entered",
            [desk.tenant, saved.route_id],
          ),
        await claimedPage(started),
      );

      expect(dataOf(late)).toMatchObject({ more: false });
      await expect(stillWaiting(desk)).resolves.toEqual([]);
      await onlyRequests(left);
    });

    it("waits for the review of a worker that holds the email", async () => {
      const started = await bigSave(60);
      const { desk, left } = started;
      const judged = left.at(-1) ?? "";

      const { late } = await afterWaiting(
        judging(desk, judged),
        await claimedPage(started),
        (on) => review(desk, judged, on),
      );

      expect(dataOf(late)).toMatchObject({ more: false });
      await expect(stillWaiting(desk)).resolves.toEqual([]);
      await onlyRequests(left);
    });

    it("lets an email go only once when the worker sends it back to review", async () => {
      const { desk, saved, emails } = await bigSave(60);
      const [back = ""] = emails;
      const work = worker(desk);
      await review(desk, back);
      await work.start(saved.continuation_request?.id);
      await work.finish();

      await expect(stillWaiting(desk)).resolves.toEqual([back]);
      await onlyRequests(emails);
    });

    it("goes on after a worker died before it closed its page", async () => {
      const { desk, saved, emails, left } = await bigSave(120);
      const work = worker(desk);
      await work.start(saved.continuation_request?.id);
      const event = work.nextPage();
      const { rpc } = work.world;

      const dying = {
        ...work.world,
        rpc: async (...[name, args]: Parameters<typeof rpc>) => {
          if (name === "complete_workflow_chunk") {
            throw new Error("the worker died");
          }

          return await rpc(name, args);
        },
      };

      await expect(
        runChunkEvent(
          {
            client: clientOf(dying),
            dispatcher: work.box.dispatcher,
            jobs: [
              createSupportRouteResumeJob({ dispatcher: work.box.dispatcher }),
            ],
          },
          event?.data,
          0,
        ),
      ).rejects.toThrow("complete_workflow_chunk");
      await expect(stillWaiting(desk)).resolves.toEqual(left.slice(50));

      await work.world.expireLeases();
      await recover(work.world, work.box, { now: LEASE_ENDED });

      await expect(work.finish()).resolves.toMatchObject([
        { outcome: "completed", result: { resumed: 20 }, next: "none" },
      ]);
      await expect(stillWaiting(desk)).resolves.toEqual([]);
      await onlyRequests(emails);
    });

    it("changes nothing for a worker that lost its place", async () => {
      const started = await bigSave(60);
      const { desk, left } = started;
      const lost = await claimedPage(started);
      await worker(desk).world.expireLeases();

      await expect(lost()).resolves.toEqual(LEASE_LOST);
      const held = await claimedPage(started);
      await expect(lost()).resolves.toEqual(LEASE_LOST);
      await expect(stillWaiting(desk)).resolves.toEqual(left);
      expect(dataOf(await held())).toMatchObject({ more: false });
      await expect(stillWaiting(desk)).resolves.toEqual([]);
    });

    it("waits while the organization is suspended", async () => {
      const { desk, emails, saved, left } = await bigSave(60);
      const work = worker(desk);
      await work.start(saved.continuation_request?.id);
      await organization(desk, "suspended");

      await expect(work.page(work.nextPage(), CHUNK_RETRIES)).resolves.toEqual({
        outcome: "paused",
      });
      await expect(stillWaiting(desk)).resolves.toEqual(left);

      await organization(desk, "active");
      await recover(work.world, work.box, { now: LEASE_ENDED });

      await expect(work.finish()).resolves.toMatchObject([
        { outcome: "completed", result: { resumed: 10 }, next: "none" },
      ]);
      await expect(stillWaiting(desk)).resolves.toEqual([]);
      await onlyRequests(emails);
    });

    it("lets nothing go when the organization is suspended just before the page", async () => {
      const started = await bigSave(60);
      const { desk, left } = started;
      const page = await claimedPage(started);
      await organization(desk, "suspended");

      await expect(page()).resolves.toEqual({
        code: "55000",
        message: "support_organization_not_active",
      });
      await expect(stillWaiting(desk)).resolves.toEqual(left);
    });

    it("ends when the organization is closed", async () => {
      const { desk, saved, left } = await bigSave(60);
      const work = worker(desk);
      await work.start(saved.continuation_request?.id);
      await organization(desk, "closed");

      await expect(work.finish()).resolves.toEqual([
        { outcome: "stopped", reason: "organization_closed" },
      ]);
      await expect(
        recover(work.world, work.box, { now: LEASE_ENDED }),
      ).resolves.toMatchObject({ scanned: 0 });
      await expect(stillWaiting(desk)).resolves.toEqual(left);
    });

    it("follows a route that an administrator moved while the job waited", async () => {
      const { desk, saved, left } = await bigSave(60);
      const work = worker(desk);
      await edit(desk, saved.route_id, { inbox: desk.help });
      await work.start(saved.continuation_request?.id);
      await work.finish();

      await expect(stillWaiting(desk)).resolves.toEqual([]);
      await onlyRequests(left);
    });

    it.each(["turned off", "deleted"])(
      "leaves the rest in review when the route was %s while the job waited",
      async (end) => {
        const { desk, saved, left } = await bigSave(60);
        const work = worker(desk);

        await db.query(
          end === "deleted"
            ? "DELETE FROM public.support_inbound_routes WHERE id = $1"
            : "UPDATE public.support_inbound_routes SET is_active = false WHERE id = $1",
          [saved.route_id],
        );
        await work.start(saved.continuation_request?.id);

        await expect(work.finish()).resolves.toMatchObject([
          { outcome: "completed", result: { resumed: 0 }, next: "none" },
        ]);
        await expect(stillWaiting(desk)).resolves.toEqual(left);
        expect(work.sent()).toEqual([]);
      },
    );

    it("has nothing left to do for mail that arrives after the save", async () => {
      const { desk, address, saved } = await bigSave(60);
      const late = await waiting(desk, address);
      const work = worker(desk);

      await expect(reviewsOf(late)).resolves.toMatchObject([
        { status: "resolved" },
      ]);
      await review(desk, late);
      await work.start(saved.continuation_request?.id);
      await work.finish();

      await expect(stillWaiting(desk)).resolves.toEqual([late]);
      await expect(requestsOf(late)).resolves.toHaveLength(1);
    });
  },
);
