import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readBoolean,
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
  asPerson,
  askCheck,
  askDomain,
  asServer,
  attempt,
  callerOf,
  changeReceiving,
  checkDomain,
  checkReceiving,
  comparedKey,
  connectSender,
  digest,
  domainItem,
  domainOf,
  factsOf,
  impactOf,
  insertPeople,
  inTransaction,
  keyOf,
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
import type { Asked, Found, Ids, Person } from "./receiving-harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import {
  RECEIVING_NEWEST_FIRST,
  SAVED_ROUTES,
} from "./support-address-migrations";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const NAME = "20270357366822_al1806_receiving_connection";

const MIGRATION = `supabase/migrations/${NAME}.sql`;

const ROLLBACK = `supabase/migrations/rollback_${NAME}.sql`;

const TABLES = [
  "tenant_resend_accounts",
  "tenant_resend_receiving",
  "tenant_resend_secret_revisions",
  "tenant_resend_evidence",
  "tenant_resend_moved_domains",
  "tenant_resend_lookups",
];

const REFUSED = "42501";

const NO_ORGANIZATION = "22004";

const someText: unknown = expect.any(String);

const COMMANDS: [string, (number | string)[]][] = [
  ["mail_receiving_status", []],
  ["mail_receiving_save_key", [0, JSON.stringify(keyOf("receiving"))]],
  ["mail_receiving_check_context", []],
  ["mail_receiving_record_check", [0, "{}"]],
  ["mail_receiving_change", [0, "pause"]],
  ["mail_receiving_key_known", [digest("receiving")]],
  ["mail_receiving_domain_context", []],
  [
    "mail_receiving_record_domain",
    ['{"name":"in.example.test","outcome":"missing"}'],
  ],
];

const callOf = (fn: string, count: number) =>
  `select public.${fn}(${Array.from({ length: count }, (_, index) => `$${index + 1}`).join(", ")})`;

