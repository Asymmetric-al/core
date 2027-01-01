import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migrationBody,
} from "../issue-2674/harness";
import {
  actAs,
  askCheck,
  askDomain,
  asServer,
  attempt,
  changeReceiving,
  checkReceiving,
  clearCaller,
  connectSender,
  domainItem,
  domainOf,
  ENVIRONMENT,
  idOf,
  insertPeople,
  inTransaction,
  letTimePass,
  MAIL_SERVER,
  makeReady,
  newIds,
  qualify,
  receivingStatus,
  recordCheck,
  recordDomain,
  saveKey,
  sendMail,
  serverOk,
} from "./receiving-harness";
import type { Ids, Person } from "./receiving-harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { SUPPORT_ADDRESSES_NEWEST_FIRST } from "./support-address-migrations";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const NAME = "20270357366824_al1806_receiving_mail";

const MIGRATION = `supabase/migrations/${NAME}.sql`;

const ROLLBACK = `supabase/migrations/rollback_${NAME}.sql`;

const TABLES = ["mail_receiving_arrivals", "mail_receiving_origins"];

const REFUSED = "42501";

const INVALID = "22023";

const REFUSED_BY_TABLE = "23514";

const CLOSED = { outcome: "closed" };

const OLDER_PATH = { outcome: "older_path" };

const WAITING = "inbound_receiving_waiting";

const KEY_GONE = "inbound_receiving_key_gone";

const someText: unknown = expect.any(String);

const hoursAgo = (time: unknown) =>
  Math.round((Date.now() - Date.parse(readText(time))) / 3_600_000);

const own = (id: Ids, name = "help") => `${name}@in.${domainOf(id.TA)}`;

const today = (id: Ids, name = "help") => `${name}@${domainOf(id.TA)}`;

const mailTo = (to: string[], more: JsonObject = {}) => ({
  resend_email_id: `mail_${randomUUID()}`,
  event_id: `msg_${randomUUID()}`,
  from_email: "Ana <ana@person.example>",
  subject: "A question",
  to_recipients: to,
  cc_recipients: [],
  bcc_recipients: [],
  received_for: [],
  received_at: new Date(Date.now() - 60_000).toISOString(),
  payload: { made: "up" },
  ...more,
});

type Mail = Omit<ReturnType<typeof mailTo>, "event_id"> & {
  event_id: string | null;
};

const foundAgain = (mail: Mail) => ({ ...mail, event_id: null });

const originOf = (address: string | null, more: JsonObject = {}) => ({
  mail_server: address === null ? null : MAIL_SERVER,
  address,
  address_reason: null,
  sender_domain: null,
  sender_reason: "source_unqualified",
  ...more,
});

const NOT_READ = originOf(null, {
  address_reason: "not_read",
  sender_reason: "not_read",
});

