import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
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
  releaseDueSupportMail,
} from "../../../../packages/api/src/admin/support-hub/address-mail";
import type { SupportAddressSetup } from "../../../../packages/api/src/admin/support-hub/address-setup-answers";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import {
  acceptRouteCheck,
  readRouteCheck,
  startRouteCheck,
} from "../../../../packages/api/src/email/reply-route";
import { routeReadyInboundEmail } from "../../../../packages/api/src/workflows/adapters/inbound-email";
import { readColumn, readText } from "../../../fixtures/pg-results";
import {
  askCheck,
  changeReceiving,
  connectSender,
  digest,
  domainOf,
  ENVIRONMENT,
  idOf,
  letTimePass,
  MAIL_SERVER,
  qualify,
  recordCheck,
  saveKey,
  sendMail,
  serverOk,
} from "./receiving-harness";
import type { Ids } from "./receiving-harness";
import {
  newMailbox,
  useReplyDestinationHomes,
} from "./reply-destination-harness";
import type { Arrival } from "./reply-destination-harness";
import { addressSetups, loadAddressSetup } from "./support-address-harness";
import type { AddressSetupService } from "./support-address-harness";
import { dispatchClient } from "./wp8b-3-inbound-transport";
import { ADMIN_URL, IN_MIGRATE_JOB, serviceClient } from "./wp8b-3-p3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 the guide with the real receiving and the real test",
  { timeout: 120_000 },
  () => {
    const homes = useReplyDestinationHomes("joined");
    const { db, rowOf, rowsOf } = homes;
    const worker = dispatchClient(serviceClient(ADMIN_URL));

    let guide: AddressSetupService;
    let inbox: string;
    let id: Ids;

    const { namedInbox, save, register, activate, reviewFor } = addressSetups(
      db,
      () => guide,
    );

    async function together<Result>(work: () => Promise<Result>) {
      await db.query("begin");

      try {
        const result = await work();
        await db.query("commit");

        return result;
      } catch (error) {
        await db.query("rollback");

        throw error;
      }
    }

    const checks = async (
      account: string,
      signing = account,
      state = "ready",
    ) => {
      await expect(
        recordCheck(db, id, await askCheck(db, id), {
          account: { sending_fingerprint: digest(`sending-${account}`) },
          signing: `signing-${signing}`,
        }),
      ).resolves.toEqual({ outcome: "recorded", state });
    };

    const connects = (account: string) =>
      together(async () => {
        await connectSender(
          db,
          id.TA,
          `sending-${account}`,
          domainOf(id.TA),
          encryptResendApiKey,
        );
        await sendMail(db, id.TA);
        await saveKey(db, id, `receiving-${account}`);
        await checks(account);
      });

    const secretOf = async (purpose: string, state: string) =>
      idOf(
        await rowOf(
          `select id from private.tenant_resend_secret_revisions
            where tenant_id = $1 and purpose = $2 and state = $3 order by created_at desc, id limit 1`,
          [id.TA, purpose, state],
        ),
      );

    const address = () => `care@in.${domainOf(id.TA)}`;

    const reads = (mail: string, key: string) =>
      together(() =>
        serverOk(db, "mail_receiving_record_origin", [
          id.TA,
          mail,
          key,
          JSON.stringify({
            mail_server: MAIL_SERVER,
            address: address(),
            address_reason: null,
            sender_domain: null,
            sender_reason: "source_unqualified",
          }),
        ]),
      );

    async function arrives(
      message: Partial<Arrival> = {},
      account: "current" | "overlap" = "current",
    ) {
      const header = `<${randomUUID()}@out.example.test>`;

      const arrival: Arrival = {
        from: "Jane <jane@writer.example>",
        to: address(),
        subject: "A question",
        text: `Can you help me with ${randomUUID()}?`,
        ...message,
      };

      const payload: JsonObject = {
        message_id: header,
        subject: arrival.subject,
      };

      const secret = await secretOf("signing_secret", account);

      const mail = idOf(
        await together(() =>
          serverOk(db, "mail_receiving_store", [
            id.TA,
            secret,
            ENVIRONMENT,
            JSON.stringify({
              resend_email_id: randomUUID(),
              event_id: randomUUID(),
              from_email: arrival.from,
              subject: arrival.subject,
              to_recipients: [arrival.to],
              cc_recipients: [],
              bcc_recipients: [],
              received_for: [],
              received_at: new Date().toISOString(),
              payload,
            }),
          ]),
        ),
      );

      await homes.fetches(readText(id.TA), { id: mail, header }, arrival);

      return mail;
    }

    async function waits(account: "current" | "overlap" = "current") {
      const mail = await arrives({}, account);
      await reads(mail, await secretOf("receiving_key", account));
      await routes(mail);

      return mail;
    }

    const routes = (mail: string) =>
      routeReadyInboundEmail(worker, {
        tenantId: readText(id.TA),
        inboundEmailRowId: mail,
      });

    const inboxesOf = async (mail: string) =>
      (
        await rowsOf(
          `select c.inbox_id from public.support_messages as m
             join public.support_conversations as c on c.tenant_id = m.tenant_id and c.id = m.conversation_id
            where m.inbound_email_id = $1`,
          [mail],
        )
      ).map((row) => row.inbox_id);

    const keptOf = (mail: string) =>
      rowOf(
        `select state, reason, receiving_address as address
           from private.support_address_mail where inbound_email_id = $1`,
        [mail],
      );

    async function prepared() {
      const { ada, tenant } = homes.home();
      const agent = `agent-${randomUUID()}`;
      await db.query(
        `insert into public.support_agents (tenant_id, id, user_id, name, email)
         values ($1, $2, $3, 'Ada', 'ada@staff.example.test')`,
        [tenant, agent, ada.login],
      );
      await db.query(
        "insert into private.support_inbox_cover (tenant_id, inbox_id, user_id) values ($1, $2, $3)",
        [tenant, inbox, ada.login],
      );

      return await register(
        ada,
        await save(ada, {
          path: "new",
          inboxId: inbox,
          publicAddress: address(),
        }),
      );
    }

    async function proves(setup: SupportAddressSetup) {
      const { ada, tenant } = homes.home();
      const mailbox = newMailbox();
      const { checkId, code } = await homes.codeFor(ada, mailbox);
      await homes.confirm(ada, checkId, code);

      const destination = await rowOf(
        "select id from private.reply_destinations where tenant_id = $1 and address = $2",
        [tenant, mailbox],
      );

      const { generation } = await rowOf(
        "select generation from private.support_address_setups where id = $1",
        [setup.id],
      );

      const requestId = randomUUID();
      await expect(
        startRouteCheck(ada.ports, {
          requestId,
          setupId: setup.id,
          generation: Number(generation),
          testMailboxId: idOf(destination),
        }),
      ).resolves.toStrictEqual({ outcome: "started", checkId: requestId });

      const check = await rowOf(
        "select reference from private.reply_route_checks where tenant_id = $1 and id = $2",
        [tenant, requestId],
      );

      const letter = await rowOf(
        "select id from public.email_send_logs where tenant_id = $1 and idempotency_key = $2",
        [tenant, `reply-route-check/${requestId}`],
      );

      const canary = await homes.named(idOf(letter));
      const from = `Jane <${mailbox}>`;
      const key = await secretOf("receiving_key", "current");

      for (const message of [
        { from, subject: readText(check.reference) },
        {
          from,
          subject: "Re: a test",
          headers: { "In-Reply-To": canary, References: canary },
        },
      ]) {
        const mail = await arrives(message);
        await reads(mail, key);
        await expect(routes(mail)).resolves.toMatchObject({ status: "kept" });
        await expect(keptOf(mail)).resolves.toMatchObject({ state: "check" });
      }

      await expect(
        acceptRouteCheck(ada.ports, requestId, {
          requestId: randomUUID(),
          monitoredBy: ada.login,
        }),
      ).resolves.toStrictEqual({ outcome: "accepted" });
      await expect(readRouteCheck(ada.ports, setup.id)).resolves.toMatchObject({
        state: "accepted",
      });
    }

    async function goesLive(setup: SupportAddressSetup) {
      await proves(setup);

      return await activate(homes.home().ada, setup);
    }

    const stopsTheOldKey = () =>
      together(async () => {
        await changeReceiving(db, id, "stop_secrets");
        await saveKey(db, id, "receiving-again");
        await checks("two", "again", "paused");
        await expect(changeReceiving(db, id, "resume")).resolves.toEqual({
          outcome: "changed",
        });
      });

    async function copies(mail: string, count: number) {
      await together(async () => {
        await db.query("set local session_replication_role = replica");
        await db.query(
          `create temporary table copied on commit drop as
             select gen_random_uuid() as id from generate_series(1, $1::integer)`,
          [count],
        );

        for (const table of [
          "public.email_inbound_messages",
          "private.mail_receiving_arrivals",
          "private.mail_receiving_origins",
          "private.support_address_mail",
        ]) {
          const key = table.startsWith("public.") ? "id" : "inbound_email_id";
          const other = key === "id" ? ", 'resend_email_id', c.id" : "";
          await db.query(
            `insert into ${table}
               select (jsonb_populate_record(m, jsonb_build_object('${key}', c.id${other}))).*
                 from ${table} as m cross join copied as c where m.${key} = $1`,
            [mail],
          );
        }
      });
    }

    async function proofsAskedBy(command: string) {
      await db.query("begin");

      try {
        await db.query("set local track_functions = 'all'");
        await db.query(command);

        const { calls } = await rowOf(
          `select coalesce(sum(calls), 0)::int as calls from pg_stat_xact_user_functions
            where funcname = 'support_mail_evidence'`,
          [],
        );

        return calls;
      } finally {
        await db.query("rollback");
      }
    }

    const registered = async () => {
      await connects("one");

      return await prepared();
    };

    beforeAll(async () => {
      await qualify(db, MAIL_SERVER);
    });

    beforeEach(async () => {
      guide = await loadAddressSetup("true");
      const { ada, tenant } = homes.home();
      id = { TA: tenant, ADMIN: ada.login, mADMIN: ada.assignment };
      inbox = await namedInbox(tenant, "Donor Care");
    });

    afterEach(async () => {
      await db.query(
        "delete from private.support_address_mail where tenant_id = $1",
        [id.TA],
      );
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await db.query(
        "delete from private.mail_receiving_sources where mail_server = $1",
        [MAIL_SERVER],
      );
    });

    it("takes a new address from the first step to its mail", async () => {
      const { ada } = homes.home();
      const setup = await registered();
      const early = await waits();

      await expect(keptOf(early)).resolves.toStrictEqual({
        state: "held",
        reason: "in_setup",
        address: address(),
      });
      await proves(setup);
      await expect(reviewFor(ada, setup)).resolves.toMatchObject({
        unmet: [],
        waiting: { count: 1 },
      });
      await activate(ada, setup);
      await releaseDueSupportMail(worker);

      const next = await waits();

      for (const mail of [early, next]) {
        await expect(inboxesOf(mail)).resolves.toStrictEqual([inbox]);
      }
    });

    it("delivers mail that was kept before the Resend account changed", async () => {
      const setup = await registered();
      const mail = await waits();

      await connects("two");
      await routes(mail);
      await expect(keptOf(mail)).resolves.toStrictEqual({
        state: "held",
        reason: "in_setup",
        address: address(),
      });

      await goesLive(
        await register(homes.home().ada, setup, {
          expectedRevision: setup.revision,
        }),
      );
      await releaseDueSupportMail(worker);

      await expect(inboxesOf(mail)).resolves.toStrictEqual([inbox]);
    });

    it("delivers mail of the old and of the new account during the seven days", async () => {
      const setup = await registered();
      await connects("two");
      await goesLive(
        await register(homes.home().ada, setup, {
          expectedRevision: setup.revision,
        }),
      );

      const [old, current] = [await waits("overlap"), await waits()];

      for (const mail of [old, current]) {
        await expect(inboxesOf(mail)).resolves.toStrictEqual([inbox]);
      }
    });

    it("keeps mail whose old key was stopped on purpose, with its address", async () => {
      const setup = await registered();
      const mail = await waits();
      await connects("two");
      await stopsTheOldKey();

      const live = await goesLive(
        await register(homes.home().ada, setup, {
          expectedRevision: setup.revision,
        }),
      );

      await releaseDueSupportMail(worker);

      await expect(inboxesOf(mail)).resolves.toStrictEqual([]);
      await expect(keptOf(mail)).resolves.toStrictEqual({
        state: "held",
        reason: "connection_changed",
        address: address(),
      });
      await expect(reviewFor(homes.home().ada, live)).resolves.toMatchObject({
        waiting: { count: 0 },
      });
      await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
        asked: 0,
      });

      await db.query(
        "update private.support_address_mail set expires_at = now() where inbound_email_id = $1",
        [mail],
      );
      await expect(expireSupportMail(worker)).resolves.toBe(1);
    });

    it("counts nothing that was read with the old key after the seven days", async () => {
      const setup = await registered();
      const mail = await arrives();
      const key = await secretOf("receiving_key", "current");
      await connects("two");
      await goesLive(
        await register(homes.home().ada, setup, {
          expectedRevision: setup.revision,
        }),
      );
      await together(async () => {
        await letTimePass(db, id.TA, "8 days");
        await db.query(
          "update private.tenant_resend_accounts set started_at = started_at - interval '8 days' where tenant_id = $1",
          [id.TA],
        );
        await serverOk(db, "mail_receiving_due", [ENVIRONMENT, 20]);
      });
      await reads(mail, key);
      await routes(mail);

      await expect(inboxesOf(mail)).resolves.toStrictEqual([]);
      await expect(keptOf(mail)).resolves.toMatchObject({
        reason: "connection_changed",
        address: null,
      });
      expect(readColumn(await keptOf(mail), "state")).toBe("held");
    });

    it("lets no organization wait behind 10,000 messages of another", async () => {
      const big = id;
      const setup = await registered();
      const mail = await waits();
      await connects("two");
      await stopsTheOldKey();
      await goesLive(
        await register(homes.home().ada, setup, {
          expectedRevision: setup.revision,
        }),
      );
      await releaseDueSupportMail(worker);
      await copies(mail, 10_000);

      const { ada, tenant } = await homes.newHome("small");
      id = { TA: tenant, ADMIN: ada.login, mADMIN: ada.assignment };
      await connects("small");
      const small = [await waits(), await waits(), await waits()];
      await db.query(
        "update public.support_inboxes set inbound_address = $2 where tenant_id = $1",
        [tenant, address()],
      );

      await expect(
        proofsAskedBy("select public.support_mail_due(100, null)"),
      ).resolves.toBeLessThanOrEqual(200);
      await expect(releaseDueSupportMail(worker)).resolves.toStrictEqual({
        asked: 3,
        delivered: 3,
        failed: 0,
        finished: true,
      });

      for (const one of small) {
        await expect(inboxesOf(one)).resolves.toHaveLength(1);
      }

      await releaseDueSupportMail(worker);
      await expect(
        rowOf(
          `select count(*) filter (where looked_at is not null)::int as looked, count(*)::int as kept
             from private.support_address_mail where tenant_id = $1 and state = 'held'`,
          [big.TA],
        ),
      ).resolves.toStrictEqual({ looked: 400, kept: 10_001 });

      await db.query(
        "update private.support_address_mail set expires_at = now() where tenant_id = $1 and state = 'held'",
        [big.TA],
      );
      await expect(
        proofsAskedBy("select public.expire_support_mail(1000)"),
      ).resolves.toBeLessThanOrEqual(200);
      await expect(
        expireSupportMail(worker, { endsAt: Date.now() }),
      ).resolves.toBe(1000);
      await db.query(
        "delete from private.support_address_mail where tenant_id = $1",
        [big.TA],
      );
    });
  },
);
