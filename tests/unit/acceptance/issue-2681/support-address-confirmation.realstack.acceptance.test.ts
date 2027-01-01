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
} from "../../../../packages/api/src/admin/support-hub/address-mail";
import type { SupportAddressSetup } from "../../../../packages/api/src/admin/support-hub/address-setup-answers";
import { readText } from "../../../fixtures/pg-results";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { addressSetups, loadAddressSetup } from "./support-address-harness";
import type { AddressSetupService } from "./support-address-harness";
import { addressJourneys, OUTSIDE } from "./support-address-journeys";
import { addressMail } from "./support-address-mail-harness";
import type { Arrival } from "./support-address-mail-harness";
import { addressOwners } from "./support-address-owners";
import type { AddressOwners } from "./support-address-owners";
import { supportDesks } from "./support-desk-harness";
import type { Desk, Person } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const DAY = 86_400_000;
const CODE = "55918513";
const anyText: unknown = expect.any(String);

const asks = (mailbox: string, code = CODE) =>
  `(#${code}) Gmail Forwarding Confirmation - Receive Mail from ${mailbox}`;

const FROM_GOOGLE = {
  from: "Gmail Team <forwarding-noreply@google.com>",
  sender: "google.com",
  subject: asks(OUTSIDE),
} satisfies Arrival;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 Google's request to confirm the forwarding of a mailbox",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const desks = supportDesks(db);
    const { tenants, users, newDesk, agent } = desks;

    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let bare: string;
    let domain: string;

    const setups = addressSetups(db, () => guide);
    const { rowsOf, change, register, cancel, historyOf, reviewFor } = setups;

    const mail = addressMail(db, () => ({
      owners,
      tenant: desk.tenant,
      domain,
    }));

    const { receives, forwards, goesLive, waits, keptOf } = addressJourneys(
      db,
      { desks, setups, mail },
      () => ({ owners, desk, bare, domain }),
    );

    const confirmationFor = (who: Person, setup: SupportAddressSetup) =>
      guide.readForwardingConfirmation(who.ports, setup.id);

    async function shownFor(setup: SupportAddressSetup) {
      const answer = await confirmationFor(desk.admin, setup);

      return answer.allowed ? answer.confirmation : "not allowed";
    }

    const comes = (setup: SupportAddressSetup, arrival: Arrival = {}) =>
      waits({
        at: readText(setup.receivingAddress),
        ...FROM_GOOGLE,
        ...arrival,
      });

    async function heldCount() {
      const answer = await readHeldSupportMail(desk.admin.ports);

      return answer.allowed ? answer.count : null;
    }

    beforeAll(async () => {
      await db.connect();
      owners = await addressOwners(db);
      guide = await loadAddressSetup("true");
    });

    beforeEach(async () => {
      desk = await newDesk("A");
      bare = await setups.namedInbox(desk.tenant, "Donor Care");
      domain = `${randomUUID().slice(0, 8)}.harbor.example`;
      await agent(desk.ana, desk.tenant);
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

    it("shows its code to an administrator, and nobody sees the message in Support", async () => {
      const setup = await forwards();
      await expect(shownFor(setup)).resolves.toBeNull();

      const received = new Date(Date.now() - 60_000);
      const id = await comes(setup, { received });

      await expect(shownFor(setup)).resolves.toStrictEqual({
        state: "code",
        code: CODE,
        receivedAt: anyText,
      });

      await expect(confirmationFor(desk.ana, setup)).resolves.toStrictEqual({
        allowed: false,
      });

      await expect(keptOf(id)).resolves.toStrictEqual([
        {
          state: "confirmation",
          reason: null,
          setup: setup.id,
          address: setup.receivingAddress,
        },
      ]);

      await expect(mail.inboxOf(id)).resolves.toStrictEqual([]);
      await expect(mail.reviewsOf(id)).resolves.toStrictEqual([]);
      await expect(heldCount()).resolves.toBe(0);

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        waiting: { count: 0 },
      });
    });

    it("keeps the code out of the history", async () => {
      const setup = await forwards();
      await comes(setup);
      await shownFor(setup);

      expect(JSON.stringify(await historyOf(desk.tenant))).not.toContain(CODE);
    });

    it.each([
      `Gmail Forwarding Confirmation (#${CODE}) - Receive Mail from ${OUTSIDE}`,
      `(#${CODE}) Confirmation du transfert Gmail – Recevoir les messages de ${OUTSIDE}`,
      `(#${CODE}) Gmail の転送の確認 - ${OUTSIDE}からのメールを受け取る`,
      asks("Care@Church.example"),
    ])("finds the code in the subject %s", async (subject) => {
      const setup = await forwards();
      await comes(setup, { subject });

      await expect(shownFor(setup)).resolves.toMatchObject({
        state: "code",
        code: CODE,
      });
    });

    it("takes the capitals of either side for the same mailbox", async () => {
      const setup = await forwards(bare, "Care@church.example");

      const id = await comes(setup, {
        from: "Gmail Team <Forwarding-NoReply@Google.com>",
      });

      await expect(keptOf(id)).resolves.toMatchObject([
        { state: "confirmation" },
      ]);
      await expect(shownFor(setup)).resolves.toMatchObject({ code: CODE });
    });

    it.each([
      ["no code", `Gmail Forwarding Confirmation from ${OUTSIDE}`],
      ["a number that is too short", asks(OUTSIDE, "123")],
      ["two codes", `${asks(OUTSIDE)} (#12345678)`],
      ["no mailbox", `(#${CODE}) Gmail Forwarding Confirmation`],
      ["two mailboxes", `${asks(OUTSIDE)} and office@church.example`],
      ["nothing", null],
    ])("says that it can't read a subject with %s", async (_, subject) => {
      const setup = await forwards();
      await comes(setup, { subject });

      await expect(shownFor(setup)).resolves.toStrictEqual({
        state: "unreadable",
        receivedAt: anyText,
      });
    });

    it("shows no code for another mailbox, only which one asks", async () => {
      const setup = await forwards();
      await comes(setup, { subject: asks("office@church.example") });

      await expect(shownFor(setup)).resolves.toStrictEqual({
        state: "other_mailbox",
        mailbox: "o•••@church.example",
        receivedAt: anyText,
      });
    });

    it.each([
      ["nobody proved", null],
      ["belongs to another service of Google", "mail.google.com"],
      ["only begins like Google's", "google.com.evil.example"],
    ])("shows no code when the sender's domain %s", async (_, sender) => {
      const setup = await forwards();
      const id = await comes(setup, { sender });

      await expect(shownFor(setup)).resolves.toStrictEqual({
        state: "unproved",
        receivedAt: anyText,
      });

      await expect(keptOf(id)).resolves.toMatchObject([
        { state: "confirmation" },
      ]);
    });

    it.each([
      ["its sender", { reason: "connection_changed" }],
      [
        "the address it came to",
        { reason: "several_addresses", sender: "google.com" },
      ],
    ])(
      "shows no code any more once nobody can prove %s",
      async (_, evidence) => {
        const setup = await forwards();
        const id = await comes(setup);
        await owners.evidence(desk.tenant, id, evidence);

        await expect(shownFor(setup)).resolves.toMatchObject({
          state: "unproved",
        });
      },
    );

    it.each([
      '"forwarding-noreply@google.com" <jane@writer.example>',
      "Gmail Team <forwarding-noreply@mail.google.com>",
      "Gmail Team <forwarding-noreply@google.com.evil.example>",
      "Google <noreply@google.com>",
    ])("treats mail from %s like any other mail", async (from) => {
      const setup = await forwards();
      const id = await comes(setup, { from });

      await expect(keptOf(id)).resolves.toMatchObject([
        { state: "held", reason: "in_setup" },
      ]);
      await expect(shownFor(setup)).resolves.toBeNull();
    });

    it("knows it only at a forwarding address", async () => {
      const setup = await receives();
      const id = await comes(setup);

      await expect(keptOf(id)).resolves.toMatchObject([
        { state: "held", reason: "in_setup" },
      ]);
      await expect(shownFor(setup)).resolves.toBeNull();
    });

    it("still shows the right code after messages that don't count, and always the newest", async () => {
      const setup = await forwards();

      const minutesAgo = (count: number) =>
        new Date(Date.now() - count * 60_000);

      await comes(setup, { received: minutesAgo(9) });
      await comes(setup, {
        received: minutesAgo(8),
        subject: asks("office@church.example", "11111111"),
      });
      await comes(setup, {
        received: minutesAgo(7),
        sender: null,
        subject: asks(OUTSIDE, "22222222"),
      });

      await expect(shownFor(setup)).resolves.toMatchObject({ code: CODE });

      await comes(setup, {
        received: minutesAgo(6),
        subject: asks(OUTSIDE, "33333333"),
      });

      await expect(shownFor(setup)).resolves.toMatchObject({
        code: "33333333",
      });
    });

    it("belongs to the address it was sent for, not to a later one", async () => {
      const setup = await forwards();
      await comes(setup);
      const other = "help@church.example";
      await owners.mailbox(desk.tenant, other);

      const next = await register(
        desk.admin,
        await change(desk.admin, setup, { publicAddress: other }),
      );

      await expect(shownFor(next)).resolves.toBeNull();
    });

    it("still shows it after a change of the inbox, which keeps both addresses", async () => {
      const setup = await forwards();
      await comes(setup);
      const other = await setups.namedInbox(desk.tenant, "Events");

      const next = await register(
        desk.admin,
        await change(desk.admin, setup, { inboxId: other }),
      );

      expect(next.receivingAddress).toBe(setup.receivingAddress);
      await expect(shownFor(next)).resolves.toMatchObject({ code: CODE });
    });

    it("belongs to the setup it was sent for, not to a later one", async () => {
      const setup = await forwards();
      await comes(setup);
      await cancel(desk.admin, setup);
      const next = await forwards();

      expect(next.receivingAddress).toBe(setup.receivingAddress);
      await expect(shownFor(next)).resolves.toBeNull();
    });

    it("shows it only for the mail service that sends it", async () => {
      const setup = await forwards();
      await comes(setup);

      const other = await change(desk.admin, setup, { mailService: "other" });
      await expect(shownFor(other)).resolves.toBeNull();

      const again = await change(desk.admin, other, { mailService: "google" });
      await expect(shownFor(again)).resolves.toMatchObject({ code: CODE });
    });

    it("shows nothing after a cancel, and keeps later ones out of Support too", async () => {
      const setup = await forwards();
      await comes(setup);
      const ended = await cancel(desk.admin, setup);

      await expect(shownFor(ended)).resolves.toBeNull();

      const later = await comes(setup);

      await expect(keptOf(later)).resolves.toMatchObject([
        { state: "confirmation", reason: null },
      ]);
    });

    it("never makes a conversation of it at a live address", async () => {
      const live = await goesLive(await forwards());
      const id = await comes(live);

      await expect(mail.inboxOf(id)).resolves.toStrictEqual([]);
      await expect(shownFor(live)).resolves.toMatchObject({ code: CODE });
    });

    it("waits until the message was read completely", async () => {
      const setup = await forwards();

      const id = await waits({
        ...FROM_GOOGLE,
        unclear: "not_read",
      });

      await expect(keptOf(id)).resolves.toMatchObject([{ state: "waiting" }]);
      await expect(shownFor(setup)).resolves.toBeNull();

      await owners.evidence(desk.tenant, id, {
        address: setup.receivingAddress,
        received: new Date(),
        sender: "google.com",
      });
      await mail.route(id);

      await expect(shownFor(setup)).resolves.toMatchObject({ code: CODE });
    });

    it("forgets the code after 14 days", async () => {
      const setup = await forwards();
      const id = await comes(setup);
      await rowsOf(
        "UPDATE private.support_address_mail SET expires_at = $2 WHERE inbound_email_id = $1",
        [id, new Date(Date.now() - DAY)],
      );

      await expect(shownFor(setup)).resolves.toBeNull();
      await expireSupportMail(mail.worker);

      await expect(shownFor(setup)).resolves.toBeNull();
      await expect(
        rowsOf(
          "SELECT subject FROM public.email_inbound_messages WHERE id = $1",
          [id],
        ),
      ).resolves.toStrictEqual([{ subject: null }]);
    });

    it("tells the run list what became of the message, without its words", async () => {
      const id = await comes(await forwards());

      const { data, error } = await desk.ben.call("read_support_mail_status", {
        p_tenant_id: desk.tenant,
        p_inbound_email_ids: [id],
      });

      expect(error).toBeNull();
      expect(data).toStrictEqual([{ id, state: "confirmation", reason: null }]);
    });

    it("tells another organization nothing", async () => {
      const setup = await forwards();
      await comes(setup);
      const other = await newDesk("B");

      await expect(confirmationFor(other.admin, setup)).rejects.toThrow(
        "support_address_setup_not_found",
      );
    });
  },
);
