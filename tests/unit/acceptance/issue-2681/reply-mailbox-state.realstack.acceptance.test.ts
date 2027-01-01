import { randomUUID } from "node:crypto";

import { describe, expect, it, test } from "vitest";

import { readReplyMailboxes } from "../../../../packages/api/src/email/reply-mailbox";
import { readRow, readText } from "../../../fixtures/pg-results";
import { answersLost, newMailbox } from "./reply-destination-harness";
import type { Home } from "./reply-destination-harness";
import { useReplyRoutes } from "./reply-route-harness";
import type { Route } from "./reply-route-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const CODE = "reply_mailbox_check";

const NOTHING = {
  proof_id: null,
  revision: null,
  reason: null,
  new_message_at: null,
  reply_at: null,
  proved_at: null,
  expires_at: null,
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 what the setup of an address learns about a mailbox outside Asym",
  { timeout: 120_000 },
  () => {
    const routes = useReplyRoutes("Mailbox");

    const {
      asTenantGuard,
      codeFor,
      comesBack,
      confirm,
      db,
      later,
      newHome,
      newRoute,
      person,
      proofNow,
      provedMailbox,
      receiveAt,
      rowOf,
      start,
      startRoute,
      steps,
    } = routes;

    const home = () => routes.home();

    const learns = async (
      { tenant }: Pick<Home, "tenant">,
      mailbox: string,
    ) => {
      const [row] = await asTenantGuard(
        tenant,
        "SELECT * FROM private.mail_reply_destination_state($1, 'external_mailbox', $2, NULL, NULL)",
        [tenant, mailbox],
      );

      return readRow(row);
    };

    async function provedFor(route: Route) {
      const { proof_id: proof } = await learns(route.home, route.mailbox);

      return readText(proof);
    }

    it("learns that a code is on its way, and that it was typed", async () => {
      const mailbox = newMailbox();

      await expect(learns(home(), mailbox)).resolves.toStrictEqual({
        ...NOTHING,
        state: "missing",
      });

      const { checkId, code } = await codeFor(home().ada, mailbox);

      await expect(learns(home(), mailbox)).resolves.toStrictEqual({
        ...NOTHING,
        state: "checking",
        ...(await rowOf(
          "SELECT expires_at FROM private.reply_mailbox_checks WHERE id = $1",
          [checkId],
        )),
      });

      await confirm(home().ada, checkId, code);

      await expect(learns(home(), mailbox)).resolves.toStrictEqual({
        ...NOTHING,
        state: "proved",
        revision: 1,
        ...(await rowOf(
          "SELECT id AS proof_id, proved_at FROM private.reply_destination_revisions WHERE check_id = $1",
          [checkId],
        )),
      });
    });

    it.each<
      [
        string,
        { state: string; reason: string },
        (at: Home, mailbox: string) => Promise<void>,
      ]
    >([
      [
        "the mail service refused the mail",
        { state: "refused", reason: "mail_not_sent" },
        async ({ ada }, mailbox) => {
          steps.push(
            Response.json(
              { statusCode: 422, name: "invalid_from_address", message: "No." },
              { status: 422 },
            ),
          );
          await start(ada, mailbox);
        },
      ],
      [
        "nobody knows whether the mail left",
        { state: "unknown", reason: "mail_unknown" },
        async ({ ada }, mailbox) => {
          steps.push(new TypeError("fetch failed"));
          await start(ada, mailbox);
        },
      ],
      [
        "the mail came back",
        { state: "refused", reason: "mail_returned" },
        async ({ ada, tenant }, mailbox) => {
          await start(ada, mailbox);
          await comesBack(tenant, CODE);
        },
      ],
      [
        "the time for the code is over",
        { state: "expired", reason: "check_expired" },
        async ({ ada, tenant }, mailbox) => {
          await start(ada, mailbox);
          await later(tenant, 15);
        },
      ],
      [
        "the mail was never written",
        { state: "expired", reason: "check_expired" },
        async ({ ada, tenant }, mailbox) => {
          await expect(
            start(
              { ports: { ...ada.ports, session: answersLost(ada.call) } },
              mailbox,
            ),
          ).rejects.toMatchObject({ safeOutcome: { code: "unconfirmed" } });
          await later(tenant, 15);
        },
      ],
    ])(
      "learns why a code proves nothing yet when %s",
      async (_name, answer, happens) => {
        const mailbox = newMailbox();
        await happens(home(), mailbox);

        await expect(learns(home(), mailbox)).resolves.toMatchObject({
          ...answer,
          proof_id: null,
          revision: null,
          proved_at: null,
        });
      },
    );

    describe("a proof", () => {
      it.each<[string, string, (route: Route) => Promise<void>]>([
        [
          "the mail with its code comes back later",
          "mail_returned",
          ({ home: { tenant } }) => comesBack(tenant, CODE),
        ],
        [
          "mail to the mailbox arrives in Asym",
          "received_here",
          ({ home: { tenant }, mailbox }) => receiveAt(tenant, mailbox),
        ],
      ])("ends everywhere at once when %s", async (_name, reason, happens) => {
        const route = await newRoute();
        const { ada } = route.home;
        const proof = await provedFor(route);

        await expect(proofNow(route, proof)).resolves.toStrictEqual({
          address: route.mailbox,
          revision: 1,
          is_current: true,
          reason: null,
        });
        await expect(readReplyMailboxes(ada.ports)).resolves.toMatchObject({
          mailboxes: [{ id: route.mailboxId }],
        });

        await happens(route);

        await expect(learns(route.home, route.mailbox)).resolves.toMatchObject({
          state: "expired",
          reason,
          proof_id: proof,
          revision: 1,
        });
        await expect(proofNow(route, proof)).resolves.toStrictEqual({
          address: route.mailbox,
          revision: 1,
          is_current: false,
          reason,
        });
        await expect(readReplyMailboxes(ada.ports)).resolves.toMatchObject({
          mailboxes: [],
        });
        await expect(startRoute(route)).resolves.toMatchObject({
          outcome: "refused",
          reason: "mailbox_not_proved",
        });
      });

      it("ends when the person who gave it is no longer an administrator", async () => {
        const { ada } = home();
        const { mailbox } = await provedMailbox(ada);
        const { proof_id: proof } = await learns(home(), mailbox);
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
          [ada.assignment],
        );

        await expect(learns(home(), mailbox)).resolves.toMatchObject({
          state: "expired",
          reason: "person_inactive",
          proof_id: proof,
        });
        await expect(
          proofNow({ home: home() }, readText(proof)),
        ).resolves.toMatchObject({
          is_current: false,
          reason: "person_inactive",
        });
      });

      it("stays while somebody else is asked for a code, and ends when that code is typed", async () => {
        const { ada, tenant } = home();
        const { mailbox } = await provedMailbox(ada);
        const first = await learns(home(), mailbox);
        const proof = readText(first.proof_id);
        await later(tenant, 1);

        const bob = await person(tenant);
        const { checkId, code } = await codeFor(bob, mailbox);

        await expect(learns(home(), mailbox)).resolves.toStrictEqual(first);

        await confirm(bob, checkId, code);

        await expect(learns(home(), mailbox)).resolves.toMatchObject({
          state: "proved",
          reason: null,
          revision: 2,
        });
        await expect(proofNow({ home: home() }, proof)).resolves.toStrictEqual({
          address: mailbox,
          revision: 1,
          is_current: false,
          reason: "proved_again",
        });
      });

      it("that ended makes room for the next code", async () => {
        const { ada, tenant } = home();
        const { mailbox, mailboxId } = await provedMailbox(ada);
        await comesBack(tenant, CODE);
        await later(tenant, 1);

        const { checkId, code } = await codeFor(ada, mailbox);

        await expect(learns(home(), mailbox)).resolves.toMatchObject({
          state: "checking",
          reason: null,
          proof_id: null,
        });

        await confirm(ada, checkId, code);

        await expect(learns(home(), mailbox)).resolves.toMatchObject({
          state: "proved",
          revision: 2,
        });
        await expect(readReplyMailboxes(ada.ports)).resolves.toMatchObject({
          mailboxes: [{ id: mailboxId }],
        });
      });

      it("counts for the exact mailbox of the one organization only", async () => {
        const { mailbox } = await provedMailbox(home().ada);
        const { proof_id: proof } = await learns(home(), mailbox);
        const away = await newHome("Away");

        for (const [at, address] of [
          [home(), mailbox.toLowerCase()],
          [home(), mailbox.replace("@", "+office@")],
          [away, mailbox],
        ] as const) {
          await expect(learns(at, address)).resolves.toStrictEqual({
            ...NOTHING,
            state: "missing",
          });
        }

        await expect(
          proofNow({ home: away }, readText(proof)),
        ).resolves.toBeUndefined();
        await expect(
          proofNow({ home: home() }, randomUUID()),
        ).resolves.toBeUndefined();
      });
    });
  },
);
