import { randomUUID } from "node:crypto";

import { describe, expect, it, test } from "vitest";

import type { JsonObject } from "@asym/database/types";

import { readReplyMailboxes } from "../../../../packages/api/src/email/reply-mailbox";
import {
  acceptRouteCheck,
  startRouteCheck,
} from "../../../../packages/api/src/email/reply-route";
import { readRowId, readText } from "../../../fixtures/pg-results";
import { DEFAULT_REPLY, newMailbox } from "./reply-destination-harness";
import type { Home } from "./reply-destination-harness";
import { TEST_SUBJECT, useReplyRoutes } from "./reply-route-harness";
import type { Route } from "./reply-route-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const FRESH_PROOF = { status: 403, code: "FRESH_PROOF_REQUIRED" };
const DAY = 24 * 60;

const codesOf = (answer: { outcome: string; unmet?: { code: string }[] }) => ({
  outcome: answer.outcome,
  codes: answer.unmet?.map(({ code }) => code),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 the check of the route to a public address",
  { timeout: 120_000 },
  () => {
    const routes = useReplyRoutes("Route");

    const {
      accept,
      audited,
      calls,
      changeConnection,
      changeSetup,
      codeFor,
      confirm,
      countOf,
      db,
      forgetMail,
      newHome,
      newRoute,
      passes,
      person,
      proofNow,
      proofs,
      provedMailbox,
      readRoute,
      replies,
      rowOf,
      started,
      startRoute,
      stateOf,
      tested,
      writes,
    } = routes;

    const checksOf = ({ home: { tenant } }: Route) =>
      countOf("private.reply_route_checks WHERE tenant_id = $1", [tenant]);

    async function acceptedRoute(home?: Home) {
      const route = await newRoute(home);
      const { checkId } = await tested(route);
      await expect(accept(route, checkId)).resolves.toStrictEqual({
        outcome: "accepted",
      });

      return {
        route,
        checkId,
        proofId: readText((await stateOf(route)).proof_id),
      };
    }

    it.each(["existing", "new"] as const)(
      "proves the route of an %s address with a new message, a reply and a person's acceptance",
      async (path) => {
        const route = await newRoute(undefined, path);
        const { ada, domain, tenant } = route.home;

        await expect(stateOf(route)).resolves.toMatchObject({
          proof_id: null,
          state: "missing",
          reason: null,
        });
        await expect(readRoute(route)).resolves.toBeNull();

        const { checkId, reference, canary } = await started(route);

        expect(calls).toMatchObject([
          {
            from: `Hope Mission <office@${domain}>`,
            to: route.mailbox,
            reply_to: route.publicAddress,
            subject: TEST_SUBJECT,
            headers: { "Auto-Submitted": "auto-generated" },
          },
        ]);
        expect(calls[0]?.text).toContain(route.publicAddress);
        expect(JSON.stringify(calls[0])).not.toContain(reference);
        expect(JSON.stringify(calls[0])).not.toContain(ada.login);
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "checking",
          reason: null,
        });

        await expect(writes(route, reference)).resolves.toMatchObject({
          outcome: "new_message: counted",
        });
        await expect(replies(route, canary)).resolves.toMatchObject({
          outcome: "ordinary_reply: counted",
        });
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "checking",
          reason: "not_accepted",
        });

        await expect(accept(route, checkId)).resolves.toStrictEqual({
          outcome: "accepted",
        });

        await expect(stateOf(route)).resolves.toMatchObject({
          state: "proved",
          reason: null,
          revision: 1,
        });
        await expect(readRoute(route)).resolves.toMatchObject({
          id: checkId,
          state: "accepted",
          reference,
          publicAddress: route.publicAddress,
          mailbox: "J•••@outside.example.test",
          monitoredBy: ada.login,
          unmet: [],
        });
        await expect(proofs(tenant)).resolves.toMatchObject([
          { method: "external_mailbox", address: route.mailbox },
          {
            method: "managed_route",
            address: route.publicAddress,
            revision: 1,
            proved_by: ada.login,
          },
        ]);
        await expect(
          rowOf(
            "SELECT reply_to_email FROM public.tenant_email_settings WHERE tenant_id = $1",
            [tenant],
          ),
        ).resolves.toStrictEqual({ reply_to_email: DEFAULT_REPLY });
        await expect(audited(tenant)).resolves.toStrictEqual([
          "reply_mailbox.check_started",
          "reply_mailbox.confirmed",
          "reply_route.check_started",
          "reply_route.accepted",
        ]);
      },
    );

    describe("the request", () => {
      it("sends one message, also when it comes twice at once", async () => {
        const route = await newRoute();
        const requestId = randomUUID();
        const answer = { outcome: "started", checkId: requestId };

        await expect(
          Promise.all([
            startRoute(route, { requestId }),
            startRoute(route, { requestId }),
          ]),
        ).resolves.toStrictEqual([answer, answer]);
        await expect(startRoute(route, { requestId })).resolves.toStrictEqual(
          answer,
        );

        expect(calls).toHaveLength(1);
        await expect(checksOf(route)).resolves.toBe(1);
      });

      it("does not take one id for two different tests", async () => {
        const route = await newRoute();
        const { checkId } = await started(route);

        await expect(
          startRoute(route, { requestId: checkId, generation: 2 }),
        ).rejects.toMatchObject({ status: 409, code: "key_reused" });
        expect(calls).toHaveLength(1);
      });

      it("may carry the id of a mailbox check", async () => {
        const route = await newRoute();
        const { ada } = route.home;
        const { checkId, code } = await codeFor(ada, newMailbox());
        await confirm(ada, checkId, code);

        const check = await tested(route, checkId);

        await expect(accept(route, check.checkId)).resolves.toStrictEqual({
          outcome: "accepted",
        });
      });

      it.each<[string, (route: Route) => JsonObject]>([
        ["an address of its own", () => ({ mailbox: "ann@x.example.test" })],
        ["a text of its own", () => ({ text: "Hello" })],
        ["a subject of its own", () => ({ subject: "Hello" })],
        ["no generation", () => ({ generation: null })],
        ["generation zero", () => ({ generation: 0 })],
        [
          "a mailbox by its address",
          (route) => ({ testMailboxId: route.mailbox }),
        ],
      ])("is not taken with %s", async (_name, change) => {
        const route = await newRoute();

        await expect(
          startRouteCheck(route.home.ada.ports, {
            requestId: randomUUID(),
            setupId: route.setup,
            generation: 1,
            testMailboxId: route.mailboxId,
            ...change(route),
          }),
        ).rejects.toMatchObject({ status: 400, code: "invalid" });
        expect(calls).toStrictEqual([]);
        await expect(checksOf(route)).resolves.toBe(0);
      });

      it("sends nothing while the switch is off", async () => {
        const route = await newRoute();

        await expect(
          startRoute(route, { ports: { isEnabled: () => false } }),
        ).rejects.toMatchObject({ status: 409, code: "sending_off" });
        expect(calls).toStrictEqual([]);
        await expect(checksOf(route)).resolves.toBe(0);
      });

      const setupTo = (change: string) => (route: Route) =>
        changeSetup(route, change);

      const connectionTo = (change: string) => (route: Route) =>
        changeConnection(route, change);

      it.each<[string, string, (route: Route) => Promise<void>]>([
        ["the setup went on", "setup_changed", setupTo("generation = 2")],
        [
          "the setup is gone",
          "setup_changed",
          setupTo("id = gen_random_uuid()"),
        ],
        ["it takes no mail yet", "setup_not_ready", setupTo("state = 'draft'")],
        ["it was canceled", "setup_not_ready", setupTo("state = 'canceled'")],
        [
          "the connection is not proved",
          "receiving_not_ready",
          connectionTo("state = 'unproved'"),
        ],
        [
          "the connection is paused",
          "receiving_not_ready",
          connectionTo("state = 'paused'"),
        ],
        [
          "the domain is not ready",
          "receiving_not_ready",
          connectionTo("domain_state = 'pending'"),
        ],
        [
          "the domain was not asked about for a day",
          "receiving_not_ready",
          connectionTo("domain_state = 'unknown'"),
        ],
        [
          "the domain's mail still comes in the earlier way",
          "receiving_not_ready",
          connectionTo("domain_state = 'not_moved'"),
        ],
        [
          "the domain is another one",
          "receiving_not_ready",
          connectionTo("receiving_domain = 'other.example.test'"),
        ],
        [
          "the connection is another one",
          "receiving_not_ready",
          connectionTo("connection_id = gen_random_uuid()"),
        ],
        [
          "the organization's email is not connected",
          "sender_not_ready",
          async ({ home: { tenant } }) => {
            await db.query(
              "UPDATE public.tenant_email_settings SET is_connected = false WHERE tenant_id = $1",
              [tenant],
            );
          },
        ],
        [
          "mail to the test mailbox arrives in Asym now",
          "mailbox_not_proved",
          ({ home: { tenant }, mailbox }) => routes.receiveAt(tenant, mailbox),
        ],
      ])("is refused when %s", async (_name, reason, change) => {
        const route = await newRoute();
        await change(route);

        await expect(startRoute(route)).resolves.toMatchObject({
          outcome: "refused",
          reason,
        });
        expect(calls).toStrictEqual([]);
        await expect(checksOf(route)).resolves.toBe(0);
      });

      it("is refused with a mailbox that somebody else proved", async () => {
        const route = await newRoute();
        const { tenant } = route.home;
        const bob = await person(tenant);
        const away = await newHome("Away");
        const theirs = await provedMailbox(away.ada);
        forgetMail();

        for (const change of [
          { by: bob },
          { testMailboxId: theirs.mailboxId },
          { testMailboxId: randomUUID() },
        ]) {
          await expect(startRoute(route, change)).resolves.toMatchObject({
            outcome: "refused",
            reason: "mailbox_not_proved",
          });
        }

        expect(calls).toStrictEqual([]);
      });

      it("is refused with the public address itself as the test mailbox", async () => {
        const route = await newRoute();

        const { mailboxId } = await provedMailbox(
          route.home.ada,
          route.publicAddress.replace("@", "+test@"),
        );

        forgetMail();

        await expect(
          startRoute(route, { testMailboxId: mailboxId }),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "same_mailbox",
        });
        expect(calls).toStrictEqual([]);
      });
    });

    describe("the person", () => {
      it("confirms the password again before each step", async () => {
        const route = await newRoute();
        const { ada, tenant } = route.home;
        const { checkId } = await tested(route);
        await passes(route, 1);
        await db.query(
          "DELETE FROM private.staff_session_proofs WHERE session_id = $1",
          [ada.session],
        );

        await expect(startRoute(route)).rejects.toMatchObject(FRESH_PROOF);
        await expect(accept(route, checkId)).rejects.toMatchObject(FRESH_PROOF);
        await expect(readRoute(route)).resolves.toMatchObject({
          id: checkId,
          state: "open",
        });
        expect(calls).toHaveLength(1);
        await expect(proofs(tenant)).resolves.toHaveLength(1);
      });

      it.each([
        ["a staff member who is no administrator", { admin: false }],
        ["a missionary", { admin: false, role: "missionary" }],
        ["a donor", { admin: false, role: "donor" }],
      ])("cannot be %s", async (_name, kind) => {
        const route = await newRoute();
        const { tenant } = route.home;
        const { checkId } = await tested(route);
        const other = await person(tenant, kind);

        for (const step of [
          () => startRoute(route, { by: other }),
          () => accept(route, checkId, { by: other }),
          () => readRoute(route, other),
        ]) {
          await expect(step()).rejects.toMatchObject({ code: "42501" });
        }

        expect(calls).toHaveLength(1);
        await expect(proofs(tenant)).resolves.toHaveLength(1);
      });
    });

    describe("a second test of the same address", () => {
      it("waits a minute, then ends the first one", async () => {
        const route = await newRoute();
        const first = await started(route);
        const until = (await readRoute(route))?.againAt;

        await expect(startRoute(route)).resolves.toStrictEqual({
          outcome: "wait",
          until,
        });
        expect(calls).toHaveLength(1);

        await passes(route, 1);
        const second = await started(route);

        expect(calls).toHaveLength(2);
        await expect(accept(route, first.checkId)).resolves.toStrictEqual({
          outcome: "ended",
        });
        await expect(readRoute(route)).resolves.toMatchObject({
          id: second.checkId,
          state: "open",
        });
      });

      it("takes one of two requests that come together", async () => {
        const route = await newRoute();
        const { tenant } = route.home;
        const bob = await person(tenant);
        const { mailboxId } = await provedMailbox(bob);
        forgetMail();

        const answers = await Promise.all([
          startRoute(route),
          startRoute(route, { by: bob, testMailboxId: mailboxId }),
        ]);

        expect(answers.map(({ outcome }) => outcome).toSorted()).toStrictEqual([
          "started",
          "wait",
        ]);
        expect(calls).toHaveLength(1);
        await expect(checksOf(route)).resolves.toBe(1);
      });
    });

    describe("the acceptance", () => {
      it("names everything that is missing", async () => {
        const route = await newRoute();
        const { checkId, reference } = await started(route);

        const nothing = await accept(route, checkId);

        expect(codesOf(nothing)).toStrictEqual({
          outcome: "unmet",
          codes: ["new_message_missing", "reply_missing"],
        });
        await writes(route, reference);
        expect(codesOf(await accept(route, checkId))).toStrictEqual({
          outcome: "unmet",
          codes: ["reply_missing"],
        });
        await expect(readRoute(route)).resolves.toMatchObject({
          state: "open",
          unmet: [
            {
              code: "reply_missing",
              message: "The reply hasn’t arrived yet.",
            },
          ],
        });
        await expect(proofs(route.home.tenant)).resolves.toHaveLength(1);
      });

      it.each<[string, string[], (route: Route) => Promise<void>]>([
        [
          "the setup went on",
          ["setup_changed"],
          (route) => changeSetup(route, "generation = 2"),
        ],
        [
          "the address goes to another inbox",
          ["setup_changed"],
          (route) => changeSetup(route, "inbox_id = 'giving'"),
        ],
        [
          "the setup was canceled",
          ["setup_changed"],
          (route) => changeSetup(route, "state = 'canceled'"),
        ],
        [
          "the connection has a new revision",
          ["connection_changed"],
          (route) => changeConnection(route, "revision = 2"),
        ],
        [
          "another connection took its place",
          ["connection_changed"],
          (route) =>
            changeConnection(route, "connection_id = gen_random_uuid()"),
        ],
        [
          "the connection is paused",
          ["receiving_not_ready"],
          (route) => changeConnection(route, "state = 'paused'"),
        ],
        [
          "nobody asked about the domain for a day",
          ["receiving_not_ready"],
          (route) => changeConnection(route, "domain_state = 'unknown'"),
        ],
        ["a day went by", ["expired"], (route) => passes(route, DAY)],
        [
          "several things changed",
          ["setup_changed", "connection_changed", "expired"],
          async (route) => {
            await changeSetup(route, "generation = 2");
            await changeConnection(route, "revision = 2");
            await passes(route, DAY);
          },
        ],
      ])("is not possible after %s", async (_name, codes, change) => {
        const route = await newRoute();
        const { checkId } = await tested(route);
        await change(route);

        expect(codesOf(await accept(route, checkId))).toStrictEqual({
          outcome: "unmet",
          codes,
        });
        await expect(proofs(route.home.tenant)).resolves.toHaveLength(1);
      });

      it("needs a person on the staff who can open the staff app", async () => {
        const route = await newRoute();
        const { ada, tenant } = route.home;
        const { checkId } = await tested(route);
        const away = await newHome("Away");
        const donor = await person(tenant, { admin: false, role: "donor" });
        const gone = await person(tenant, { admin: false });
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [gone.assignment],
        );

        for (const monitoredBy of [
          randomUUID(),
          away.ada.login,
          donor.login,
          gone.login,
        ]) {
          expect(
            codesOf(await accept(route, checkId, { monitoredBy })),
          ).toStrictEqual({ outcome: "unmet", codes: ["monitor_missing"] });
        }

        const eve = await person(tenant, { admin: false });
        await expect(
          accept(route, checkId, { monitoredBy: eve.login }),
        ).resolves.toStrictEqual({ outcome: "accepted" });
        await expect(readRoute(route, ada)).resolves.toMatchObject({
          monitoredBy: eve.login,
        });
      });

      it("may come from another administrator, and counts as theirs", async () => {
        const route = await newRoute();
        const { tenant } = route.home;
        const bob = await person(tenant);
        const { checkId } = await tested(route);

        await expect(
          accept(route, checkId, { by: bob }),
        ).resolves.toStrictEqual({ outcome: "accepted" });
        await expect(proofs(tenant)).resolves.toMatchObject([
          { method: "external_mailbox" },
          { method: "managed_route", proved_by: bob.login },
        ]);
      });

      it("counts once, also when the same request comes twice at once", async () => {
        const route = await newRoute();
        const { tenant } = route.home;
        const { checkId } = await tested(route);
        const requestId = randomUUID();

        await expect(
          Promise.all([
            accept(route, checkId, { requestId }),
            accept(route, checkId, { requestId }),
          ]),
        ).resolves.toStrictEqual([
          { outcome: "accepted" },
          { outcome: "accepted" },
        ]);
        await expect(
          accept(route, checkId, { requestId, monitoredBy: randomUUID() }),
        ).rejects.toMatchObject({ status: 409, code: "key_reused" });
        await expect(accept(route, checkId)).resolves.toStrictEqual({
          outcome: "ended",
        });
        await expect(proofs(tenant)).resolves.toHaveLength(2);
      });

      it("takes nothing but the request and the person who reads the replies", async () => {
        const route = await newRoute();
        const { ada } = route.home;
        const { checkId } = await started(route);

        await expect(
          acceptRouteCheck(ada.ports, checkId, {
            requestId: randomUUID(),
            monitoredBy: ada.login,
            proved: true,
          }),
        ).rejects.toMatchObject({ status: 400, code: "invalid" });
      });

      it("waits for a change of the setup that is under way, and then sees it", async () => {
        const route = await newRoute();
        const { tenant } = route.home;
        const { checkId } = await tested(route);

        await routes.holding(async (holder, waited) => {
          await holder.query(
            "UPDATE reply_route_doubles.setups SET generation = 2 WHERE tenant_id = $1",
            [tenant],
          );

          const answer = accept(route, checkId);
          await waited();
          await holder.query("COMMIT");

          expect(codesOf(await answer)).toStrictEqual({
            outcome: "unmet",
            codes: ["setup_changed"],
          });
        });
      });
    });

    describe("an accepted test", () => {
      it.each<[string, string, (route: Route) => Promise<void>]>([
        [
          "seven days without use",
          "not_used_in_time",
          (route) => passes(route, 7 * DAY),
        ],
        [
          "a change of the setup",
          "setup_changed",
          (route) => changeSetup(route, "generation = 2"),
        ],
        [
          "a new connection",
          "connection_changed",
          (route) => changeConnection(route, "revision = 2"),
        ],
        [
          "a domain that no longer works",
          "receiving_not_ready",
          (route) => changeConnection(route, "domain_state = 'failed'"),
        ],
        [
          "a domain whose mail comes in the earlier way again",
          "receiving_not_ready",
          (route) => changeConnection(route, "domain_state = 'not_moved'"),
        ],
        [
          "the person who accepted it lost the right",
          "person_inactive",
          async ({ home: { ada } }) => {
            await db.query(
              "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
              [ada.assignment],
            );
          },
        ],
      ])(
        "no longer lets the address be switched on after %s",
        async (_name, reason, change) => {
          const { route, proofId } = await acceptedRoute();
          await change(route);

          await expect(stateOf(route)).resolves.toMatchObject({
            proof_id: proofId,
            state: "expired",
            reason,
          });
        },
      );

      it("stays good for six days, also when nobody asks about the domain", async () => {
        const { route, proofId } = await acceptedRoute();
        await passes(route, 6 * DAY);
        await changeConnection(route, "domain_state = 'unknown'");

        await expect(stateOf(route)).resolves.toMatchObject({
          proof_id: proofId,
          state: "proved",
        });
      });

      it("answers only for its own address, setup, generation and method", async () => {
        const { route } = await acceptedRoute();

        for (const other of [
          { address: route.publicAddress.toLowerCase() },
          { address: route.receivingAddress },
          { setup: randomUUID() },
          { setup: null },
          { method: "external_mailbox" },
        ]) {
          await expect(stateOf(route, other)).resolves.toMatchObject({
            proof_id: null,
            state: "missing",
          });
        }

        for (const generation of [2, null]) {
          await expect(stateOf(route, { generation })).resolves.toMatchObject({
            state: "expired",
            reason: "setup_changed",
          });
        }

        await expect(stateOf(route, { method: "any" })).rejects.toMatchObject({
          code: "22023",
        });
      });

      it("does not make the public address a mailbox of the person", async () => {
        const { route } = await acceptedRoute();
        const { ada, tenant } = route.home;

        const testMailboxId = readRowId(
          await rowOf(
            "SELECT id FROM private.reply_destinations WHERE tenant_id = $1 AND address = $2",
            [tenant, route.publicAddress],
          ),
        );

        await expect(readReplyMailboxes(ada.ports)).resolves.toMatchObject({
          mailboxes: [{ id: route.mailboxId }],
        });
        await expect(
          startRoute(route, { testMailboxId }),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "mailbox_not_proved",
        });
      });

      it("carries an address in use until the connection changes, whoever leaves", async () => {
        const { route, proofId } = await acceptedRoute();
        const { ada } = route.home;

        const current = {
          address: route.publicAddress,
          revision: 1,
          is_current: true,
          reason: null,
        };

        await changeSetup(route, "state = 'active'");
        await passes(route, 30 * DAY);
        await changeConnection(route, "domain_state = 'unknown'");
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [ada.assignment],
        );
        await expect(proofNow(route, proofId)).resolves.toStrictEqual(current);

        await changeConnection(route, "domain_state = 'failed'");
        await expect(proofNow(route, proofId)).resolves.toStrictEqual({
          ...current,
          is_current: false,
          reason: "receiving_not_ready",
        });

        await changeConnection(route, "domain_state = 'ready', revision = 2");
        await expect(proofNow(route, proofId)).resolves.toStrictEqual({
          ...current,
          is_current: false,
          reason: "connection_changed",
        });
        await expect(proofNow(route, randomUUID())).resolves.toBeUndefined();
      });

      it("of an address in use can be made again when another account is connected", async () => {
        const { route, proofId } = await acceptedRoute();
        const over = { revision: 2 };
        await changeSetup(route, "state = 'active'");
        await changeConnection(route, "revision = 2");
        await passes(route, 1);

        const { checkId, reference, canary } = await started(route);
        await writes(route, reference, {}, over);
        await replies(route, canary, {}, over);
        await expect(accept(route, checkId)).resolves.toStrictEqual({
          outcome: "accepted",
        });

        const { proof_id: renewed } = await stateOf(route);
        await expect(proofNow(route, readText(renewed))).resolves.toStrictEqual(
          {
            address: route.publicAddress,
            revision: 2,
            is_current: true,
            reason: null,
          },
        );
        await expect(proofNow(route, proofId)).resolves.toMatchObject({
          is_current: false,
          reason: "connection_changed",
        });
      });

      it("of an address in use holds while the next test is under way", async () => {
        const { route, proofId } = await acceptedRoute();
        await changeSetup(route, "state = 'active'");
        await passes(route, 30 * DAY);
        await started(route);

        await expect(proofNow(route, proofId)).resolves.toMatchObject({
          is_current: true,
          reason: null,
        });
        await expect(stateOf(route)).resolves.toMatchObject({
          proof_id: null,
          state: "checking",
        });
      });

      it("can be made again, and the earlier one stays on record", async () => {
        const { route } = await acceptedRoute();
        await passes(route, 1);
        const { checkId } = await tested(route);
        await expect(accept(route, checkId)).resolves.toStrictEqual({
          outcome: "accepted",
        });

        await expect(stateOf(route)).resolves.toMatchObject({
          state: "proved",
          revision: 2,
        });
        await expect(proofs(route.home.tenant)).resolves.toMatchObject([
          { method: "external_mailbox" },
          { method: "managed_route", revision: 1 },
          { method: "managed_route", revision: 2 },
        ]);
      });

      it.each([
        "UPDATE private.reply_route_checks SET monitored_by = gen_random_uuid() WHERE tenant_id = $1",
        "UPDATE private.reply_route_checks SET ended_at = NULL, ended_reason = NULL WHERE tenant_id = $1",
        "DELETE FROM private.reply_route_checks WHERE tenant_id = $1",
        "UPDATE private.reply_destination_revisions SET proved_at = now() WHERE tenant_id = $1",
      ])("cannot be changed by anybody: %s", async (sql) => {
        const { route } = await acceptedRoute();

        await expect(db.query(sql, [route.home.tenant])).rejects.toMatchObject({
          code: "23514",
          message: "posted_fact_immutable",
        });
      });
    });

    it("keeps a message that counted, also before the acceptance", async () => {
      const route = await newRoute();
      await tested(route);

      for (const part of ["new_message", "reply"]) {
        await expect(
          db.query(
            `UPDATE private.reply_route_checks SET ${part}_at = now() - interval '1 hour' WHERE tenant_id = $1`,
            [route.home.tenant],
          ),
        ).rejects.toMatchObject({
          code: "23514",
          message: "posted_fact_immutable",
        });
      }
    });

    describe("another organization", () => {
      it("learns nothing of a test, and finishes none", async () => {
        const { route, checkId, proofId } = await acceptedRoute();
        const away = await newRoute(await newHome("Away"));

        await expect(
          readRoute({ ...away, setup: route.setup }),
        ).resolves.toBeNull();
        await expect(accept(away, checkId)).resolves.toStrictEqual({
          outcome: "ended",
        });
        await expect(proofNow(away, proofId)).resolves.toBeUndefined();
        await expect(
          stateOf(away, { address: route.publicAddress, setup: route.setup }),
        ).resolves.toMatchObject({ state: "missing" });
        await expect(
          startRoute(away, {
            setupId: route.setup,
            testMailboxId: away.mailboxId,
          }),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "setup_changed",
        });
      });

      it("may use the same request id for its own test", async () => {
        const route = await newRoute();
        const away = await newRoute(await newHome("Away"));
        const { checkId } = await started(route);

        await expect(
          startRoute(away, { requestId: checkId }),
        ).resolves.toStrictEqual({ outcome: "started", checkId });
        await expect(checksOf(route)).resolves.toBe(1);
        await expect(checksOf(away)).resolves.toBe(1);
      });
    });

    describe("without the owners of the address and the connection", () => {
      it.each([
        ["private.support_address_generation(uuid, uuid)", "setup_changed"],
        ["private.mail_receiving_connections(uuid)", "receiving_not_ready"],
      ] as const)("starts nothing: %s", async (signature, reason) => {
        const route = await newRoute();

        await routes.without(signature, async () => {
          await expect(startRoute(route)).resolves.toMatchObject({
            outcome: "refused",
            reason,
          });
        });
        expect(calls).toStrictEqual([]);
      });

      it.each([
        ["private.support_address_target(uuid, text)", "setup_changed"],
        ["private.mail_receiving_connections(uuid)", "receiving_not_ready"],
      ] as const)(
        "accepts nothing and proves nothing: %s",
        async (signature, code) => {
          const route = await newRoute();
          const { checkId } = await tested(route);
          const { route: other } = await acceptedRoute(await newHome("Away"));

          await routes.without(signature, async () => {
            expect(codesOf(await accept(route, checkId))).toStrictEqual({
              outcome: "unmet",
              codes: [code],
            });
            await expect(stateOf(other)).resolves.toMatchObject({
              state: "expired",
              reason: code,
            });
          });
        },
      );
    });

    describe("a signed-in administrator who calls the commands directly", () => {
      it("cannot store a message of their own", async () => {
        const route = await newRoute();
        const { ada, tenant } = route.home;
        const requestId = randomUUID();

        await expect(
          ada.call("request_reply_route_check", {
            p_tenant_id: tenant,
            p_request_id: requestId,
            p_setup_id: route.setup,
            p_generation: 1,
            p_test_mailbox_id: route.mailboxId,
          }),
        ).resolves.toMatchObject({ data: { outcome: "started" } });
        await expect(
          ada.call("issue_reply_route_check", {
            p_expected_tenant_id: tenant,
            p_check_id: requestId,
            p_frozen: {},
          }),
        ).resolves.toMatchObject({ data: null, error: { code: "42501" } });
        await expect(readRoute(route)).resolves.toMatchObject({
          state: "not_written",
          mail: "starting",
        });
        expect(calls).toStrictEqual([]);
      });

      it.each([
        "SELECT private.mail_reply_check_match($1, $1)",
        "SELECT private.mail_reply_destination_state($1, 'managed_route', 'a@b.example.test', $1, 1)",
        "SELECT private.mail_reply_proof_current($1, $1)",
        "SELECT count(*) FROM private.reply_route_checks WHERE tenant_id = $1",
        "SELECT count(*) FROM tenant_guard.reply_route_check_anchors WHERE tenant_id = $1",
      ])("cannot reach the records: %s", async (sql) => {
        const { ada, tenant } = routes.home();

        await expect(ada.reads(sql, [tenant])).rejects.toMatchObject({
          code: "42501",
        });
      });
    });
  },
);
