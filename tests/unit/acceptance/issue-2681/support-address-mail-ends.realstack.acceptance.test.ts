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
import { dispatchClient } from "./wp8b-3-inbound-transport";
import { ADMIN_URL, IN_MIGRATE_JOB, serviceClient } from "./wp8b-3-p3-harness";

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

    const expired = {
      status: "kept",
      reason:
        "The message expired 14 days after first receipt. Support can no longer take it in.",
    };

    const take = (mail: string) =>
      rowsOf("SELECT public.support_take_inbound_mail($1, $2) AS answer", [
        desk.tenant,
        mail,
      ]);

    async function whileLocked(
      lock: string,
      id: string,
      work: () => Promise<void>,
    ) {
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        await holder.query("BEGIN");
        await holder.query(lock, [id]);
        await db.query("SET statement_timeout = '2s'");
        await work();
      } finally {
        await holder.end();
        await db.query("RESET statement_timeout");
      }
    }

    async function staysStopped(mail: string) {
      const stored = () =>
        rowsOf(
          "SELECT * FROM private.support_address_mail WHERE inbound_email_id = $1",
          [mail],
        );

      const stopped = await stored();
      expect(stopped).toMatchObject([{ tries: 5, reason: "not_delivered" }]);

      const kept = [
        { answer: { outcome: "kept", state: "held", reason: "not_delivered" } },
      ];

      await expect(take(mail)).resolves.toStrictEqual(kept);
      await db.query(
        "UPDATE public.email_inbound_messages SET subject = 'Short' WHERE id = $1",
        [mail],
      );
      await expect(take(mail)).resolves.toStrictEqual(kept);
      await expect(route(mail)).resolves.toMatchObject({ status: "kept" });
      await expect(stored()).resolves.toStrictEqual(stopped);
      await expect(inboxOf(mail)).resolves.toStrictEqual([]);
    }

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
        ["no sender", "unknown@example.invalid"],
        ["an empty pair of brackets", "<>"],
        ["a name without an address", "Jane Doe <jane>"],
        ["an address only in the name", '"jane@writer.example" <jane>'],
        ["two senders", "a@writer.example, Jane <jane@writer.example>"],
        [
          "the same sender twice",
          "Jane <jane@writer.example>, <jane@writer.example>",
        ],
        ["a line break", "Jane\r\n <jane@writer.example>"],
        ["a direction mark", "Jane\u200F <jane@writer.example>"],
        ["a direction override", "Jane\u202E <jane@writer.example>"],
        ["the placeholder", "Unknown <Unknown@Example.Invalid>"],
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
            name: from === "unknown@example.invalid" ? null : from,
            person: null,
            author: from === "unknown@example.invalid" ? "No name given" : from,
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

      it.each([
        "Jane Doe <jane@writer.example>",
        '"Doe, Jane" <jane@writer.example>',
        "=?UTF-8?Q?Jane_Doe?= <jane@writer.example>",
      ])("can reply to the single mailbox in %s", async (from) => {
        await getsAnInbox();
        const mail = await arrives({ at: address(), from, replyTo: [] });

        await expect(route(mail)).resolves.toMatchObject({ status: "routed" });
        await expect(
          rowsOf(
            "SELECT a.email, a.problem FROM private.support_response_address($1, $2) AS a",
            [desk.tenant, mail],
          ),
        ).resolves.toStrictEqual([
          { email: "jane@writer.example", problem: null },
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
      async function missesSettingsLock(mail: string) {
        await whileLocked(
          "SELECT pg_advisory_xact_lock(hashtextextended('support_settings:' || $1::text, 0))",
          desk.tenant,
          async () => {
            await db.query("SET lock_timeout = '50ms'");

            try {
              for (let n = 0; n < 5; n += 1) {
                await expect(take(mail)).rejects.toMatchObject({
                  code: "55P03",
                });
              }
            } finally {
              await db.query("RESET lock_timeout");
            }
          },
        );
      }

      it("empties only unclaimed signed mail after five missed locks", async () => {
        const mail = await arrives({ at: address() });
        const older = await arrives();
        const pending = await arrives();
        const delivered = await arrives({ to: [address()] });
        await getsAnInbox();
        await route(delivered);
        await expect(inboxOf(delivered)).resolves.toHaveLength(1);
        await db.query(
          "INSERT INTO public.support_inbound_routing_reviews (tenant_id, inbound_email_id, reason) VALUES ($1,$2,'ambiguous')",
          [desk.tenant, pending],
        );
        await db.query(
          "UPDATE public.email_inbound_messages SET received_via_connection = id <> $1 WHERE id = ANY($2)",
          [older, [mail, older, pending, delivered]],
        );
        await owners.evidence(desk.tenant, pending, { address: address() });
        await owners.evidence(desk.tenant, delivered, { address: address() });
        await db.query("BEGIN");

        try {
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            `INSERT INTO private.mail_receiving_arrivals
               (tenant_id, inbound_email_id, generation, secret_id)
             SELECT $1, unnest($2::uuid[]), 1, gen_random_uuid()`,
            [desk.tenant, [mail, pending, delivered]],
          );
          await db.query("COMMIT");
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }

        await missesSettingsLock(mail);
        await expect(keptOf(mail)).resolves.toBeUndefined();
        await db.query(
          "UPDATE public.email_inbound_messages SET received_at = now() - interval '337 hours' WHERE id = ANY($1)",
          [[mail, older, pending, delivered]],
        );
        await expect(expireSupportMail(worker)).resolves.toBe(1);
        await expect(keptOf(mail)).resolves.toMatchObject({
          state: "expired",
          emptied: true,
          text: null,
        });
        await expect(
          rowsOf(
            "SELECT count(*)::integer AS intact FROM public.email_inbound_messages WHERE id = ANY($1) AND parsed_text IS NOT NULL",
            [[older, pending, delivered]],
          ),
        ).resolves.toEqual([{ intact: 3 }]);
      });

      it("does not spend a try waiting for the settings lock", async () => {
        const mail = await waits();
        await getsAnInbox();
        await missesSettingsLock(mail);
        await expect(
          rowsOf(
            "SELECT tries FROM private.support_address_mail WHERE inbound_email_id = $1",
            [mail],
          ),
        ).resolves.toStrictEqual([{ tries: 0 }]);
        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          delivered: 1,
        });
      });

      it.each([
        "55P03",
        "40P01",
        "40001",
        "57014",
        "08006",
        "53100",
        "53200",
        "58030",
      ])(
        "passes through %s during delivery without spending a try",
        async (code) => {
          const mail = await waits();
          await getsAnInbox();
          await db.query("BEGIN");

          try {
            await db.query(`CREATE FUNCTION pg_temp.interrupt_delivery() RETURNS trigger LANGUAGE plpgsql AS
               $$ BEGIN RAISE EXCEPTION 'interrupted' USING ERRCODE = '${code}'; END $$;
               CREATE TRIGGER interrupt_delivery BEFORE INSERT ON public.support_messages
               FOR EACH ROW EXECUTE FUNCTION pg_temp.interrupt_delivery()`);
            await expect(take(mail)).rejects.toMatchObject({ code });
          } finally {
            await db.query("ROLLBACK");
          }

          await expect(route(mail)).resolves.toMatchObject({
            status: "routed",
          });
        },
      );

      it("is tried five times, then stops and tells an administrator", async () => {
        const mail = await waits({ subject: UNDELIVERABLE });
        await getsAnInbox();

        await expect(runs(6)).resolves.toStrictEqual([1, 1, 1, 1, 1, 0]);
        await staysStopped(mail);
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

      it("stops retrying a failed delivery at the original limit", async () => {
        const mail = await waits({ subject: UNDELIVERABLE });
        await getsAnInbox();
        await expect(runs(1)).resolves.toStrictEqual([1]);
        await agedBy(337, mail);
        await expect(route(mail)).resolves.toMatchObject(expired);
        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          asked: 0,
        });
        await expect(expireSupportMail(worker)).resolves.toBe(1);
      });

      it("rechecks the cutoff after selection and before placement", async () => {
        const mail = await waits();
        await getsAnInbox();
        await expect(
          rowsOf("SELECT public.support_mail_due(100, NULL) AS due"),
        ).resolves.toStrictEqual([
          { due: [{ tenantId: desk.tenant, inboundEmailId: mail }] },
        ]);
        await agedBy(336, mail);
        await expect(take(mail)).resolves.toMatchObject([
          { answer: { outcome: "kept", state: "expired" } },
        ]);
        await expect(route(mail)).resolves.toMatchObject(expired);
        await expect(inboxOf(mail)).resolves.toStrictEqual([]);
        await expect(expireSupportMail(worker)).resolves.toBe(1);
      });

      it("rolls back delivery if the cutoff passes before commit", async () => {
        const mail = await waits();
        await getsAnInbox();
        await db.query("BEGIN");

        try {
          await db.query(
            "UPDATE private.support_address_mail SET expires_at = clock_timestamp() + interval '1 second' WHERE inbound_email_id = $1",
            [mail],
          );
          await expect(take(mail)).resolves.toMatchObject([
            { answer: { outcome: "routed" } },
          ]);
          await db.query(
            "SELECT pg_sleep_until(expires_at) FROM private.support_address_mail WHERE inbound_email_id = $1",
            [mail],
          );
          await expect(db.query("COMMIT")).rejects.toMatchObject({
            code: "40001",
          });
        } finally {
          await db.query("ROLLBACK");
        }

        await expect(inboxOf(mail)).resolves.toStrictEqual([]);
        await agedBy(336, mail);
        await expect(expireSupportMail(worker)).resolves.toBe(1);
      });

      it("keeps a late first delivery out even with a working inbox at the provider receipt cutoff", async () => {
        await getsAnInbox();

        const mail = await arrives({
          at: address(),
          received: new Date(Date.now() - 336 * 3_600_000),
        });

        await expect(route(mail)).resolves.toMatchObject(expired);
        await expect(inboxOf(mail)).resolves.toStrictEqual([]);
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
          received: new Date(Date.now() - 4 * 3_600_000),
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
        await staysStopped(mail);
        await expect(keptOf(mail)).resolves.toMatchObject({
          state: "held",
          reason: "not_delivered",
        });
        await agedBy(331, mail);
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

      it("ends at the original limit when its text never comes back", async () => {
        const mail = await waits();
        await getsAnInbox();
        await db.query(
          "UPDATE public.email_inbound_messages SET body_retrieval_status = 'failed' WHERE id = $1",
          [mail],
        );

        await agedBy(337, mail);
        await expect(runs(1)).resolves.toStrictEqual([0]);

        await expect(expireSupportMail(worker)).resolves.toBe(1);
      });
    });

    describe("much mail at once", () => {
      it("offers a newer message first after four older ones use up the run", async () => {
        const messages = [];

        for (let n = 0; n < 5; n += 1) {
          desk = await newDesk(n.toString());
          domain = `${randomUUID().slice(0, 8)}.harbor.example`;
          await owners.connects(desk.tenant, {
            domains: { [domain]: "ready" },
          });
          messages.push(
            await waits({ received: new Date(Date.now() - (5 - n) * 60_000) }),
          );
          await getsAnInbox();
        }

        const first = async () =>
          (
            await rowsOf(
              "SELECT public.support_mail_due(100, NULL) -> 0 ->> 'inboundEmailId' AS id",
            )
          )[0]?.id;

        await expect(first()).resolves.toBe(messages[0]);
        await expect(first()).resolves.toBe(messages[4]);
        await releaseDueSupportMail(worker);
      });

      it("saves the turn of an address whose message did not fit", async () => {
        const one = await waits({ received: new Date(Date.now() - 60_000) });
        const other = `second@${domain}`;
        const two = await waits({ at: other });
        await getsAnInbox();
        await savedRoute("recipient", other, desk.inbox);

        const first = async () =>
          (
            await rowsOf(
              "SELECT public.support_mail_due(1, NULL) -> 0 ->> 'inboundEmailId' AS id",
            )
          )[0]?.id;

        await expect(first()).resolves.toBe(one);
        await expect(first()).resolves.toBe(two);
        await releaseDueSupportMail(worker);
      });

      it("stops at the time limit even when there are more empty pages", async () => {
        const started = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(started);

        const page = vi
          .fn<ReturnType<typeof serviceClient>["rpc"]>()
          .mockRejectedValue(new Error("Another page after the deadline"))
          .mockImplementationOnce(async () => {
            clock.mockReturnValue(started + 30_000);

            return {
              data: { messages: [], next: new Date(started).toISOString() },
              error: null,
            };
          });

        const client = dispatchClient({
          ...serviceClient(ADMIN_URL),
          rpc: page,
        });

        await expect(releaseDueSupportMail(client)).resolves.toEqual({
          asked: 0,
          delivered: 0,
          failed: 0,
          finished: false,
        });
        expect(page).toHaveBeenCalledOnce();
      });

      it.each(["organizations", "addresses"])(
        "delivers on the third call behind 450 pending %s",
        async (group) => {
          const mail = await waits();
          await getsAnInbox();
          await db.query("BEGIN");

          try {
            await db.query("SET LOCAL track_functions = 'all'");
            await db.query(
              `CREATE TEMP TABLE pending ON COMMIT DROP AS
                 SELECT CASE WHEN $1 THEN ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid
                             ELSE $2::uuid END AS tenant_id,
                        gen_random_uuid() AS id, 'pending-' || n AS inbox, 'a' || n || '@pending.example' AS address
                   FROM generate_series(1, 450) AS n`,
              [group === "organizations", desk.tenant],
            );
            await db.query(`
              INSERT INTO public.tenants (id, name, slug)
                SELECT DISTINCT tenant_id, 'Pending', tenant_id::text FROM pending ON CONFLICT DO NOTHING;
              INSERT INTO public.support_inboxes (tenant_id, id, name)
                SELECT tenant_id, inbox, inbox FROM pending;
              INSERT INTO private.support_address_setups
                (tenant_id, id, inbox_id, path, new_address, receiving_address, address_policy, connection_id)
                SELECT tenant_id, id, inbox, 'new', address, address, 'mailbox/1', id FROM pending;
              INSERT INTO private.support_address_targets
                (tenant_id, address, setup_id, connection_id, public_address, address_policy)
                SELECT tenant_id, address, id, id, address, 'mailbox/1' FROM pending;
              INSERT INTO public.email_inbound_messages
                (tenant_id, id, resend_email_id, from_email, to_recipients, body_retrieval_status, parsed_text)
                SELECT tenant_id, id, id::text, 'sender@writer.example', ARRAY[address], 'available', 'Hello' FROM pending;
              INSERT INTO private.support_address_mail
                (tenant_id, inbound_email_id, state, reason, receiving_address, setup_id, received_at, receipt, expires_at, taken_at)
                SELECT tenant_id, id, 'held', 'in_setup', address, id, now() - interval '1 hour', 'provider',
                       now() + interval '335 hours', now() - interval '1 hour' FROM pending`);

            await db.query("SAVEPOINT before_turns");

            const due = () =>
              rowsOf("SELECT public.support_mail_due(100, NULL) AS due");

            await expect(due()).resolves.toStrictEqual([{ due: [] }]);
            await expect(due()).resolves.toStrictEqual([{ due: [] }]);
            await expect(due()).resolves.toStrictEqual([
              { due: [{ tenantId: desk.tenant, inboundEmailId: mail }] },
            ]);
            await expect(
              rowsOf(
                "SELECT calls::int FROM pg_stat_xact_user_functions WHERE funcname = 'support_address_inbox'",
              ),
            ).resolves.toMatchObject([{ calls: 600 }]);
            await db.query("ROLLBACK TO before_turns");
            const service = serviceClient(ADMIN_URL);

            const inTransaction = dispatchClient({
              ...service,
              rpc: async (name, params) => {
                const args = readRow(params);

                if (name === "support_mail_page") {
                  const [row] = await rowsOf(
                    "SELECT public.support_mail_page($1, $2, $3) AS due",
                    [args.p_limit, args.p_asked, args.p_since],
                  );

                  return { data: row?.due ?? null, error: null };
                }

                if (
                  name === "support_take_inbound_mail" &&
                  args.p_inbound_email_id === mail
                ) {
                  return {
                    data: (await take(mail))[0]?.answer ?? null,
                    error: null,
                  };
                }

                return await service.rpc(name, args);
              },
            });

            await expect(
              releaseDueSupportMail(inTransaction),
            ).resolves.toMatchObject({
              delivered: 1,
              asked: 1,
              finished: true,
            });
            await expect(inboxOf(mail)).resolves.toMatchObject([
              { inbox: desk.inbox },
            ]);
          } finally {
            await db.query("ROLLBACK");
            await route(mail);
          }
        },
      );

      it("expires the other messages while a custody row is locked", async () => {
        const locked = await waits();
        const next = await waits();
        await agedBy(400, locked);
        await agedBy(337, next);
        await whileLocked(
          "SELECT FROM private.support_address_mail WHERE inbound_email_id = $1 FOR UPDATE",
          locked,
          async () => {
            await expect(
              rowsOf("SELECT public.expire_support_mail(1000) AS ended"),
            ).resolves.toStrictEqual([{ ended: 1 }]);
            await expect(keptOf(locked)).resolves.toMatchObject({
              emptied: false,
            });
            await expect(keptOf(next)).resolves.toMatchObject({
              emptied: true,
            });
          },
        );
        await expect(expireSupportMail(worker)).resolves.toBe(1);
      });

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