describe.skipIf(!ADMIN_URL)(
  "AL-1806: the receiving side of an organization's Resend connection (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const stateOf = async (id: Ids, who?: Person) => {
      const status = await receivingStatus(db, id, who);

      return [status.state, status.reason];
    };

    const secretsOf = async (tenant: unknown) => {
      const { rows } = await db.query(
        `select purpose, state, sealed is not null as held, generation
           from private.tenant_resend_secret_revisions where tenant_id = $1 order by created_at, id`,
        [tenant],
      );

      return readRows(rows).map(
        (row) =>
          `${readText(row.purpose)} ${readText(row.state)} ${row.held === true ? "held" : "erased"} ${String(row.generation)}`,
      );
    };

    const movedOf = async (tenant: unknown) => {
      const { rows } = await db.query(
        "select generation || ' ' || domain as name from private.tenant_resend_moved_domains where tenant_id = $1 order by 1",
        [tenant],
      );

      return readRows(rows).map((row) => row.name);
    };

    const lookupsOf = async (tenant: unknown) => {
      const { rows } = await db.query(
        `select generation || ' ' || coalesce(round(extract(epoch from now() - since) / 3600) || 'h', 'none') as owed
           from private.tenant_resend_lookups where tenant_id = $1 order by generation`,
        [tenant],
      );

      return readRows(rows).map((row) => row.owed);
    };

    const nothingOwed = (tenant: unknown) =>
      db.query(
        "update private.tenant_resend_lookups set since = null, begun_at = null, after_message = null where tenant_id = $1",
        [tenant],
      );

    const changesOf = async (tenant: unknown, action: string) => {
      const { rows } = await db.query(
        `select user_id, details - 'generation' - 'revision' - 'key' as details
           from public.audit_logs where tenant_id = $1 and action = 'email_receiving.' || $2 order by created_at, id`,
        [tenant, action],
      );

      return readRows(rows);
    };

    const headOf = async (tenant: unknown) => {
      const { rows } = await db.query(
        "select * from private.tenant_resend_receiving where tenant_id = $1",
        [tenant],
      );

      return readRow(rows[0]);
    };

    const connectionsOf = (tenant: unknown) =>
      attempt(
        db,
        async () => {
          await db.query("set local role tenant_guard");
          await db.query(
            "select set_config('app.current_tenant_id', $1, true)",
            [tenant],
          );
        },
        "select * from private.mail_receiving_connections($1)",
        [tenant],
      );

    describe("who can reach it", () => {
      it("closes its tables to the browser, the server key and every other organization", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);

          for (const table of TABLES) {
            const { rows } = await db.query(
              `select c.relrowsecurity and c.relforcerowsecurity as forced,
                      (select count(*)::int from pg_policy where polrelid = c.oid) as policies,
                      (select count(*)::int from unnest(array['anon', 'authenticated', 'service_role']) as r(name)
                        where has_any_column_privilege(r.name, c.oid, 'select, insert, update')
                           or has_table_privilege(r.name, c.oid, 'delete, truncate')) as readers
                 from pg_class as c where c.oid = $1::regclass`,
              [`private.${table}`],
            );

            expect(rows, table).toEqual([
              { forced: true, policies: 1, readers: 0 },
            ]);

            const seen = async (tenant: unknown) =>
              (
                await attempt(
                  db,
                  async () => {
                    await db.query("set local role tenant_guard");
                    await db.query(
                      "select set_config('app.current_tenant_id', $1, true)",
                      [tenant],
                    );
                  },
                  `select tenant_id from private.${table}`,
                )
              ).rows.length;

            await expect(seen(id.TB), table).resolves.toBe(0);
            await expect(seen(id.TA), table).resolves.toBeGreaterThan(0);
          }
        }));

      it("lets a command change only how an organization receives now and the state of a secret", async () => {
        const { rows } = await db.query(
          `select format('%s.%s', c.relname, a.attname) as name
             from pg_class as c join pg_attribute as a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
            where c.oid = any($1::regclass[]) and has_column_privilege('tenant_guard', c.oid, a.attnum, 'update')
            order by 1`,
          [TABLES.map((table) => `private.${table}`)],
        );

        expect(rows.map((row) => readColumn(row, "name"))).toEqual([
          "tenant_resend_lookups.after_message",
          "tenant_resend_lookups.begun_at",
          "tenant_resend_lookups.changed_at",
          "tenant_resend_lookups.since",
          "tenant_resend_receiving.changed_at",
          "tenant_resend_receiving.changed_by",
          "tenant_resend_receiving.connection_id",
          "tenant_resend_receiving.environment",
          "tenant_resend_receiving.generation",
          "tenant_resend_receiving.last_refused_at",
          "tenant_resend_receiving.paused_at",
          "tenant_resend_receiving.paused_reason",
          "tenant_resend_receiving.removed_at",
          "tenant_resend_receiving.revision",
          "tenant_resend_receiving.route_id",
          "tenant_resend_secret_revisions.ended_at",
          "tenant_resend_secret_revisions.generation",
          "tenant_resend_secret_revisions.key_id",
          "tenant_resend_secret_revisions.overlap_until",
          "tenant_resend_secret_revisions.sealed",
          "tenant_resend_secret_revisions.state",
        ]);
      });

      it.each(COMMANDS)(
        "answers %s for a tenant administrator of the organization only",
        (command, values) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);

            const codeFor = async (membership: unknown, user: unknown) =>
              (
                await asServer(db, command, [
                  membership,
                  user,
                  "local",
                  ...values,
                ])
              ).code;

            await expect(codeFor(id.mADMIN, id.ADMIN)).resolves.toBeNull();

            for (const who of ["AGENT", "CARER", "DONOR"]) {
              await expect(codeFor(id[`m${who}`], id[who]), who).resolves.toBe(
                REFUSED,
              );
            }

            await expect(codeFor(id.mADMIN, id.COLLEAGUE)).resolves.toBe(
              REFUSED,
            );
            await expect(codeFor(id.mBRAVO, id.ADMIN)).resolves.toBe(REFUSED);
            await expect(codeFor(randomUUID(), id.ADMIN)).resolves.toBe(
              NO_ORGANIZATION,
            );
            await expect(codeFor(id.mADMIN, null)).resolves.toBe(REFUSED);

            const direct = await asPerson(
              db,
              id,
              "ADMIN",
              callOf(command, 3 + values.length),
              [id.mADMIN, id.ADMIN, "local", ...values],
            );

            expect(direct.code).toBe(REFUSED);

            await db.query(
              "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
              [id.mADMIN],
            );
            await expect(codeFor(id.mADMIN, id.ADMIN)).resolves.toBe(REFUSED);
            await expect(
              codeFor(id.mCOLLEAGUE, id.COLLEAGUE),
            ).resolves.toBeNull();

            await db.query(
              "update public.tenants set status = 'suspended' where id = $1",
              [id.TA],
            );
            await expect(codeFor(id.mCOLLEAGUE, id.COLLEAGUE)).resolves.toBe(
              REFUSED,
            );
          }),
      );
    });

    it("answers an organization without a connection in the same shape", () =>
      inTransaction(db, async (id) => {
        const without = await receivingStatus(db, id);
        await connectSender(db, id.TA, "sending");

        expect(without).toMatchObject({
          connected: false,
          revision: 0,
          state: "unproved",
          reason: "disconnected",
          route_id: null,
          domains: [],
        });
        expect(Object.keys(without).toSorted()).toEqual(
          Object.keys(await receivingStatus(db, id)).toSorted(),
        );
      }));

    const domainsOf = async (tenant: unknown) =>
      (await connectionsOf(tenant)).rows.map(
        (row) =>
          `${readText(row.receiving_domain)} ${readText(row.domain_state)}`,
      );

    const recordsOf = async (tenant: unknown, domain: string) => {
      const { connection_id } = await headOf(tenant);

      const answer = await attempt(
        db,
        async () => {
          await db.query("set local role tenant_guard");
          await db.query(
            "select set_config('app.current_tenant_id', $1, true)",
            [tenant],
          );
        },
        `select record_type, name, value, priority, status
           from private.mail_receiving_domain_records($1, $2, $3)`,
        [tenant, connection_id, domain],
      );

      expect(answer.code, answer.message).toBeNull();

      return answer.rows;
    };

    describe("what the release has to record first", () => {
      it("ships without a tested mail server, and lets nobody but the release add one", async () => {
        const { rows } = await db.query(
          "select mail_server from private.mail_receiving_sources where mail_server not like '%.example.test'",
        );

        expect(rows).toEqual([]);

        const { rows: rights } = await db.query(
          `select r.name || ' ' || p.name as name
             from unnest(array['anon', 'authenticated', 'service_role', 'tenant_guard']) as r(name)
            cross join unnest(array['select', 'insert', 'update', 'delete', 'truncate']) as p(name)
            where has_table_privilege(r.name, 'private.mail_receiving_sources', p.name)`,
        );

        expect(rights).toEqual([{ name: "tenant_guard select" }]);
      });

      it("is never ready, shows no address and moves nobody before that", () =>
        inTransaction(db, async (id) => {
          await db.query("delete from private.mail_receiving_sources");
          await connectSender(db, id.TA, "sending");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving");
          const asked = await askCheck(db, id);

          expect(asked).toMatchObject({ outcome: "ready", route_id: null });

          await recordCheck(
            db,
            id,
            { ...asked, route_id: "guessed" },
            { address: { outcome: "ready" } },
          );
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            reason: "source_unqualified",
            account: "same",
            address: null,
            route_id: null,
            moved_domains: [],
          });
          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key current held 1",
          ]);
          await expect(domainsOf(id.TA)).resolves.toEqual([
            `in.${domainOf(id.TA)} unqualified`,
          ]);

          await checkDomain(db, id, domainItem("a.example.test", "pending"));
          await expect(domainsOf(id.TA)).resolves.toContain(
            "a.example.test pending",
          );
          await expect(movedOf(id.TA)).resolves.toEqual([]);

          await qualify(db, MAIL_SERVER);
          await expect(stateOf(id)).resolves.toEqual([
            "unproved",
            "no_signed_address",
          ]);
          await checkReceiving(db, id);
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);
        }));

      it("stays closed while only the check of senders is recorded", () =>
        inTransaction(db, async (id) => {
          await db.query("delete from private.mail_receiving_sources");
          await qualify(db, MAIL_SERVER, "sender_domain");
          await connectSender(db, id.TA, "sending");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving");
          const asked = await askCheck(db, id);

          expect(asked.route_id).toBeNull();
          await recordCheck(db, id, { ...asked, route_id: "guessed" });

          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            reason: "source_unqualified",
            address: null,
            route_id: null,
            moved_domains: [],
          });
          await expect(domainsOf(id.TA)).resolves.toEqual([
            `in.${domainOf(id.TA)} unqualified`,
          ]);
        }));

      it("keeps a domain on another mail server on today's path", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const elsewhere = { server: "other.example.test" };

          await checkReceiving(db, id, {
            domains: {
              items: [
                domainItem("a.example.test"),
                domainItem("b.example.test", "ready", elsewhere),
              ],
            },
          });
          await expect(domainsOf(id.TA)).resolves.toEqual([
            "a.example.test ready",
            "b.example.test unqualified",
          ]);
          await expect(movedOf(id.TA)).resolves.toEqual([
            "1 a.example.test",
            `1 in.${domainOf(id.TA)}`,
          ]);

          await qualify(db, elsewhere.server);
          await expect(domainsOf(id.TA)).resolves.toEqual([
            "a.example.test ready",
            "b.example.test not_moved",
          ]);

          await checkDomain(
            db,
            id,
            domainItem("b.example.test", "ready", elsewhere),
          );
          await expect(domainsOf(id.TA)).resolves.toEqual([
            "a.example.test ready",
            "b.example.test ready",
          ]);
          await expect(movedOf(id.TA)).resolves.toContain("1 b.example.test");
        }));
    });

    describe("saving the receiving key", () => {
      it("keeps a new key apart until it is proved", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending");

          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            connected: true,
            revision: 0,
            state: "unproved",
            reason: "no_key",
            route_id: null,
          });

          await expect(saveKey(db, id, "receiving-1")).resolves.toEqual({
            outcome: "saved",
          });

          const status = await receivingStatus(db, id);

          expect(status).toMatchObject({
            revision: 1,
            state: "unproved",
            reason: "key_unproved",
            key_hint: null,
            waiting_key_hint: "ng-1",
          });
          expect(status.route_id).toEqual(expect.any(String));
          expect(JSON.stringify(status)).not.toContain("sealed:");
          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key pending held 1",
          ]);

          await saveKey(db, id, "receiving-2");

          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key retired erased 1",
            "receiving_key pending held 1",
          ]);

          const { rows } = await db.query(
            "select user_id, details::text as details from public.audit_logs where tenant_id = $1 and action = 'email_receiving.key_saved'",
            [id.TA],
          );

          expect(rows).toHaveLength(2);
          expect(readColumn(rows[0], "user_id")).toBe(id.ADMIN);
          expect(JSON.stringify(rows)).not.toMatch(/sealed:|ng-1|ng-2/);
        }));

      it("refuses a key that was typed on an older page", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending");
          await saveKey(db, id, "receiving-1");

          await expect(
            serverOk(db, "mail_receiving_save_key", [
              ...callerOf(id, "COLLEAGUE"),
              0,
              await comparedKey(db, id.TA, keyOf("receiving-2")),
            ]),
          ).resolves.toEqual({ outcome: "stale" });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            waiting_key_hint: "ng-1",
          });
        }));

      it("needs a connection, and leaves a connection of another deployment alone", () =>
        inTransaction(db, async (id) => {
          const save = async (environment: string, revision: number) =>
            await serverOk(db, "mail_receiving_save_key", [
              id.mADMIN,
              id.ADMIN,
              environment,
              revision,
              await comparedKey(db, id.TA, keyOf("receiving")),
            ]);

          await expect(save("local", 0)).resolves.toEqual({
            outcome: "not_connected",
          });

          await connectSender(db, id.TA, "sending");
          await save("production", 0);

          await expect(save("local", 1)).resolves.toEqual({
            outcome: "other_environment",
          });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            other_environment: true,
            route_id: null,
          });
          await expect(
            serverOk(db, "mail_receiving_check_context", callerOf(id, "ADMIN")),
          ).resolves.toEqual({ outcome: "other_environment" });
        }));

      it.each(["production", null])(
        "gives nothing to and takes nothing from another deployment (%s)",
        (environment) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const asked = await askDomain(db, id);
            await changeReceiving(db, id, "pause");
            const { revision } = await receivingStatus(db, id);

            const call = (command: string, values: unknown[] = []) =>
              serverOk(db, command, [
                id.mADMIN,
                id.ADMIN,
                environment,
                ...values,
              ]);

            const refused = { outcome: "other_environment" };

            await expect(call("mail_receiving_status")).resolves.toMatchObject({
              other_environment: true,
              route_id: null,
            });
            await expect(
              call("mail_receiving_save_key", [
                revision,
                await comparedKey(db, id.TA, keyOf("receiving-new")),
              ]),
            ).resolves.toEqual(refused);
            await expect(call("mail_receiving_check_context")).resolves.toEqual(
              refused,
            );
            await expect(
              call("mail_receiving_domain_context"),
            ).resolves.toEqual(refused);
            await expect(
              call("mail_receiving_change", [revision, "resume"]),
            ).resolves.toEqual(refused);
            await expect(
              call("mail_receiving_record_domain", [
                JSON.stringify({
                  key_id: readColumn(asked, "key", "id"),
                  asked_at: asked.asked_at,
                  name: "a.example.test",
                  outcome: "missing",
                  item: null,
                }),
              ]),
            ).resolves.toEqual({ outcome: "stale" });
            await expect(
              call("mail_receiving_record_check", [
                revision,
                JSON.stringify(factsOf(await askCheck(db, id), id.TA)),
              ]),
            ).resolves.toEqual({ outcome: "stale" });
            await expect(stateOf(id)).resolves.toEqual(["paused", "paused"]);
          }),
      );

      it("knows a receiving key again, so that nobody sends with it", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending");
          await connectSender(db, id.TB, "sending");
          await saveKey(db, id, "receiving-1");
          await saveKey(db, id, "receiving-2");

          const known = async (plain: string, who: Person = "ADMIN") =>
            (
              await asServer(db, "mail_receiving_key_known", [
                ...callerOf(id, who),
                digest(plain),
              ])
            ).value;

          const savedAs = async (plain: string) =>
            (
              await db.query<{ id: string }>(
                "SELECT id FROM private.tenant_resend_secret_revisions WHERE tenant_id = $1 AND purpose = 'receiving_key' AND fingerprint = $2",
                [id.TA, digest(plain)],
              )
            ).rows.map((row) => row.id);

          await expect(savedAs("receiving-1")).resolves.toEqual([
            await known("receiving-1"),
          ]);
          await expect(savedAs("receiving-2")).resolves.toEqual([
            await known("receiving-2"),
          ]);
          await expect(known("sending")).resolves.toBeNull();
          await expect(known("receiving-2", "BRAVO")).resolves.toBeNull();
        }));
    });

    describe("proving that both keys belong to one Resend account", () => {
      it.each([{ sealed: false }, { sealed: true }])(
        "takes a message that left with the saved sending key ($sealed)",
        ({ sealed }) =>
          inTransaction(db, async (id) => {
            await connectSender(db, id.TA, "sending");
            const message = await sendMail(db, id.TA, { sealed });
            await saveKey(db, id, "receiving");
            const asked = await askCheck(db, id);

            expect(asked.sent).toEqual([{ id: message, sent_at: someText }]);
            await expect(recordCheck(db, id, asked)).resolves.toEqual({
              outcome: "recorded",
              state: "ready",
            });
            await expect(receivingStatus(db, id)).resolves.toMatchObject({
              state: "ready",
              reason: null,
              account: "same",
              address: "ready",
              key_hint: "ving",
              waiting_key_hint: null,
            });
            await expect(secretsOf(id.TA)).resolves.toEqual([
              "receiving_key current held 1",
              "signing_secret current held 1",
            ]);
          }),
      );

      it("offers only messages that can show which account the saved key belongs to", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TB, "sending");
          const foreign = await sendMail(db, id.TB);

          await connectSender(db, id.TA, "sending-old");
          const older = await sendMail(db, id.TA);
          const olderSealed = await sendMail(db, id.TA, { sealed: true });
          await connectSender(db, id.TA, "sending");

          const failed = await sendMail(db, id.TA, { status: "failed" });
          const past = await sendMail(db, id.TA, { ago: "169 hours" });
          await saveKey(db, id, "receiving");
          const asked = await askCheck(db, id);

          expect(asked.sent).toEqual([]);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            recent_message: false,
          });

          for (const message_id of [
            foreign,
            older,
            olderSealed,
            failed,
            past,
            "sent_guess",
            null,
          ]) {
            await recordCheck(db, id, await askCheck(db, id), {
              account: { message_id },
            });

            await expect(
              receivingStatus(db, id),
              String(message_id),
            ).resolves.toMatchObject({
              state: "unproved",
              reason: "key_unproved",
              account: "no_recent_message",
              address: null,
              domains: [],
            });
          }

          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key pending held 1",
          ]);
        }));

      it("offers the three newest of the last seven days, and names the one that proved the account", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending");
          const oldest = await sendMail(db, id.TA, { ago: "167 hours" });
          await saveKey(db, id, "receiving");
          const first = await askCheck(db, id);

          expect(first.known_message).toBeNull();
          expect(first.sent).toEqual([{ id: oldest, sent_at: someText }]);
          await recordCheck(db, id, first);

          const newer = [
            await sendMail(db, id.TA, { ago: "3 hours" }),
            await sendMail(db, id.TA, { ago: "2 hours" }),
            await sendMail(db, id.TA, { ago: "1 hour" }),
          ];

          await expect(askCheck(db, id)).resolves.toMatchObject({
            known_message: oldest,
            sent: newer.toReversed().map((message) => ({ id: message })),
          });
        }));

      it("takes its own signed address as proof only while the sending key is the same", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const { route_id } = await receivingStatus(db, id);

          const byAddress = {
            message_id: null,
            webhook_id: `webhook_${readText(route_id)}`,
            known_account: true,
          };

          await connectSender(db, id.TA, "sending-ADMIN");
          await saveKey(db, id, "receiving-new");
          await expect(stateOf(id)).resolves.toEqual([
            "unproved",
            "account_changed",
          ]);

          await expect(askCheck(db, id)).resolves.toMatchObject({
            sent: [],
            key_proved: false,
            known_webhook: byAddress.webhook_id,
            proved_sending_fingerprint: digest("sending-ADMIN"),
          });

          await checkReceiving(db, id, {
            account: { ...byAddress, webhook_id: "webhook_guess" },
          });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            reason: "account_changed",
            account: "no_recent_message",
          });

          await checkReceiving(db, id, { account: byAddress });
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            key_hint: "-new",
          });

          await connectSender(db, id.TA, "sending-new");
          await checkReceiving(db, id, { account: byAddress });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            account: "no_recent_message",
          });
        }));

      it("still counts the message it found when more mail left in the meantime", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving");
          const asked = await askCheck(db, id);

          for (const ago of ["40 seconds", "30 seconds", "20 seconds"]) {
            await sendMail(db, id.TA, { ago });
          }

          await expect(recordCheck(db, id, asked)).resolves.toEqual({
            outcome: "recorded",
            state: "ready",
          });
        }));

      it("needs no new proof when the same two keys are saved again", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const nothing = { message_id: null, webhook_id: null };

          await connectSender(db, id.TA, "sending-ADMIN");
          await expect(stateOf(id)).resolves.toEqual([
            "unproved",
            "account_changed",
          ]);
          await expect(askCheck(db, id)).resolves.toMatchObject({
            sent: [],
            key_proved: true,
          });
          await checkReceiving(db, id, { account: nothing });
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);

          await checkDomain(db, id, {
            name: "a.example.test",
            outcome: "key_refused",
          });
          await checkReceiving(db, id, { account: nothing });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            reason: "key_unproved",
            account: "no_recent_message",
          });

          await sendMail(db, id.TA);
          await checkReceiving(db, id);
          await connectSender(db, id.TA, "sending-new");
          await checkReceiving(db, id, { account: nothing });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            reason: "account_changed",
            account: "no_recent_message",
          });
        }));

      it("never takes one key for both sending and receiving", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "one-key");
          await sendMail(db, id.TA);
          await saveKey(db, id, "one-key");
          await checkReceiving(db, id);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            reason: "key_unproved",
            account: "same_key",
            key_hint: null,
            address: null,
            domains: [],
          });

          await makeReady(db, id);
          await connectSender(db, id.TA, "receiving-ADMIN");
          await sendMail(db, id.TA);
          await checkReceiving(db, id);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            reason: "key_unproved",
            account: "same_key",
          });
        }));

      it.each([
        "other_account",
        "key_sends_only",
        "key_refused",
        "no_recent_message",
        "too_early",
        "unavailable",
      ])("keeps the working key when the new one answers %s", (outcome) =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await saveKey(db, id, "receiving-new");
          await checkReceiving(db, id, { account: { outcome } });

          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "ready",
            reason: null,
            account: outcome,
            key_hint: "DMIN",
            waiting_key_hint: "-new",
          });
          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key current held 1",
            "signing_secret current held 1",
            "receiving_key pending held 1",
          ]);
        }),
      );

      it("stops trusting the working key once it reads another account", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await connectSender(db, id.TA, "sending-elsewhere");
          await sendMail(db, id.TA);
          await checkReceiving(db, id, { account: { outcome: "unavailable" } });
          await expect(stateOf(id)).resolves.toEqual([
            "unproved",
            "account_changed",
          ]);

          await checkReceiving(db, id, {
            account: { outcome: "other_account" },
          });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            reason: "key_unproved",
            account: "other_account",
          });
        }));

      it.each<[string, (id: Ids, route: string) => Found]>([
        ["address", (_id, route) => ({ routes: [route] })],
        [
          "proved domain",
          (id) => ({ held: [domainOf(id.TA), domainOf(id.TB)] }),
        ],
      ])(
        "refuses an account that carries the %s of another organization, and names nobody",
        (_kind, found) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id, "BRAVO");
            const { route_id } = await receivingStatus(db, id, "BRAVO");
            await connectSender(db, id.TA, "sending");
            await sendMail(db, id.TA);
            await saveKey(db, id, "receiving");
            await checkReceiving(db, id, found(id, readText(route_id)));

            const status = await receivingStatus(db, id);

            expect(status).toMatchObject({
              state: "unproved",
              reason: "key_unproved",
              account: "account_in_use",
              address: null,
              domains: [],
            });
            expect(JSON.stringify(status)).not.toContain(id.TB);

            await checkReceiving(
              db,
              id,
              { routes: [readText(status.route_id)] },
              "BRAVO",
            );
            await expect(stateOf(id, "BRAVO")).resolves.toEqual([
              "ready",
              null,
            ]);
          }),
      );
    });

    describe("one Resend account serves one organization", () => {
      it("stays with the first when another one connects a sender in the same account later", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id, "BRAVO");
          const own = `in.${domainOf(id.TB)}`;
          const later = domainOf(id.TA);
          await connectSender(db, id.TA, "sending", later);

          await checkReceiving(
            db,
            id,
            {
              held: [own, later],
              domains: { items: [domainItem(own), domainItem(later)] },
            },
            "BRAVO",
          );

          await expect(stateOf(id, "BRAVO")).resolves.toEqual(["ready", null]);
          await expect(movedOf(id.TB)).resolves.toEqual([`1 ${own}`]);
          await expect(domainsOf(id.TB)).resolves.toEqual(
            [`${later} not_moved`, `${own} ready`].toSorted(),
          );

          await expect(
            checkDomain(db, id, domainItem(later), "BRAVO"),
          ).resolves.toMatchObject({ found: "in_use" });

          await connectSender(db, id.TA, "sending", own);
          await expect(
            checkDomain(db, id, domainItem(own), "BRAVO"),
          ).resolves.toMatchObject({ found: "read" });
        }));

      it("stays with the first when another one brings an address it proved elsewhere", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id, "BRAVO");
          await makeReady(db, id);
          const first = await receivingStatus(db, id, "BRAVO");
          const second = await receivingStatus(db, id);

          await connectSender(db, id.TA, "sending-there");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving-there");
          await checkReceiving(db, id, { routes: [readText(first.route_id)] });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            account: "account_in_use",
          });

          await checkReceiving(
            db,
            id,
            { routes: [readText(second.route_id)] },
            "BRAVO",
          );
          await expect(stateOf(id, "BRAVO")).resolves.toEqual(["ready", null]);
        }));

      it.each([
        { status: "suspended", account: "account_in_use", moved: 0 },
        { status: "closed", account: "same", moved: 1 },
      ])(
        "answers $account when the first organization is $status",
        ({ status, account, moved }) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id, "BRAVO");
            const first = await receivingStatus(db, id, "BRAVO");
            await db.query(
              "update public.tenants set status = $2 where id = $1",
              [id.TB, status],
            );

            const held = [domainOf(id.TB), `in.${domainOf(id.TB)}`];
            await connectSender(db, id.TA, "sending");
            await sendMail(db, id.TA);
            await saveKey(db, id, "receiving");
            await checkReceiving(db, id, {
              routes: [readText(first.route_id)],
              held,
              domains: { items: [domainItem(`in.${domainOf(id.TB)}`)] },
            });

            await expect(receivingStatus(db, id)).resolves.toMatchObject({
              account,
            });
            await expect(movedOf(id.TA)).resolves.toHaveLength(moved);
          }),
      );

      it.each<[string, (domain: string) => Parameters<typeof checkDomain>[2]]>([
        [
          "no longer has it",
          (domain) => ({ name: domain, outcome: "missing" }),
        ],
        ["has it as failed only", (domain) => domainItem(domain, "failed")],
      ])(
        "lets a domain go once its first organization's account %s",
        (_name, found) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id, "BRAVO");
            await makeReady(db, id);
            const domain = `in.${domainOf(id.TB)}`;

            await expect(
              checkDomain(db, id, domainItem(domain)),
            ).resolves.toMatchObject({ found: "in_use" });
            await checkDomain(db, id, domainItem(domain, "pending"), "BRAVO");
            await expect(
              checkDomain(db, id, domainItem(domain)),
            ).resolves.toMatchObject({ found: "in_use" });

            await checkDomain(db, id, found(domain), "BRAVO");
            await expect(
              checkDomain(db, id, domainItem(domain)),
            ).resolves.toMatchObject({ found: "read" });
            await expect(movedOf(id.TA)).resolves.toContain(`1 ${domain}`);
          }),
      );

      it("stays with an organization that left for another account until its old secrets have ended", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id, "BRAVO");
          const { route_id } = await receivingStatus(db, id, "BRAVO");
          const domain = `in.${domainOf(id.TB)}`;

          await connectSender(db, id.TB, "sending-there");
          await sendMail(db, id.TB);
          await saveKey(db, id, "receiving-there", "BRAVO");
          await checkReceiving(
            db,
            id,
            {
              address: { webhook_id: "webhook_there" },
              signing: "signing-there",
              domains: { items: [] },
            },
            "BRAVO",
          );
          await expect(headOf(id.TB)).resolves.toMatchObject({ generation: 2 });

          const answerFor = async (key: string, found: Found) => {
            await saveKey(db, id, key);
            await checkReceiving(db, id, found);

            return (await receivingStatus(db, id)).account;
          };

          await connectSender(db, id.TA, "sending");
          await sendMail(db, id.TA);

          await expect(
            answerFor("receiving-1", { routes: [readText(route_id)] }),
          ).resolves.toBe("account_in_use");
          await expect(
            answerFor("receiving-2", { held: [domain] }),
          ).resolves.toBe("account_in_use");

          await letTimePass(db, id.TB, "8 days");
          await expect(
            answerFor("receiving-3", {
              routes: [readText(route_id)],
              held: [domain],
            }),
          ).resolves.toBe("same");
        }));

      it("answers the question only for the organization that was entered", () =>
        inTransaction(db, async (id) => {
          const ask = (entered: unknown) =>
            attempt(
              db,
              async () => {
                await db.query("set local role tenant_guard");
                await db.query(
                  "select set_config('app.current_tenant_id', $1, true)",
                  [entered],
                );
              },
              "select private.mail_receiving_elsewhere($1, '{}', '{}') as answer",
              [id.TA],
            );

          await expect(ask(id.TA)).resolves.toMatchObject({ value: false });
          await expect(ask(id.TB)).resolves.toMatchObject({ code: REFUSED });
          await expect(ask("")).resolves.toMatchObject({ code: REFUSED });
        }));
    });

    describe("the signed address and the receiving domains", () => {
      it.each([
        ["missing", "no_signed_address"],
        ["several", "no_signed_address"],
        ["disabled", "no_signed_address"],
        ["events_missing", "events_missing"],
      ])("is not ready while the signed address is %s", (outcome, reason) =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving");
          await checkReceiving(db, id, {
            address: { outcome, missing_events: ["email.received"] },
          });

          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            reason,
            address: outcome,
            missing_events: ["email.received"],
          });

          await checkReceiving(db, id);
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);

          await checkReceiving(db, id, {
            address: { outcome, missing_events: ["email.received"] },
          });
          await expect(stateOf(id)).resolves.toEqual(["unproved", reason]);
        }),
      );

      it("takes a new signing secret and lets the old one count for one more day", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await checkReceiving(db, id);
          await expect(secretsOf(id.TA)).resolves.toHaveLength(2);

          await checkReceiving(db, id, { signing: "signing-two" });
          await letTimePass(db, id.TA, "3 hours");
          await checkReceiving(db, id, { signing: "signing-three" });

          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key current held 1",
            "signing_secret retired erased 1",
            "signing_secret overlap held 1",
            "signing_secret current held 1",
          ]);

          const { rows } = await db.query(
            `select round(extract(epoch from overlap_until - clock_timestamp()) / 3600)::int as hours
               from private.tenant_resend_secret_revisions where tenant_id = $1 and state = 'overlap'`,
            [id.TA],
          );

          expect(rows).toEqual([{ hours: 24 }]);
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);
        }));

      it("names each receiving domain, and calls a good finding older than a day unknown", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);

          const records = [
            {
              record_type: "MX",
              name: "in",
              value: "inbound",
              priority: 10,
              status: "pending",
            },
          ];

          await checkReceiving(db, id, {
            domains: {
              items: [
                domainItem("b.example.test", "pending", { records }),
                domainItem("a.example.test", "ready", { records: [] }),
              ],
            },
          });
          const head = await headOf(id.TA);

          const base = {
            connection_id: head.connection_id,
            revision: 1,
            state: "ready",
            reason: null,
            environment: "local",
          };

          expect((await connectionsOf(id.TA)).rows).toMatchObject([
            {
              ...base,
              receiving_domain: "a.example.test",
              domain_state: "ready",
            },
            {
              ...base,
              receiving_domain: "b.example.test",
              domain_state: "pending",
            },
          ]);

          await expect(recordsOf(id.TA, "b.example.test")).resolves.toEqual(
            records,
          );
          await expect(recordsOf(id.TA, "a.example.test")).resolves.toEqual([]);

          await checkReceiving(db, id, {
            domains: { outcome: "unavailable", items: [] },
          });
          expect((await connectionsOf(id.TA)).rows).toHaveLength(2);

          await letTimePass(db, id.TA, "23 hours");
          expect((await connectionsOf(id.TA)).rows).toMatchObject([
            { state: "ready", domain_state: "ready" },
            { state: "ready", domain_state: "pending" },
          ]);

          const { rows: left } = await attempt(
            db,
            async () => {},
            `select round(extract(epoch from domain_expires_at - domain_checked_at) / 3600)::int as hours
               from private.mail_receiving_connections($1)`,
            [id.TA],
          );

          expect(left).toEqual([{ hours: 24 }, { hours: 24 }]);

          await letTimePass(db, id.TA, "1 hour");
          expect((await connectionsOf(id.TA)).rows).toMatchObject([
            { state: "ready", domain_state: "unknown" },
            { state: "ready", domain_state: "pending" },
          ]);
          expect((await connectionsOf(id.TB)).rows).toEqual([]);
        }));

      it("keeps the domains that an unfinished list did not reach", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await checkReceiving(db, id, {
            domains: {
              items: [
                domainItem("a.example.test"),
                domainItem("b.example.test"),
              ],
            },
          });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            domains_complete: true,
          });

          await checkReceiving(db, id, {
            domains: {
              complete: false,
              items: [domainItem("a.example.test", "failed")],
            },
          });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            domains_complete: false,
          });
          await expect(domainsOf(id.TA)).resolves.toEqual([
            "a.example.test failed",
            "b.example.test ready",
          ]);

          await checkDomain(db, id, domainItem("c.example.test", "pending"));
          await checkDomain(db, id, {
            name: "b.example.test",
            outcome: "missing",
          });
          await checkReceiving(db, id, {
            domains: { complete: false, items: [] },
          });
          await expect(domainsOf(id.TA)).resolves.toEqual([
            "a.example.test failed",
            "c.example.test pending",
          ]);

          await checkReceiving(db, id, {
            domains: { items: [domainItem("d.example.test")] },
          });
          await expect(domainsOf(id.TA)).resolves.toEqual([
            "d.example.test ready",
          ]);
        }));

      it("checks one domain again without touching the others", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await checkReceiving(db, id, {
            domains: {
              items: [
                domainItem("a.example.test", "pending"),
                domainItem("b.example.test"),
              ],
            },
          });
          await letTimePass(db, id.TA, "1 day");

          await expect(
            checkDomain(db, id, domainItem("a.example.test")),
          ).resolves.toEqual({
            outcome: "recorded",
            found: "read",
            domain: {
              name: "a.example.test",
              state: "ready",
              checked_at: someText,
            },
          });
          await expect(domainsOf(id.TA)).resolves.toEqual([
            "a.example.test ready",
            "b.example.test unknown",
          ]);

          await checkDomain(db, id, domainItem("a.example.test", "failed"));
          await checkDomain(db, id, {
            name: "b.example.test",
            outcome: "unavailable",
          });
          await expect(domainsOf(id.TA)).resolves.toEqual([
            "a.example.test failed",
            "b.example.test unknown",
          ]);

          await checkDomain(db, id, domainItem("c.example.test", "pending"));

          await expect(
            checkDomain(db, id, {
              name: "a.example.test",
              outcome: "not_receiving",
            }),
          ).resolves.toEqual({
            outcome: "recorded",
            found: "not_receiving",
            domain: null,
          });
          await checkDomain(db, id, {
            name: "b.example.test",
            outcome: "missing",
          });
          await expect(domainsOf(id.TA)).resolves.toEqual([
            "c.example.test pending",
          ]);
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);

          await checkReceiving(db, id);
          await expect(domainsOf(id.TA)).resolves.toEqual([
            `in.${domainOf(id.TA)} ready`,
          ]);

          const { rows } = await db.query(
            "select details ->> 'domain' as domain, details ->> 'outcome' as outcome from public.audit_logs where tenant_id = $1 and action = 'email_receiving.domain_checked' order by created_at, 1",
            [id.TA],
          );

          expect(rows).toContainEqual({
            domain: "a.example.test",
            outcome: "not_receiving",
          });
        }));

      it("checks one domain only with a proved key of this deployment, and not again right away", () =>
        inTransaction(db, async (id) => {
          const ask = () =>
            serverOk(
              db,
              "mail_receiving_domain_context",
              callerOf(id, "ADMIN"),
            );

          await connectSender(db, id.TA, "sending");
          await expect(ask()).resolves.toEqual({ outcome: "no_key" });
          await saveKey(db, id, "receiving");
          await expect(ask()).resolves.toEqual({ outcome: "key_unproved" });

          await makeReady(db, id);
          await expect(ask()).resolves.toEqual({ outcome: "wait" });

          await changeReceiving(db, id, "pause");
          const asked = await askDomain(db, id);
          const sealedKey: unknown = expect.stringContaining("receiving-ADMIN");

          expect(asked).toEqual({
            outcome: "ready",
            asked_at: someText,
            key: {
              id: someText,
              sealed: sealedKey,
              key_id: "fixture",
            },
          });
          await expect(
            serverOk(db, "mail_receiving_domain_context", [
              id.mADMIN,
              id.ADMIN,
              "production",
            ]),
          ).resolves.toEqual({ outcome: "other_environment" });

          await saveKey(db, id, "receiving-new");
          await expect(
            recordDomain(db, id, asked, {
              name: "a.example.test",
              outcome: "missing",
              item: null,
            }),
          ).resolves.toMatchObject({ outcome: "recorded" });

          await checkReceiving(db, id);
          await expect(
            recordDomain(db, id, asked, {
              name: "a.example.test",
              outcome: "missing",
              item: null,
            }),
          ).resolves.toEqual({ outcome: "stale" });
        }));

      it.each(["key_refused", "key_sends_only"])(
        "stops trusting the key when one domain is answered with %s, and learns nothing about the domain",
        (outcome) =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            const name = `in.${domainOf(id.TA)}`;

            await expect(
              checkDomain(db, id, { name, outcome }),
            ).resolves.toEqual({
              outcome: "recorded",
              found: outcome,
              domain: null,
            });
            await expect(receivingStatus(db, id)).resolves.toMatchObject({
              state: "unproved",
              reason: "key_unproved",
              account: outcome,
            });
            await expect(domainsOf(id.TA)).resolves.toEqual([`${name} ready`]);
          }),
      );

      it("takes no finding about a domain under a name that is not one", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const asked = await askDomain(db, id);

          for (const finding of [
            { name: "A.example.test", item: null },
            { name: "a.example.test ", item: null },
            { name: "localhost", item: null },
            { name: "a.example.test", item: domainItem("b.example.test") },
          ]) {
            const answer = await asServer(db, "mail_receiving_record_domain", [
              ...callerOf(id, "ADMIN"),
              JSON.stringify({
                key_id: readColumn(asked, "key", "id"),
                outcome: finding.item ? "read" : "missing",
                ...finding,
              }),
            ]);

            expect(answer.code, finding.name).toBe("22023");
          }
        }));

      it("refuses a verified domain that another organization has moved, and names nobody", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id, "BRAVO");
          await makeReady(db, id);
          const taken = `in.${domainOf(id.TB)}`;

          await checkDomain(db, id, domainItem(taken, "pending"));
          await expect(domainsOf(id.TA)).resolves.toContain(`${taken} pending`);

          const answer = await checkDomain(db, id, domainItem(taken));

          expect(answer).toEqual({
            outcome: "recorded",
            found: "in_use",
            domain: null,
          });
          await expect(domainsOf(id.TA)).resolves.not.toContain(
            `${taken} ready`,
          );
          await expect(movedOf(id.TA)).resolves.toEqual([
            `1 in.${domainOf(id.TA)}`,
          ]);

          await changeReceiving(db, id, "remove", "BRAVO");
          await expect(
            checkDomain(db, id, domainItem(taken)),
          ).resolves.toMatchObject({ found: "read" });
        }));

      it("answers one row without a domain while nothing is known", () =>
        inTransaction(db, async (id) => {
          expect((await connectionsOf(id.TA)).rows).toEqual([]);
          await connectSender(db, id.TA, "sending");

          expect((await connectionsOf(id.TA)).rows).toEqual([
            {
              connection_id: someText,
              revision: 0,
              state: "unproved",
              reason: "no_key",
              receiving_domain: null,
              domain_state: "unknown",
              environment: null,
              domain_checked_at: null,
              domain_expires_at: null,
            },
          ]);
        }));
    });

    describe("changing keys and accounts", () => {
      it("stays the same account when only the receiving key is new", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await saveKey(db, id, "receiving-new");
          await checkReceiving(db, id);

          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key retired erased 1",
            "signing_secret current held 1",
            "receiving_key current held 1",
          ]);
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);
        }));

      it("stays the same account when only the sending key is new", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await connectSender(db, id.TA, "sending-new");
          await sendMail(db, id.TA);
          await checkReceiving(db, id);

          await expect(headOf(id.TA)).resolves.toMatchObject({ generation: 1 });
          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key current held 1",
            "signing_secret current held 1",
          ]);
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);
        }));

      it("stays the same account when both keys are new and an earlier object is still there", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await connectSender(db, id.TA, "sending-new");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving-new");
          await checkReceiving(db, id, { account: { known_account: true } });

          await expect(headOf(id.TA)).resolves.toMatchObject({ generation: 1 });
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);
        }));

      it("starts a new generation for another account, and keeps nothing proved for the old one", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await connectSender(db, id.TA, "sending-new");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving-new");
          await checkReceiving(db, id, { address: null, domains: null });

          await expect(headOf(id.TA)).resolves.toMatchObject({ generation: 2 });
          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key overlap held 1",
            "signing_secret overlap held 1",
            "receiving_key current held 2",
          ]);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            reason: "no_signed_address",
            account: "same",
            domains: [],
          });

          await checkReceiving(db, id);
          expect((await connectionsOf(id.TA)).rows).toMatchObject([
            { revision: 2, state: "ready", domain_state: "ready" },
          ]);
          await expect(movedOf(id.TA)).resolves.toEqual([
            `1 in.${domainOf(id.TA)}`,
            `2 in.${domainOf(id.TA)}`,
          ]);
        }));

      it("keeps the old account's key and secret for seven more days, to fetch what it still holds", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await checkReceiving(db, id, { signing: "signing-two" });
          await nothingOwed(id.TA);
          await letTimePass(db, id.TA, "5 hours");
          await connectSender(db, id.TA, "sending-new");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving-new");
          await checkReceiving(db, id, {
            address: { created_at: null },
            signing: "signing-there",
          });

          const { rows } = await db.query(
            `select purpose || ' ' || generation || ' ' || state || coalesce(' ' ||
                      round(extract(epoch from overlap_until - clock_timestamp()) / 3600)::int, '') as secret
               from private.tenant_resend_secret_revisions
              where tenant_id = $1 and sealed is not null order by 1`,
            [id.TA],
          );

          const held = [
            "receiving_key 1 overlap 168",
            "receiving_key 2 current",
            "signing_secret 1 overlap 168",
            "signing_secret 1 overlap 19",
            "signing_secret 2 current",
          ];

          expect(rows.map((row) => readColumn(row, "secret"))).toEqual(held);
          await expect(lookupsOf(id.TA)).resolves.toEqual(["1 5h", "2 5h"]);

          await checkReceiving(db, id, { signing: "signing-there-again" });
          await expect(secretsOf(id.TA)).resolves.toEqual(
            expect.arrayContaining([
              "receiving_key overlap held 1",
              "signing_secret overlap held 1",
              "signing_secret overlap held 2",
              "signing_secret current held 2",
            ]),
          );

          await changeReceiving(db, id, "stop_secrets");
          await expect(
            secretsOf(id.TA).then((all) =>
              all.filter((secret) => secret.includes("held")),
            ),
          ).resolves.toEqual([]);
        }));

      it("drops a new key that is not proved yet, and keeps the working one", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await expect(changeReceiving(db, id, "cancel_key")).resolves.toEqual({
            outcome: "not_needed",
          });

          await saveKey(db, id, "receiving-wrong");
          await expect(changeReceiving(db, id, "cancel_key")).resolves.toEqual({
            outcome: "changed",
          });
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "ready",
            account: "same",
            key_hint: "DMIN",
            waiting_key_hint: null,
          });
          await expect(secretsOf(id.TA)).resolves.toContain(
            "receiving_key retired erased 1",
          );
        }));

      it("takes an answer for ten minutes, and never one from before the question", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const check = await askCheck(db, id);
          const domain = await askDomain(db, id);

          const missing = {
            name: "a.example.test",
            outcome: "missing",
            item: null,
          };

          const at = async (change: string) => {
            const { rows } = await db.query(
              "select to_jsonb(clock_timestamp() + $1::interval) as at",
              [change],
            );

            return readColumn(rows[0], "at");
          };

          for (const asked_at of [
            null,
            await at("-10 minutes"),
            await at("1 minute"),
          ]) {
            await expect(
              recordCheck(db, id, { ...check, asked_at }),
              String(asked_at),
            ).resolves.toEqual({ outcome: "stale" });
            await expect(
              recordDomain(db, id, { ...domain, asked_at }, missing),
              String(asked_at),
            ).resolves.toEqual({ outcome: "stale" });
          }

          const asked_at = await at("-9 minutes");
          await expect(
            recordDomain(db, id, { ...domain, asked_at }, missing),
          ).resolves.toMatchObject({ outcome: "recorded" });
          await expect(
            recordCheck(db, id, { ...check, asked_at }),
          ).resolves.toMatchObject({ outcome: "recorded" });
        }));

      it("keeps a newer finding when an older question is answered later", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const name = "a.example.test";
          const earlier = await askDomain(db, id);
          const list = await askCheck(db, id);
          const later = await askDomain(db, id);
          await recordDomain(db, id, later, {
            name,
            outcome: "read",
            item: domainItem(name),
          });

          await recordDomain(db, id, earlier, {
            name,
            outcome: "missing",
            item: null,
          });
          await expect(domainsOf(id.TA)).resolves.toContain(`${name} ready`);

          await recordCheck(db, id, list, {
            domains: { items: [domainItem(name, "pending")] },
          });
          await expect(domainsOf(id.TA)).resolves.toEqual([`${name} ready`]);
        }));

      it("takes nothing from a check when the connection changed in the meantime", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);

          const changes: [string, () => Promise<void>][] = [
            [
              "key",
              async () => {
                await saveKey(db, id, "receiving-new");
              },
            ],
            [
              "pause",
              async () => {
                await changeReceiving(db, id, "pause");
              },
            ],
            ["sender", () => connectSender(db, id.TA, "sending-ADMIN")],
          ];

          for (const [name, change] of changes) {
            const asked = await askCheck(db, id);
            await change();
            const before = await receivingStatus(db, id);

            await expect(recordCheck(db, id, asked), name).resolves.toEqual({
              outcome: "stale",
            });
            await expect(receivingStatus(db, id), name).resolves.toEqual(
              before,
            );
          }
        }));

      it("asks for a pause between two checks", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);

          await expect(
            serverOk(
              db,
              "mail_receiving_check_context",
              callerOf(id, "COLLEAGUE"),
            ),
          ).resolves.toEqual({ outcome: "wait" });
        }));

      it("rewrites a sealed secret under a new encryption key, only while it is unchanged", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);

          const sealed = async (after: unknown, limit: number) =>
            readRows(
              [
                (await asServer(db, "mail_receiving_sealed", [after, limit]))
                  .value,
              ].flat(),
            );

          const all = (await sealed(null, 500)).filter(
            (row) => row.tenant_id === id.TA,
          );

          expect(all.map((row) => readText(row.purpose)).toSorted()).toEqual([
            "receiving_key",
            "signing_secret",
          ]);

          const [first] = await sealed(null, 1);
          const [second] = await sealed(first?.id, 1);
          expect(first?.id).not.toBe(second?.id);

          const row = all[0];

          const reseal = async (expected: unknown) =>
            (
              await asServer(db, "mail_receiving_reseal", [
                row?.tenant_id,
                row?.id,
                expected,
                "sealed:again",
                "key-two",
              ])
            ).value;

          await expect(reseal("sealed:other")).resolves.toBe(false);
          await expect(reseal(row?.sealed)).resolves.toBe(true);
          expect(
            (await sealed(null, 500)).find((held) => held.id === row?.id),
          ).toMatchObject({ sealed: "sealed:again", key_id: "key-two" });

          await changeReceiving(db, id, "remove");
          await expect(reseal("sealed:again")).resolves.toBe(false);
        }));
    });

    describe("a signing secret that comes sealed again", () => {
      const signingOf = async (tenant: unknown) => {
        const { rows } = await db.query(
          `select id, state, sealed, key_id, fingerprint
             from private.tenant_resend_secret_revisions
            where tenant_id = $1 and purpose = 'signing_secret'`,
          [tenant],
        );

        return readRows(rows);
      };

      it("is given to the server with the question, so that it can try to open it", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending-ADMIN");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving-ADMIN");
          const first = await askCheck(db, id);
          expect(first.signing).toBeNull();

          await recordCheck(db, id, first);
          const [held] = await signingOf(id.TA);
          const { signing } = await askCheck(db, id);

          expect(signing).toEqual({
            id: held?.id,
            sealed: held?.sealed,
            key_id: held?.key_id,
            fingerprint: digest("signing-one"),
          });
        }));

      it("replaces the stored text of its own row, and nothing else", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const [before] = await signingOf(id.TA);
          const again = { ...keyOf("signing-one"), key_id: "key-two" };

          await checkReceiving(db, id, { address: { secret: again } });
          await expect(signingOf(id.TA)).resolves.toEqual([before]);

          await checkReceiving(db, id, {
            address: { secret: { ...again, id: readText(before?.id) } },
          });
          await expect(signingOf(id.TA)).resolves.toEqual([
            { ...before, sealed: again.sealed, key_id: "key-two" },
          ]);
        }));
    });

    describe("pausing, stopping and ending", () => {
      it("pauses and resumes without losing what was proved", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await nothingOwed(id.TA);
          await changeReceiving(db, id, "pause");
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "paused",
            reason: "paused",
            paused_reason: "administrator",
          });
          await expect(changeReceiving(db, id, "pause")).resolves.toEqual({
            outcome: "not_needed",
          });

          await letTimePass(db, id.TA, "2 days");
          await changeReceiving(db, id, "resume");

          await expect(stateOf(id)).resolves.toEqual(["ready", null]);
          await expect(changeReceiving(db, id, "resume")).resolves.toEqual({
            outcome: "not_needed",
          });

          await expect(lookupsOf(id.TA)).resolves.toEqual(["1 48h"]);
        }));

      it("owes no look-up for a pause before its address was ever found", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving");
          await checkReceiving(db, id, { address: { outcome: "missing" } });
          await changeReceiving(db, id, "pause");
          await changeReceiving(db, id, "resume");
          await expect(lookupsOf(id.TA)).resolves.toEqual([]);
        }));

      it("stops a leaked key at once, and never takes that key or signing secret again", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await changeReceiving(db, id, "stop_secrets");

          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key fenced erased 1",
            "signing_secret fenced erased 1",
          ]);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "paused",
            paused_reason: "compromised",
          });
          await expect(changeReceiving(db, id, "resume")).resolves.toEqual({
            outcome: "not_ready",
          });
          await expect(saveKey(db, id, "receiving-ADMIN")).resolves.toEqual({
            outcome: "key_stopped",
          });

          await saveKey(db, id, "receiving-new");
          await checkReceiving(db, id);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "paused",
            address: "secret_stopped",
          });
          await expect(changeReceiving(db, id, "resume")).resolves.toEqual({
            outcome: "not_ready",
          });

          await checkReceiving(db, id, { signing: "signing-two" });
          await expect(stateOf(id)).resolves.toEqual(["paused", "paused"]);
          await expect(changeReceiving(db, id, "resume")).resolves.toEqual({
            outcome: "changed",
          });
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);
        }));

      it("ends the look-up of an earlier account with its key, and leaves the one of this account open", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          await connectSender(db, id.TA, "sending-new");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving-new");
          await checkReceiving(db, id, { signing: "signing-there" });
          await expect(lookupsOf(id.TA)).resolves.toEqual(["1 0h", "2 0h"]);

          await changeReceiving(db, id, "stop_secrets");
          await expect(lookupsOf(id.TA)).resolves.toEqual(["1 none", "2 0h"]);

          const first = {
            user_id: id.ADMIN,
            details: { of_generation: 1, not_looked_up_since: someText },
          };

          await expect(changesOf(id.TA, "lookup_ended")).resolves.toEqual([
            first,
          ]);

          await connectSender(db, id.TA, "sending-third");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving-third");
          await checkReceiving(db, id, { signing: "signing-third" });
          await expect(headOf(id.TA)).resolves.toMatchObject({ generation: 3 });
          await expect(lookupsOf(id.TA)).resolves.toEqual([
            "1 none",
            "2 none",
            "3 0h",
          ]);
          const ended = await changesOf(id.TA, "lookup_ended");
          expect(ended).toHaveLength(2);
          expect(ended).toContainEqual(first);
          expect(ended).toContainEqual({
            ...first,
            details: { ...first.details, of_generation: 2 },
          });
        }));

      it("starts again after removal with a new address and a new generation", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const before = await receivingStatus(db, id);
          await changeReceiving(db, id, "remove");

          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            state: "unproved",
            reason: "no_key",
            route_id: null,
            key_hint: null,
            domains: [],
          });
          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key retired erased 1",
            "signing_secret retired erased 1",
          ]);

          await saveKey(db, id, "receiving-ADMIN");
          const after = await receivingStatus(db, id);

          expect(after.route_id).not.toBe(before.route_id);
          expect(after).toMatchObject({
            reason: "key_unproved",
            account: null,
            address: null,
          });
          await expect(headOf(id.TA)).resolves.toMatchObject({ generation: 2 });
        }));

      it("keeps the prior disconnect available only without receiving, including during rollout", () =>
        inTransaction(db, async (id) => {
          const legacy = () =>
            asPerson(
              db,
              id,
              "ADMIN",
              "select public.disconnect_tenant_email_settings($1) as answer",
              [id.TA],
            );

          await connectSender(db, id.TA, "sending");
          await expect(legacy()).resolves.toMatchObject({
            code: null,
            value: { is_connected: false },
          });
          await makeReady(db, id);
          const before = await receivingStatus(db, id);
          await expect(legacy()).resolves.toMatchObject({ code: "40001" });
          await expect(receivingStatus(db, id)).resolves.toEqual(before);
        }));

      it("requires the entered administrator and all four reviewed facts before erasing a key", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);
          const before = await receivingStatus(db, id);
          const reviewed = impactOf(before);

          const disconnect = (who: Person, impact: unknown) =>
            asPerson(
              db,
              id,
              who,
              "select public.disconnect_tenant_email_after_review($1, $2) as answer",
              [id.TA, impact],
            );

          for (const who of ["BRAVO", "AGENT", "DONOR"] as const) {
            await expect(disconnect(who, reviewed)).resolves.toMatchObject({
              code: REFUSED,
            });
          }

          for (const impact of [
            null,
            {},
            { ...reviewed, revision: 0 },
            { ...reviewed, movedDomains: [] },
            { ...reviewed, lookupSince: null },
            { ...reviewed, waitingMessages: 1 },
          ]) {
            await expect(disconnect("ADMIN", impact)).resolves.toMatchObject({
              code: "40001",
            });
          }

          for (const action of ["remove", "stop_secrets"]) {
            await expect(
              serverOk(db, "mail_receiving_change", [
                ...callerOf(id, "ADMIN"),
                before.revision,
                action,
              ]),
            ).resolves.toEqual({ outcome: "stale" });
          }

          await expect(receivingStatus(db, id)).resolves.toEqual(before);
          await expect(
            changesOf(id.TA, "ended_with_connection"),
          ).resolves.toEqual([]);
        }));

      it("disconnects without a review only when the request says that nobody could read one", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);

          const disconnect = (who: Person, impact: unknown) =>
            asPerson(
              db,
              id,
              who,
              "select public.disconnect_tenant_email_after_review($1, $2) as answer",
              [id.TA, impact],
            );

          for (const near of [
            { unreviewed: false },
            { unreviewed: "true" },
            { unreviewed: true, revision: 0 },
          ]) {
            await expect(disconnect("ADMIN", near)).resolves.toMatchObject({
              code: "40001",
            });
          }

          await expect(
            disconnect("AGENT", { unreviewed: true }),
          ).resolves.toMatchObject({ code: REFUSED });
          await expect(
            disconnect("ADMIN", { unreviewed: true }),
          ).resolves.toMatchObject({
            code: null,
            value: { is_connected: false },
          });
          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key retired erased 1",
            "signing_secret retired erased 1",
          ]);
        }));

      it("ends with the shared connection, and stays ended when that comes back", () =>
        inTransaction(db, async (id) => {
          await makeReady(db, id);

          const ended = await asPerson(
            db,
            id,
            "COLLEAGUE",
            "select public.disconnect_tenant_email_after_review($1, $2) as answer",
            [id.TA, impactOf(await receivingStatus(db, id))],
          );

          expect(ended.code, ended.message).toBeNull();
          await expect(stateOf(id)).resolves.toEqual([
            "unproved",
            "disconnected",
          ]);
          await expect(secretsOf(id.TA)).resolves.toEqual([
            "receiving_key retired erased 1",
            "signing_secret retired erased 1",
          ]);

          await expect(headOf(id.TA)).resolves.toMatchObject({
            changed_by: id.COLLEAGUE,
          });
          await expect(
            changesOf(id.TA, "ended_with_connection"),
          ).resolves.toEqual([
            {
              user_id: id.COLLEAGUE,
              details: { not_looked_up_since: someText },
            },
          ]);
          await expect(lookupsOf(id.TA)).resolves.toEqual(["1 none"]);

          await connectSender(db, id.TA, "sending-ADMIN");
          await expect(stateOf(id)).resolves.toEqual(["unproved", "no_key"]);
        }));

      it("moves a domain once the organization's own address can take its mail, and never moves it back", () =>
        inTransaction(db, async (id) => {
          await connectSender(db, id.TA, "sending");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving");

          await checkReceiving(db, id, {
            address: { outcome: "missing" },
            domains: { items: [domainItem("a.example.test")] },
          });
          await expect(movedOf(id.TA)).resolves.toEqual([]);

          await checkReceiving(db, id, {
            domains: { items: [domainItem("a.example.test", "pending")] },
          });
          await expect(stateOf(id)).resolves.toEqual(["ready", null]);
          await expect(movedOf(id.TA)).resolves.toEqual([]);

          await changeReceiving(db, id, "pause");
          await checkDomain(db, id, domainItem("a.example.test"));
          await expect(movedOf(id.TA)).resolves.toEqual([]);
          await changeReceiving(db, id, "resume");
          await expect(movedOf(id.TA)).resolves.toEqual(["1 a.example.test"]);

          await checkDomain(db, id, domainItem("b.example.test"));
          const moved = ["1 a.example.test", "1 b.example.test"];
          await expect(movedOf(id.TA)).resolves.toEqual(moved);
          await expect(receivingStatus(db, id)).resolves.toMatchObject({
            moved_domains: ["a.example.test", "b.example.test"],
          });

          await checkReceiving(db, id, {
            address: { outcome: "missing" },
            domains: { items: [] },
          });
          await changeReceiving(db, id, "remove");
          await db.query(
            "update public.tenant_email_settings set is_connected = false where tenant_id = $1",
            [id.TA],
          );
          await expect(movedOf(id.TA)).resolves.toEqual(moved);
        }));

      it("moves a domain on resume only by a finding of the last day, and none that is another organization's", () =>
        inTransaction(db, async (id) => {
          const domain = "a.example.test";
          const own = [`1 in.${domainOf(id.TA)}`];

          await makeReady(db, id);
          await changeReceiving(db, id, "pause");
          await checkDomain(db, id, domainItem(domain));
          await letTimePass(db, id.TA, "25 hours");
          await changeReceiving(db, id, "resume");
          await expect(movedOf(id.TA)).resolves.toEqual(own);

          await changeReceiving(db, id, "pause");
          await checkDomain(db, id, domainItem(domain));
          await makeReady(db, id, "BRAVO");
          await checkDomain(db, id, domainItem(domain), "BRAVO");
          await expect(movedOf(id.TB)).resolves.toContain(`1 ${domain}`);
          await changeReceiving(db, id, "resume");
          await expect(movedOf(id.TA)).resolves.toEqual(own);
          await expect(domainsOf(id.TA)).resolves.toContain(
            `${domain} not_moved`,
          );

          await expect(
            checkDomain(db, id, domainItem(domain), "BRAVO"),
          ).resolves.toMatchObject({ found: "read" });
        }));

      describe("leaving the path of today", () => {
        const onToday = async (id: Ids) => {
          await makeReady(db, id);
          const domain = domainOf(id.TA);
          await checkDomain(db, id, domainItem(domain));

          return domain;
        };

        const move = (id: Ids, domain: string) =>
          changeReceiving(db, id, "move_domain", "ADMIN", domain);

        const seenOf = async (id: Ids, name: string) => {
          const { domains } = await receivingStatus(db, id);

          return readRows([domains].flat()).find((row) => row.name === name);
        };

        it("waits for an administrator's decision, and records who made it", () =>
          inTransaction(db, async (id) => {
            const domain = await onToday(id);
            const own = `1 in.${domain}`;
            await checkReceiving(db, id, {
              domains: { items: [domainItem(domain)] },
            });
            await changeReceiving(db, id, "pause");
            await changeReceiving(db, id, "resume");

            await expect(movedOf(id.TA)).resolves.toEqual([own]);
            await expect(seenOf(id, domain)).resolves.toMatchObject({
              state: "not_moved",
              on_shared_path: true,
            });
            await expect(domainsOf(id.TA)).resolves.toEqual([
              `${domain} not_moved`,
            ]);

            await expect(move(id, domain)).resolves.toEqual({
              outcome: "changed",
            });
            await expect(movedOf(id.TA)).resolves.toEqual(
              [own, `1 ${domain}`].toSorted(),
            );
            await expect(seenOf(id, domain)).resolves.toMatchObject({
              state: "ready",
              on_shared_path: false,
            });
            await expect(changesOf(id.TA, "move_domain")).resolves.toEqual([
              { user_id: id.ADMIN, details: { moved_domains: [domain] } },
            ]);

            const { rows } = await db.query(
              "select moved_by from private.tenant_resend_moved_domains where tenant_id = $1 and domain = $2",
              [id.TA, domain],
            );

            expect(rows).toEqual([{ moved_by: id.ADMIN }]);
            await expect(move(id, domain)).resolves.toEqual({
              outcome: "not_needed",
            });
          }));

        it.each<[string, (id: Ids, domain: string) => Promise<void>]>([
          [
            "receiving is paused",
            async (id) => {
              await changeReceiving(db, id, "pause");
            },
          ],
          [
            "Resend is not ready for it",
            async (id, domain) => {
              await checkDomain(db, id, domainItem(domain, "pending"));
            },
          ],
          [
            "the last check is a day old",
            (id) => letTimePass(db, id.TA, "25 hours"),
          ],
          [
            "another organization has it",
            async (id, domain) => {
              await connectSender(db, id.TB, "sending", domain);
            },
          ],
        ])("does not leave it while %s", (_name, before) =>
          inTransaction(db, async (id) => {
            const domain = await onToday(id);
            await before(id, domain);
            const { revision } = await receivingStatus(db, id);

            await expect(move(id, domain)).resolves.toEqual({
              outcome: "not_ready",
            });
            await expect(movedOf(id.TA)).resolves.toEqual([`1 in.${domain}`]);
            await expect(receivingStatus(db, id)).resolves.toMatchObject({
              revision,
            });
          }),
        );

        it("needs the name of a domain, and only this change takes one", () =>
          inTransaction(db, async (id) => {
            const domain = await onToday(id);
            const { revision } = await receivingStatus(db, id);

            const change = (name: string, given: string | null) =>
              asServer(db, "mail_receiving_change", [
                ...callerOf(id, "ADMIN"),
                revision,
                name,
                given,
              ]);

            for (const [name, given] of [
              ["move_domain", null],
              ["pause", domain],
              ["leave", null],
            ] as const) {
              await expect(change(name, given), name).resolves.toMatchObject({
                code: "22023",
              });
            }

            await expect(move(id, "nobody.example.test")).resolves.toEqual({
              outcome: "not_ready",
            });
            await expect(
              serverOk(db, "mail_receiving_change", [
                id.mADMIN,
                id.ADMIN,
                "production",
                revision,
                "move_domain",
                domain,
              ]),
            ).resolves.toEqual({ outcome: "other_environment" });
          }));

        it("does not ask again when a moved domain comes along to another account", () =>
          inTransaction(db, async (id) => {
            const domain = await onToday(id);
            await move(id, domain);
            await connectSender(db, id.TA, "sending-new", domain);
            await sendMail(db, id.TA);
            await saveKey(db, id, "receiving-new");
            await checkReceiving(db, id, {
              signing: "signing-there",
              domains: { items: [domainItem(domain)] },
            });

            await expect(movedOf(id.TA)).resolves.toContain(`2 ${domain}`);
            await expect(changesOf(id.TA, "checked")).resolves.toContainEqual({
              user_id: id.ADMIN,
              details: {
                account: "same",
                address: "ready",
                domains: "read",
                state: "ready",
                moved_domains: [domain],
              },
            });
          }));
      });

      describe("mail that nobody told Asym about", () => {
        const ago = async (time: string) => {
          const { rows } = await db.query(
            "select to_jsonb(now() - $1::interval) as at",
            [time],
          );

          return readText(readColumn(rows[0], "at"));
        };

        const setUp = async (id: Ids) => {
          await connectSender(db, id.TA, "sending");
          await sendMail(db, id.TA);
          await saveKey(db, id, "receiving");
        };

        it("is looked up from when the address was made, and then from the last good check", () =>
          inTransaction(db, async (id) => {
            await setUp(id);
            await checkReceiving(db, id, {
              address: { created_at: await ago("5 hours") },
            });
            await expect(lookupsOf(id.TA)).resolves.toEqual(["1 5h"]);

            await nothingOwed(id.TA);
            await letTimePass(db, id.TA, "3 hours");
            await checkReceiving(db, id, { address: { outcome: "missing" } });
            await expect(lookupsOf(id.TA)).resolves.toEqual(["1 none"]);

            await letTimePass(db, id.TA, "4 hours");
            await checkReceiving(db, id, {
              address: { created_at: await ago("10 minutes") },
            });
            await expect(lookupsOf(id.TA)).resolves.toEqual(["1 7h"]);
          }));

        it("is looked up from the start of the account when nobody knows the age of the address", () =>
          inTransaction(db, async (id) => {
            await setUp(id);
            await db.query(
              "update private.tenant_resend_accounts set started_at = now() - interval '4 hours' where tenant_id = $1",
              [id.TA],
            );
            await checkReceiving(db, id, { address: { created_at: null } });
            await expect(lookupsOf(id.TA)).resolves.toEqual(["1 4h"]);
          }));

        it("is looked up as far back as Resend keeps it", () =>
          inTransaction(db, async (id) => {
            await setUp(id);
            await checkReceiving(db, id, {
              address: { created_at: await ago("40 days") },
            });
            await expect(lookupsOf(id.TA)).resolves.toEqual(["1 720h"]);
          }));

        it("keeps the earlier start of an open look-up, and begins again with the newest message", () =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            await db.query(
              `update private.tenant_resend_lookups
                  set since = now() - interval '9 hours', after_message = 'seen' where tenant_id = $1`,
              [id.TA],
            );
            await checkReceiving(db, id);
            await expect(lookupsOf(id.TA)).resolves.toEqual(["1 9h"]);
            await expect(receivingStatus(db, id)).resolves.toMatchObject({
              lookup_since: someText,
            });

            const { rows } = await db.query(
              "select after_message from private.tenant_resend_lookups where tenant_id = $1",
              [id.TA],
            );

            expect(rows).toEqual([{ after_message: null }]);
          }));

        it("is not owed by a check without a clear answer", () =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            await nothingOwed(id.TA);
            await saveKey(db, id, "receiving-wrong");

            for (const found of [
              { account: { outcome: "key_refused" } },
              { account: { outcome: "unavailable" } },
              { address: { outcome: "unavailable" } },
            ]) {
              await letTimePass(db, id.TA, "1 hour");
              await checkReceiving(db, id, found);
              await expect(stateOf(id)).resolves.toEqual(["ready", null]);
              await expect(lookupsOf(id.TA)).resolves.toEqual(["1 none"]);
            }

            await checkReceiving(db, id);
            await expect(lookupsOf(id.TA)).resolves.toEqual(["1 3h"]);
          }));

        it("counts from before a pause, also when the secrets were stopped", () =>
          inTransaction(db, async (id) => {
            await makeReady(db, id);
            await nothingOwed(id.TA);
            await letTimePass(db, id.TA, "5 hours");
            await changeReceiving(db, id, "stop_secrets");
            await letTimePass(db, id.TA, "2 hours");
            await saveKey(db, id, "receiving-new");
            await checkReceiving(db, id, { signing: "signing-two" });
            await expect(stateOf(id)).resolves.toEqual(["paused", "paused"]);
            await expect(lookupsOf(id.TA)).resolves.toEqual(["1 7h"]);

            await changeReceiving(db, id, "resume");
            await expect(lookupsOf(id.TA)).resolves.toEqual(["1 7h"]);
          }));

        it.each([
          { moved: true, owed: "2 6h" },
          { moved: false, owed: "2 0h" },
        ])(
          "counts from before the end when receiving is set up again (moved: $moved)",
          ({ moved, owed }) =>
            inTransaction(db, async (id) => {
              await setUp(id);
              await checkReceiving(
                db,
                id,
                moved ? {} : { domains: { items: [] } },
              );
              await letTimePass(db, id.TA, "6 hours");
              await changeReceiving(db, id, "remove");
              await expect(changesOf(id.TA, "remove")).resolves.toEqual([
                {
                  user_id: id.ADMIN,
                  details: { not_looked_up_since: someText },
                },
              ]);

              await saveKey(db, id, "receiving");
              await checkReceiving(db, id, {
                address: { created_at: await ago("1 minute") },
              });
              await expect(lookupsOf(id.TA)).resolves.toEqual(["1 none", owed]);
            }),
        );
      });
    });

    it("exposes only the reviewed human disconnect and the server change to their respective callers", async () => {
      const { rows } = await db.query(
        `select p.oid::regprocedure::text as name, p.prosecdef as definer,
                array_to_string(array(
                  select r.name from unnest(array['anon','authenticated','service_role','tenant_guard']) as r(name)
                   where has_function_privilege(r.name, p.oid, 'execute')), ',') as may
           from pg_catalog.pg_proc as p
          where p.proname in ('mail_receiving_impact', 'mail_receiving_reviewed',
                              'mail_receiving_change','disconnect_tenant_email_settings',
                              'disconnect_tenant_email_after_review')
          order by p.oid::regprocedure::text collate "C"`,
      );

      expect(
        readRows(rows).map(
          ({ name, definer, may }) =>
            `${readText(name)} ${readBoolean(definer) ? "definer" : "invoker"} ${readText(may)}`,
        ),
      ).toEqual([
        "disconnect_tenant_email_after_review(uuid,jsonb) invoker authenticated",
        "disconnect_tenant_email_settings(uuid) invoker authenticated",
        "mail_receiving_change(uuid,uuid,text,integer,text,text,jsonb) invoker service_role",
        "private.mail_receiving_impact(uuid) invoker tenant_guard",
        "private.mail_receiving_reviewed(uuid,jsonb) invoker tenant_guard",
        "tenant_guard.disconnect_tenant_email_settings(uuid) definer authenticated,tenant_guard",
        "tenant_guard.disconnect_tenant_email_settings(uuid,jsonb) definer authenticated,tenant_guard",
        "tenant_guard.mail_receiving_change(uuid,uuid,uuid,text,integer,text,text,jsonb) definer service_role,tenant_guard",
      ]);
    });

    it("leaves nothing behind when it is taken back, and refuses once an organization has moved", () =>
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
                 select conrelid::regclass || '.' || conname || ' ' || pg_get_constraintdef(oid)
                   from pg_catalog.pg_constraint where conrelid = 'public.tenant_email_settings'::regclass`,
              )
            ).rows,
          ).map((row) => readText(row.name));

        const mine =
          /disconnect_tenant_email_after_review\(uuid,jsonb\)|tenant_guard\.disconnect_tenant_email_settings\(uuid,jsonb\)|mail_receiving|resend_(accounts|receiving|secret|evidence|moved|lookup)|(note|end)_receiving|receiving_(lookup|check|administrator)|asked_in_time|on_shared_path|note_moved_domains|mail_domain_claims|receiving_account_in_use|settings_tenant_id_id_key/;

        for (const file of RECEIVING_NEWEST_FIRST) {
          if (file !== SAVED_ROUTES) {
            await db.query(
              migrationBody(`supabase/migrations/rollback_${file}`),
            );
          }
        }

        const after = await objects();

        const disconnect =
          "tenant_guard.disconnect_tenant_email_settings(uuid) ";

        const connect =
          "tenant_guard.upsert_tenant_email_settings(uuid,jsonb) ";

        const others = after.filter(
          (name) =>
            !mine.test(name) &&
            !name.startsWith(disconnect) &&
            !name.startsWith(connect),
        );

        await db.query("savepoint taken_back");
        await db.query(migrationBody(ROLLBACK));
        const left = new Set(await objects());

        expect([...left].filter((name) => mine.test(name))).toEqual([]);
        expect(others.filter((name) => !left.has(name))).toEqual([]);
        expect(left.size).toBe(others.length + 2);
        expect([...left].find((name) => name.startsWith(connect))).toBe(
          `${connect}fa9e384331cfcae12efbbf37071c0fef {tenant_guard=X/tenant_guard,authenticated=X/tenant_guard}`,
        );
        expect([...left].find((name) => name.startsWith(disconnect))).toBe(
          `${disconnect}b01a8d3f9544e29faaf8a53715aed155 {tenant_guard=X/tenant_guard,authenticated=X/tenant_guard}`,
        );

        await db.query(migrationBody(MIGRATION));
        const again = new Set(await objects());
        expect(after.filter((name) => !again.has(name))).toEqual([]);
        expect(again.size).toBe(after.length);
        await db.query("rollback to savepoint taken_back");

        await makeReady(db, id);
        await db.query("savepoint moved");
        await expect(db.query(migrationBody(ROLLBACK))).rejects.toThrow(
          /has moved to its own address/,
        );
        await db.query("rollback to savepoint moved");
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806: two people change the receiving connection at once (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const other = new Client({ connectionString: ADMIN_URL });
    const id = newIds();
    const server = `${randomUUID()}.example.test`;

    const call = async (
      client: Client,
      who: Person,
      fn: string,
      values: unknown[] = [],
    ) => {
      await client.query("begin");
      await client.query("set local role service_role");
      await client.query("set local statement_timeout = '20s'");
      const args = [...callerOf(id, who), ...values];

      const { rows } = await client.query(
        `${callOf(fn, args.length)} as answer`,
        args,
      );

      return readRow(readColumn(rows[0], "answer"));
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

    beforeAll(async () => {
      await db.connect();
      await other.connect();
      await db.query("begin");
      await insertPeople(db, id);
      await qualify(db, server);
      await connectSender(db, id.TA, "sending");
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

    it("takes the first of two keys saved at once and tells the second person", async () => {
      const save = async (client: Client, who: Person, plain: string) =>
        await call(client, who, "mail_receiving_save_key", [
          0,
          await comparedKey(client, id.TA, keyOf(plain)),
        ]);

      const blocked = await waits(other);
      await expect(save(db, "ADMIN", "receiving-1")).resolves.toEqual({
        outcome: "saved",
      });

      const second = save(other, "COLLEAGUE", "receiving-2");
      await blocked();
      await db.query("commit");

      await expect(second).resolves.toEqual({ outcome: "stale" });
      await other.query("commit");
    });

    const connectWith = async (client: Client, plain: string) => {
      await client.query("begin");
      await actAs(client, id, "COLLEAGUE");
      await client.query("set local statement_timeout = '20s'");

      await client.query("select public.upsert_tenant_email_settings($1, $2)", [
        id.TA,
        JSON.stringify({
          default_from_email: `news@${domainOf(id.TA)}`,
          default_from_name: "News",
          resend_api_key_encrypted: `sealed:${plain}:${randomUUID()}`,
          resend_api_key_hint: plain.slice(-4),
          resend_api_key_fingerprint: digest(plain),
        }),
      ]);
    };

    it("never stores one key for both sides, whoever saves first", async () => {
      const save = async (client: Client, plain: string) => {
        await db.query("begin");
        const { revision } = await receivingStatus(db, id);
        const key = await comparedKey(db, id.TA, keyOf(plain));
        await db.query("commit");

        return async () =>
          await call(client, "ADMIN", "mail_receiving_save_key", [
            revision,
            key,
          ]);
      };

      const blocked = await waits(other);

      const receiveFirst = await save(db, "shared-1");
      await expect(receiveFirst()).resolves.toEqual({ outcome: "saved" });
      const sendSecond = connectWith(other, "shared-1");
      await blocked();
      await db.query("commit");
      await expect(sendSecond).rejects.toMatchObject({
        code: "23505",
        message: "key_saved_for_receiving",
      });
      await other.query("rollback");

      const receiveSecond = await save(other, "shared-2");
      await connectWith(db, "shared-2");
      const late = receiveSecond();
      await blocked();
      await db.query("commit");
      await expect(late).resolves.toEqual({ outcome: "stale" });
      await other.query("rollback");

      await db.query("begin");

      const { rows } = await db.query(
        `select fingerprint from private.tenant_resend_secret_revisions where tenant_id = $1 and fingerprint = $2`,
        [id.TA, digest("shared-2")],
      );

      await db.query("commit");
      expect(rows).toEqual([]);
    });

    it("gives one Resend account to the first of two organizations that prove it at once", async () => {
      const bravo = "BRAVO";
      await connectSender(db, id.TB, "sending");

      const prepare = async (who: Person, tenant: unknown) => {
        await db.query("begin");
        await sendMail(db, tenant);
        await saveKey(db, id, `receiving-${who}-again`, who);
        const asked = await askCheck(db, id, who);
        await db.query("commit");

        return asked;
      };

      const first = await prepare("ADMIN", id.TA);
      const next = await prepare(bravo, id.TB);

      const record = (
        client: Client,
        who: Person,
        asked: Asked,
        elsewhere: Asked,
      ) =>
        call(client, who, "mail_receiving_record_check", [
          asked.revision,
          JSON.stringify(
            factsOf(asked, who === bravo ? id.TB : id.TA, {
              routes: [readText(elsewhere.route_id)],
              held: [],
              domains: {
                items: [domainItem("in.example.test", "ready", { server })],
              },
            }),
          ),
        ]);

      const blocked = await waits(other);
      await expect(record(db, "ADMIN", first, next)).resolves.toEqual({
        outcome: "recorded",
        state: "ready",
      });

      const second = record(other, bravo, next, first);
      await blocked();
      await db.query("commit");

      await expect(second).resolves.toEqual({
        outcome: "recorded",
        state: "unproved",
      });
      await other.query("commit");
      await expect(
        call(db, bravo, "mail_receiving_status"),
      ).resolves.toMatchObject({
        account: "account_in_use",
      });
      await db.query("commit");
    });

    it.each<[string, string, (revision: unknown) => Promise<void>]>([
      [
        "a new sending key",
        "account_changed",
        async () => {
          await other.query("begin");
          await connectSender(other, id.TA, "sending-later");
        },
      ],
      [
        "a pause",
        "paused",
        async (revision) => {
          await call(other, "ADMIN", "mail_receiving_change", [
            revision,
            "pause",
          ]);
        },
      ],
    ])(
      "keeps the connection as another lane read it until that lane commits (%s)",
      async (_name, reason, change) => {
        await db.query("begin");
        await db.query("set local role tenant_guard");
        await db.query("select set_config('app.current_tenant_id', $1, true)", [
          id.TA,
        ]);
        await db.query("select private.lock_mail_receiving($1)", [id.TA]);

        const before = await call(other, "ADMIN", "mail_receiving_status");

        await other.query("commit");
        const blocked = await waits(other);
        const changed = change(before.revision);

        await db.query("reset role");
        await blocked();
        await db.query("commit");
        await changed;
        await other.query("commit");
        await expect(
          call(db, "ADMIN", "mail_receiving_status"),
        ).resolves.toMatchObject({ reason });
        await db.query("commit");
      },
    );
  },
);
