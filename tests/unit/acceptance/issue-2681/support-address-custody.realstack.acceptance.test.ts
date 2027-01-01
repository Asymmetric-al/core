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
import type { SupportAddressSetup } from "../../../../packages/api/src/admin/support-hub/address-setup-answers";
import { readRow, readText } from "../../../fixtures/pg-results";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { addressSetups, loadAddressSetup } from "./support-address-harness";
import type { AddressSetupService } from "./support-address-harness";
import { addressMail, UNDELIVERABLE } from "./support-address-mail-harness";
import type { Arrival } from "./support-address-mail-harness";
import { addressOwners } from "./support-address-owners";
import type { AddressOwners } from "./support-address-owners";
import { supportDesks } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB, serviceClient } from "./wp8b-3-p3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
const anyText: unknown = expect.any(String);

const UNCLEAR = [
  "source_unqualified",
  "no_original",
  "no_trusted_hop",
  "several_addresses",
  "outside_domain",
  "connection_changed",
];

describe.skipIf(!ADMIN_URL)(
  "AL-1806 mail for an address that is not ready yet",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { tenants, users, newDesk, newInbox, holding } = supportDesks(db);

    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let bare: string;
    let domain: string;

    const { rowsOf, namedInbox, save, change, register, cancel } =
      addressSetups(db, () => guide);

    const { worker, arrives, route, inboxOf, reviewsOf, savedRoute } =
      addressMail(db, () => ({ owners, tenant: desk.tenant, domain }));

    async function setUp(address = `care@${domain}`, inbox = bare) {
      return await register(
        desk.admin,
        await save(desk.admin, {
          path: "new",
          inboxId: inbox,
          publicAddress: address,
        }),
      );
    }

    async function forwards(address = "care@church.example") {
      await owners.mailbox(desk.tenant, address);

      return await register(
        desk.admin,
        await save(desk.admin, {
          path: "existing",
          inboxId: bare,
          publicAddress: address,
          mailService: "google",
        }),
      );
    }

    const receivingAddressOf = (setup: SupportAddressSetup) =>
      readText(setup.receivingAddress);

    async function statusOf(...mails: string[]) {
      const { data, error } = await desk.ben.call("read_support_mail_status", {
        p_tenant_id: desk.tenant,
        p_inbound_email_ids: mails,
      });

      expect(error).toBeNull();

      return data;
    }

    async function heldMail(who = desk.admin) {
      const answer = await readHeldSupportMail(who.ports);

      return answer.allowed ? answer : null;
    }

    const wordsOf = (mail: string) =>
      rowsOf(
        `SELECT from_email, subject, parsed_text, message_id_header, to_recipients, payload
           FROM public.email_inbound_messages WHERE id = $1`,
        [mail],
      );

    async function traces() {
      const [row] = await rowsOf(
        `SELECT (SELECT count(*)::int FROM public.support_messages WHERE tenant_id = $1) AS messages,
                (SELECT count(*)::int FROM public.support_conversations WHERE tenant_id = $1) AS conversations,
                (SELECT count(*)::int FROM public.support_inbound_routing_reviews WHERE tenant_id = $1) AS reviews,
                (SELECT count(*)::int FROM public.communication_events WHERE tenant_id = $1) AS communications,
                (SELECT count(*)::int FROM public.parties WHERE tenant_id = $1) AS parties`,
        [desk.tenant],
      );

      return row;
    }

    const NOTHING = {
      messages: 0,
      conversations: 0,
      reviews: 0,
      communications: 0,
      parties: 0,
    };

    const addressOf = (inbox: string) => `${inbox}@help.example.test`;

    beforeAll(async () => {
      await db.connect();
      owners = await addressOwners(db);
      guide = await loadAddressSetup("true");
    });

    beforeEach(async () => {
      desk = await newDesk("A");
      bare = await namedInbox(desk.tenant, "Donor Care");
      domain = `${randomUUID().slice(0, 8)}.harbor.example`;
      await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
    });

    afterEach(() => vi.unstubAllEnvs());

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

    describe("while an address is being set up", () => {
      it("keeps its mail out of Support and tells an administrator how much waits", async () => {
        await setUp();
        const received = ago(3);
        received.setUTCMilliseconds(125);
        const mail = await arrives({ at: `care@${domain}`, received });
        await arrives({ at: `care@${domain}` }).then(route);

        await expect(route(mail)).resolves.toStrictEqual({
          status: "kept",
          conversationId: null,
          messageId: null,
          reason: anyText,
        });

        await expect(traces()).resolves.toStrictEqual(NOTHING);
        await expect(statusOf(mail)).resolves.toStrictEqual([
          { id: mail, state: "held", reason: "in_setup" },
        ]);

        const [stored] = await rowsOf(
          "SELECT to_jsonb(received_at + interval '336 hours') AS expires FROM public.email_inbound_messages WHERE id = $1",
          [mail],
        );

        await expect(heldMail()).resolves.toStrictEqual({
          allowed: true,
          count: 2,
          morePlaces: 0,
          places: [
            {
              address: `care@${domain}`,
              publicAddress: `care@${domain}`,
              reason: "in_setup",
              count: 2,
              oldestAt: received.toISOString().replace("Z", "+00:00"),
              expiresAt: stored?.expires,
            },
          ],
        });
        await expect(heldMail(desk.ben)).resolves.toBeNull();
      });

      it("keeps forwarded mail by the forwarding address, whatever its To line says", async () => {
        const setup = await forwards();

        const mail = await arrives({
          at: receivingAddressOf(setup),
          to: ["Donor Care <care@church.example>"],
        });

        await expect(route(mail)).resolves.toMatchObject({ status: "kept" });
        await expect(heldMail()).resolves.toMatchObject({
          count: 1,
          places: [
            {
              address: setup.receivingAddress,
              publicAddress: "care@church.example",
              reason: "in_setup",
            },
          ],
        });
      });

      it("keeps it after a cancel too, and gives it back to a new setup of the address", async () => {
        const setup = await forwards();
        const mail = await arrives({ at: receivingAddressOf(setup) });
        await route(mail);
        await cancel(desk.admin, setup);
        const late = await arrives({ at: receivingAddressOf(setup) });

        await expect(route(late)).resolves.toMatchObject({ status: "kept" });
        await expect(statusOf(late)).resolves.toMatchObject([
          { state: "held", reason: "setup_ended" },
        ]);
        await expect(heldMail()).resolves.toMatchObject({
          places: [{ reason: "setup_ended", count: 2 }],
        });

        await forwards();

        await expect(heldMail()).resolves.toMatchObject({
          places: [{ reason: "in_setup", count: 2 }],
        });
      });

      it("goes on delivering to an inbox that already has this address", async () => {
        const inbox = await newInbox(desk.tenant, "Care");
        await owners.connects(desk.tenant, {
          domains: { [domain]: "ready", "help.example.test": "ready" },
        });
        await setUp(addressOf(inbox), inbox);
        const mail = await arrives({ at: addressOf(inbox) });

        await expect(route(mail)).resolves.toMatchObject({ status: "routed" });
        await expect(inboxOf(mail)).resolves.toMatchObject([
          { inbox, linked: true },
        ]);
      });

      it("keeps the mail that a domain rule sent to another inbox before", async () => {
        const inbox = await newInbox(desk.tenant, "Care");
        await savedRoute("domain_default", domain, inbox);

        const draft = await save(desk.admin, {
          path: "new",
          inboxId: bare,
          publicAddress: `care@${domain}`,
        });

        await register(desk.admin, draft, { takesFromInboxId: inbox });
        const mail = await arrives({ at: `care@${domain}` });
        const other = await arrives({ at: `other@${domain}` });

        await expect(route(mail)).resolves.toMatchObject({ status: "kept" });
        await expect(route(other)).resolves.toMatchObject({ status: "routed" });
        await expect(inboxOf(other)).resolves.toMatchObject([{ inbox }]);
      });

      it("judges mail by the settings as they are once a change is done", async () => {
        const setup = await setUp();
        const mail = await arrives({ at: `care@${domain}` });

        await holding(async (holder, waitedFor) => {
          await holder.query(
            "SELECT pg_advisory_xact_lock(hashtextextended('support_settings:' || $1, 0))",
            [desk.tenant],
          );
          const routed = route(mail);
          await waitedFor();
          await holder.query(
            "UPDATE private.support_address_setups SET state = 'canceled' WHERE id = $1",
            [setup.id],
          );
          await holder.query("COMMIT");
          await routed;
        });

        await expect(statusOf(mail)).resolves.toMatchObject([
          { reason: "setup_ended" },
        ]);
      });
    });

    describe("when nobody can say for certain where mail arrived", () => {
      it.each(UNCLEAR)(
        "keeps it with the reason %s, although it names a working inbox",
        async (unclear) => {
          const mail = await arrives({ unclear, to: [addressOf(desk.inbox)] });

          await expect(route(mail)).resolves.toMatchObject({ status: "kept" });
          await expect(traces()).resolves.toStrictEqual(NOTHING);
          await expect(heldMail()).resolves.toMatchObject({
            count: 1,
            places: [{ address: null, publicAddress: null, reason: unclear }],
          });
        },
      );

      it("asks again while the original was not read yet", async () => {
        const mail = await arrives({ unclear: "not_read" });
        await route(mail);
        await expect(statusOf(mail)).resolves.toMatchObject([
          { state: "waiting", reason: "not_read" },
        ]);
        await owners.evidence(desk.tenant, mail, {
          address: addressOf(desk.inbox),
          received: new Date(),
        });

        await expect(route(mail)).resolves.toMatchObject({ status: "routed" });
        await expect(statusOf(mail)).resolves.toStrictEqual([]);
      });

      it("never takes capital letters for the same address", async () => {
        await setUp();
        const mail = await arrives({ at: `Care@${domain}` });

        await expect(route(mail)).resolves.toMatchObject({ status: "kept" });
        await expect(heldMail()).resolves.toMatchObject({
          places: [
            {
              address: `Care@${domain}`,
              publicAddress: null,
              reason: "address_unknown",
            },
          ],
        });
      });

      it("delivers by the exact address and not by the To line", async () => {
        const first = await newInbox(desk.tenant, "First");
        const second = await newInbox(desk.tenant, "Second");

        const mail = await arrives({
          at: addressOf(second),
          to: [addressOf(first)],
        });

        await expect(route(mail)).resolves.toMatchObject({
          status: "routed",
          conversationId: anyText,
          messageId: anyText,
        });
        await expect(inboxOf(mail)).resolves.toMatchObject([
          { inbox: second, linked: true },
        ]);
        await expect(route(mail)).resolves.toMatchObject({
          status: "already_routed",
        });
      });

      it("keeps mail when two older settings disagree", async () => {
        const inbox = await newInbox(desk.tenant, "Care");
        await savedRoute("domain_default", domain, inbox);
        await db.query("BEGIN");
        await db.query("SET LOCAL session_replication_role = replica");
        await savedRoute("domain_default", domain.toUpperCase(), desk.inbox);
        await db.query("COMMIT");
        const mail = await arrives({ at: `care@${domain}` });

        await expect(route(mail)).resolves.toMatchObject({ status: "kept" });
        await expect(statusOf(mail)).resolves.toMatchObject([
          { reason: "several_inboxes" },
        ]);
      });

      it("delivers a message without words, once it was read completely", async () => {
        const mail = await arrives({
          at: addressOf(desk.inbox),
          subject: null,
          text: null,
        });

        await expect(route(mail)).resolves.toMatchObject({ status: "routed" });
        await expect(inboxOf(mail)).resolves.toMatchObject([
          { inbox: desk.inbox },
        ]);
      });
    });

    describe("mail that still arrives the older way", () => {
      it("goes where it went before when it names no address in setup", async () => {
        const inbox = await newInbox(desk.tenant, "Care");
        await setUp();
        await savedRoute("domain_default", domain, inbox);
        const known = await arrives({ to: [`other@${domain}`] });
        const unknown = await arrives({ to: ["who@elsewhere.example"] });
        const empty = await arrives({ to: [`other@${domain}`], text: " " });

        await expect(route(known)).resolves.toMatchObject({ status: "routed" });
        await expect(route(unknown)).resolves.toMatchObject({
          status: "review_pending",
        });
        await expect(route(empty)).resolves.toMatchObject({
          status: "skipped_no_body",
        });
        await expect(inboxOf(known)).resolves.toMatchObject([{ inbox }]);
        await expect(reviewsOf(unknown)).resolves.toStrictEqual([
          { status: "pending", reason: "no_route", inboxes: [] },
        ]);
        await expect(statusOf(known, unknown, empty)).resolves.toStrictEqual(
          [],
        );
      });

      it("waits for a person instead of following the domain rule to another inbox", async () => {
        const inbox = await newInbox(desk.tenant, "Care");
        await savedRoute("domain_default", domain, inbox);

        const draft = await save(desk.admin, {
          path: "new",
          inboxId: bare,
          publicAddress: `care@${domain}`,
        });

        const setup = await register(desk.admin, draft, {
          takesFromInboxId: inbox,
        });

        const mail = await arrives({ to: [`Care <CARE@${domain}>`] });

        await expect(route(mail)).resolves.toMatchObject({
          status: "review_pending",
        });
        await expect(route(mail)).resolves.toMatchObject({
          status: "review_pending",
        });
        await expect(inboxOf(mail)).resolves.toStrictEqual([]);
        await expect(reviewsOf(mail)).resolves.toStrictEqual([
          { status: "pending", reason: "address_in_setup", inboxes: [bare] },
        ]);

        await cancel(desk.admin, setup);

        await expect(reviewsOf(mail)).resolves.toStrictEqual([
          { status: "pending", reason: "no_route", inboxes: [] },
        ]);
      });

      it("frees the mail of an address that the setup no longer has, unless another setup holds an address in it", async () => {
        const setup = await setUp();
        await setUp(`gifts@${domain}`, await namedInbox(desk.tenant, "Gifts"));

        const mail = await arrives({
          to: [`care@${domain}`, `our-gifts@${domain}`],
        });

        const both = await arrives({
          to: [`Care <Care@${domain}>`],
          cc: [`Gifts <GIFTS@${domain}>`],
        });

        await route(mail);
        await route(both);
        await change(desk.admin, setup, { publicAddress: `help@${domain}` });

        await expect(reviewsOf(mail)).resolves.toMatchObject([
          { status: "pending", reason: "no_route" },
        ]);
        await expect(reviewsOf(both)).resolves.toMatchObject([
          { status: "pending", reason: "address_in_setup" },
        ]);
      });

      it("still follows an exact older setting and an answer", async () => {
        await setUp();

        const named = await arrives({
          to: [`care@${domain}`, addressOf(desk.inbox)],
        });

        await expect(route(named)).resolves.toMatchObject({ status: "routed" });
        await expect(inboxOf(named)).resolves.toMatchObject([
          { inbox: desk.inbox, linked: true },
        ]);

        const inbox = await newInbox(desk.tenant, "Care");

        const both = await arrives({
          to: [`care@${domain}`],
          cc: [addressOf(desk.inbox), addressOf(inbox)],
        });

        await expect(route(both)).resolves.toMatchObject({
          status: "review_pending",
        });
        await expect(reviewsOf(both)).resolves.toStrictEqual([
          {
            status: "pending",
            reason: "ambiguous",
            inboxes: [desk.inbox, inbox].sort(),
          },
        ]);

        const first = `<${randomUUID()}@writer.example>`;
        await arrives({ to: [addressOf(inbox)], messageId: first }).then(route);

        const answer = await arrives({
          to: [`care@${domain}`],
          answers: first,
        });

        await route(answer);
        await expect(inboxOf(answer)).resolves.toMatchObject([{ inbox }]);
      });
    });

    describe("our own check mail", () => {
      it.each(["counted", "wrong_address", "no_evidence", "withheld"])(
        "never becomes a conversation when its result is %s",
        async (outcome) => {
          await setUp();
          const inSetup = await arrives({ at: `care@${domain}` });
          const signed = await arrives({ at: addressOf(desk.inbox) });
          const older = await arrives({ to: [addressOf(desk.inbox)] });

          for (const mail of [inSetup, signed, older]) {
            await owners.isCheck(
              desk.tenant,
              mail,
              outcome,
              outcome === "withheld" ? "own_message" : "new_message",
            );
            await expect(route(mail)).resolves.toMatchObject({
              status: "kept",
            });
          }

          await expect(statusOf(inSetup, signed, older)).resolves.toHaveLength(
            3,
          );
          await expect(statusOf(older)).resolves.toStrictEqual([
            { id: older, state: "check", reason: null },
          ]);
          await expect(traces()).resolves.toStrictEqual(NOTHING);
          await expect(heldMail()).resolves.toMatchObject({ count: 0 });
        },
      );

      it("waits for the answer about a possible check, and then goes its way", async () => {
        await setUp();
        const signed = await arrives({ at: `care@${domain}` });
        const older = await arrives({ to: [addressOf(desk.inbox)] });
        const counted = await arrives({ to: [addressOf(desk.inbox)] });

        for (const mail of [signed, older, counted]) {
          await owners.isCheck(desk.tenant, mail, "waiting", "ordinary_reply");
          await expect(route(mail)).resolves.toMatchObject({ status: "kept" });
        }

        await expect(statusOf(older)).resolves.toStrictEqual([
          { id: older, state: "waiting", reason: "check" },
        ]);
        await expect(heldMail()).resolves.toMatchObject({ count: 3 });

        await owners.isCheck(desk.tenant, signed, null);
        await owners.isCheck(desk.tenant, older, null);
        await owners.isCheck(desk.tenant, counted, "counted", "ordinary_reply");
        await releaseDueSupportMail(worker);

        await expect(statusOf(signed, older, counted)).resolves.toStrictEqual(
          [
            { id: signed, state: "held", reason: "in_setup" },
            { id: counted, state: "check", reason: null },
          ].toSorted((one, two) => one.id.localeCompare(two.id)),
        );
        await expect(inboxOf(older)).resolves.toMatchObject([
          { inbox: desk.inbox, linked: true },
        ]);
      });

      it("never reaches staff when somebody forwards a copy of a code", async () => {
        await setUp();
        const mail = await arrives({ at: `care@${domain}` });
        await db.query(
          `UPDATE public.email_inbound_messages
              SET from_email = 'unknown@example.invalid', subject = NULL, parsed_text = NULL,
                  support_message_id = 'withdrawn', withdrawn_at = now()
            WHERE id = $1`,
          [mail],
        );

        await expect(route(mail)).resolves.toMatchObject({
          status: "already_routed",
        });
        await expect(traces()).resolves.toStrictEqual(NOTHING);
        await expect(heldMail()).resolves.toMatchObject({ count: 0 });
      });
    });

    describe("copies and loops", () => {
      it("delivers a message once when two runs take it at the same time", async () => {
        const mail = await arrives({ at: addressOf(desk.inbox) });
        await Promise.all([route(mail), route(mail)]);

        await expect(inboxOf(mail)).resolves.toHaveLength(1);
      });

      it.each([
        { text: "Can you help me?", html: null },
        { text: "", html: "<p>Can you help me?</p>" },
      ])(
        "makes one conversation of two copies of the same message: %o",
        async (words) => {
          const at = addressOf(desk.inbox);
          const messageId = `<${randomUUID()}@writer.example>`;
          const first = await arrives({ at, messageId, ...words });
          const copy = await arrives({ at, messageId, ...words });

          const other = await arrives({
            at,
            messageId,
            ...words,
            text: "Something else",
          });

          await expect(route(first)).resolves.toMatchObject({
            status: "routed",
          });
          await expect(route(copy)).resolves.toMatchObject({ status: "kept" });
          await expect(route(other)).resolves.toMatchObject({
            status: "routed",
          });
          await expect(statusOf(copy)).resolves.toStrictEqual([
            { id: copy, state: "repeat", reason: "copy" },
          ]);
          await expect(heldMail()).resolves.toMatchObject({ count: 0 });
        },
      );

      it.each([
        { text: "", html: null },
        { text: "\u00A0\n", html: '<div>&nbsp;<img src="cid:scan"></div>' },
      ])(
        "never takes mail without words for a copy, because its files can differ: %o",
        async (words) => {
          const at = addressOf(desk.inbox);
          const messageId = `<${randomUUID()}@scanner.example>`;
          const first = await arrives({ at, messageId, ...words });
          const next = await arrives({ at, messageId, ...words });

          await expect(route(first)).resolves.toMatchObject({
            status: "routed",
          });
          await expect(route(next)).resolves.toMatchObject({
            status: "routed",
          });
          await expect(inboxOf(next)).resolves.toMatchObject([
            { inbox: desk.inbox, linked: true },
          ]);
        },
      );

      it.each<[Arrival["files"], Arrival["files"]]>([
        [1, 1],
        [1, 2],
        [0, 1],
        [1, 0],
        [0, "not listed"],
        ["not listed", 0],
        [0, "not confirmed"],
        ["not confirmed", 0],
        ["not confirmed", "not confirmed"],
      ])(
        "never takes mail with files for a copy, because the files can differ: %s, then %s",
        async (earlier, later) => {
          const at = addressOf(desk.inbox);
          const messageId = `<${randomUUID()}@scanner.example>`;
          const first = await arrives({ at, messageId, files: earlier });
          const next = await arrives({ at, messageId, files: later });
          await route(first);

          await expect(route(next)).resolves.toMatchObject({
            status: "routed",
          });
          await expect(inboxOf(next)).resolves.toMatchObject([
            { inbox: desk.inbox, linked: true },
          ]);
        },
      );

      it.each(["signed", "older"])(
        "makes one conversation of a message that came both ways, the %s copy first",
        async (way) => {
          const inbox = await newInbox(desk.tenant, "Care");
          await owners.connects(desk.tenant, {
            domains: { [domain]: "ready", "help.example.test": "ready" },
          });
          await setUp(addressOf(inbox), inbox);
          const messageId = `<${randomUUID()}@writer.example>`;
          const signed = await arrives({ at: addressOf(inbox), messageId });
          const older = await arrives({ to: [addressOf(inbox)], messageId });

          const [first, second] =
            way === "signed" ? [signed, older] : [older, signed];

          await expect(route(first)).resolves.toMatchObject({
            status: "routed",
          });
          await expect(route(second)).resolves.toMatchObject({
            status: "kept",
          });
          await expect(statusOf(first, second)).resolves.toStrictEqual([
            { id: second, state: "repeat", reason: "copy" },
          ]);
          await expect(heldMail()).resolves.toMatchObject({ count: 0 });
        },
      );

      it("gives both teams a message that was sent to both", async () => {
        const inbox = await newInbox(desk.tenant, "Care");
        const messageId = `<${randomUUID()}@writer.example>`;
        const first = await arrives({ at: addressOf(desk.inbox), messageId });
        const second = await arrives({ at: addressOf(inbox), messageId });
        await route(first);
        await route(second);

        await expect(inboxOf(second)).resolves.toMatchObject([{ inbox }]);
      });

      it("does not take our own reply for a message of somebody else", async () => {
        const question = await arrives({ at: addressOf(desk.inbox) });
        await route(question);
        const messageId = `<${randomUUID()}@mail.example>`;
        await db.query(
          `INSERT INTO public.support_messages
             (tenant_id, id, conversation_id, type, direction, author, body, email_headers)
           SELECT tenant_id, 'msg-reply-' || gen_random_uuid(), conversation_id, 'email', 'outbound', '{}',
                  '{"text": "Yes"}', jsonb_build_object('messageId', $2::text, 'from', 'help@help.example.test')
             FROM public.support_messages WHERE inbound_email_id = $1`,
          [question, messageId],
        );

        const loop = await arrives({
          at: addressOf(desk.inbox),
          from: "Help <help@help.example.test>",
          messageId,
        });

        const stranger = await arrives({
          at: addressOf(desk.inbox),
          messageId,
        });

        await expect(route(loop)).resolves.toMatchObject({ status: "kept" });
        await expect(statusOf(loop)).resolves.toMatchObject([
          { state: "repeat", reason: "own_mail" },
        ]);
        await expect(route(stranger)).resolves.toMatchObject({
          status: "routed",
        });
      });
    });

    describe("nobody else can let kept mail go", () => {
      const asWorker = serviceClient(ADMIN_URL);

      const deliver = (mail: string) =>
        asWorker.rpc("inbound_email_route_to_support_hub", {
          p_expected_tenant_id: desk.tenant,
          p_inbound_email_id: mail,
          p_inbox_id: desk.inbox,
          p_from_address: "jane@writer.example",
          p_from_name: null,
          p_to_addresses: [],
          p_cc_addresses: [],
          p_bcc_addresses: [],
          p_subject: "A question",
          p_message_id_header: null,
          p_in_reply_to_header: null,
          p_references_headers: [],
          p_body_text: "Can you help me?",
          p_body_html: null,
          p_received_at: new Date().toISOString(),
        });

      const review = (mail: string) =>
        asWorker.rpc("inbound_email_ensure_routing_review", {
          p_expected_tenant_id: desk.tenant,
          p_inbound_email_id: mail,
          p_reason: "no_route",
          p_candidate_inbox_ids: [],
        });

      it("refuses a delivery and an open review, before and after the mail was judged", async () => {
        await setUp();
        const judged = await arrives({ at: `care@${domain}` });
        await route(judged);
        const fresh = await arrives({ at: `care@${domain}` });

        for (const mail of [judged, fresh]) {
          await expect(deliver(mail)).resolves.toMatchObject({
            error: { code: "55000", message: "support_mail_not_released" },
          });
          await expect(review(mail)).resolves.toMatchObject({
            error: { code: "55000", message: "support_mail_not_released" },
          });
        }

        await expect(traces()).resolves.toStrictEqual(NOTHING);
      });

      it("allows a review that ends in the same change", async () => {
        const mail = await arrives({ unclear: "no_original" });
        await route(mail);
        await db.query("BEGIN");
        await db.query(
          `INSERT INTO public.support_inbound_routing_reviews (tenant_id, inbound_email_id, reason)
           VALUES ($1, $2, 'no_route')`,
          [desk.tenant, mail],
        );
        await db.query(
          "UPDATE public.support_inbound_routing_reviews SET status = 'resolved' WHERE inbound_email_id = $1",
          [mail],
        );
        await db.query("COMMIT");

        await expect(reviewsOf(mail)).resolves.toMatchObject([
          { status: "resolved" },
        ]);
      });

      it("ends the failure of an earlier run, so that nothing asks for another one", async () => {
        await setUp();
        const mail = await arrives({ at: `care@${domain}` });
        await db.query(
          "UPDATE public.email_inbound_messages SET routing_failure_dispatch_id = gen_random_uuid() WHERE id = $1",
          [mail],
        );
        await route(mail);

        await expect(
          rowsOf(
            "SELECT routing_failure_dispatch_id AS failure FROM public.email_inbound_messages WHERE id = $1",
            [mail],
          ),
        ).resolves.toStrictEqual([{ failure: null }]);
      });

      it("shows nothing to another organization", async () => {
        await setUp();
        const mail = await arrives({ at: `care@${domain}` });
        await route(mail);
        const other = await newDesk("B");

        await expect(
          other.admin.call("read_support_mail_status", {
            p_tenant_id: other.tenant,
            p_inbound_email_ids: [mail],
          }),
        ).resolves.toMatchObject({ data: [], error: null });
        await expect(
          readHeldSupportMail(other.admin.ports),
        ).resolves.toMatchObject({ count: 0, places: [] });
      });
    });

    describe("when the message belongs to Member Care", () => {
      it("seals an answer to sealed mail instead of keeping it", async () => {
        await setUp();
        const sealed = `<${randomUUID()}@writer.example>`;

        const { id } = readRow(
          (
            await rowsOf(
              `INSERT INTO private.sealed_care_intakes (tenant_id, source, subject, sender_email, support_record)
               VALUES ($1, 'email', 'Private', 'jane@writer.example', '{}') RETURNING id`,
              [desk.tenant],
            )
          )[0],
        );

        await db.query(
          `INSERT INTO private.sealed_care_intake_messages
             (tenant_id, intake_id, message_no, kind, body_text, posted_at, arrived_after, message_id_header, original)
           VALUES ($1, $2, 1, 'received', 'Private', now(), false, $3, '{}')`,
          [desk.tenant, id, sealed],
        );
        const mail = await arrives({ at: `care@${domain}`, answers: sealed });

        await expect(route(mail)).resolves.toMatchObject({
          status: "routed",
          messageId: "withdrawn",
        });
        await expect(heldMail()).resolves.toMatchObject({ count: 0 });
        await expect(wordsOf(mail)).resolves.toMatchObject([
          { subject: null, parsed_text: null },
        ]);
      });

      it("forgets kept mail that is sealed later", async () => {
        await setUp();
        const mail = await arrives({ at: `care@${domain}` });
        await route(mail);
        await db.query(
          `UPDATE public.email_inbound_messages
              SET support_message_id = 'withdrawn', withdrawn_at = now() WHERE id = $1`,
          [mail],
        );

        await expect(statusOf(mail)).resolves.toStrictEqual([]);
        await expect(heldMail()).resolves.toMatchObject({ count: 0 });
      });
    });

    describe("after 14 days", () => {
      const agedBy = (hours: number, ...mails: string[]) =>
        db.query(
          `UPDATE private.support_address_mail
              SET expires_at = expires_at - make_interval(hours => $2) WHERE inbound_email_id = ANY ($1)`,
          [mails, hours],
        );

      it("empties mail that nobody could let in, and nothing else", async () => {
        await setUp();

        const [late, check, unread, open, delivered] = [
          await arrives({ at: `care@${domain}` }),
          await arrives({ at: `care@${domain}` }),
          await arrives({ unclear: "not_read" }),
          await arrives({ at: `care@${domain}` }),
          await arrives({ at: addressOf(desk.inbox) }),
        ];

        await owners.isCheck(desk.tenant, check, "late");

        for (const mail of [late, check, unread, open, delivered]) {
          await route(mail);
        }

        await agedBy(337, late, check, unread, delivered);
        await agedBy(335, open);

        await expect(expireSupportMail(worker)).resolves.toBe(3);
        await expect(expireSupportMail(worker)).resolves.toBe(0);

        for (const mail of [late, check, unread]) {
          await expect(wordsOf(mail)).resolves.toStrictEqual([
            {
              from_email: "unknown@example.invalid",
              subject: null,
              parsed_text: null,
              message_id_header: null,
              to_recipients: [],
              payload: {},
            },
          ]);
        }

        for (const mail of [open, delivered]) {
          await expect(wordsOf(mail)).resolves.toMatchObject([
            { parsed_text: "Can you help me?" },
          ]);
        }

        await expect(route(late)).resolves.toMatchObject({ status: "kept" });
        await expect(statusOf(late)).resolves.toStrictEqual([
          { id: late, state: "expired", reason: "in_setup" },
        ]);
        await expect(statusOf(check)).resolves.toMatchObject([
          { state: "check" },
        ]);
        await expect(heldMail()).resolves.toMatchObject({ count: 1 });
      });

      it.each([true, false])(
        "uses the provider receipt when known, otherwise first storage (known: %s)",
        async (receiptKnown) => {
          await setUp();

          const mail = await arrives({
            at: `care@${domain}`,
            received: ago(400),
            receiptKnown,
          });

          await route(mail);
          await expect(expireSupportMail(worker)).resolves.toBe(
            receiptKnown ? 1 : 0,
          );
          await agedBy(337, mail);
          await expect(expireSupportMail(worker)).resolves.toBe(
            receiptKnown ? 0 : 1,
          );
        },
      );

      it("never offers mail past its limit even when its inbox is ready", async () => {
        const mail = await arrives({ at: `care@${domain}` });
        await route(mail);
        await agedBy(400, mail);
        await savedRoute("recipient", `care@${domain}`, desk.inbox);

        await expect(heldMail()).resolves.toMatchObject({ count: 0 });
        await expect(statusOf(mail)).resolves.toMatchObject([
          { state: "expired" },
        ]);
        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          asked: 0,
        });
        await expect(expireSupportMail(worker)).resolves.toBe(1);
        await expect(inboxOf(mail)).resolves.toStrictEqual([]);
      });

      it("ends mail of a paused organization too, and says why", async () => {
        const mail = await arrives({ at: `care@${domain}` });
        await route(mail);
        await agedBy(337, mail);
        await savedRoute("recipient", `care@${domain}`, desk.inbox);
        await db.query(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [desk.tenant],
        );

        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          asked: 0,
        });
        await expect(expireSupportMail(worker)).resolves.toBe(1);
        await db.query(
          "UPDATE public.tenants SET status = 'active' WHERE id = $1",
          [desk.tenant],
        );
        await expect(statusOf(mail)).resolves.toStrictEqual([
          { id: mail, state: "expired", reason: "organization_paused" },
        ]);
        await expect(inboxOf(mail)).resolves.toStrictEqual([]);
      });

      it("ends mail whose address does not count any more, also when that address is live", async () => {
        const mail = await arrives({ at: `care@${domain}` });
        await route(mail);
        await agedBy(400, mail);
        await savedRoute("recipient", `care@${domain}`, desk.inbox);
        await owners.evidence(desk.tenant, mail, {
          reason: "connection_changed",
        });

        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          asked: 0,
        });
        await expect(statusOf(mail)).resolves.toStrictEqual([
          { id: mail, state: "expired", reason: "address_unknown" },
        ]);
        await expect(
          rowsOf(
            "SELECT receiving_address AS address FROM private.support_address_mail WHERE inbound_email_id = $1",
            [mail],
          ),
        ).resolves.toStrictEqual([{ address: `care@${domain}` }]);
        await expect(expireSupportMail(worker)).resolves.toBe(1);
      });

      it("never starts the 14 days again", async () => {
        await setUp();
        const mail = await arrives({ at: `care@${domain}`, received: ago(5) });
        await route(mail);
        const first = await heldMail();
        await owners.evidence(desk.tenant, mail, {
          address: `care@${domain}`,
          received: null,
        });
        await route(mail);

        await expect(heldMail()).resolves.toStrictEqual(first);
        expect(first).toMatchObject({ count: 1 });
      });

      it("lets nothing in that came the older way once the time is up", async () => {
        const mail = await arrives({ to: [addressOf(desk.inbox)] });
        await owners.isCheck(desk.tenant, mail, "waiting", "ordinary_reply");
        await route(mail);
        await owners.isCheck(desk.tenant, mail, null);
        await agedBy(337, mail);
        await releaseDueSupportMail(worker);

        await expect(route(mail)).resolves.toMatchObject({ status: "kept" });
        await expect(inboxOf(mail)).resolves.toStrictEqual([]);
      });
    });

    describe("when the address finds its inbox", () => {
      it("lets the waiting mail in by itself, oldest first and with its own times", async () => {
        const messageId = `<${randomUUID()}@writer.example>`;
        const [first, second] = [ago(30), ago(2)];

        const answer = await arrives({
          at: `care@${domain}`,
          received: second,
          answers: messageId,
        });

        const question = await arrives({
          at: `care@${domain}`,
          received: first,
          messageId,
        });

        await route(answer);
        await route(question);
        await expect(releaseDueSupportMail(worker)).resolves.toStrictEqual({
          asked: 0,
          delivered: 0,
          failed: 0,
          finished: true,
        });
        await savedRoute("recipient", `care@${domain}`, desk.inbox);

        await expect(releaseDueSupportMail(worker)).resolves.toStrictEqual({
          asked: 2,
          delivered: 2,
          failed: 0,
          finished: true,
        });
        await expect(
          rowsOf(
            `SELECT m.inbound_email_id AS mail, m.posted_at AS posted, c.created_at AS opened
               FROM public.support_messages AS m
               JOIN public.support_conversations AS c ON c.tenant_id = m.tenant_id AND c.id = m.conversation_id
              WHERE m.tenant_id = $1 ORDER BY m.posted_at`,
            [desk.tenant],
          ),
        ).resolves.toStrictEqual([
          { mail: question, posted: first, opened: first },
          { mail: answer, posted: second, opened: first },
        ]);
        await expect(heldMail()).resolves.toMatchObject({ count: 0 });
      });

      it("goes on past a message that cannot be delivered, and asks for each one once", async () => {
        const stuck = await arrives({
          at: `care@${domain}`,
          received: ago(9),
          subject: UNDELIVERABLE,
        });

        const next = await arrives({ at: `care@${domain}`, received: ago(1) });

        for (const mail of [stuck, next]) {
          await route(mail);
        }

        await savedRoute("recipient", `care@${domain}`, desk.inbox);

        await expect(
          releaseDueSupportMail(worker, { pageSize: 1 }),
        ).resolves.toStrictEqual({
          asked: 2,
          delivered: 1,
          failed: 1,
          finished: true,
        });
        await expect(statusOf(stuck, next)).resolves.toMatchObject([
          { id: stuck, state: "waiting", reason: "delivery_failed" },
        ]);
      });

      it("stops when its time is over and says that more mail waits", async () => {
        const mail = await arrives({ at: `care@${domain}` });
        await route(mail);
        await savedRoute("recipient", `care@${domain}`, desk.inbox);

        await expect(
          releaseDueSupportMail(worker, { endsAt: Date.now() }),
        ).resolves.toStrictEqual({
          asked: 0,
          delivered: 0,
          failed: 0,
          finished: false,
        });
        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          delivered: 1,
          finished: true,
        });
      });
    });

    it("changes nothing for an organization that is not active", async () => {
      await setUp();
      const mail = await arrives({ at: `care@${domain}` });
      await db.query(
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
        [desk.tenant],
      );

      await expect(route(mail)).resolves.toMatchObject({ status: "held" });
      await expect(
        rowsOf(
          "SELECT state FROM private.support_address_mail WHERE tenant_id = $1",
          [desk.tenant],
        ),
      ).resolves.toStrictEqual([]);
    });
  },
);
