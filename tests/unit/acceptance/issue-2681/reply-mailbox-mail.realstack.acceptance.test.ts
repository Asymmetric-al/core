import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { readReplyMailboxes } from "../../../../packages/api/src/email/reply-mailbox";
import { readText } from "../../../fixtures/pg-results";
import {
  andThen,
  answersLost,
  codeIn,
  newMailbox,
  unreachable,
  useReplyDestinationHomes,
} from "./reply-destination-harness";
import type { Home, Person } from "./reply-destination-harness";
import { ADMIN_URL } from "./wp8b-3-p3-harness";

const LABEL = "The office";

describe.skipIf(!ADMIN_URL)(
  "AL-1806 the mail with the code",
  { timeout: 120_000 },
  () => {
    const homes = useReplyDestinationHomes("Mail");

    const {
      calls,
      confirm,
      countOf,
      db,
      later,
      proofs,
      rowsOf,
      server,
      serverOver,
      start,
      steps,
    } = homes;

    const schedule = (minutes?: number) =>
      homes.schedule("reply_mailbox_check", minutes);

    const holdBack = (person: Person): Pick<Person, "ports"> => ({
      ports: { ...person.ports, deliver: async () => undefined },
    });

    const mailOf = (tenant: string) =>
      homes.mailRow(tenant, "reply_mailbox_check");

    const checkOf = async ({ ada }: Home) =>
      (await readReplyMailboxes(ada.ports)).check;

    const everythingStored = async () => {
      const parts = (await homes.tables()).map(
        (table) => `SELECT t::text AS row FROM ${table} AS t`,
      );

      return (await rowsOf(parts.join(" UNION ALL ")))
        .map(({ row }) => readText(row))
        .join("\n");
    };

    it("is sealed until it leaves, and the code stays nowhere", async () => {
      const home = homes.home();
      const { ada, tenant } = home;
      const mailbox = newMailbox();
      const checkId = randomUUID();

      const spoken = (["debug", "info", "log", "warn", "error"] as const).map(
        (name) => vi.spyOn(console, name).mockReturnValue(undefined),
      );

      const answers: unknown[] = [
        await start(holdBack(ada), mailbox, { requestId: checkId }),
      ];

      const before = await everythingStored();
      answers.push(await checkOf(home));
      await expect(mailOf(tenant)).resolves.toMatchObject({
        status: "pending",
        sealed: true,
      });
      await expect(schedule()).resolves.toMatchObject({ sent: 1 });

      const shown = codeIn(calls[0]);
      const code = shown.replaceAll("-", "").slice(4);
      answers.push(await checkOf(home));
      const afterwards = await everythingStored();
      answers.push(
        await confirm(ada, checkId, shown),
        await readReplyMailboxes(ada.ports),
      );

      const said = JSON.stringify([
        answers,
        spoken.flatMap(({ mock }) => mock.calls),
      ]);

      spoken.forEach((spy) => {
        spy.mockRestore();
      });

      expect(before).toContain(mailbox);

      for (const kept of [before, afterwards, await everythingStored(), said]) {
        expect(kept).not.toContain(shown);
        expect(kept).not.toContain(code);
      }

      await expect(mailOf(tenant)).resolves.toMatchObject({
        status: "sent",
        sealed: false,
      });
    });

    it("writes to the records of the check and the gateway only", async () => {
      const { ada } = homes.home();

      await expect(
        homes.tablesThatGrow(async () => {
          await start(ada, newMailbox());
        }),
      ).resolves.toStrictEqual([
        "private.mail_frozen_messages",
        "private.reply_destinations",
        "private.reply_mailbox_checks",
        "public.audit_logs",
        "public.email_send_logs",
      ]);
    });

    it("keeps the mailbox and its label in every answer, and never the code", async () => {
      const home = homes.home();
      const { ada } = home;
      const mailbox = newMailbox();
      await start(ada, mailbox, { label: LABEL });

      const check = await checkOf(home);

      expect(check).toMatchObject({
        label: LABEL,
        mailbox,
        state: "open",
        mail: "sent",
        reason: null,
      });
      expect(JSON.stringify(check)).not.toContain("ASYM");
    });

    it("leaves with the schedule when the first try breaks, and the note names no address", async () => {
      const { ada } = homes.home();
      const mailbox = newMailbox();
      const requestId = randomUUID();
      const noted = vi.spyOn(console, "warn").mockReturnValue(undefined);

      const deliver = () =>
        Promise.reject(new Error(`No connection for ${mailbox}`));

      await expect(
        start({ ports: { ...ada.ports, deliver } }, mailbox, { requestId }),
      ).resolves.toStrictEqual({ outcome: "started", checkId: requestId });

      const notes = JSON.stringify(noted.mock.calls);
      noted.mockRestore();

      expect(notes).toContain("The mail schedule will send this check mail");
      expect(notes).not.toContain(mailbox);
      expect(calls).toStrictEqual([]);
      await expect(schedule()).resolves.toMatchObject({ sent: 1 });
      expect(calls).toHaveLength(1);
    });

    describe("does not leave", () => {
      it.each([
        [
          "after the person lost the right to manage replies",
          "starter_inactive",
          async ({ ada }: Home) =>
            await db.query(
              "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
              [ada.assignment],
            ),
        ],
        [
          "after the organization was suspended",
          "organization_inactive",
          async ({ tenant }: Home) =>
            await db.query(
              "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
              [tenant],
            ),
        ],
      ])("%s", async (_name, code, change) => {
        const home = homes.home();
        await start(holdBack(home.ada), newMailbox());
        await change(home);

        await schedule();

        expect(calls).toStrictEqual([]);
        await expect(mailOf(home.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: code,
          sealed: false,
        });
        await expect(checkOf(home)).rejects.toMatchObject({ code: "42501" });
      });

      it.each([
        [
          "once mail to the address arrives in Asym",
          "address_received_here",
          "Mail to this address arrives in Asym now.",
          async ({ tenant }: Home, mailbox: string) => {
            await homes.receiveAt(tenant, mailbox);
          },
        ],
        [
          "after its code ran out",
          "code_ended",
          "It took too long to send.",
          async ({ tenant }: Home) => {
            await later(tenant, 15);
          },
        ],
        [
          "after the organization changed its email connection",
          "sender_changed",
          "Your organization’s email settings changed.",
          async ({ tenant }: Home) =>
            await db.query(
              "UPDATE public.tenant_email_settings SET resend_api_key_encrypted = 'v1:other' WHERE tenant_id = $1",
              [tenant],
            ),
        ],
      ])("%s", async (_name, code, reason, change) => {
        const home = homes.home();
        const mailbox = newMailbox();
        await start(holdBack(home.ada), mailbox);
        await change(home, mailbox);

        await schedule();

        expect(calls).toStrictEqual([]);
        await expect(mailOf(home.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: code,
          sealed: false,
        });
        await expect(checkOf(home)).resolves.toMatchObject({
          mail: "not_sent",
          reason,
        });
        await expect(proofs(home.tenant)).resolves.toStrictEqual([]);
      });

      it("to an address that the organization no longer writes to", async () => {
        const home = homes.home();
        const mailbox = newMailbox();
        await db.query(
          `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
           VALUES ($1, public.mail_suppression_key($2), 'bounce', 'resend_event')`,
          [home.tenant, mailbox],
        );

        await start(home.ada, mailbox, { label: LABEL });

        expect(calls).toStrictEqual([]);
        await expect(checkOf(home)).resolves.toMatchObject({
          label: LABEL,
          mailbox,
          mail: "not_sent",
          reason: "Your organization doesn’t write to this address.",
        });
      });
    });

    it("ends a request whose ground is gone before the mail is written", async () => {
      const { ada, tenant } = homes.home();

      const session = andThen(ada.call, async () => {
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
          [ada.assignment],
        );
      });

      await expect(
        start({ ports: { ...ada.ports, session } }, newMailbox()),
      ).rejects.toMatchObject({ status: 409, code: "ended" });

      expect(calls).toStrictEqual([]);
      await expect(
        countOf("public.email_send_logs WHERE tenant_id = $1", [tenant]),
      ).resolves.toBe(0);
    });

    describe("tells what became of it", () => {
      it("when the email service refuses it", async () => {
        const home = homes.home();
        const mailbox = newMailbox();
        steps.push(
          Response.json(
            {
              statusCode: 422,
              name: "invalid_from_address",
              message: `No mail to ${mailbox}`,
            },
            { status: 422 },
          ),
        );

        await start(home.ada, mailbox, { label: LABEL });

        await expect(checkOf(home)).resolves.toMatchObject({
          label: LABEL,
          mailbox,
          state: "open",
          mail: "not_sent",
          reason: "The email service didn’t take the email.",
        });
        await expect(schedule()).resolves.toMatchObject({ called: 0 });
        expect(calls).toHaveLength(1);
      });

      it("when nobody knows whether it left, and asks again only for the same mail", async () => {
        const home = homes.home();
        const { ada } = home;
        steps.push(new TypeError("fetch failed"));

        const checkId = randomUUID();
        await start(ada, newMailbox(), { requestId: checkId });

        await expect(checkOf(home)).resolves.toMatchObject({
          mail: "unknown",
          reason: null,
        });

        await schedule(11);

        expect(calls).toHaveLength(2);
        expect(calls[1]).toStrictEqual(calls[0]);
        await expect(checkOf(home)).resolves.toMatchObject({ mail: "sent" });
        await expect(
          confirm(ada, checkId, codeIn(calls[0])),
        ).resolves.toStrictEqual({ outcome: "confirmed" });
      });

      it("when it comes back, and then its code proves nothing", async () => {
        const home = homes.home();
        const mailbox = newMailbox();
        const checkId = randomUUID();
        await start(home.ada, mailbox, { label: LABEL, requestId: checkId });

        await homes.comesBack(home.tenant, "reply_mailbox_check");

        await expect(checkOf(home)).resolves.toMatchObject({
          label: LABEL,
          mailbox,
          mail: "returned",
          reason: "The mailbox didn’t accept the email.",
        });
        await expect(
          confirm(home.ada, checkId, codeIn(calls[0])),
        ).resolves.toStrictEqual({ outcome: "ended" });
        await expect(proofs(home.tenant)).resolves.toStrictEqual([]);
      });
    });

    describe("is written once", () => {
      const outcomeUnknown = { safeOutcome: { code: "unconfirmed" } };

      const settled = async ({ ada, tenant }: Home, checkId: string) => {
        expect(calls).toHaveLength(1);
        await expect(
          countOf("public.email_send_logs WHERE tenant_id = $1", [tenant]),
        ).resolves.toBe(1);
        await expect(
          confirm(ada, checkId, codeIn(calls[0])),
        ).resolves.toStrictEqual({ outcome: "confirmed" });
      };

      it.each([
        [
          "the answer to the request was lost",
          ({ ada }: Home) => ({ ...ada.ports, session: answersLost(ada.call) }),
          0,
        ],
        [
          "the answer of the server was lost",
          ({ ada }: Home) => ({
            ...ada.ports,
            ...serverOver(answersLost(server.rpc)),
          }),
          0,
        ],
        [
          "the server could not be reached",
          ({ ada }: Home) => ({ ...ada.ports, ...serverOver(unreachable) }),
          0,
        ],
      ])(
        "when the same request comes again after %s",
        async (_name, portsOf, sent) => {
          const home = homes.home();
          const mailbox = newMailbox();
          const requestId = randomUUID();

          await expect(
            start({ ports: portsOf(home) }, mailbox, { requestId }),
          ).rejects.toMatchObject(outcomeUnknown);
          expect(calls).toHaveLength(sent);

          await expect(
            start(home.ada, mailbox, { requestId }),
          ).resolves.toStrictEqual({ outcome: "started", checkId: requestId });
          await settled(home, requestId);
        },
      );

      it("when the same request comes twice at the same time or again later", async () => {
        const home = homes.home();
        const mailbox = newMailbox();
        const requestId = randomUUID();
        const again = () => start(home.ada, mailbox, { requestId });

        await expect(Promise.all([again(), again()])).resolves.toStrictEqual([
          { outcome: "started", checkId: requestId },
          { outcome: "started", checkId: requestId },
        ]);
        await expect(again()).resolves.toStrictEqual({
          outcome: "started",
          checkId: requestId,
        });
        await settled(home, requestId);
      });
    });
  },
);
