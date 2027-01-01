import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  expireSupportMail,
  readHeldSupportMail,
  releaseDueSupportMail,
} from "../../../../packages/api/src/admin/support-hub/address-mail";
import { readRow } from "../../../fixtures/pg-results";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { addressSetups, loadAddressSetup } from "./support-address-harness";
import type { AddressSetupService } from "./support-address-harness";
import { addressMail, UNDELIVERABLE } from "./support-address-mail-harness";
import { addressOwners } from "./support-address-owners";
import type { AddressOwners } from "./support-address-owners";
import { supportDesks } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 every received message comes to an end",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { tenants, users, newDesk } = supportDesks(db);

    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let domain: string;

    const { rowsOf, namedInbox, save, register } = addressSetups(
      db,
      () => guide,
    );

    const { worker, arrives, route, inboxOf, reviewsOf, savedRoute } =
      addressMail(db, () => ({ owners, tenant: desk.tenant, domain }));

    const address = () => `care@${domain}`;
    const getsAnInbox = () => savedRoute("recipient", address(), desk.inbox);

    async function waits(mail: Parameters<typeof arrives>[0] = {}) {
      const id = await arrives({ at: address(), ...mail });
      await route(id);

      return id;
    }

    async function keptOf(mail: string) {
      const [row] = await rowsOf(
        `SELECT c.state, c.reason, c.emptied_at IS NOT NULL AS emptied, e.parsed_text AS text
           FROM private.support_address_mail AS c
           JOIN public.email_inbound_messages AS e ON e.id = c.inbound_email_id
          WHERE c.inbound_email_id = $1`,
        [mail],
      );

      return row;
    }

    const agedBy = (hours: number, mail: string) =>
      db.query(
        `UPDATE private.support_address_mail
            SET expires_at = expires_at - make_interval(hours => $2) WHERE inbound_email_id = $1`,
        [mail, hours],
      );

    async function runs(count: number) {
      const failures: number[] = [];

      for (let run = 0; run < count; run += 1) {
        failures.push((await releaseDueSupportMail(worker)).failed);
      }

      return failures;
    }

    beforeAll(async () => {
      await db.connect();
      owners = await addressOwners(db);
      guide = await loadAddressSetup("true");
    });

    beforeEach(async () => {
      vi.spyOn(console, "warn").mockReturnValue();
      desk = await newDesk("A");
      domain = `${randomUUID().slice(0, 8)}.harbor.example`;
      await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    afterAll(async () => {
      try {
        await db.query(
          "DELETE FROM private.support_address_mail WHERE tenant_id = ANY ($1)",
          [tenants],
        );
        await removeTenantsAndLogins(db, { tenants, users });
        await owners.leave();
      } finally {
        await db.end();
      }
    }, 300_000);

    describe("mail whose sender is no address", () => {
      it.each([
        ["a word", "nobody"],
        ["an empty pair of brackets", "<>"],
        ["a name without an address", "Jane Doe <jane>"],
        ["more than an address can hold", `${"j".repeat(9000)}@writer.example`],
      ])("reaches the inbox with %s as its sender", async (_title, from) => {
        const mail = await waits({ from, replyTo: ["jane@writer.example"] });
        await getsAnInbox();

        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          delivered: 1,
          failed: 0,
        });
        await expect(
          rowsOf(
            `SELECT c.inbox_id AS inbox, c.external_contact_email AS email, c.external_contact_name AS name,
                    c.contact_ref AS person, m.author ->> 'name' AS author
               FROM public.support_messages AS m
               JOIN public.support_conversations AS c ON c.tenant_id = m.tenant_id AND c.id = m.conversation_id
              WHERE m.inbound_email_id = $1`,
            [mail],
          ),
        ).resolves.toStrictEqual([
          {
            inbox: desk.inbox,
            email: "unknown@example.invalid",
            name: from,
            person: null,
            author: from,
          },
        ]);
        await expect(
          rowsOf(
            "SELECT a.email, a.problem FROM private.support_response_address($1, $2) AS a",
            [desk.tenant, mail],
          ),
        ).resolves.toStrictEqual([
          { email: null, problem: "sender_unreadable" },
        ]);
      });

      it("reaches it the older way too", async () => {
        const mail = await arrives({ from: "nobody", to: [address()] });
        await getsAnInbox();

        await expect(route(mail)).resolves.toMatchObject({ status: "routed" });
        await expect(inboxOf(mail)).resolves.toMatchObject([
          { inbox: desk.inbox },
        ]);
      });
    });

    describe("mail that cannot be delivered", () => {
      it("is tried five times, then stops and tells an administrator", async () => {
        const mail = await waits({ subject: UNDELIVERABLE });
        await getsAnInbox();

        await expect(runs(6)).resolves.toStrictEqual([1, 1, 1, 1, 1, 0]);
        await expect(keptOf(mail)).resolves.toMatchObject({
          state: "held",
          reason: "not_delivered",
          emptied: false,
        });
        await expect(
          readHeldSupportMail(desk.admin.ports),
        ).resolves.toMatchObject({
          places: [{ reason: "not_delivered", count: 1 }],
        });

        await agedBy(337, mail);
        await expect(expireSupportMail(worker)).resolves.toBe(1);
        await expect(keptOf(mail)).resolves.toStrictEqual({
          state: "expired",
          reason: "not_delivered",
          emptied: true,
          text: null,
        });
      });

      it("counts from its first delivery on", async () => {
        await getsAnInbox();

        const mail = await arrives({
          at: address(),
          subject: UNDELIVERABLE,
        });

        await expect(route(mail)).resolves.toMatchObject({
          status: "kept",
          problem: "54000",
        });
        await expect(keptOf(mail)).resolves.toMatchObject({
          state: "waiting",
          reason: "delivery_failed",
        });
        await expect(runs(5)).resolves.toStrictEqual([1, 1, 1, 1, 0]);
      });

      it("keeps its text for all five tries, also when its 14 days are over", async () => {
        const mail = await waits({ subject: UNDELIVERABLE });
        await getsAnInbox();
        await agedBy(337, mail);

        await runs(4);
        await expect(expireSupportMail(worker)).resolves.toBe(0);
        await runs(1);
        await expect(expireSupportMail(worker)).resolves.toBe(1);
      });

      it("arrives when the cause is gone before the fifth try", async () => {
        const mail = await waits({ subject: UNDELIVERABLE });
        await getsAnInbox();
        await runs(2);
        await db.query(
          "UPDATE public.email_inbound_messages SET subject = 'Short' WHERE id = $1",
          [mail],
        );

        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          delivered: 1,
        });
        await expect(keptOf(mail)).resolves.toMatchObject({
          state: "delivered",
        });
      });

      it("leaves the review after five tries when it came the older way", async () => {
        const inbox = await namedInbox(desk.tenant, "Donor Care");
        await register(
          desk.admin,
          await save(desk.admin, {
            path: "new",
            inboxId: inbox,
            publicAddress: address(),
          }),
        );
        const older = `old@${domain}`;

        const mail = await arrives({
          to: [address(), older],
          subject: UNDELIVERABLE,
        });

        await route(mail);
        await expect(reviewsOf(mail)).resolves.toMatchObject([
          { status: "pending", reason: "address_in_setup" },
        ]);
        await savedRoute("recipient", older, desk.inbox);

        await expect(runs(6)).resolves.toStrictEqual([1, 1, 1, 1, 1, 0]);
        await expect(reviewsOf(mail)).resolves.toMatchObject([
          { status: "dismissed" },
        ]);
        await expect(keptOf(mail)).resolves.toMatchObject({
          state: "held",
          reason: "not_delivered",
        });
        await agedBy(335, mail);
        await expect(expireSupportMail(worker)).resolves.toBe(0);
        await agedBy(2, mail);
        await expect(expireSupportMail(worker)).resolves.toBe(1);
      });

      it("still fails as before when no setup has to do with it", async () => {
        await savedRoute("recipient", address(), desk.inbox);

        const mail = await arrives({
          to: [address()],
          subject: UNDELIVERABLE,
        });

        await expect(route(mail)).rejects.toThrow(/tsvector/u);
        await expect(keptOf(mail)).resolves.toBeUndefined();
      });

      it("ends 14 days later when its text never comes back", async () => {
        const mail = await waits();
        await getsAnInbox();
        await db.query(
          "UPDATE public.email_inbound_messages SET body_retrieval_status = 'failed' WHERE id = $1",
          [mail],
        );

        await agedBy(337, mail);
        await expect(runs(1)).resolves.toStrictEqual([0]);
        await expect(expireSupportMail(worker)).resolves.toBe(0);
        await agedBy(336, mail);
        await expect(expireSupportMail(worker)).resolves.toBe(1);
      });
    });

    describe("much mail at once", () => {
      it("takes one message of each organization in turn", async () => {
        const many = [await waits(), await waits(), await waits()];
        await getsAnInbox();
        const first = desk.tenant;
        desk = await newDesk("B");
        domain = `${randomUUID().slice(0, 8)}.harbor.example`;
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const one = await waits();
        await getsAnInbox();

        const [row] = await rowsOf(
          "SELECT public.support_mail_due(2, NULL) AS due",
        );

        expect(row?.due).toStrictEqual([
          { tenantId: first, inboundEmailId: many[0] },
          { tenantId: desk.tenant, inboundEmailId: one },
        ]);

        await releaseDueSupportMail(worker, { pageSize: 2 });
        await expect(inboxOf(one)).resolves.toHaveLength(1);
      });

      it("empties the others when one message cannot be emptied", async () => {
        const [stuck, next] = [await waits(), await waits()];
        await agedBy(400, stuck);
        await agedBy(337, next);
        await db.query("BEGIN");

        try {
          await db.query(
            `CREATE FUNCTION pg_temp.refuse() RETURNS trigger LANGUAGE plpgsql AS
               $$ BEGIN RAISE EXCEPTION 'refused'; END $$`,
          );
          await db.query(
            `CREATE TRIGGER a_refuse BEFORE UPDATE ON public.email_inbound_messages
               FOR EACH ROW WHEN (OLD.id = '${stuck}') EXECUTE FUNCTION pg_temp.refuse()`,
          );

          const answer = readRow(
            (await db.query("SELECT public.expire_support_mail(1000) AS ended"))
              .rows[0],
          );

          expect(answer).toStrictEqual({ ended: 1 });
          await expect(keptOf(next)).resolves.toMatchObject({ emptied: true });
          await expect(keptOf(stuck)).resolves.toMatchObject({
            emptied: false,
          });
        } finally {
          await db.query("ROLLBACK");
        }
      });
    });
  },
);