describe.skipIf(!ADMIN_URL)(
  "AL-1806: mail that comes in through an organization's own signed address (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const secretOf = async (
      tenant: unknown,
      purpose: "receiving_key" | "signing_secret" = "signing_secret",
      state = "current",
    ) => {
      const { rows } = await db.query(
        `select id from private.tenant_resend_secret_revisions
          where tenant_id = $1 and purpose = $2 and state = $3 order by created_at desc, id limit 1`,
        [tenant, purpose, state],
      );

      return idOf(rows[0]);
    };

    const addressOf = async (tenant: unknown) => {
      const { rows } = await db.query(
        "select route_id from private.tenant_resend_receiving where tenant_id = $1",
        [tenant],
      );

      return readText(readColumn(rows[0], "route_id"));
    };

    const door = (address: unknown, environment: string | null = ENVIRONMENT) =>
      serverOk(db, "mail_receiving_door", [address, environment]);

    const store = (
      tenant: unknown,
      secret: unknown,
      mail: Mail,
      environment = ENVIRONMENT,
    ) =>
      serverOk(db, "mail_receiving_store", [
        tenant,
        secret,
        environment,
        JSON.stringify(mail),
      ]);

    const takeIn = async (tenant: unknown, mail: Mail) => {
      const answer = await store(tenant, await secretOf(tenant), mail);
      expect(answer).toMatchObject({ outcome: "stored" });

      return idOf(answer);
    };

    const lookUp = async (tenant: unknown, mail: Mail) =>
      await store(
        tenant,
        await secretOf(tenant, "receiving_key"),
        foundAgain(mail),
      );

    const onTodaysPath = (mail: Mail) =>
      serverOk(db, "mail_inbound_store", [
        JSON.stringify({ ...mail, legacy_event_id: null }),
      ]);

    const asGuard = (
      tenant: unknown,
      sql: string,
      values: readonly unknown[],
    ) =>
      attempt(
        db,
        async () => {
          await db.query("set local role tenant_guard");
          await db.query(
            "select set_config('app.current_tenant_id', $1, true)",
            [tenant],
          );
        },
        sql,
        values,
      );

    const evidenceOf = async (
      tenant: unknown,
      inbound: unknown,
      source: "delivery" | "receiving" = "receiving",
    ) => {
      const answer = await asGuard(
        tenant,
        `select * from private.mail_${source}_evidence($1, $2)`,
        [tenant, inbound],
      );

      expect(answer.message).toBe("");
      expect(answer.rows).toHaveLength(1);

      return readRow(answer.rows[0]);
    };

    const readKey = (
      tenant: unknown,
      inbound: unknown,
      environment = ENVIRONMENT,
    ) =>
      serverOk(db, "mail_receiving_read_key", [tenant, inbound, environment]);

    const noteOrigin = async (
      tenant: unknown,
      inbound: unknown,
      origin: ReturnType<typeof originOf>,
      key?: unknown,
    ) =>
      await asServer(db, "mail_receiving_record_origin", [
        tenant,
        inbound,
        key ?? (await secretOf(tenant, "receiving_key")),
        JSON.stringify(origin),
      ]);

    const read = async (
      tenant: unknown,
      inbound: unknown,
      address: string,
      more: JsonObject = {},
    ) => {
      const answer = await noteOrigin(tenant, inbound, originOf(address, more));
      expect(answer.message).toBe("");
      expect(answer.value).toEqual({ outcome: "recorded" });
    };

    const failToReadOriginal = async (tenant: unknown, inbound: unknown) => {
      const answer = await noteOrigin(tenant, inbound, NOT_READ);
      expect(answer.message).toBe("");
      expect(answer.value).toEqual({ outcome: "recorded" });
    };

    const letOriginalsWait = (tenant: unknown, time: string) =>
      db.query(
        "update private.mail_receiving_origins set recorded_at = recorded_at - $2::interval where tenant_id = $1",
        [tenant, time],
      );

    const rowOf = async (inbound: unknown) => {
      const { rows } = await db.query(
        "select * from public.email_inbound_messages where id = $1",
        [inbound],
      );

      return readRow(rows[0]);
    };

    const arrivalsOf = async (inbound: unknown) => {
      const { rows } = await db.query(
        `select a.generation, x.purpose, a.provider_event_id, a.older_domain
           from private.mail_receiving_arrivals as a
           join private.tenant_resend_secret_revisions as x on x.tenant_id = a.tenant_id and x.id = a.secret_id
          where a.inbound_email_id = $1 order by a.generation`,
        [inbound],
      );

      return readRows(rows);
    };

    const holdsOf = async (mail: { resend_email_id: string }) => {
      const { rows } = await db.query(
        `select provider_event_id, event_type, cause from private.mail_event_holds
          where message_id = $1 order by cause, provider_event_id`,
        [mail.resend_email_id],
      );

      return readRows(rows);
    };

    const verifiedAt = async (tenant: unknown) => {
      const { rows } = await db.query(
        "select connection_verified_at::text as at from public.tenant_email_settings where tenant_id = $1",
        [tenant],
      );

      return readColumn(rows[0], "at");
    };

    const setStatus = (tenant: unknown, status: string) =>
      db.query("update public.tenants set status = $2 where id = $1", [
        tenant,
        status,
      ]);

    const disconnect = (tenant: unknown) =>
      db.query(
        "update public.tenant_email_settings set is_connected = false where tenant_id = $1",
        [tenant],
      );

    const withdraw = (...inbound: unknown[]) =>
      db.query(
        "update public.email_inbound_messages set withdrawn_at = clock_timestamp() where id = any($1::uuid[])",
        [inbound],
      );

    const recordBody = async (
      inbound: unknown,
      status: string,
      more: { text?: string; error?: string } = {},
    ) => {
      const row = await rowOf(inbound);

      await expect(
        serverOk(db, "inbound_email_record_body", [
          row.tenant_id,
          inbound,
          status,
          status === "failed" ? null : Number(row.body_retrieval_attempts) + 1,
          more.text ?? null,
          null,
          null,
          null,
          null,
          more.error ?? null,
        ]),
      ).resolves.toEqual({ status, updated: true });
    };

    const waitForKey = async (inbound: unknown) => {
      await recordBody(inbound, "attempt_failed", { error: WAITING });
    };

    const failToRead = async (inbound: unknown, error: string) => {
      await recordBody(inbound, "attempt_failed", { error });
      await recordBody(inbound, "failed");
    };

    const stateOfRow = async (inbound: unknown) => {
      const row = await rowOf(inbound);

      return [row.body_retrieval_status, row.body_retrieval_error];
    };

    const change = (name: string) => async (id: Ids) => {
      await changeReceiving(db, id, name);
    };

    const becomes = (status: string) => async (id: Ids) => {
      await setStatus(id.TA, status);
    };

    const sendElsewhere = async (id: Ids) => {
      await connectSender(db, id.TA, "sending-there", domainOf(id.TA));
    };

    const refuseKey = async (id: Ids) => {
      await recordDomain(db, id, await askDomain(db, id), {
        name: `in.${domainOf(id.TA)}`,
        outcome: "key_refused",
        item: null,
      });
    };

    const changeAccount = async (id: Ids) => {
      await sendElsewhere(id);
      await sendMail(db, id.TA);
      await saveKey(db, id, "receiving-there");
      await expect(
        checkReceiving(db, id, { signing: "signing-there" }),
      ).resolves.toEqual({ outcome: "recorded", state: "ready" });
    };

    const moveSenderDomain = async (id: Ids) => {
      const domain = domainOf(id.TA);
      await checkReceiving(db, id, {
        domains: { items: [domainItem(`in.${domain}`), domainItem(domain)] },
      });
      await expect(
        changeReceiving(db, id, "move_domain", "ADMIN", domain),
      ).resolves.toEqual({ outcome: "changed" });
    };

    const due = (environment = ENVIRONMENT, limit = 20) =>
      serverOk(db, "mail_receiving_due", [environment, limit]);

    const handedOut = async (
      part: "read_again" | "originals" | "lookups",
      tenant: unknown,
      environment = ENVIRONMENT,
    ) =>
      readRows([readColumn(await due(environment), part)].flat()).filter(
        (item) => item.tenant_id === tenant,
      );

    const lookupsDue = (tenant: unknown) => handedOut("lookups", tenant);

    const changesOf = async (tenant: unknown, action: string) => {
      const { rows } = await db.query(
        `select user_id, details - 'revision' as details from public.audit_logs
          where tenant_id = $1 and action = 'email_receiving.' || $2 order by created_at, id`,
        [tenant, action],
      );

      return readRows(rows);
    };

    describe("the signed address", () => {
      it("names the organization and only the signing secrets that still count, the newest first", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const first = await secretOf(id.TA);
          await checkReceiving(db, id, { signing: "signing-two" });
          const second = await secretOf(id.TA);
          const address = await addressOf(id.TA);

          await expect(door(address)).resolves.toEqual({
            outcome: "open",
            tenant_id: id.TA,
            secrets: [second, first].map((secret) => ({
              id: secret,
              sealed: someText,
              key_id: "fixture",
            })),
          });

          await letTimePass(db, id.TA, "25 hours");
          await expect(door(address)).resolves.toMatchObject({
            secrets: [{ id: second }],
          });
        }));

      it.each<[string, (id: Ids) => Promise<void>]>([
        ["an administrator paused it", change("pause")],
        ["Resend refused the receiving key", refuseKey],
        ["the organization is suspended", becomes("suspended")],
      ])("stays open while %s", (_name, happen) =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await happen(id);
          await expect(door(await addressOf(id.TA))).resolves.toMatchObject({
            outcome: "open",
            tenant_id: id.TA,
          });
          await expect(takeIn(id.TA, mailTo([own(id)]))).resolves.toEqual(
            someText,
          );
        }),
      );

      it.each<[string, (id: Ids) => Promise<void>]>([
        ["receiving has ended", change("remove")],
        ["its secrets were stopped", change("stop_secrets")],
        [
          "Resend is disconnected",
          async (id) => {
            await disconnect(id.TA);
          },
        ],
        ["the organization is closed", becomes("closed")],
      ])("takes nothing any more once %s", (_name, happen) =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const address = await addressOf(id.TA);
          const secret = await secretOf(id.TA);
          await happen(id);

          await expect(door(address)).resolves.toEqual(CLOSED);
          await expect(
            store(id.TA, secret, mailTo([own(id)])),
          ).resolves.toEqual(CLOSED);
        }),
      );

      it("answers the same for an address nobody has and for another deployment", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const address = await addressOf(id.TA);

          await expect(door(randomUUID())).resolves.toEqual(CLOSED);
          await expect(door(address, "preview")).resolves.toEqual(CLOSED);
          await expect(door(address, null)).resolves.toEqual(CLOSED);
        }));

      it("notes a call it refused, once a minute at most, and only for an address that exists", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const address = await addressOf(id.TA);

          const refuse = (route: unknown, environment = ENVIRONMENT) =>
            asServer(db, "mail_receiving_refused", [route, environment]);

          const refusedAt = async (tenant: unknown) => {
            const { rows } = await db.query(
              "select last_refused_at::text as at from private.tenant_resend_receiving where tenant_id = $1",
              [tenant],
            );

            return readColumn(rows[0], "at");
          };

          await refuse(randomUUID());
          await refuse(address, "preview");
          await expect(refusedAt(id.TA)).resolves.toBeNull();

          await refuse(address);
          const first = await refusedAt(id.TA);
          expect(first).toEqual(someText);
          await refuse(address);
          await expect(refusedAt(id.TA)).resolves.toBe(first);

          await db.query(
            `update private.tenant_resend_receiving
                set last_refused_at = last_refused_at - interval '2 minutes' where tenant_id = $1`,
            [id.TA],
          );
          await refuse(address);
          await expect(refusedAt(id.TA)).resolves.not.toBe(first);
          await expect(refusedAt(id.TB)).resolves.toBeNull();
        }));
    });

    describe("storing a message", () => {
      it("keeps it once, however often Resend tells about it or a look-up finds it", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const secret = await secretOf(id.TA);

          const mail = mailTo([own(id)], {
            cc_recipients: ["friend@person.example"],
          });

          const first = await store(id.TA, secret, mail);
          expect(first).toEqual({
            outcome: "stored",
            id: someText,
            created: true,
            again: false,
          });

          const known = {
            outcome: "stored",
            id: first.id,
            created: false,
            again: false,
          };

          await expect(store(id.TA, secret, mail)).resolves.toEqual(known);
          await expect(
            store(id.TA, secret, { ...mail, event_id: `msg_${randomUUID()}` }),
          ).resolves.toEqual(known);
          await expect(lookUp(id.TA, mail)).resolves.toEqual(known);

          await expect(rowOf(first.id)).resolves.toMatchObject({
            tenant_id: id.TA,
            resend_email_id: mail.resend_email_id,
            event_type: "email.received",
            from_email: mail.from_email,
            subject: mail.subject,
            to_recipients: mail.to_recipients,
            cc_recipients: ["friend@person.example"],
            bcc_recipients: [],
            received_at: new Date(mail.received_at),
            payload: { made: "up" },
            received_via_connection: true,
            body_retrieval_status: "pending",
            initial_dispatch_request_id: null,
          });
          await expect(arrivalsOf(first.id)).resolves.toEqual([
            {
              generation: 1,
              purpose: "signing_secret",
              provider_event_id: mail.event_id,
              older_domain: null,
            },
          ]);
        }));

      it("needs the event Resend signed, and a look-up has none", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const signing = await secretOf(id.TA);
          const key = await secretOf(id.TA, "receiving_key");
          const mail = mailTo([own(id)]);

          for (const [secret, message] of [
            [signing, foundAgain(mail)],
            [key, mail],
            [signing, { ...mail, resend_email_id: "" }],
          ]) {
            const answer = await asServer(db, "mail_receiving_store", [
              id.TA,
              secret,
              ENVIRONMENT,
              JSON.stringify(message),
            ]);

            expect(answer.code).toBe(INVALID);
          }

          await expect(lookUp(id.TA, mail)).resolves.toMatchObject({
            created: true,
          });
        }));

      it("takes a message only with a secret of that organization that counts here and now", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const secret = await secretOf(id.TA);
          const theirs = await secretOf(id.TB);
          const mail = mailTo([own(id)]);

          await expect(store(id.TA, theirs, mail)).resolves.toEqual(CLOSED);
          await expect(store(id.TB, secret, mail)).resolves.toEqual(CLOSED);
          await expect(store(randomUUID(), secret, mail)).resolves.toEqual(
            CLOSED,
          );
          await expect(store(id.TA, secret, mail, "preview")).resolves.toEqual(
            CLOSED,
          );

          await checkReceiving(db, id, { signing: "signing-two" });
          await expect(store(id.TA, secret, mail)).resolves.toMatchObject({
            outcome: "stored",
          });
          await letTimePass(db, id.TA, "25 hours");
          await expect(
            store(id.TA, secret, mailTo([own(id)])),
          ).resolves.toEqual(CLOSED);
        }));

      it("leaves a message to today's path when that path took it first", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const mail = mailTo([today(id)]);
          const { id: inbound } = await onTodaysPath(mail);

          await expect(
            store(id.TA, await secretOf(id.TA), mail),
          ).resolves.toEqual({
            outcome: "stored",
            id: inbound,
            created: false,
            again: false,
          });
          await expect(arrivalsOf(inbound)).resolves.toEqual([]);
          await expect(rowOf(inbound)).resolves.toMatchObject({
            received_via_connection: false,
          });
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            reason: "not_received_here",
          });
        }));

      it("keeps the message it took when today's path hears about it too", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const mail = mailTo([today(id)]);
          const inbound = await takeIn(id.TA, mail);

          await expect(onTodaysPath(mail)).resolves.toMatchObject({
            stored: true,
            created: false,
            id: inbound,
            tenant_id: id.TA,
          });
          await expect(rowOf(inbound)).resolves.toMatchObject({
            received_via_connection: true,
          });
        }));

      it("holds a message that belongs to another organization, and changes nothing there", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await connectSender(db, id.TB, "sending-b", domainOf(id.TB));
          const mail = mailTo([`help@${domainOf(id.TB)}`]);
          const { id: inbound } = await onTodaysPath(mail);
          const before = await rowOf(inbound);
          const secret = await secretOf(id.TA);

          await expect(store(id.TA, secret, mail)).resolves.toEqual({
            outcome: "held",
            duplicate: false,
          });
          await expect(store(id.TA, secret, mail)).resolves.toEqual({
            outcome: "held",
            duplicate: true,
          });
          await expect(rowOf(inbound)).resolves.toEqual(before);

          const ownHold: unknown = expect.stringMatching(
            new RegExp(`^receiving/[0-9a-f-]{36}/${mail.event_id}$`, "u"),
          );

          await expect(holdsOf(mail)).resolves.toEqual([
            {
              provider_event_id: ownHold,
              event_type: "email.received",
              cause: "inbound_other_organization",
            },
          ]);
        }));

      it.each<[string, (id: Ids) => Promise<void>]>([
        [
          "this account has that domain too",
          async (id) => {
            const bravo = domainOf(id.TB);
            await makeReady(db, id);
            await checkReceiving(db, id, {
              domains: {
                items: [domainItem(bravo), domainItem(`in.${bravo}`)],
              },
            });
          },
        ],
        [
          "the other one proved it after this account was last read to the end",
          async (id) => {
            await makeReady(db, id);
            await letTimePass(db, id.TA, "1 hour");
          },
        ],
        [
          "this account was never read to the end",
          async (id) => {
            await connectSender(db, id.TA, "sending", domainOf(id.TA));
            await sendMail(db, id.TA);
            await saveKey(db, id, "receiving");
            await checkReceiving(db, id, { domains: { complete: false } });
          },
        ],
      ])(
        "holds a message that names only another organization's proved domain when %s",
        (_name, setUp) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id, "BRAVO");
            await setUp(id);
            const secret = await secretOf(id.TA);
            const bravo = domainOf(id.TB);

            for (const address of [`help@${bravo}`, `help@in.${bravo}`]) {
              const mail = mailTo([address]);
              await expect(store(id.TA, secret, mail)).resolves.toEqual({
                outcome: "held",
                duplicate: false,
              });
              await expect(holdsOf(mail)).resolves.toMatchObject([
                { cause: "inbound_other_organization" },
              ]);

              for (const more of [
                { cc_recipients: [own(id)] },
                { bcc_recipients: [today(id)] },
                { received_for: [own(id)] },
              ]) {
                await expect(
                  store(id.TA, secret, mailTo([address], more)),
                ).resolves.toMatchObject({ outcome: "stored" });
              }
            }

            await expect(
              store(id.TA, secret, mailTo(["list@somewhere.example"])),
            ).resolves.toMatchObject({ outcome: "stored" });
          }),
      );

      it("takes a blind copy that names only another organization's domain when this account has no such domain", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id, "BRAVO");
          await makeReady(db, id);
          const bravo = domainOf(id.TB);

          for (const address of [`help@${bravo}`, `help@in.${bravo}`]) {
            const inbound = await takeIn(id.TA, mailTo([address]));
            await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
              reason: "not_read",
            });
          }
        }));

      it("takes the mail of a domain that moved here, whatever another organization proves later", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await letTimePass(db, id.TA, "1 hour");
          await connectSender(db, id.TB, "sending-b", `in.${domainOf(id.TA)}`);

          const answer = await store(
            id.TA,
            await secretOf(id.TA),
            mailTo([own(id)]),
          );

          expect(answer).toMatchObject({ outcome: "stored" });
        }));

      it.each<[string, (id: Ids) => Promise<void>, (id: Ids) => Promise<void>]>(
        [
          ["receiving is paused", change("pause"), change("resume")],
          [
            "Resend refuses the key",
            refuseKey,
            async (id) => {
              await checkReceiving(db, id);
            },
          ],
        ],
      )(
        "leaves mail for a domain on today's path to that path while %s",
        (_name, stop, start) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const secret = await secretOf(id.TA);
            const known = mailTo([today(id)]);
            const inbound = await takeIn(id.TA, known);
            await stop(id);

            const mail = mailTo([today(id)]);
            const missed = mailTo([today(id)]);

            for (const message of [mail, missed]) {
              await expect(store(id.TA, secret, message)).resolves.toEqual(
                OLDER_PATH,
              );
              await expect(holdsOf(message)).resolves.toEqual([]);
            }

            await expect(onTodaysPath(mail)).resolves.toMatchObject({
              stored: true,
              created: true,
              tenant_id: id.TA,
            });

            await expect(store(id.TA, secret, known)).resolves.toMatchObject({
              id: inbound,
              created: false,
            });
            await expect(
              store(
                id.TA,
                secret,
                mailTo([today(id)], { cc_recipients: [own(id)] }),
              ),
            ).resolves.toMatchObject({ created: true });

            await start(id);
            await expect(lookUp(id.TA, mail)).resolves.toMatchObject({
              created: false,
            });
            await expect(lookUp(id.TA, missed)).resolves.toMatchObject({
              created: true,
            });
          }),
      );

      it("clears what was on hold for the message, except another organization's", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const mail = mailTo([own(id)]);
          await expect(onTodaysPath(mail)).resolves.toMatchObject({
            held: true,
            cause: "inbound_no_organization",
          });
          await db.query(
            `insert into private.mail_event_holds (provider_event_id, message_id, event_type, cause, occurred_at)
             values ($1, $2, 'email.received', 'inbound_other_organization', now())`,
            [`other-${randomUUID()}`, mail.resend_email_id],
          );

          await takeIn(id.TA, mail);
          await expect(holdsOf(mail)).resolves.toMatchObject([
            { cause: "inbound_other_organization" },
          ]);
        }));

      it("clears its own hold once the other organization no longer has the domain", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await letTimePass(db, id.TA, "1 hour");
          await connectSender(db, id.TB, "sending-b", domainOf(id.TB));
          const mail = mailTo([`help@${domainOf(id.TB)}`]);
          await expect(
            store(id.TA, await secretOf(id.TA), mail),
          ).resolves.toMatchObject({ outcome: "held" });

          await disconnect(id.TB);
          await expect(lookUp(id.TA, mail)).resolves.toMatchObject({
            outcome: "stored",
            created: true,
          });
          await expect(holdsOf(mail)).resolves.toEqual([]);
        }));

      it("remembers the account each time, and never moves a message to another one", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const old = await secretOf(id.TA);
          const mail = mailTo([own(id)]);
          const inbound = await takeIn(id.TA, mail);
          await changeAccount(id);

          const late = mailTo([own(id)]);
          const lateId = idOf(await store(id.TA, old, late));
          await expect(arrivalsOf(lateId)).resolves.toMatchObject([
            { generation: 1 },
          ]);

          await expect(lookUp(id.TA, mail)).resolves.toMatchObject({
            id: inbound,
            created: false,
          });
          await expect(arrivalsOf(inbound)).resolves.toMatchObject([
            { generation: 1, purpose: "signing_secret" },
            { generation: 2, purpose: "receiving_key" },
          ]);

          await letTimePass(db, id.TA, "8 days");
          await expect(store(id.TA, old, mailTo([own(id)]))).resolves.toEqual(
            CLOSED,
          );
        }));

      it("stays with today's path when another account of the organization hears of a message that path serves", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const mail = mailTo([today(id)]);
          const inbound = await takeIn(id.TA, mail);
          await changeAccount(id);
          await expect(lookUp(id.TA, mail)).resolves.toMatchObject({
            id: inbound,
            created: false,
          });
          await expect(arrivalsOf(inbound)).resolves.toMatchObject([
            { generation: 1, older_domain: domainOf(id.TA) },
            { generation: 2, older_domain: domainOf(id.TA) },
          ]);
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            reason: "not_received_here",
          });
        }));

      it.each<[string, (inbound: unknown) => Promise<void>]>([
        ["waits for a key", waitForKey],
        [
          "nobody could read any more",
          async (inbound) => {
            await failToRead(inbound, KEY_GONE);
          },
        ],
      ])(
        "has a message that %s read again once another account of the organization has it",
        (_name, stop) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const mail = mailTo([own(id)]);
            const other = mailTo([own(id)]);
            const sealed = mailTo([own(id)]);
            const inbound = await takeIn(id.TA, mail);
            const otherId = await takeIn(id.TA, other);
            const sealedId = await takeIn(id.TA, sealed);
            await changeAccount(id);
            await stop(inbound);
            await stop(sealedId);
            await withdraw(sealedId);
            await failToRead(otherId, "inbound_body_provider_error");

            await expect(lookUp(id.TA, mail)).resolves.toMatchObject({
              created: false,
              again: true,
            });
            await expect(stateOfRow(inbound)).resolves.toEqual([
              "pending",
              null,
            ]);

            for (const message of [mail, other, sealed]) {
              await expect(lookUp(id.TA, message)).resolves.toMatchObject({
                again: false,
              });
            }

            await expect(stateOfRow(otherId)).resolves.toEqual([
              "failed",
              "inbound_body_provider_error",
            ]);
          }),
      );
    });

    describe("today's path", () => {
      it("leaves a domain that moved to the organization's own address, and serves it until then", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await expect(
            onTodaysPath(mailTo([today(id)])),
          ).resolves.toMatchObject({ stored: true, tenant_id: id.TA });

          await moveSenderDomain(id);
          await expect(
            onTodaysPath(mailTo([today(id)])),
          ).resolves.toMatchObject({
            stored: false,
            cause: "inbound_no_organization",
          });
          await expect(
            serverOk(db, "mail_inbound_store", [
              JSON.stringify({
                ...mailTo([today(id)]),
                recovery_tenant_id: id.TA,
                recovery_verified_at: await verifiedAt(id.TA),
              }),
            ]),
          ).resolves.toEqual({ skipped: true });

          await changeReceiving(db, id, "remove");
          await expect(
            onTodaysPath(mailTo([today(id)])),
          ).resolves.toMatchObject({ stored: false });
        }));

      it.each<[string, (id: Ids) => Promise<void>]>([
        ["receiving has ended there", change("remove")],
        [
          "the domain has failed there",
          async (id) => {
            await checkReceiving(db, id, {
              domains: {
                items: [domainItem(`in.${domainOf(id.TA)}`, "failed")],
              },
            });
          },
        ],
      ])(
        "gives a domain that an organization receives at its own address to nobody else until %s",
        (_name, happen) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const domain = `in.${domainOf(id.TA)}`;
            await connectSender(db, id.TB, "sending-b", domain);
            await db.query(
              "update public.tenant_email_settings set default_from_email = 'news@' || $2 where tenant_id = $1",
              [id.TB, domain],
            );

            await expect(
              onTodaysPath(mailTo([own(id)])),
            ).resolves.toMatchObject({ stored: false });

            await happen(id);
            await expect(
              onTodaysPath(mailTo([own(id)])),
            ).resolves.toMatchObject({ stored: true, tenant_id: id.TB });
          }),
      );
    });

    describe("what a message proves", () => {
      const nothing = {
        connection_id: null,
        connection_revision: null,
        receiving_address: null,
        received_at: null,
        reason: "not_received_here",
        sender_domain: null,
        sender_reason: "not_received_here",
      };

      it("answers one row for every message, also without an organization in the session", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const { id: older } = await onTodaysPath(mailTo([today(id)]));
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await read(id.TA, inbound, own(id));

          for (const unknown of [older, randomUUID(), null]) {
            await expect(evidenceOf(id.TA, unknown)).resolves.toEqual(nothing);
          }

          await expect(evidenceOf(id.TB, inbound)).resolves.toEqual(nothing);

          await clearCaller(db);

          const { rows } = await db.query(
            "select m.*, e.* from (values ($1::uuid), ($2::uuid)) as m(id), lateral private.mail_receiving_evidence($3, m.id) as e",
            [older, inbound, id.TA],
          );

          expect(rows).toMatchObject([
            nothing,
            { receiving_address: own(id), reason: null },
          ]);
        }));

      it("names the exact mailbox, the account and the time, once the original was read", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const mail = mailTo(["friend@person.example"]);
          const inbound = await takeIn(id.TA, mail);
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            receiving_address: null,
            reason: "not_read",
          });

          await read(id.TA, inbound, own(id, "Help+a.b"));
          await expect(evidenceOf(id.TA, inbound)).resolves.toEqual({
            connection_id: someText,
            connection_revision: 1,
            receiving_address: own(id, "Help+a.b"),
            received_at: new Date(mail.received_at),
            reason: null,
            sender_domain: null,
            sender_reason: "source_unqualified",
          });
        }));

      it.each([
        ["no_original", null],
        ["no_trusted_hop", null],
        ["several_addresses", MAIL_SERVER],
      ])("says why there is no exact mailbox: %s", (reason, server) =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));

          const answer = await noteOrigin(
            id.TA,
            inbound,
            originOf(null, { address_reason: reason, mail_server: server }),
          );

          expect(answer.value).toEqual({ outcome: "recorded" });
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            receiving_address: null,
            reason,
          });
        }),
      );

      it("names a mailbox in a domain that no check has found ready yet", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const waiting = `wait.${domainOf(id.TA)}`;
          await checkReceiving(db, id, {
            domains: { items: [domainItem(waiting, "pending")] },
          });

          for (const domain of [waiting, `new.${domainOf(id.TA)}`]) {
            const inbound = await takeIn(id.TA, mailTo([`help@${domain}`]));
            await read(id.TA, inbound, `help@${domain}`);
            await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
              receiving_address: `help@${domain}`,
              reason: null,
            });
          }
        }));

      it("names no mailbox in a domain that another organization has proved", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const bravo = domainOf(id.TB);

          for (const address of [`help@${bravo}`, `help@in.${bravo}`]) {
            const inbound = await takeIn(id.TA, mailTo([own(id)]));
            await read(id.TA, inbound, address);
            await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
              receiving_address: null,
              reason: "outside_domain",
            });
          }

          await connectSender(
            db,
            id.TB,
            "sending-BRAVO",
            `in.${domainOf(id.TA)}`,
          );
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await read(id.TA, inbound, own(id));
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            receiving_address: own(id),
          });
        }));

      it("leaves mail for a domain on today's path to that path, until the domain moves", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const plain = await takeIn(id.TA, mailTo([today(id)]));
          const exact = await takeIn(id.TA, mailTo([today(id)]));
          const hidden = await takeIn(id.TA, mailTo([today(id)]));

          const both = await takeIn(
            id.TA,
            mailTo([today(id)], { cc_recipients: [own(id)] }),
          );

          await read(id.TA, exact, today(id));
          await read(id.TA, hidden, own(id));

          const reasons = async () => {
            const found: unknown[] = [];

            for (const inbound of [plain, exact, hidden, both]) {
              found.push((await evidenceOf(id.TA, inbound)).reason);
            }

            return found;
          };

          const before = [
            "not_received_here",
            "not_received_here",
            null,
            "not_read",
          ];

          await expect(reasons()).resolves.toEqual(before);
          await expect(arrivalsOf(plain)).resolves.toMatchObject([
            { older_domain: domainOf(id.TA) },
          ]);

          await moveSenderDomain(id);
          await expect(reasons()).resolves.toEqual(before);

          const later = await takeIn(id.TA, mailTo([today(id)]));
          await read(id.TA, later, today(id));
          await expect(evidenceOf(id.TA, later)).resolves.toMatchObject({
            receiving_address: today(id),
            reason: null,
          });
        }));

      it("takes a proof back when the release no longer trusts the mail server", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await qualify(db, "other.example.test");
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          const unread = await takeIn(id.TA, mailTo([own(id)]));
          await read(id.TA, inbound, own(id));

          const forget = (server: string) =>
            db.query(
              "delete from private.mail_receiving_sources where mail_server = $1",
              [server],
            );

          await forget(MAIL_SERVER);
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            receiving_address: null,
            reason: "source_unqualified",
          });
          await expect(evidenceOf(id.TA, unread)).resolves.toMatchObject({
            reason: "not_read",
          });

          await forget("other.example.test");
          await expect(evidenceOf(id.TA, unread)).resolves.toMatchObject({
            reason: "source_unqualified",
          });
        }));

      it("says so when the message came through an earlier account only", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const mail = mailTo([own(id)]);
          const inbound = await takeIn(id.TA, mail);
          await read(id.TA, inbound, own(id));
          await changeAccount(id);

          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            connection_revision: 1,
            receiving_address: null,
            reason: "connection_changed",
          });

          await lookUp(id.TA, mail);
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            connection_revision: 2,
            receiving_address: own(id),
            reason: null,
          });
        }));

      describe("for delivery, when it came through an earlier account", () => {
        const deliveryOf = async (id: Ids, inbound: unknown) => {
          const { receiving_address, reason } = await evidenceOf(
            id.TA,
            inbound,
            "delivery",
          );

          return receiving_address ?? reason;
        };

        const readWith = async (id: Ids, inbound: unknown, key: string) => {
          const answer = await noteOrigin(
            id.TA,
            inbound,
            originOf(own(id)),
            key,
          );

          expect(answer.value).toEqual({ outcome: "recorded" });
        };

        it("still counts the mailbox that was read before the change, for delivery only", () =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const inbound = await takeIn(id.TA, mailTo([own(id)]));
            await read(id.TA, inbound, own(id));
            await expect(deliveryOf(id, inbound)).resolves.toBe(own(id));
            await changeAccount(id);
            await expect(deliveryOf(id, inbound)).resolves.toBe(own(id));
            await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
              receiving_address: null,
              reason: "connection_changed",
            });

            await letTimePass(db, id.TA, "8 days");
            await due();
            await expect(deliveryOf(id, inbound)).resolves.toBe(own(id));
          }));

        it("counts mail of both accounts during the seven days, and waits for an original that can still be read", () =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            await changeAccount(id);

            const oldSecret = await secretOf(
              id.TA,
              "signing_secret",
              "overlap",
            );

            const oldKey = await secretOf(id.TA, "receiving_key", "overlap");

            const late = idOf(await store(id.TA, oldSecret, mailTo([own(id)])));
            const now = await takeIn(id.TA, mailTo([own(id)]));
            await expect(deliveryOf(id, late)).resolves.toBe("not_read");
            await noteOrigin(id.TA, late, NOT_READ, oldKey);
            await expect(deliveryOf(id, late)).resolves.toBe("not_read");
            await readWith(id, late, oldKey);
            await read(id.TA, now, own(id));
            await expect(deliveryOf(id, late)).resolves.toBe(own(id));
            await expect(deliveryOf(id, now)).resolves.toBe(own(id));
          }));

        it("counts nothing once the old key was stopped on purpose", () =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const inbound = await takeIn(id.TA, mailTo([own(id)]));
            await read(id.TA, inbound, own(id));
            await changeAccount(id);
            await changeReceiving(db, id, "stop_secrets");
            await expect(deliveryOf(id, inbound)).resolves.toBe(
              "connection_changed",
            );
          }));

        it("counts nothing that was read after the seven days", () =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const inbound = await takeIn(id.TA, mailTo([own(id)]));
            const unread = await takeIn(id.TA, mailTo([own(id)]));
            const key = await secretOf(id.TA, "receiving_key");
            await changeAccount(id);
            await letTimePass(db, id.TA, "8 days");
            await db.query(
              "update private.tenant_resend_accounts set started_at = started_at - interval '8 days' where tenant_id = $1",
              [id.TA],
            );
            await due();
            await readWith(id, inbound, key);

            for (const message of [inbound, unread]) {
              await expect(deliveryOf(id, message)).resolves.toBe(
                "connection_changed",
              );
            }
          }));

        it("counts nothing from a server the release no longer trusts, or for another organization", () =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            await makeReady(db, id, "BRAVO");
            await qualify(db, "other.example.test");
            const inbound = await takeIn(id.TA, mailTo([own(id)]));
            await read(id.TA, inbound, own(id));
            await changeAccount(id);
            await expect(
              evidenceOf(id.TB, inbound, "delivery"),
            ).resolves.toMatchObject({
              receiving_address: null,
              reason: "not_received_here",
            });
            await db.query(
              "delete from private.mail_receiving_sources where mail_server = $1",
              [MAIL_SERVER],
            );
            await expect(deliveryOf(id, inbound)).resolves.toBe(
              "source_unqualified",
            );
          }));
      });

      it("names the sender's domain only when a tested server vouches for it", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const early = await takeIn(id.TA, mailTo([own(id)]));
          await expect(evidenceOf(id.TA, early)).resolves.toMatchObject({
            sender_reason: "source_unqualified",
          });

          await qualify(db, "sender.example.test", "sender_domain");
          await expect(evidenceOf(id.TA, early)).resolves.toMatchObject({
            sender_reason: "source_unqualified",
          });
          await qualify(db, MAIL_SERVER, "sender_domain");
          await expect(evidenceOf(id.TA, early)).resolves.toMatchObject({
            sender_reason: "not_read",
          });

          const proved = await takeIn(id.TA, mailTo([own(id)]));
          await read(id.TA, proved, own(id), {
            sender_domain: "person.example",
            sender_reason: null,
          });
          await expect(evidenceOf(id.TA, proved)).resolves.toMatchObject({
            sender_domain: "person.example",
            sender_reason: null,
          });

          const unproved = await takeIn(id.TA, mailTo([own(id)]));
          await read(id.TA, unproved, own(id), {
            sender_reason: "not_proved",
          });
          await expect(evidenceOf(id.TA, unproved)).resolves.toMatchObject({
            sender_domain: null,
            sender_reason: "not_proved",
          });

          await db.query(
            "delete from private.mail_receiving_sources where fact = 'sender_domain' and mail_server = $1",
            [MAIL_SERVER],
          );
          await expect(evidenceOf(id.TA, proved)).resolves.toMatchObject({
            receiving_address: own(id),
            sender_domain: null,
            sender_reason: "source_unqualified",
          });
        }));

      it("keeps the first reading of the original, and takes one after it could not be read", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await qualify(db, MAIL_SERVER, "sender_domain");
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await failToReadOriginal(id.TA, inbound);
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            receiving_address: null,
            reason: "not_read",
            sender_domain: null,
            sender_reason: "not_read",
          });

          const found = {
            receiving_address: own(id),
            reason: null,
            sender_domain: null,
            sender_reason: "not_proved",
          };

          await read(id.TA, inbound, own(id), { sender_reason: "not_proved" });
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject(
            found,
          );

          await letOriginalsWait(id.TA, "1 hour");
          await failToReadOriginal(id.TA, inbound);
          await read(id.TA, inbound, own(id, "other"));
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject(
            found,
          );
        }));

      it("takes a reading only with a key of the message's own account, and from a tested server", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          const key = await secretOf(id.TA, "receiving_key");
          const theirs = await secretOf(id.TB, "receiving_key");
          const signing = await secretOf(id.TA);
          const good = originOf(own(id));
          const { id: older } = await onTodaysPath(mailTo([today(id)]));

          const codeFor = async (
            tenant: unknown,
            message: unknown,
            origin: ReturnType<typeof originOf>,
            secret: unknown = key,
          ) => (await noteOrigin(tenant, message, origin, secret)).code;

          await expect(codeFor(id.TB, inbound, good)).resolves.toBe(REFUSED);
          await expect(codeFor(id.TA, randomUUID(), good)).resolves.toBe(
            REFUSED,
          );

          for (const secret of [theirs, signing, randomUUID()]) {
            await expect(codeFor(id.TA, inbound, good, secret)).resolves.toBe(
              REFUSED,
            );
          }

          await expect(codeFor(id.TA, older, good)).resolves.toBe(REFUSED);

          const sender = {
            sender_domain: "person.example",
            sender_reason: null,
          };

          await qualify(db, "sender.example.test", "sender_domain");

          for (const origin of [
            originOf(own(id), { mail_server: "mail.person.example" }),
            originOf(own(id), { mail_server: "sender.example.test" }),
            originOf(null, { address_reason: "outside_domain" }),
            originOf(own(id), sender),
            originOf(null, { address_reason: "no_original", ...sender }),
          ]) {
            await expect(codeFor(id.TA, inbound, origin)).resolves.toBe(
              INVALID,
            );
          }

          for (const origin of [
            originOf(own(id), { mail_server: null }),
            originOf(own(id), { address_reason: "no_trusted_hop" }),
            originOf(null),
            originOf(null, { address_reason: "somehow" }),
            originOf(null, { address_reason: "not_read" }),
            originOf(null, {
              address_reason: "no_original",
              sender_reason: "not_read",
            }),
            originOf(own(id).toUpperCase()),
            originOf(`Help <${own(id)}>`),
          ]) {
            await expect(codeFor(id.TA, inbound, origin)).resolves.toBe(
              REFUSED_BY_TABLE,
            );
          }

          await changeReceiving(db, id, "stop_secrets");
          await expect(codeFor(id.TA, inbound, good)).resolves.toBe(REFUSED);
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            reason: "not_read",
          });
        }));

      it("takes no reading at all while the release trusts no mail server", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await db.query(
            "delete from private.mail_receiving_sources where mail_server = $1",
            [MAIL_SERVER],
          );

          for (const origin of [
            NOT_READ,
            originOf(null, { address_reason: "no_trusted_hop" }),
          ]) {
            await expect(
              noteOrigin(id.TA, inbound, origin),
            ).resolves.toMatchObject({ code: INVALID });
          }

          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            reason: "source_unqualified",
          });
        }));

      it("forgets where a message came from when Support hands it over sealed", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          const unread = await takeIn(id.TA, mailTo([own(id)]));
          await read(id.TA, inbound, own(id));

          await withdraw(inbound, unread);
          const answer = await noteOrigin(id.TA, unread, originOf(own(id)));
          expect(answer.value).toEqual({ outcome: "withdrawn" });

          const { rows } = await db.query(
            "select 1 from private.mail_receiving_origins where tenant_id = $1",
            [id.TA],
          );

          expect(rows).toEqual([]);
          await expect(readKey(id.TA, inbound)).resolves.toEqual({
            outcome: "withdrawn",
          });
        }));
    });

    describe("the key that reads a message", () => {
      it("is the proved receiving key, together with the servers the release has tested", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));

          await expect(readKey(id.TA, inbound)).resolves.toEqual({
            outcome: "ready",
            asked_at: someText,
            key: {
              id: await secretOf(id.TA, "receiving_key"),
              sealed: someText,
              key_id: "fixture",
            },
            sources: [
              {
                fact: "receiving_address",
                mail_server: MAIL_SERVER,
                written_as: MAIL_SERVER,
                download_host: "raw.example.test",
              },
            ],
          });
        }));

      it("is not this one for a message of today's path", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const { id: inbound } = await onTodaysPath(mailTo([today(id)]));
          await expect(readKey(id.TA, inbound)).resolves.toEqual(OLDER_PATH);
          await withdraw(inbound);
          await expect(readKey(id.TA, inbound)).resolves.toEqual(OLDER_PATH);
        }));

      it("is refused for another organization's message", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const inbound = await takeIn(id.TA, mailTo([own(id)]));

          for (const [tenant, message] of [
            [id.TB, inbound],
            [id.TA, randomUUID()],
          ]) {
            const answer = await asServer(db, "mail_receiving_read_key", [
              tenant,
              message,
              ENVIRONMENT,
            ]);

            expect(answer.code).toBe(REFUSED);
          }
        }));

      it.each<[string, (id: Ids) => Promise<void>]>([
        ["receiving is paused", change("pause")],
        ["Resend refuses the key", refuseKey],
        ["the key was stopped", change("stop_secrets")],
      ])("has to be waited for while %s", (_name, happen) =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await happen(id);
          await expect(readKey(id.TA, inbound)).resolves.toEqual({
            outcome: "waiting",
          });
        }),
      );

      it("has to be waited for in another deployment", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await expect(readKey(id.TA, inbound, "preview")).resolves.toEqual({
            outcome: "waiting",
          });
        }));

      it("is gone once receiving has ended", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await changeReceiving(db, id, "remove");
          await expect(readKey(id.TA, inbound)).resolves.toEqual({
            outcome: "gone",
          });
        }));

      it("is the old account's key for its mail, for seven days after a change", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          const old = await secretOf(id.TA, "receiving_key");
          await changeAccount(id);
          await expect(readKey(id.TA, inbound)).resolves.toMatchObject({
            outcome: "ready",
            key: { id: old },
          });

          await changeReceiving(db, id, "pause");
          await expect(readKey(id.TA, inbound)).resolves.toEqual({
            outcome: "waiting",
          });
          await letTimePass(db, id.TA, "8 days");
          await expect(readKey(id.TA, inbound)).resolves.toEqual({
            outcome: "gone",
          });
        }));
    });

    describe("what Resend says about sent mail", () => {
      const delivered = (message: string | null) => ({
        message_id: message,
        type: "email.delivered",
        event_id: `msg_${randomUUID()}`,
        occurred_at: new Date().toISOString(),
        recipients: ["ana@person.example"],
        marked: true,
      });

      const apply = async (
        tenant: unknown,
        event: ReturnType<typeof delivered>,
        secret?: unknown,
      ) =>
        await serverOk(db, "mail_receiving_apply_event", [
          tenant,
          secret ?? (await secretOf(tenant)),
          ENVIRONMENT,
          JSON.stringify(event),
        ]);

      const eventsOf = async (tenant: unknown) => {
        const { rows } = await db.query(
          "select resend_event_id from public.email_events where tenant_id = $1",
          [tenant],
        );

        return readRows(rows).map((row) => row.resend_event_id);
      };

      it("counts for the organization's own message, once, whichever path tells first", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const event = delivered(await sendMail(db, id.TA));

          await expect(apply(id.TA, event)).resolves.toMatchObject({
            attached: true,
            duplicate: false,
            tenant_id: id.TA,
          });
          await expect(apply(id.TA, event)).resolves.toMatchObject({
            attached: true,
            duplicate: true,
          });
          await expect(
            serverOk(db, "mail_delivery_apply_event", [JSON.stringify(event)]),
          ).resolves.toMatchObject({ attached: true, duplicate: true });
          await expect(eventsOf(id.TA)).resolves.toEqual([event.event_id]);
        }));

      it("waits for a message nobody has recorded yet, and counts once it is", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const event = delivered(`sent_${randomUUID()}`);

          for (const duplicate of [false, true]) {
            await expect(apply(id.TA, event)).resolves.toEqual({
              attached: false,
              held: true,
              duplicate,
              cause: "no_record",
            });
          }

          const message = await sendMail(db, id.TA);
          await db.query(
            "update public.email_send_logs set resend_message_id = $2 where resend_message_id = $1",
            [message, event.message_id],
          );
          await expect(apply(id.TA, event)).resolves.toMatchObject({
            attached: true,
            duplicate: false,
          });
          await expect(
            holdsOf({ resend_email_id: event.message_id ?? "" }),
          ).resolves.toEqual([]);
        }));

      it("keeps nothing about a message that Asym did not send through this account", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const theirs = await sendMail(db, id.TB);

          for (const message of [`other_${randomUUID()}`, theirs]) {
            const event = { ...delivered(message), marked: false };
            await expect(apply(id.TA, event)).resolves.toEqual({
              attached: false,
              held: false,
            });
            await expect(
              holdsOf({ resend_email_id: message }),
            ).resolves.toEqual([]);
          }

          await expect(eventsOf(id.TB)).resolves.toEqual([]);
          await expect(
            apply(id.TA, {
              ...delivered(await sendMail(db, id.TA)),
              marked: false,
            }),
          ).resolves.toMatchObject({ attached: true });
        }));

      it.each([
        { type: "email.received", marked: false },
        { type: "email.delivered", marked: true },
      ])("holds an event without a message id ($type)", (kind) =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const event = { ...delivered(null), ...kind };

          for (const duplicate of [false, true]) {
            await expect(apply(id.TA, event)).resolves.toEqual({
              attached: false,
              held: true,
              duplicate,
              cause: "no_message",
            });
          }
        }),
      );

      it("changes nothing for another organization's message, and does not say so", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const event = delivered(await sendMail(db, id.TB));

          await expect(apply(id.TA, event)).resolves.toEqual({
            attached: false,
            held: true,
            duplicate: false,
            cause: "no_record",
          });
          await expect(eventsOf(id.TB)).resolves.toEqual([]);
          await expect(apply(id.TB, event)).resolves.toMatchObject({
            attached: true,
            duplicate: false,
          });
        }));

      it("needs a signing secret that counts, and an event about sent mail", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const event = delivered(await sendMail(db, id.TA));

          for (const secret of [
            await secretOf(id.TB),
            await secretOf(id.TA, "receiving_key"),
            randomUUID(),
          ]) {
            await expect(apply(id.TA, event, secret)).resolves.toEqual(CLOSED);
          }

          for (const wrong of [
            { type: "email.received" },
            { event_id: "" },
            { type: "" },
          ]) {
            const answer = await asServer(db, "mail_receiving_apply_event", [
              id.TA,
              await secretOf(id.TA),
              ENVIRONMENT,
              JSON.stringify({ ...event, ...wrong }),
            ]);

            expect(answer.code).toBe(INVALID);
          }

          await expect(eventsOf(id.TA)).resolves.toEqual([]);
        }));
    });

    describe("the regular job", () => {
      const secretsLeft = async (tenant: unknown) => {
        const { rows } = await db.query(
          `select generation || ' ' || purpose || ' ' || state as name from private.tenant_resend_secret_revisions
            where tenant_id = $1 and sealed is not null order by 1`,
          [tenant],
        );

        return readRows(rows).map((row) => row.name);
      };

      it("ends the old account's key and secret after seven days, and records the mail nobody looked up", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await changeAccount(id);
          await due();

          const all = [
            "1 receiving_key overlap",
            "1 signing_secret overlap",
            "2 receiving_key current",
            "2 signing_secret current",
          ];

          await expect(secretsLeft(id.TA)).resolves.toEqual(all);

          await letTimePass(db, id.TA, "8 days");
          await expect(due()).resolves.toMatchObject({ ended: 2 });
          await expect(secretsLeft(id.TA)).resolves.toEqual(all.slice(2));
          await expect(changesOf(id.TA, "lookup_ended")).resolves.toEqual([
            {
              user_id: null,
              details: {
                generation: 2,
                of_generation: 1,
                not_looked_up_since: someText,
              },
            },
          ]);

          await expect(due()).resolves.toMatchObject({ ended: 0 });
          await expect(changesOf(id.TA, "lookup_ended")).resolves.toHaveLength(
            1,
          );
        }));

      it("ends an old signing secret after its day, and leaves the look-up of the account open", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await checkReceiving(db, id, { signing: "signing-two" });
          await letTimePass(db, id.TA, "25 hours");
          await expect(due()).resolves.toMatchObject({ ended: 1 });
          await expect(secretsLeft(id.TA)).resolves.toEqual([
            "1 receiving_key current",
            "1 signing_secret current",
          ]);
          await expect(changesOf(id.TA, "lookup_ended")).resolves.toEqual([]);
          await expect(lookupsDue(id.TA)).resolves.toHaveLength(1);
        }));

      it("hands a waiting message on as soon as a key may read it, and no other message", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const mail = mailTo([own(id)]);
          const waiting = await takeIn(id.TA, mail);
          const failed = await takeIn(id.TA, mailTo([own(id)]));
          const withdrawn = await takeIn(id.TA, mailTo([own(id)]));
          await waitForKey(waiting);
          await failToRead(failed, "inbound_body_provider_error");
          await waitForKey(withdrawn);
          await withdraw(withdrawn);
          const again = () => handedOut("read_again", id.TA);

          await changeReceiving(db, id, "pause");
          await expect(again()).resolves.toEqual([]);
          await changeReceiving(db, id, "resume");
          await expect(
            handedOut("read_again", id.TA, "preview"),
          ).resolves.toEqual([]);
          await setStatus(id.TA, "suspended");
          await expect(again()).resolves.toEqual([]);
          await setStatus(id.TA, "active");
          await expect(again()).resolves.toEqual([
            {
              tenant_id: id.TA,
              id: waiting,
              resend_email_id: mail.resend_email_id,
            },
          ]);
          await expect(again()).resolves.toEqual([]);

          await expect(stateOfRow(waiting)).resolves.toEqual(["pending", null]);
          await expect(stateOfRow(failed)).resolves.toEqual([
            "failed",
            "inbound_body_provider_error",
          ]);
          await expect(stateOfRow(withdrawn)).resolves.toEqual([
            "pending",
            WAITING,
          ]);
        }));

      it("keeps the words of a waiting message for the Member Care worker who gets them", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await db.query(
            `insert into private.sealed_care_intakes (tenant_id, source, subject, sender_email, support_record)
             values ($1, 'email', 'A question', 'ana@person.example', '{}')`,
            [id.TA],
          );

          const sealedWords = async () => {
            const { rows } = await db.query(
              "select inbound_email_id, body_text from private.sealed_care_intake_messages where tenant_id = $1",
              [id.TA],
            );

            return readRows(rows);
          };

          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await changeReceiving(db, id, "pause");
          await waitForKey(inbound);
          await due();
          await expect(sealedWords()).resolves.toEqual([]);
          await expect(rowOf(inbound)).resolves.toMatchObject({
            withdrawn_at: null,
          });

          await changeReceiving(db, id, "resume");
          await expect(handedOut("read_again", id.TA)).resolves.toMatchObject([
            { id: inbound },
          ]);
          await recordBody(inbound, "available", { text: "What she wrote." });
          await expect(sealedWords()).resolves.toEqual([
            { inbound_email_id: inbound, body_text: "What she wrote." },
          ]);
        }));

      it.each<[string, (id: Ids) => Promise<void>]>([
        ["receiving has ended", change("remove")],
        [
          "Resend is disconnected",
          async (id) => {
            await disconnect(id.TA);
          },
        ],
        [
          "the old account's key has ended",
          async (id) => {
            await changeAccount(id);
            await changeReceiving(db, id, "pause");
            await letTimePass(db, id.TA, "8 days");
          },
        ],
      ])(
        "hands a waiting message on when no key can come for it any more: %s",
        (_name, happen) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const inbound = await takeIn(id.TA, mailTo([own(id)]));
            await waitForKey(inbound);
            await happen(id);
            await expect(handedOut("read_again", id.TA)).resolves.toMatchObject(
              [{ id: inbound }],
            );
            await expect(readKey(id.TA, inbound)).resolves.toEqual({
              outcome: "gone",
            });
          }),
      );

      it("gives every organization its turn, however many messages of another one wait", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");

          const waitSince = async (tenant: unknown, minutes: number) => {
            const inbound = await takeIn(
              tenant,
              mailTo([`help@in.${domainOf(tenant)}`], {
                received_at: new Date(
                  Date.now() - minutes * 60_000,
                ).toISOString(),
              }),
            );

            await waitForKey(inbound);

            return inbound;
          };

          const first = await waitSince(id.TA, 50);
          await waitSince(id.TA, 40);
          await waitSince(id.TA, 30);
          const theirs = await waitSince(id.TB, 10);

          await expect(due(ENVIRONMENT, 2)).resolves.toMatchObject({
            read_again: [
              { tenant_id: id.TA, id: first },
              { tenant_id: id.TB, id: theirs },
            ],
          });
        }));

      it("takes a message out of its finished run, so that it is handed over again", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));

          const { rows } = await db.query(
            `insert into public.workflow_dispatch_requests
               (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
             values ($1, 'email', 'email/inbound-email.process.requested', 'email_inbound_message', $2::text, $2::text)
             returning id`,
            [id.TA, inbound],
          );

          await waitForKey(inbound);
          await db.query(
            "update public.email_inbound_messages set initial_dispatch_request_id = $2 where id = $1",
            [inbound, idOf(rows[0])],
          );
          await expect(handedOut("read_again", id.TA)).resolves.toHaveLength(1);
          await expect(rowOf(inbound)).resolves.toMatchObject({
            initial_dispatch_request_id: null,
          });
        }));

      it("asks for an original again, later each time, and gives up after ten tries", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await qualify(db, MAIL_SERVER, "sender_domain");
          const mail = mailTo([own(id)]);
          const inbound = await takeIn(id.TA, mail);
          const originals = () => handedOut("originals", id.TA);

          for (let tries = 1; tries < 10; tries += 1) {
            const minutes = 15 * 2 ** (tries - 1);
            await failToReadOriginal(id.TA, inbound);
            await letOriginalsWait(id.TA, `${minutes - 5} minutes`);
            await expect(originals(), `try ${tries}`).resolves.toEqual([]);
            await letOriginalsWait(id.TA, "5 minutes");
            await expect(originals(), `try ${tries}`).resolves.toEqual([
              {
                tenant_id: id.TA,
                id: inbound,
                resend_email_id: mail.resend_email_id,
              },
            ]);
          }

          await failToReadOriginal(id.TA, inbound);
          await letOriginalsWait(id.TA, "30 days");
          await expect(originals()).resolves.toEqual([]);
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            reason: "no_original",
            sender_reason: "no_original",
          });
        }));

      it("counts two reports about an original within ten minutes as one try", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await failToReadOriginal(id.TA, inbound);
          await failToReadOriginal(id.TA, inbound);
          await letOriginalsWait(id.TA, "16 minutes");
          await expect(handedOut("originals", id.TA)).resolves.toHaveLength(1);
          await failToReadOriginal(id.TA, inbound);
          await letOriginalsWait(id.TA, "16 minutes");
          await expect(handedOut("originals", id.TA)).resolves.toEqual([]);
        }));

      it("keeps an original open while no key may read, and closes it when none can come any more", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await qualify(db, MAIL_SERVER, "sender_domain");
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await failToReadOriginal(id.TA, inbound);
          await letOriginalsWait(id.TA, "16 minutes");
          await changeReceiving(db, id, "pause");
          await expect(handedOut("originals", id.TA)).resolves.toEqual([]);
          await changeReceiving(db, id, "resume");
          await expect(handedOut("originals", id.TA)).resolves.toHaveLength(1);

          await changeReceiving(db, id, "remove");
          await expect(handedOut("originals", id.TA)).resolves.toEqual([]);
          await expect(evidenceOf(id.TA, inbound)).resolves.toMatchObject({
            reason: "no_original",
            sender_reason: "no_original",
          });
        }));

      it("names each open look-up with the key of its account", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const old = await secretOf(id.TA, "receiving_key");
          await expect(due()).resolves.toMatchObject({ asked_at: someText });
          await expect(lookupsDue(id.TA)).resolves.toEqual([
            {
              tenant_id: id.TA,
              generation: 1,
              since: someText,
              after_message: null,
              changed_at: someText,
              key: { id: old, sealed: someText, key_id: "fixture" },
            },
          ]);

          await changeAccount(id);
          await expect(lookupsDue(id.TA)).resolves.toMatchObject([
            { generation: 1, key: { id: old } },
            {
              generation: 2,
              key: { id: await secretOf(id.TA, "receiving_key") },
            },
          ]);
        }));

      it.each<[string, (id: Ids) => Promise<void>]>([
        ["receiving is paused", change("pause")],
        ["Resend refuses the key", refuseKey],
        ["the organization is suspended", becomes("suspended")],
        ["the organization is closed", becomes("closed")],
      ])("looks nothing up while %s", (_name, happen) =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await happen(id);
          await expect(lookupsDue(id.TA)).resolves.toEqual([]);
        }),
      );

      it("looks nothing up for another deployment, and no more than asked at once", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          await expect(due("preview")).resolves.toMatchObject({ lookups: [] });
          await expect(due(ENVIRONMENT, 1)).resolves.toMatchObject({
            lookups: [{ tenant_id: id.TA }],
          });
        }));

      const note = async (
        tenant: unknown,
        asked: unknown,
        next: string | null,
        finished = false,
      ) =>
        await serverOk(db, "mail_receiving_note_lookup", [
          tenant,
          1,
          asked,
          next,
          finished,
        ]);

      it("goes on where the last page ended, starts over when asked, and then owes nothing", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const [first] = await lookupsDue(id.TA);

          const second = await note(id.TA, first?.changed_at, "mail_page_1");
          expect(second).toEqual({ outcome: "noted", changed_at: someText });
          await expect(lookupsDue(id.TA)).resolves.toMatchObject([
            {
              since: first?.since,
              after_message: "mail_page_1",
              changed_at: second.changed_at,
            },
          ]);

          const third = await note(id.TA, second.changed_at, null);
          await expect(lookupsDue(id.TA)).resolves.toMatchObject([
            { since: first?.since, after_message: null },
          ]);

          await expect(
            note(id.TA, third.changed_at, null, true),
          ).resolves.toMatchObject({ outcome: "noted" });
          await expect(lookupsDue(id.TA)).resolves.toEqual([]);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            lookup_since: null,
          });
        }));

      it("takes no progress from a look-up that was asked for again meanwhile", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const [asked] = await lookupsDue(id.TA);
          await checkReceiving(db, id);

          await expect(
            note(id.TA, asked?.changed_at, null, true),
          ).resolves.toEqual({ outcome: "stale" });
          await expect(lookupsDue(id.TA)).resolves.toHaveLength(1);

          const [again] = await lookupsDue(id.TA);
          await expect(
            note(id.TB, again?.changed_at, null, true),
          ).resolves.toEqual({ outcome: "stale" });
          await expect(lookupsDue(id.TA)).resolves.toHaveLength(1);
        }));

      const noteNext = async (
        tenant: unknown,
        next: string | null,
        finished = false,
      ) => {
        const [open] = await lookupsDue(tenant);
        await expect(
          note(tenant, open?.changed_at, next, finished),
        ).resolves.toMatchObject({ outcome: "noted" });
      };

      const finish = (tenant: unknown) => noteNext(tenant, null, true);

      const openSince = async (tenant: unknown) =>
        (await lookupsDue(tenant)).map((open) => hoursAgo(open.since));

      it("looks an account up again once a day, from an hour before the last look-up began", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await finish(id.TA);
          await letTimePass(db, id.TA, "23 hours");
          await expect(openSince(id.TA)).resolves.toEqual([]);
          await letTimePass(db, id.TA, "2 hours");
          await expect(openSince(id.TA)).resolves.toEqual([26]);
          await finish(id.TA);
          await expect(openSince(id.TA)).resolves.toEqual([]);
        }));

      it("leaves out nothing that came in between the last look-up and a pause", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await finish(id.TA);
          await letTimePass(db, id.TA, "5 hours");
          await changeReceiving(db, id, "pause");
          await letTimePass(db, id.TA, "2 hours");
          await changeReceiving(db, id, "resume");
          await expect(openSince(id.TA)).resolves.toEqual([8]);
        }));

      it.each<[string, string | null, number[]]>([
        ["goes on with the next page", "mail_page_1", [26]],
        ["starts over with the newest message", null, []],
      ])(
        "counts a look-up from when it began, and it %s",
        (_name, next, owed) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            await letTimePass(db, id.TA, "5 hours");
            await noteNext(id.TA, next);
            await finish(id.TA);
            await letTimePass(db, id.TA, "20 hours");
            await expect(openSince(id.TA)).resolves.toEqual(owed);
          }),
      );
    });

    describe("a key that Resend refuses", () => {
      const databaseTime = async () => {
        const { rows } = await db.query("select clock_timestamp()::text as at");

        return readColumn(rows[0], "at");
      };

      const refused = async (
        tenant: unknown,
        key: unknown,
        more: {
          outcome?: string;
          environment?: string;
          askedAt?: unknown;
        } = {},
      ) => {
        const {
          outcome = "key_refused",
          environment = ENVIRONMENT,
          askedAt = await databaseTime(),
        } = more;

        return await asServer(db, "mail_receiving_key_refused", [
          tenant,
          key,
          environment,
          outcome,
          askedAt,
        ]);
      };

      it.each(["key_refused", "key_sends_only"])(
        "stops counting until it is proved again (%s)",
        (outcome) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const key = await secretOf(id.TA, "receiving_key");

            for (const noted of [true, false]) {
              await expect(
                refused(id.TA, key, { outcome }),
              ).resolves.toMatchObject({ value: noted });
            }

            await expect(receivingStatus(db, id)).resolves.toMatchObject({
              state: "unproved",
              reason: "key_unproved",
              account: outcome,
            });
            await expect(changesOf(id.TA, "key_refused")).resolves.toEqual([
              { user_id: null, details: { generation: 1, key, outcome } },
            ]);

            await checkReceiving(db, id);
            await expect(receivingStatus(db, id)).resolves.toMatchObject({
              state: "ready",
            });
          }),
      );

      it("ends at once when it is the old account's, and the gap is recorded", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const old = await secretOf(id.TA, "receiving_key");
          await changeAccount(id);

          await expect(refused(id.TA, old)).resolves.toMatchObject({
            value: true,
          });
          await expect(lookupsDue(id.TA)).resolves.toMatchObject([
            { generation: 2 },
          ]);
          await expect(changesOf(id.TA, "lookup_ended")).resolves.toMatchObject(
            [{ details: { of_generation: 1, not_looked_up_since: someText } }],
          );
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "ready",
          });
        }));

      it("changes nothing for a key that is not in use, or with an answer that says nothing about it", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await makeReady(db, id, "BRAVO");
          const key = await secretOf(id.TA, "receiving_key");
          await saveKey(db, id, "receiving-later");
          const pending = await secretOf(id.TA, "receiving_key", "pending");

          for (const [tenant, secret, environment] of [
            [id.TB, key, ENVIRONMENT],
            [id.TA, pending, ENVIRONMENT],
            [id.TA, await secretOf(id.TA), ENVIRONMENT],
            [id.TA, randomUUID(), ENVIRONMENT],
            [id.TA, key, "preview"],
          ]) {
            await expect(
              refused(tenant, secret, { environment }),
            ).resolves.toMatchObject({ value: false });
          }

          await expect(
            refused(id.TA, key, { outcome: "unavailable" }),
          ).resolves.toMatchObject({ code: INVALID });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "ready",
          });
        }));

      it("counts the newest answer about a key, whichever comes in last", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const key = await secretOf(id.TA, "receiving_key");
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          const { asked_at } = await readKey(id.TA, inbound);
          await checkReceiving(db, id);

          for (const askedAt of [asked_at, "2026-01-01T00:00:00Z", null]) {
            await expect(
              refused(id.TA, key, { askedAt }),
            ).resolves.toMatchObject({ value: false });
          }

          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "ready",
          });

          const asked = await askCheck(db, id);
          await expect(refused(id.TA, key)).resolves.toMatchObject({
            value: true,
          });
          await recordCheck(db, id, asked);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            account: "key_refused",
          });
        }));
    });

    describe("the address people answer to", () => {
      const proved = async (id: Ids, address = today(id)) =>
        (
          await asGuard(
            id.TA,
            "select private.mail_return_address_proved($1, $2) as answer",
            [id.TA, address],
          )
        ).value;

      it("counts as before while its domain is on today's path", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending", domainOf(id.TA));
          await expect(proved(id)).resolves.toBe(true);
          await makeReady(db, id);
          await changeReceiving(db, id, "pause");
          await expect(proved(id)).resolves.toBe(true);
          await expect(proved(id, own(id))).resolves.toBe(false);
        }));

      it("counts after the move for as long as the organization's own address takes its mail", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await moveSenderDomain(id);
          await expect(proved(id)).resolves.toBe(true);

          await letTimePass(db, id.TA, "3 days");
          await expect(proved(id)).resolves.toBe(true);
          await changeReceiving(db, id, "pause");
          await expect(proved(id)).resolves.toBe(true);
        }));

      it.each<[string, (id: Ids) => Promise<void>]>([
        ["receiving has ended", change("remove")],
        ["its secrets were stopped", change("stop_secrets")],
        ["Resend refuses the key", refuseKey],
        [
          "the signed address is off",
          async (id) => {
            await checkReceiving(db, id, {
              address: { outcome: "disabled" },
              domains: null,
            });
          },
        ],
        [
          "Resend no longer has the domain",
          async (id) => {
            await checkReceiving(db, id, { domains: { items: [] } });
          },
        ],
        [
          "the domain is not ready any more",
          async (id) => {
            await checkReceiving(db, id, {
              domains: { items: [domainItem(domainOf(id.TA), "failed")] },
            });
          },
        ],
        ["the organization sends from another account", sendElsewhere],
        [
          "it sends from another account and is paused",
          async (id) => {
            await sendElsewhere(id);
            await changeReceiving(db, id, "pause");
          },
        ],
      ])("does not count after the move once %s", (_name, happen) =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await moveSenderDomain(id);
          await happen(id);
          await expect(proved(id)).resolves.toBe(false);
        }),
      );
    });

    describe("what an administrator sees", () => {
      it("shows when mail last came in, and how many messages wait for the key", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            last_message_at: null,
            waiting_messages: 0,
          });

          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          const failed = await takeIn(id.TA, mailTo([own(id)]));
          const sealed = await takeIn(id.TA, mailTo([own(id)]));
          await takeIn(id.TA, mailTo([own(id)]));
          await waitForKey(inbound);
          await failToRead(failed, "inbound_body_provider_error");
          await waitForKey(sealed);
          await withdraw(sealed);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            last_message_at: someText,
            waiting_messages: 1,
          });
          await expect(receivingStatus(db, id, "BRAVO")).resolves.toMatchObject(
            { last_message_at: null, waiting_messages: 0 },
          );
        }));

      it("shows how many messages are on hold here, and the next check has them looked up again", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await letTimePass(db, id.TA, "1 hour");
          await connectSender(db, id.TB, "sending-b", domainOf(id.TB));

          const mail = mailTo([`help@${domainOf(id.TB)}`], {
            received_at: new Date(Date.now() - 72 * 3_600_000).toISOString(),
          });

          const newer = mailTo([`help@${domainOf(id.TB)}`]);
          const secret = await secretOf(id.TA);

          for (const answer of [
            await store(id.TA, secret, mail),
            await lookUp(id.TA, mail),
            await store(id.TA, secret, newer),
          ]) {
            expect(answer).toMatchObject({ outcome: "held" });
          }

          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            held_messages: 2,
          });
          await onTodaysPath(newer);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            held_messages: 1,
          });
          await expect(receivingStatus(db, id, "BRAVO")).resolves.toMatchObject(
            { held_messages: 0 },
          );

          await disconnect(id.TB);
          await expect(
            lookupsDue(id.TA).then(([open]) => hoursAgo(open?.since)),
          ).resolves.toBeLessThan(72);
          await checkReceiving(db, id);
          await expect(
            lookupsDue(id.TA).then(([open]) => hoursAgo(open?.since)),
          ).resolves.toBe(72);

          await expect(lookUp(id.TA, mail)).resolves.toMatchObject({
            created: true,
          });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            held_messages: 0,
          });
        }));
    });

    describe("why an email could not be read", () => {
      const reasonsFor = (
        id: Ids,
        who: Person,
        tenant: unknown,
        mail: string[],
      ) =>
        attempt(
          db,
          () => actAs(db, id, who),
          "select * from public.admin_unread_mail_reasons($1, $2)",
          [tenant, mail],
        );

      it("names the three reasons with words of their own, and no other text", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);

          const errors = [
            "inbound_receiving_message_too_large",
            "inbound_receiving_message_missing",
            KEY_GONE,
            "Ana <ana@person.example> could not be read",
          ];

          const mail: string[] = [];

          for (const error of errors) {
            const inbound = await takeIn(id.TA, mailTo([own(id)]));
            await failToRead(inbound, error);
            mail.push(inbound);
          }

          mail.push(await takeIn(id.TA, mailTo([own(id)])));
          const answer = await reasonsFor(id, "ADMIN", id.TA, mail);
          expect(answer.message).toBe("");
          expect(
            readRows(answer.rows).toSorted((a, b) =>
              readText(a.reason).localeCompare(readText(b.reason)),
            ),
          ).toEqual([
            { inbound_email_id: mail[2], reason: errors[2] },
            { inbound_email_id: mail[1], reason: errors[1] },
            { inbound_email_id: mail[0], reason: errors[0] },
          ]);
          await expect(
            reasonsFor(id, "BRAVO", id.TB, mail),
          ).resolves.toMatchObject({ message: "", rows: [] });
          await expect(
            reasonsFor(id, "BRAVO", id.TA, mail),
          ).resolves.toMatchObject({ code: REFUSED });
        }));
    });

    describe("who can reach it", () => {
      it("closes its tables to the browser, the server key and every other organization", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const inbound = await takeIn(id.TA, mailTo([own(id)]));
          await read(id.TA, inbound, own(id));

          for (const table of TABLES) {
            const { rows } = await db.query(
              `select c.relrowsecurity and c.relforcerowsecurity as forced,
                      (select count(*)::int from pg_policy where polrelid = c.oid) as policies,
                      (select count(*)::int from unnest(array['anon', 'authenticated', 'service_role']) as r(name)
                        where has_any_column_privilege(r.name, c.oid, 'select, insert, update')
                           or has_table_privilege(r.name, c.oid, 'delete, truncate')) as readers,
                      has_any_column_privilege('tenant_guard', c.oid, 'update') as changes
                 from pg_class as c where c.oid = $1::regclass`,
              [`private.${table}`],
            );

            expect(rows, table).toEqual([
              {
                forced: true,
                policies: 1,
                readers: 0,
                changes: table === "mail_receiving_origins",
              },
            ]);

            const seen = async (tenant: unknown) =>
              (
                await asGuard(
                  tenant,
                  `select tenant_id from private.${table}`,
                  [],
                )
              ).rows.length;

            await expect(seen(id.TB), table).resolves.toBe(0);
            await expect(seen(id.TA), table).resolves.toBe(1);
          }
        }));

      it("opens its functions to the server only, and its helpers to nobody but the guard", async () => {
        const { rows } = await db.query(
          `select p.oid::regprocedure::text as name,
                  array(select r.name from unnest(array['anon', 'authenticated', 'service_role', 'tenant_guard']) as r(name)
                         where has_function_privilege(r.name, p.oid, 'execute')) as may
             from pg_catalog.pg_proc as p join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'tenant_guard')
              and p.proname = any($1::text[])
            order by 1`,
          [
            [
              "admin_unread_mail_reasons",
              "arrived_mail_keys",
              "forget_mail_origin",
              "mail_delivery_evidence",
              "mail_domain_comes_in",
              "mail_domain_moved",
              "mail_names_other_organization",
              "mail_receiving_apply_event",
              "mail_receiving_door",
              "mail_receiving_due",
              "mail_receiving_evidence",
              "lock_mail_waiting_change",
              "mail_receiving_key_refused",
              "mail_receiving_note_lookup",
              "mail_receiving_read_key",
              "mail_receiving_record_origin",
              "mail_receiving_refused",
              "mail_receiving_store",
              "end_receiving_overlap",
              "usable_receiving_secrets",
            ],
          ],
        );

        expect(
          readRows(rows).map(
            (row) =>
              `${readText(row.name)}: ${[row.may].flat().join(", ") || "nobody"}`,
          ),
        ).toEqual([
          "admin_unread_mail_reasons(uuid,uuid[]): authenticated",
          "mail_receiving_apply_event(uuid,uuid,text,jsonb): service_role",
          "mail_receiving_door(uuid,text): service_role",
          "mail_receiving_due(text,integer): service_role",
          "mail_receiving_key_refused(uuid,uuid,text,text,timestamp with time zone): service_role",
          "mail_receiving_note_lookup(uuid,integer,timestamp with time zone,text,boolean): service_role",
          "mail_receiving_read_key(uuid,uuid,text): service_role",
          "mail_receiving_record_origin(uuid,uuid,uuid,jsonb): service_role",
          "mail_receiving_refused(uuid,text): service_role",
          "mail_receiving_store(uuid,uuid,text,jsonb): service_role",
          "private.arrived_mail_keys(uuid,text,uuid[]): tenant_guard",
          "private.end_receiving_overlap(uuid,uuid): nobody",
          "private.forget_mail_origin(): nobody",
          "private.lock_mail_waiting_change(): nobody",
          "private.mail_delivery_evidence(uuid,uuid): tenant_guard",
          "private.mail_domain_comes_in(uuid,text): nobody",
          "private.mail_domain_moved(uuid,text): nobody",
          "private.mail_names_other_organization(uuid,integer,text[]): nobody",
          "private.mail_receiving_evidence(uuid,uuid): tenant_guard",
          "private.usable_receiving_secrets(uuid,text): tenant_guard",
          "tenant_guard.admin_unread_mail_reasons(uuid,uuid[]): authenticated, tenant_guard",
          "tenant_guard.mail_receiving_read_key(uuid,uuid,text): service_role, tenant_guard",
          "tenant_guard.mail_receiving_record_origin(uuid,uuid,uuid,jsonb): service_role, tenant_guard",
        ]);
      });
    });

    it("leaves nothing behind when it is taken back, and refuses once mail has come in", () =>
      inTransaction(db, async (id) => {
        await db.query("set local search_path = ''");

        const objects = async () =>
          readRows(
            (
              await db.query(
                `select p.oid::regprocedure || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text, '') as name
                   from pg_catalog.pg_proc as p join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
                  where n.nspname in ('public', 'private', 'tenant_guard') and p.prokind = 'f'
                 union all
                 select c.oid::regclass || ' ' || coalesce(c.relacl::text, '')
                   from pg_catalog.pg_class as c join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
                  where n.nspname in ('public', 'private')
                 union all
                 select tgrelid::regclass || '.' || tgname
                   from pg_catalog.pg_trigger where tgrelid = 'public.email_inbound_messages'::regclass and not tgisinternal`,
              )
            ).rows,
          )
            .map((row) => readText(row.name))
            .toSorted();

        const signatureOf = (name: string) => name.split(" ")[0] ?? name;
        await db.query("savepoint with_later_ones");

        for (const file of SUPPORT_ADDRESSES_NEWEST_FIRST) {
          await db.query(migrationBody(`supabase/migrations/rollback_${file}`));
        }

        const after = await objects();
        await db.query("savepoint taken_back");
        await db.query(migrationBody(ROLLBACK));
        const before = await objects();
        const kept = new Set(before.map(signatureOf));

        expect(
          after
            .map(signatureOf)
            .filter((name) => !kept.has(name))
            .filter((name) => !name.includes("_pkey")),
        ).toHaveLength(23 + TABLES.length + 3 + 2);

        expect(
          before
            .filter((name) => !after.includes(name))
            .map(signatureOf)
            .toSorted(),
        ).toEqual([
          "private.mail_return_address_proved(uuid,text)",
          "public.mail_inbound_store(jsonb)",
          "tenant_guard.mail_receiving_status(uuid,uuid,uuid,text)",
        ]);

        const { rows: bodies } = await db.query(
          `select p.proname as name, md5(p.prosrc) as body from pg_catalog.pg_proc as p
            where p.oid in ('public.mail_inbound_store(jsonb)'::regprocedure,
                            'private.mail_return_address_proved(uuid,text)'::regprocedure)
            order by p.proname`,
        );

        expect(bodies).toEqual([
          {
            name: "mail_inbound_store",
            body: "a74db25bf75b572018253cefd586dd50",
          },
          {
            name: "mail_return_address_proved",
            body: "4e510de06ab3a7e4488c16f4aff0240f",
          },
        ]);

        await db.query(migrationBody(MIGRATION));
        await expect(objects()).resolves.toEqual(after);
        await db.query("rollback to savepoint with_later_ones");

        await makeReady(db, id);
        await takeIn(id.TA, mailTo([own(id)]));

        for (const file of SUPPORT_ADDRESSES_NEWEST_FIRST) {
          await db.query(migrationBody(`supabase/migrations/rollback_${file}`));
        }

        await db.query("savepoint arrived");
        await expect(db.query(migrationBody(ROLLBACK))).rejects.toThrow(
          /Roll forward instead/,
        );
        await db.query("rollback to savepoint arrived");
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806: two calls about arriving mail at once (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const other = new Client({ connectionString: ADMIN_URL });
    const id = newIds();
    const server = `${randomUUID()}.example.test`;

    const call = async (client: Client, fn: string, values: unknown[]) => {
      await client.query("begin");
      await client.query("set local statement_timeout = '20s'");

      return await serverOk(client, fn, values);
    };

    const waits = async (client: Client) => {
      const { rows } = await client.query("select pg_backend_pid() as pid");
      const pid = readColumn(rows[0], "pid");

      return () =>
        expect
          .poll(
            async () =>
              readRows(
                (
                  await db.query(
                    "select cardinality(pg_blocking_pids($1)) > 0 as waits",
                    [pid],
                  )
                ).rows,
              ),
            { timeout: 15_000, interval: 50 },
          )
          .toEqual([{ waits: true }]);
    };

    const signing = async () => {
      const { rows } = await db.query(
        `select id from private.tenant_resend_secret_revisions
          where tenant_id = $1 and purpose = 'signing_secret' and state = 'current'`,
        [id.TA],
      );

      return idOf(rows[0]);
    };

    const stored = async (mail: Mail) => {
      const { rows } = await db.query(
        `select m.id, m.received_via_connection as signed,
                (select count(*)::int from private.mail_receiving_arrivals as a where a.inbound_email_id = m.id) as arrivals
           from public.email_inbound_messages as m where m.resend_email_id = $1`,
        [mail.resend_email_id],
      );

      return readRows(rows);
    };

    beforeAll(async () => {
      await db.connect();
      await other.connect();
      await db.query("begin");
      await insertPeople(db, id);
      await qualify(db, server);
      await connectSender(db, id.TA, "sending", domainOf(id.TA));
      await sendMail(db, id.TA);
      await saveKey(db, id, "receiving");
      await checkReceiving(db, id, {
        domains: {
          items: [domainItem(`in.${domainOf(id.TA)}`, "ready", { server })],
        },
      });
      await db.query("commit");
    });

    afterAll(async () => {
      await db.query("rollback");
      await other.query("rollback");

      const { rows } = await db.query(
        "select array_agg(user_id) as users from authz.memberships where tenant_id = any($1::uuid[])",
        [[id.TA, id.TB]],
      );

      await db.query(
        "delete from private.mail_receiving_sources where mail_server = $1",
        [server],
      );
      await removeTenantsAndLogins(db, {
        tenants: [readText(id.TA), readText(id.TB)],
        users: [readColumn(rows[0], "users")].flat().map(readText),
      });
      await other.end();
      await db.end();
    });

    it("stores one message for one event that Resend delivers twice at once", async () => {
      const mail = mailTo([own(id)]);

      const values = [
        id.TA,
        await signing(),
        ENVIRONMENT,
        JSON.stringify(mail),
      ];

      const blocked = await waits(other);

      await expect(
        call(db, "mail_receiving_store", values),
      ).resolves.toMatchObject({ created: true });
      const second = call(other, "mail_receiving_store", values);
      await blocked();
      await db.query("commit");

      await expect(second).resolves.toMatchObject({
        outcome: "stored",
        created: false,
      });
      await other.query("commit");
      await expect(stored(mail)).resolves.toMatchObject([
        { signed: true, arrivals: 1 },
      ]);
    });

    it.each([
      ["the signed address", true],
      ["today's path", false],
    ])(
      "gives a message that comes in on both paths at once to %s when that is first",
      async (_name, signedFirst) => {
        const mail = mailTo([today(id)]);

        const signed = async (client: Client) =>
          await call(client, "mail_receiving_store", [
            id.TA,
            await signing(),
            ENVIRONMENT,
            JSON.stringify(mail),
          ]);

        const shared = (client: Client) =>
          call(client, "mail_inbound_store", [
            JSON.stringify({
              ...mail,
              event_id: `msg_${randomUUID()}`,
              legacy_event_id: null,
            }),
          ]);

        const [first, later] = signedFirst
          ? [signed, shared]
          : [shared, signed];

        const blocked = await waits(other);
        await expect(first(db)).resolves.toMatchObject({ created: true });
        const second = later(other);
        await blocked();
        await db.query("commit");

        await expect(second).resolves.toMatchObject({ created: false });
        await other.query("commit");
        await expect(stored(mail)).resolves.toMatchObject([
          { signed: signedFirst, arrivals: signedFirst ? 1 : 0 },
        ]);
      },
    );

    it("hands a waiting message on once when the regular job runs twice at the same moment", async () => {
      const mail = mailTo([own(id)]);

      const { id: inbound } = await call(db, "mail_receiving_store", [
        id.TA,
        await signing(),
        ENVIRONMENT,
        JSON.stringify(mail),
      ]);

      await db.query("commit");
      await call(db, "inbound_email_record_body", [
        id.TA,
        inbound,
        "attempt_failed",
        1,
        null,
        null,
        null,
        null,
        null,
        WAITING,
      ]);
      await db.query("commit");

      const ours = {
        tenant_id: id.TA,
        id: inbound,
        resend_email_id: mail.resend_email_id,
      };

      const both = [
        await call(db, "mail_receiving_due", [ENVIRONMENT, 20]),
        await call(other, "mail_receiving_due", [ENVIRONMENT, 20]),
      ];

      await db.query("commit");
      await other.query("commit");
      expect(both).toMatchObject([{ read_again: [ours] }, { read_again: [] }]);
    });

    it("takes nothing with a secret that is stopped at the same moment", async () => {
      const mail = mailTo([own(id)]);
      const secret = await signing();
      const blocked = await waits(other);

      await db.query("begin");
      await expect(changeReceiving(db, id, "stop_secrets")).resolves.toEqual({
        outcome: "changed",
      });

      const late = call(other, "mail_receiving_store", [
        id.TA,
        secret,
        ENVIRONMENT,
        JSON.stringify(mail),
      ]);

      await blocked();
      await db.query("commit");
      await expect(late).resolves.toEqual(CLOSED);
      await other.query("commit");
      await expect(stored(mail)).resolves.toEqual([]);
    });
  },
);
