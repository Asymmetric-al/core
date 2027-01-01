import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { Client } from "pg";

import {
  readColumn,
  readInteger,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migrationBody,
} from "../issue-2674/harness";
import { savedRoutes } from "./saved-routes-harness";
import {
  ADDRESS_SETUP_NEWEST_FIRST,
  RECEIVING_ONLY_NEWEST_FIRST,
} from "./support-address-migrations";

const MIGRATION = "20270357366820_al1806_legacy_route_safety.sql";

const FIRST_OF_THE_SETUP = "_al1806_support_address_setup.sql";

const SHARED_COMMANDS = [
  "public.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)",
  "tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)",
  "tenant_guard.support_update_inbound_route(uuid,uuid,text,boolean)",
  "tenant_guard.inbound_email_ensure_routing_review(uuid,uuid,text,text[])",
  "tenant_guard.inbound_email_release_dispatch(uuid,uuid,uuid)",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 saved Support routes",
  { timeout: 120_000 },
  () => {
    const {
      addRoute,
      afterWaiting,
      close,
      connected,
      db,
      edit,
      gaveUp,
      historyOf,
      judging,
      mailOf,
      manyWaiting,
      newDesk,
      open,
      received,
      recordsOf,
      requestsOf,
      reserved,
      review,
      reviewsOf,
      routeOf,
      rowOf,
      save,
      started,
      stillWaiting,
      waiting,
    } = savedRoutes(ADMIN_URL ?? "");

    beforeAll(open);

    afterAll(close);

    describe("an address that already has a destination", () => {
      it("stays with its inbox when somebody chooses another one", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const first = await waiting(desk, address);
        const second = await waiting(desk, address);

        await save(desk.ana, desk, {
          email: first,
          inbox: desk.gifts,
          value: address,
        });

        const before = await recordsOf(desk);

        await expect(
          save(desk.ben, desk, {
            email: second,
            inbox: desk.help,
            value: address,
          }),
        ).resolves.toMatchObject({
          status: "conflict",
          route_id: null,
          primary_request: null,
          resumed_requests: [],
          resumed_pending_reviews: 0,
        });
        await expect(recordsOf(desk)).resolves.toEqual(before);
      });

      it("counts a recipient and an alias as the same address", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const first = await waiting(desk, address);
        const second = await waiting(desk, address);

        await save(desk.ana, desk, {
          email: first,
          inbox: desk.gifts,
          value: address,
          scope: "alias",
        });

        const before = await recordsOf(desk);

        await expect(
          save(desk.ben, desk, {
            email: second,
            inbox: desk.help,
            value: ` ${address.toUpperCase()} `,
          }),
        ).resolves.toMatchObject({ status: "conflict" });
        await expect(recordsOf(desk)).resolves.toEqual(before);
      });

      it("keeps the own address of an inbox with that inbox", async () => {
        const desk = await newDesk();
        const email = await waiting(desk, `receipts@${desk.domain}`);
        const before = await recordsOf(desk);

        await expect(
          save(desk.ana, desk, {
            email,
            inbox: desk.gifts,
            value: `help@${desk.domain}`,
          }),
        ).resolves.toMatchObject({ status: "conflict" });
        await expect(recordsOf(desk)).resolves.toEqual(before);
      });

      it("leads to no inbox that has no email address", async () => {
        const desk = await newDesk();

        const [saved, unknown] = [
          `receipts@${desk.domain}`,
          `events@${desk.domain}`,
        ];

        const email = await waiting(desk, saved, unknown);
        await addRoute(desk, saved, desk.gifts);

        await connected(async (on) => {
          await on.query(
            `ALTER TABLE public.support_inboxes
               ALTER COLUMN inbound_address DROP NOT NULL,
               ALTER COLUMN from_address DROP NOT NULL,
               ALTER COLUMN from_name DROP NOT NULL`,
          );
          await on.query(
            "UPDATE public.support_inboxes SET inbound_address = NULL, from_address = NULL, from_name = NULL WHERE id = $1",
            [desk.gifts],
          );
          const before = await recordsOf(desk, on);

          for (const value of [saved, unknown]) {
            await expect(
              save(desk.ana, desk, { email, inbox: desk.gifts, value }, on),
            ).rejects.toMatchObject({ code: "22023" });
          }

          await expect(recordsOf(desk, on)).resolves.toEqual(before);
        }, "ROLLBACK");
      });

      it("shows the existing route to an administrator only", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const first = await waiting(desk, address);
        const second = await waiting(desk, address);

        const { route_id: route } = await save(desk.ana, desk, {
          email: first,
          inbox: desk.gifts,
          value: address,
        });

        const choice = { email: second, inbox: desk.help, value: address };

        await expect(save(desk.ben, desk, choice)).resolves.toMatchObject({
          status: "conflict",
          route_id: null,
        });
        await expect(save(desk.admin, desk, choice)).resolves.toMatchObject({
          status: "conflict",
          route_id: route,
        });
      });

      it("keeps its route and who made it when somebody chooses the same inbox again", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;

        const { route_id: route } = await save(desk.ana, desk, {
          email: await waiting(desk, address),
          inbox: desk.gifts,
          value: address,
          scope: "alias",
        });

        const before = await routeOf(route);
        const [late] = await manyWaiting(desk, 1, address);

        const again = await save(desk.ben, desk, {
          email: readText(late),
          inbox: desk.gifts,
          value: address,
        });

        expect(again).toMatchObject({
          status: "saved",
          route_id: route,
          primary_request: { subject_id: late },
        });
        await expect(routeOf(route)).resolves.toEqual(before);
        expect(before.created_by_profile_id).toBe(desk.ana.profile);
        await expect(reviewsOf(readText(late))).resolves.toEqual([
          {
            status: "resolved",
            resolved_by_profile_id: desk.ben.profile,
            resolved_route_id: route,
          },
        ]);
        expect(
          (await historyOf(desk)).findLast(
            ({ verb }) => verb === "inbound_route_saved",
          ),
        ).toMatchObject({
          actor_profile_id: desk.ben.profile,
          metadata: {
            routeId: route,
            savedScope: "alias",
            existingRoute: true,
          },
        });
      });
    });

    describe("the email a person saves a route for", () => {
      it("gets the same answer again when the first one was lost", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;

        const choice = {
          email: await waiting(desk, address),
          inbox: desk.gifts,
          value: address,
        };

        const first = await save(desk.ana, desk, choice);
        const before = await recordsOf(desk);

        await expect(save(desk.ana, desk, choice)).resolves.toMatchObject({
          status: "saved",
          route_id: first.route_id,
          primary_request: { id: first.primary_request?.id },
          resumed_pending_reviews: 0,
        });
        await expect(recordsOf(desk)).resolves.toEqual(before);
      });

      it("changes nothing from a screen that shows a review closed since", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const other = `accounts@${desk.domain}`;
        const email = await waiting(desk, address, other);

        await save(desk.ana, desk, {
          email,
          inbox: desk.gifts,
          value: address,
        });

        const before = await recordsOf(desk);

        await expect(
          save(desk.ben, desk, { email, inbox: desk.help, value: other }),
        ).resolves.toMatchObject({ status: "not_waiting", route_id: null });
        await expect(recordsOf(desk)).resolves.toEqual(before);
      });

      it("changes nothing for an email that was never in review", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const email = await received(desk, address);
        const before = await recordsOf(desk);

        await expect(
          save(desk.ana, desk, { email, inbox: desk.gifts, value: address }),
        ).resolves.toMatchObject({ status: "not_waiting" });
        await expect(recordsOf(desk)).resolves.toEqual(before);
      });

      it("stays in review while its addresses lead to two inboxes", async () => {
        const desk = await newDesk();
        const receipts = `receipts@${desk.domain}`;
        const accounts = `accounts@${desk.domain}`;

        const { route_id: route } = await save(desk.ana, desk, {
          email: await waiting(desk, receipts),
          inbox: desk.gifts,
          value: receipts,
        });

        await save(desk.ana, desk, {
          email: await waiting(desk, accounts),
          inbox: desk.help,
          value: accounts,
        });

        const both = await waiting(desk, receipts, accounts);
        const before = await recordsOf(desk);

        await expect(
          save(desk.ben, desk, {
            email: both,
            inbox: desk.gifts,
            value: receipts,
          }),
        ).resolves.toMatchObject({
          status: "saved",
          route_id: route,
          primary_request: null,
          resumed_pending_reviews: 0,
        });
        await expect(recordsOf(desk)).resolves.toEqual(before);
      });

      it("stays in review when the saved address is not one of its own", async () => {
        const desk = await newDesk();
        const email = await waiting(desk, `receipts@${desk.domain}`);
        const address = `accounts@${desk.domain}`;
        const other = await waiting(desk, address);

        const saved = await save(desk.ana, desk, {
          email,
          inbox: desk.gifts,
          value: address,
        });

        expect(saved).toMatchObject({
          status: "saved",
          primary_request: null,
          resumed_requests: [{ subject_id: other }],
          resumed_pending_reviews: 1,
        });
        await expect(routeOf(saved.route_id)).resolves.toMatchObject({
          match_value: address,
          inbox_id: desk.gifts,
        });
        await expect(reviewsOf(email)).resolves.toMatchObject([
          { status: "pending" },
        ]);
        await expect(requestsOf(email)).resolves.toEqual([]);
      });

      it("continues each time it comes back into review", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;

        const choice = {
          email: await waiting(desk, address),
          inbox: desk.gifts,
          value: address,
        };

        const first = await save(desk.ana, desk, choice);
        await gaveUp(choice.email, first.primary_request?.id ?? null);
        await db.query(
          "INSERT INTO public.support_inbound_routing_reviews (tenant_id, inbound_email_id, reason) VALUES ($1, $2, 'no_route')",
          [desk.tenant, choice.email],
        );
        const second = await save(desk.ana, desk, choice);

        expect(second).toMatchObject({
          status: "saved",
          route_id: first.route_id,
          primary_request: { subject_id: choice.email, status: "pending" },
        });
        const baseKey = `inbound-email-route-resume/${choice.email}/route-${first.route_id}`;

        expect(first.primary_request?.idempotency_key).toBe(baseKey);
        expect(second.primary_request?.idempotency_key).toMatch(
          new RegExp(`^${baseKey}/review-[a-f0-9-]+$`),
        );
        await expect(requestsOf(choice.email)).resolves.toEqual([
          first.primary_request?.id,
          second.primary_request?.id,
        ]);
      });

      it.each(["sending", "body", "routing"] as const)(
        "continues after its %s gave up, and the same save does not start it again",
        async (step) => {
          const desk = await newDesk();
          const address = `receipts@${desk.domain}`;
          const email = await received(desk, address);
          const failed = await started(desk, email);
          await gaveUp(email, failed, step);

          const choice = { email, inbox: desk.gifts, value: address };
          const first = await save(desk.ana, desk, choice);
          const request = first.primary_request?.id ?? null;

          expect(first).toMatchObject({
            status: "saved",
            primary_request: { status: "pending" },
          });
          await gaveUp(email, request, step);
          const before = await recordsOf(desk);

          await expect(save(desk.ana, desk, choice)).resolves.toMatchObject({
            status: "saved",
            route_id: first.route_id,
            primary_request: { id: request },
          });
          await expect(recordsOf(desk)).resolves.toEqual(before);
          await expect(requestsOf(email)).resolves.toEqual([failed, request]);
        },
      );

      it("starts again for the inbox that an administrator chose since", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const choice = { email: await waiting(desk, address), value: address };

        const first = await save(desk.ana, desk, {
          ...choice,
          inbox: desk.gifts,
        });

        await gaveUp(
          choice.email,
          first.primary_request?.id ?? null,
          "sending",
        );
        await edit(desk, first.route_id, { inbox: desk.help });

        const second = await save(desk.ana, desk, {
          ...choice,
          inbox: desk.help,
        });

        expect(second).toMatchObject({
          status: "saved",
          route_id: first.route_id,
          primary_request: { status: "pending" },
        });

        const changed = await db.query(
          "SELECT id FROM public.support_audit_log WHERE tenant_id = $1 AND verb = 'inbound_route_saved' AND metadata->>'savedInboxId' = $2",
          [desk.tenant, desk.help],
        );

        expect(second.primary_request?.idempotency_key).toBe(
          `inbound-email-route-resume/${choice.email}/route-${first.route_id}/save-${readText(readColumn(changed.rows[0], "id"))}`,
        );
        await expect(mailOf(choice.email)).resolves.toMatchObject({
          request: second.primary_request?.id,
        });
      });

      it.each(["still runs", "gave up as well"])(
        "waits after its routing gave up when a later run for its files %s",
        async (end) => {
          const desk = await newDesk();
          const address = `receipts@${desk.domain}`;
          const email = await received(desk, address);
          await gaveUp(email, await started(desk, email));

          const files = await started(
            desk,
            email,
            `inbound-email-retry/${email}/attachments/attempt-0`,
          );

          if (end === "gave up as well") {
            await gaveUp(email, files);
          }

          await expect(
            save(desk.ana, desk, { email, inbox: desk.gifts, value: address }),
          ).resolves.toMatchObject({
            status: "saved",
            primary_request: { subject_id: email, status: "pending" },
          });
        },
      );
    });

    describe("the run that a saved route starts", () => {
      it("owns its email, and the run before it does not", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const email = await waiting(desk, address);
        const other = await waiting(desk, address);
        await started(desk, email);
        await started(desk, other);

        const saved = await save(desk.ana, desk, {
          email,
          inbox: desk.gifts,
          value: address,
        });

        const late = await waiting(desk, address);

        await expect(
          Promise.all([email, other, late].map(mailOf)),
        ).resolves.toMatchObject([
          { request: saved.primary_request?.id },
          { request: saved.resumed_requests[0]?.id },
          { request: (await requestsOf(late))[0] },
        ]);
      });

      it("fetches a body again that could not be fetched", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const email = await waiting(desk, address);
        const other = await waiting(desk, address);
        const complete = await waiting(desk, address);
        await gaveUp(email, null, "body");
        await gaveUp(other, null, "body");
        await save(desk.ana, desk, {
          email,
          inbox: desk.gifts,
          value: address,
        });

        await expect(
          Promise.all([email, other, complete].map(mailOf)),
        ).resolves.toMatchObject([
          { body: "pending", error: null },
          { body: "pending", error: null },
          { body: "available", error: null },
        ]);
      });
    });

    describe("other emails that wait for the same route", () => {
      it.each([
        { others: 50, left: 0, jobs: 0 },
        { others: 51, left: 1, jobs: 1 },
        { others: 120, left: 70, jobs: 1 },
      ])(
        "$others go oldest first, and $left are left to a job",
        async ({ others, left, jobs }) => {
          const desk = await newDesk();
          const address = `receipts@${desk.domain}`;
          const emails = await manyWaiting(desk, others, address);

          const saved = await save(desk.ana, desk, {
            email: await waiting(desk, address),
            inbox: desk.gifts,
            value: address,
          });

          const gone = emails.slice(0, others - left);

          expect(saved.resumed_requests.map((row) => row.subject_id)).toEqual(
            gone,
          );
          expect(saved.resumed_pending_reviews).toBe(gone.length);
          await expect(stillWaiting(desk)).resolves.toEqual(
            emails.slice(others - left),
          );
          await expect(
            db.query(
              "SELECT id, workflow_name, idempotency_key, context, status FROM public.workflow_dispatch_requests WHERE subject_type = 'support_route_resume' AND subject_id = $1",
              [saved.route_id],
            ),
          ).resolves.toMatchObject({
            rows: Array.from({ length: jobs }, () => ({
              id: saved.continuation_request?.id,
              workflow_name: "workflows/chunk.requested",
              idempotency_key: `workflow-chunk/support_route_resume/${saved.route_id}/1/1`,
              context: { planRevision: 1, chunk: 1, actorId: desk.ana.user },
              status: "pending",
            })),
          });
        },
      );

      it("stay in review while their addresses lead to two inboxes", async () => {
        const desk = await newDesk();
        const receipts = `receipts@${desk.domain}`;
        const accounts = `accounts@${desk.domain}`;

        const both = await waiting(desk, receipts, accounts);
        await db.query(
          "INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id) VALUES ($1, 'recipient', $2, $3)",
          [desk.tenant, accounts, desk.help],
        );

        await expect(
          save(desk.ana, desk, {
            email: await waiting(desk, receipts),
            inbox: desk.gifts,
            value: receipts,
          }),
        ).resolves.toMatchObject({
          status: "saved",
          resumed_pending_reviews: 0,
        });
        await expect(stillWaiting(desk)).resolves.toEqual([both]);
        await expect(requestsOf(both)).resolves.toEqual([]);
      });

      it("go by the strongest setting, whatever the weaker ones say", async () => {
        const desk = await newDesk();
        const address = `accounts@${desk.domain}`;
        const older = `receipts@${desk.domain}`;
        const elsewhere = `other.${desk.domain}`;

        const byInbox = await waiting(
          desk,
          address,
          older,
          `help@${desk.domain}`,
        );

        const byRoute = await waiting(desk, address, `one@${elsewhere}`);
        await addRoute(desk, older, desk.gifts);
        await addRoute(desk, elsewhere, desk.gifts, {
          scope: "domain_default",
        });

        await expect(
          save(desk.ana, desk, {
            email: await waiting(desk, address),
            inbox: desk.help,
            value: address,
          }),
        ).resolves.toMatchObject({
          status: "saved",
          resumed_requests: [{ subject_id: byInbox }, { subject_id: byRoute }],
        });
      });

      it("stay when their address only ends like that of the route", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const longer = await waiting(desk, `old-${address}`);
        await addRoute(desk, `old-${address}`, desk.gifts);

        await expect(
          save(desk.ana, desk, {
            email: await waiting(desk, address),
            inbox: desk.gifts,
            value: address,
          }),
        ).resolves.toMatchObject({ status: "saved", resumed_requests: [] });
        await expect(stillWaiting(desk)).resolves.toEqual([longer]);
      });

      it("go together by the default of their domain", async () => {
        const desk = await newDesk();
        const first = await waiting(desk, `one@${desk.domain}`);

        const second = await waiting(
          desk,
          `Two People <TWO@${desk.domain.toUpperCase()}>`,
        );

        const elsewhere = await waiting(desk, `three@sub.${desk.domain}`);

        await expect(
          save(desk.ana, desk, {
            email: first,
            inbox: desk.help,
            value: desk.domain,
            scope: "domain_default",
          }),
        ).resolves.toMatchObject({
          status: "saved",
          primary_request: { subject_id: first },
          resumed_requests: [{ subject_id: second }],
        });
        await expect(stillWaiting(desk)).resolves.toEqual([elsewhere]);
      });

      it("go from behind 500 older ones for another address", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const older = await manyWaiting(desk, 500, `other@${desk.domain}`);
        const email = await waiting(desk, address);
        const last = await waiting(desk, address);

        await expect(
          save(desk.ana, desk, { email, inbox: desk.gifts, value: address }),
        ).resolves.toMatchObject({
          status: "saved",
          primary_request: { subject_id: email },
          resumed_requests: [{ subject_id: last }],
        });
        await expect(stillWaiting(desk)).resolves.toEqual(older);
      });

      it("are never read one by one", async () => {
        const desk = await newDesk();
        const [email = ""] = await manyWaiting(desk, 600, `one@${desk.domain}`);

        await connected(async (on) => {
          await on.query(
            "SET LOCAL enable_indexscan = off; SET LOCAL enable_indexonlyscan = off; SET LOCAL enable_bitmapscan = off",
          );
          await expect(
            save(
              desk.ana,
              desk,
              {
                email,
                inbox: desk.gifts,
                value: desk.domain,
                scope: "domain_default",
              },
              on,
            ),
          ).resolves.toMatchObject({
            status: "saved",
            resumed_pending_reviews: 50,
          });

          const { times } = await rowOf(
            `SELECT (s.seq_tup_read / (SELECT count(*) FROM public.email_inbound_messages))::integer AS times
               FROM pg_stat_xact_user_tables AS s
              WHERE s.relid = 'public.email_inbound_messages'::regclass`,
            [],
            on,
          );

          expect(readInteger(times)).toBeLessThan(20);
        }, "ROLLBACK");
      });

      it("are read by every address once, in the order of the email", async () => {
        const { named } = await rowOf(
          "SELECT array(SELECT address FROM private.support_named_addresses($1)) AS named",
          [
            [
              "Zoe <Z@b.example.test>",
              "a@b.example.test",
              "no address",
              "z@B.example.test",
              null,
              "\uFF41@b.example.test",
              "A@b.example.test",
              "m@b.example.test",
            ],
          ],
        );

        expect(named).toEqual([
          "z@b.example.test",
          "a@b.example.test",
          "m@b.example.test",
        ]);
        await expect(
          rowOf(
            "SELECT count(*)::integer AS none FROM private.support_named_addresses(NULL)",
          ),
        ).resolves.toEqual({ none: 0 });
      });

      it("are read in time that grows with their number, not with its square", async () => {
        await connected(async (on) => {
          await on.query("SET LOCAL statement_timeout = '8s'");

          const { found } = await rowOf(
            `SELECT count(*)::integer AS found
               FROM private.support_named_addresses(
                 array(SELECT 'p' || n || '@crowd.example.test' FROM generate_series(1, 60000) AS n))`,
            [],
            on,
          );

          expect(found).toBe(60_000);
        }, "ROLLBACK");
      });

      it("stay in review when the worker could not read their address", async () => {
        const desk = await newDesk();
        const unusual = await waiting(desk, `\uFB01nance@${desk.domain}`);

        await expect(
          save(desk.ana, desk, {
            email: await waiting(desk, `finance@${desk.domain}`),
            inbox: desk.help,
            value: desk.domain,
            scope: "domain_default",
          }),
        ).resolves.toMatchObject({
          status: "saved",
          resumed_pending_reviews: 0,
        });
        await expect(stillWaiting(desk)).resolves.toEqual([unusual]);
      });

      it("stay in review in another organization", async () => {
        const desk = await newDesk();
        const other = await newDesk();
        const address = `receipts@${desk.domain}`;
        const theirs = await waiting(other, address);

        await save(desk.ana, desk, {
          email: await waiting(desk, address),
          inbox: desk.gifts,
          value: address,
        });

        await expect(stillWaiting(other)).resolves.toEqual([theirs]);
        await expect(requestsOf(theirs)).resolves.toEqual([]);
        await expect(
          save(desk.ana, desk, {
            email: theirs,
            inbox: desk.gifts,
            value: address,
          }),
        ).rejects.toMatchObject({ code: "P0002" });
      });

      it("stay in review for a reason that no saved route settles", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const email = await waiting(desk, address);
        const kept = await waiting(desk, address);

        await connected(async (on) => {
          await on.query(
            `ALTER TABLE public.support_inbound_routing_reviews DROP CONSTRAINT support_inbound_routing_reviews_reason_check`,
          );
          await on.query(
            "UPDATE public.support_inbound_routing_reviews SET reason = 'address_setup' WHERE inbound_email_id = $1",
            [kept],
          );

          const choice = { inbox: desk.gifts, value: address };

          await expect(
            save(desk.ana, desk, { ...choice, email }, on),
          ).resolves.toMatchObject({
            status: "saved",
            resumed_pending_reviews: 0,
          });
          await expect(
            save(desk.ana, desk, { ...choice, email: kept }, on),
          ).resolves.toMatchObject({ status: "not_waiting" });
          await expect(requestsOf(kept, on)).resolves.toEqual([]);
        }, "ROLLBACK");
      });
    });

    describe("an address that a guided setup holds", () => {
      it.each(["recipient", "alias"] as const)(
        "gets no saved route as %s",
        async (scope) => {
          const desk = await newDesk();
          const address = `Care@${desk.domain}`;
          const email = await waiting(desk, address);

          await reserved(address, async (on) => {
            const before = await recordsOf(desk, on);

            await expect(
              save(
                desk.admin,
                desk,
                { email, inbox: desk.help, value: address, scope },
                on,
              ),
            ).resolves.toMatchObject({
              status: "reserved",
              route_id: null,
              primary_request: null,
              resumed_requests: [],
            });
            await expect(recordsOf(desk, on)).resolves.toEqual(before);
          });
        },
      );

      it("keeps its mail from the default of its domain", async () => {
        const desk = await newDesk();
        const held = await waiting(desk, `care@${desk.domain}`);
        const free = await waiting(desk, `one@${desk.domain}`);

        const choice = {
          inbox: desk.help,
          value: desk.domain,
          scope: "domain_default",
        } as const;

        await reserved(`care@${desk.domain}`, async (on) => {
          await expect(
            save(desk.ana, desk, { ...choice, email: held }, on),
          ).resolves.toMatchObject({
            status: "saved",
            primary_request: null,
            resumed_requests: [{ subject_id: free }],
          });
          await expect(reviewsOf(held, on)).resolves.toMatchObject([
            { status: "pending" },
          ]);
          await expect(requestsOf(held, on)).resolves.toEqual([]);
        });
      });

      it("is asked for a few times in all, however much of its mail waits", async () => {
        const desk = await newDesk();
        const address = `care@${desk.domain}`;
        await manyWaiting(desk, 60, address);
        const email = await waiting(desk, `one@${desk.domain}`);

        await reserved(address, async (on) => {
          await on.query("SET LOCAL track_functions = 'all'");
          await expect(
            save(
              desk.ana,
              desk,
              {
                email,
                inbox: desk.help,
                value: desk.domain,
                scope: "domain_default",
              },
              on,
            ),
          ).resolves.toMatchObject({
            status: "saved",
            primary_request: { subject_id: email },
            resumed_requests: [],
          });

          const { times } = await rowOf(
            "SELECT calls::integer AS times FROM pg_stat_xact_user_functions WHERE funcid = 'private.support_address_reserved(uuid, text)'::regprocedure",
            [],
            on,
          );

          expect(readInteger(times)).toBeLessThan(10);
        });
      });

      it("lets an administrator end its older route, but not start or move it", async () => {
        const desk = await newDesk();
        const address = `care@${desk.domain}`;
        const older = await addRoute(desk, address, desk.help);

        const alias = await addRoute(desk, address, desk.help, {
          scope: "alias",
          active: false,
        });

        const refused = { code: "55000", message: "support_address_reserved" };

        await reserved(address, async (on) => {
          await expect(
            edit(desk, alias, { active: true }, on),
          ).rejects.toMatchObject(refused);
          await expect(
            edit(desk, older, { inbox: desk.gifts }, on),
          ).rejects.toMatchObject(refused);
          await expect(
            edit(desk, older, { active: false }, on),
          ).resolves.toMatchObject({ updated: true });
          await expect(
            addRoute(desk, address, desk.help, {}, on),
          ).rejects.toMatchObject(refused);
        });
      });
    });

    describe("a review written while a route is saved", () => {
      it("continues by the route that the first look did not see", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const late = await received(desk, address);

        const { route_id: route } = await save(desk.ana, desk, {
          email: await waiting(desk, address),
          inbox: desk.gifts,
          value: address,
        });

        await expect(review(desk, late)).resolves.toEqual({ created: false });
        await expect(reviewsOf(late)).resolves.toEqual([
          {
            status: "resolved",
            resolved_by_profile_id: null,
            resolved_route_id: route,
          },
        ]);
        await expect(requestsOf(late)).resolves.toHaveLength(1);
      });

      it("stays open when the route already let this email go once", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const late = await received(desk, address);

        await save(desk.ana, desk, {
          email: await waiting(desk, address),
          inbox: desk.gifts,
          value: address,
        });
        await review(desk, late);

        await expect(review(desk, late)).resolves.toEqual({ created: true });
        await expect(reviewsOf(late)).resolves.toMatchObject([
          { status: "resolved" },
          { status: "pending" },
        ]);
        await expect(requestsOf(late)).resolves.toHaveLength(1);
      });
    });

    describe("an administrator's edit", () => {
      it("cannot give one address two inboxes", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        await addRoute(desk, address, desk.gifts);

        const alias = await addRoute(desk, address, desk.help, {
          scope: "alias",
          active: false,
        });

        const own = await addRoute(desk, `help@${desk.domain}`, desk.help);
        const before = await recordsOf(desk);

        const refused = { code: "23505", message: "support_route_conflict" };

        await expect(edit(desk, alias, { active: true })).rejects.toMatchObject(
          refused,
        );
        await expect(
          edit(desk, own, { inbox: desk.gifts }),
        ).rejects.toMatchObject(refused);

        await expect(recordsOf(desk)).resolves.toEqual(before);
      });

      it("can join and end an address that older routes split", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        await addRoute(desk, address, desk.gifts);

        const alias = await addRoute(desk, address, desk.help, {
          scope: "alias",
        });

        await expect(
          edit(desk, alias, { inbox: desk.gifts }),
        ).resolves.toMatchObject({ updated: true });
        await expect(
          edit(desk, alias, { active: false }),
        ).resolves.toMatchObject({ updated: true });
        await expect(routeOf(alias)).resolves.toMatchObject({
          inbox_id: desk.gifts,
          is_active: false,
        });
      });
    });

    describe("two people at the same moment", () => {
      it("keeps the first inbox when both choose another one", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const first = await waiting(desk, address);
        const second = await waiting(desk, address);

        const { late } = await afterWaiting(
          (on) =>
            save(
              desk.ana,
              desk,
              { email: first, inbox: desk.gifts, value: address },
              on,
            ),
          () =>
            save(desk.ben, desk, {
              email: second,
              inbox: desk.help,
              value: address,
            }),
        );

        expect(late).toMatchObject({ status: "conflict" });
        await expect(
          db.query(
            "SELECT inbox_id, created_by_profile_id FROM public.support_inbound_routes WHERE tenant_id = $1",
            [desk.tenant],
          ),
        ).resolves.toMatchObject({
          rows: [
            { inbox_id: desk.gifts, created_by_profile_id: desk.ana.profile },
          ],
        });
        await expect(requestsOf(first)).resolves.toHaveLength(1);
        await expect(requestsOf(second)).resolves.toHaveLength(1);
      });

      it("lets each email go once when both choose the same inbox", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const first = await waiting(desk, address);
        const second = await waiting(desk, address);
        const choice = { inbox: desk.gifts, value: address };

        const { early, late } = await afterWaiting(
          (on) => save(desk.ana, desk, { ...choice, email: first }, on),
          () => save(desk.ben, desk, { ...choice, email: second }),
        );

        expect(late).toMatchObject({
          status: "saved",
          route_id: early.route_id,
          primary_request: { id: early.resumed_requests[0]?.id },
          resumed_pending_reviews: 0,
        });
        await expect(requestsOf(first)).resolves.toHaveLength(1);
        await expect(requestsOf(second)).resolves.toHaveLength(1);
        expect(
          (await historyOf(desk)).map((entry) => entry.actor_profile_id),
        ).not.toContain(desk.ben.profile);
      });

      it("lets a review wait for the save and then continue by it", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const email = await waiting(desk, address);
        const late = await received(desk, address);

        await afterWaiting(
          (on) =>
            save(
              desk.ana,
              desk,
              { email, inbox: desk.gifts, value: address },
              on,
            ),
          () => review(desk, late),
        );

        await expect(reviewsOf(late)).resolves.toMatchObject([
          { status: "resolved" },
        ]);
        await expect(requestsOf(late)).resolves.toHaveLength(1);
      });

      it("lets a save wait for the review of a worker that holds the email", async () => {
        const desk = await newDesk();
        const address = `receipts@${desk.domain}`;
        const email = await waiting(desk, address);
        const judged = await received(desk, address);

        const { late } = await afterWaiting(
          judging(desk, judged),
          () =>
            save(desk.ana, desk, { email, inbox: desk.gifts, value: address }),
          (worker) => review(desk, judged, worker),
        );

        expect(late).toMatchObject({
          status: "saved",
          primary_request: { subject_id: email },
          resumed_requests: [{ subject_id: judged }],
        });
        await expect(stillWaiting(desk)).resolves.toEqual([]);
      });
    });

    describe("the commands that other migrations change too", () => {
      const definitionsOf = async (on: Client) =>
        readRows(
          (
            await on.query(
              `SELECT pg_get_functiondef(p.oid) AS text, p.proacl::text AS grants, obj_description(p.oid) AS comment
                 FROM unnest($1::regprocedure[]) WITH ORDINALITY AS c (command, at)
                 JOIN pg_proc AS p ON p.oid = c.command
                ORDER BY c.at`,
              [SHARED_COMMANDS],
            )
          ).rows,
        );

      const marked = (text: string) =>
        text.replace(
          /;\n(?=(?:END;\n)?\$function\$\s*$)/,
          ";\n-- Of another.\n",
        );

      it("stay until every part of the guided setup and of Receiving is gone, because both read the saved routes", async () => {
        const down = migrationBody(`supabase/migrations/rollback_${MIGRATION}`);

        await connected(async (on) => {
          for (const file of ADDRESS_SETUP_NEWEST_FIRST) {
            await on.query("SAVEPOINT still_there");
            await expect(on.query(down)).rejects.toMatchObject({
              code: "55000",
              message: "support_address_setup_still_installed",
            });
            await on.query("ROLLBACK TO SAVEPOINT still_there");
            await on.query(
              migrationBody(`supabase/migrations/rollback_${file}`),
            );
          }

          expect(ADDRESS_SETUP_NEWEST_FIRST.at(-1)).toContain(
            FIRST_OF_THE_SETUP,
          );

          for (const file of RECEIVING_ONLY_NEWEST_FIRST.slice(
            ADDRESS_SETUP_NEWEST_FIRST.length,
          )) {
            await on.query("SAVEPOINT receiving");
            await expect(on.query(down)).rejects.toMatchObject({
              code: "55000",
              message: "al1806: roll back 20270357366822 first",
            });
            await on.query("ROLLBACK TO SAVEPOINT receiving");
            await on.query(
              migrationBody(`supabase/migrations/rollback_${file}`),
            );
          }

          await on.query(down);
        }, "ROLLBACK");
      });

      it("keep those changes, whichever migration comes first or goes first", async () => {
        const up = migrationBody(`supabase/migrations/${MIGRATION}`);
        const down = migrationBody(`supabase/migrations/rollback_${MIGRATION}`);

        await connected(async (on) => {
          for (const file of RECEIVING_ONLY_NEWEST_FIRST) {
            await on.query(
              migrationBody(`supabase/migrations/rollback_${file}`),
            );
          }

          await on.query(down);

          const before = await definitionsOf(on);

          const theirs = before.map((command) => ({
            ...command,
            text: marked(readText(command.text)),
          }));

          await on.query(up);

          const changed = await definitionsOf(on);

          expect(
            changed.map((command, at) => ({
              ...command,
              text: before[at]?.text,
            })),
          ).toEqual(before);

          for (const { text } of changed) {
            expect(marked(readText(text))).not.toBe(text);
            await on.query(marked(readText(text)));
          }

          await on.query(down);
          await expect(definitionsOf(on)).resolves.toEqual(theirs);
          await on.query(up);

          for (const { text } of await definitionsOf(on)) {
            expect(text).toContain("-- Of another.");
          }

          await on.query(down);
          await expect(definitionsOf(on)).resolves.toEqual(theirs);
        }, "ROLLBACK");
      });
    });
  },
);
