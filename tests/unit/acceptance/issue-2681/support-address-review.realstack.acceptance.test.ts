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

import { releaseDueSupportMail } from "../../../../packages/api/src/admin/support-hub/address-mail";
import type { SupportAddressSetup } from "../../../../packages/api/src/admin/support-hub/address-setup-answers";
import { readText } from "../../../fixtures/pg-results";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { addressSetups, loadAddressSetup } from "./support-address-harness";
import type { AddressSetupService } from "./support-address-harness";
import { addressMail } from "./support-address-mail-harness";
import type { Arrival } from "./support-address-mail-harness";
import { addressOwners } from "./support-address-owners";
import type { AddressOwners } from "./support-address-owners";
import { RESTRICTED, supportDesks, UNNAMED } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const PUBLIC = "care@church.example";
const HOUR = 3_600_000;
const NO_OLDER_MAIL = { count: 0, onItsWay: 0, more: false, oldestAt: null };
const NO_WAITING_MAIL = { count: 0, oldestAt: null, expiresAt: null };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 what an administrator sees before and after an address goes live",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const { tenants, users, newDesk, agent, covers, restrict } =
      supportDesks(db);

    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let bare: string;
    let domain: string;

    const { namedInbox, save, register, activate, letIn, reviewFor } =
      addressSetups(db, () => guide);

    const { worker, arrives, route } = addressMail(db, () => ({
      owners,
      tenant: desk.tenant,
      domain,
    }));

    const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR);
    const anyText: unknown = expect.any(String);

    const toTheSecond = (time: Date) => time.toISOString().slice(0, 19);

    async function forwards(inbox = bare, address = PUBLIC) {
      await owners.mailbox(desk.tenant, address);

      return await register(
        desk.admin,
        await save(desk.admin, {
          path: "existing",
          inboxId: inbox,
          publicAddress: address,
          mailService: "google",
        }),
      );
    }

    async function ready(setup: SupportAddressSetup) {
      await covers(desk.ana, { ...desk, inbox: readText(setup.inboxId) });
      await db.query(
        `INSERT INTO public.tenant_email_settings (tenant_id, is_connected, default_from_email, default_from_name)
         VALUES ($1, true, 'office@harbor.example', 'Harbor Mission')`,
        [desk.tenant],
      );
      await owners.routeProof(desk.tenant, setup);

      return setup;
    }

    const goesLive = async (setup: SupportAddressSetup) =>
      await activate(desk.admin, await ready(setup));

    async function waits(arrival: Arrival) {
      const mail = await arrives(arrival);
      await route(mail);

      return mail;
    }

    beforeAll(async () => {
      await db.connect();
      owners = await addressOwners(db);
      guide = await loadAddressSetup("true");
    });

    beforeEach(async () => {
      desk = await newDesk("A");
      bare = await namedInbox(desk.tenant, "Donor Care");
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

    it("shows the sender, who covers the inbox and that nothing is missing", async () => {
      const setup = await ready(await forwards());
      await covers(desk.ben, { ...desk, inbox: bare });

      await expect(reviewFor(desk.admin, setup)).resolves.toStrictEqual({
        allowed: true,
        setup,
        unmet: [],
        sender: { email: "office@harbor.example", name: "Harbor Mission" },
        cover: [{ id: desk.ana.login, name: "Ana" }],
        waiting: NO_WAITING_MAIL,
        olderMail: { ...NO_OLDER_MAIL, until: anyText },
      });
    });

    it("names what is missing, with nothing made up in its place", async () => {
      const setup = await forwards();

      await expect(reviewFor(desk.admin, setup)).resolves.toStrictEqual({
        allowed: true,
        setup,
        unmet: [
          { outcome: "route_unproved", state: "missing", reason: null },
          { outcome: "inbox_not_covered" },
          { outcome: "sender_missing" },
        ],
        sender: null,
        cover: [],
        waiting: NO_WAITING_MAIL,
        olderMail: { ...NO_OLDER_MAIL, until: anyText },
      });
    });

    it("shows a protected worker by the public name, or by none", async () => {
      const setup = await ready(await forwards());
      await agent(desk.ben, desk.tenant);
      await covers(desk.ben, { ...desk, inbox: bare });
      await restrict(desk.ana, desk.tenant, RESTRICTED);
      await restrict(desk.ben, desk.tenant, UNNAMED);

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        cover: [
          { id: desk.ana.login, name: "Friend L" },
          { id: desk.ben.login, name: null },
        ],
      });
    });

    it("counts the mail that waits for this address, and no test mail, copy or unclear mail", async () => {
      const setup = await ready(await forwards());
      const here = readText(setup.receivingAddress);
      const oldest = at(30);
      const first = await waits({ at: here, received: oldest });
      await waits({ at: here, received: at(3) });
      await waits({ at: `other@${domain}` });
      await waits({ unclear: "several_addresses", to: [here] });
      const check = await arrives({ at: here });
      await owners.isCheck(desk.tenant, check, "counted");
      await route(check);

      const oldestAt: unknown = expect.stringContaining(toTheSecond(oldest));

      const { rows } = await db.query<{ stored: Date }>(
        "SELECT created_at AS stored FROM public.email_inbound_messages WHERE id = $1",
        [first],
      );

      const expiresAt: unknown = expect.stringContaining(
        toTheSecond(new Date(Number(rows[0]?.stored.getTime()) + 336 * HOUR)),
      );

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        waiting: { count: 2, oldestAt, expiresAt },
      });

      const live = await activate(desk.admin, setup);

      await expect(reviewFor(desk.admin, live)).resolves.toMatchObject({
        waiting: { count: 2 },
      });

      await releaseDueSupportMail(worker);

      await expect(reviewFor(desk.admin, live)).resolves.toMatchObject({
        waiting: NO_WAITING_MAIL,
      });
    });

    it("counts mail for the same address in other capitals, and for no other address", async () => {
      const setup = await register(
        desk.admin,
        await save(desk.admin, {
          path: "new",
          inboxId: bare,
          publicAddress: `care@${domain}`,
        }),
      );

      await waits({ at: `Care@${domain}` });
      await waits({ at: `care+gifts@${domain}` });

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        waiting: { count: 1 },
      });
    });

    it("counts older mail that only an administrator can let in, before and after", async () => {
      await waits({ to: [PUBLIC] });
      await waits({ to: ["someone@church.example"] });
      const setup = await ready(await forwards());
      await waits({ to: [PUBLIC] });
      await forwards(
        await namedInbox(desk.tenant, "Gifts"),
        "gifts@church.example",
      );
      await waits({ to: [PUBLIC, "gifts@church.example"] });

      const waiting = {
        count: 3,
        onItsWay: 0,
        more: false,
        oldestAt: anyText,
      };

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        olderMail: waiting,
      });

      const live = await activate(desk.admin, setup);

      await expect(reviewFor(desk.admin, live)).resolves.toMatchObject({
        olderMail: waiting,
      });

      const allowed = await letIn(desk.admin, live);

      await expect(reviewFor(desk.admin, allowed)).resolves.toMatchObject({
        olderMail: { ...NO_OLDER_MAIL, onItsWay: 3 },
      });

      await releaseDueSupportMail(worker);

      await expect(reviewFor(desk.admin, allowed)).resolves.toMatchObject({
        olderMail: NO_OLDER_MAIL,
      });
    });

    it("says that there is more older mail than it counts", async () => {
      const setup = await forwards();
      await db.query(
        `WITH mail AS (
           INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, to_recipients, parsed_text, body_retrieval_status, payload)
           SELECT gen_random_uuid(), $1, gen_random_uuid()::text, 'jane@writer.example', ARRAY[$2], 'Hello',
                  'available', '{}'
             FROM generate_series(1, 1002)
           RETURNING tenant_id, id)
         INSERT INTO public.support_inbound_routing_reviews (tenant_id, inbound_email_id, status, reason)
         SELECT mail.tenant_id, mail.id, 'pending', 'no_route' FROM mail`,
        [desk.tenant, PUBLIC],
      );

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        olderMail: { count: 1000, onItsWay: 0, more: true },
      });
    });

    async function lives() {
      const setup = await goesLive(await forwards());

      const { rows } = await db.query<{ proof: string }>(
        `SELECT route_proof_id::text AS proof FROM private.support_address_setups
          WHERE tenant_id = $1 AND id = $2`,
        [desk.tenant, setup.id],
      );

      return { setup, first: readText(rows[0]?.proof) };
    }

    it("asks for nothing while the test of a live address holds, also after a newer one", async () => {
      const { first, setup } = await lives();
      await owners.routeProof(desk.tenant, setup);

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        unmet: [],
      });

      await owners.losesProof(first, "connection_changed");

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        unmet: [{ outcome: "test_unused" }],
      });
    });

    it("asks to use a newer test when the older one is lost, until it is in use", async () => {
      const { first, setup } = await lives();
      await owners.losesProof(first, "connection_changed");
      const second = await owners.routeProof(desk.tenant, setup);

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        unmet: [{ outcome: "test_unused" }],
      });

      const confirmed = await activate(desk.admin, setup);

      await expect(reviewFor(desk.admin, confirmed)).resolves.toMatchObject({
        unmet: [],
      });

      await owners.losesProof(second, "connection_changed");

      await expect(reviewFor(desk.admin, confirmed)).resolves.toMatchObject({
        unmet: [
          {
            outcome: "route_unproved",
            state: "expired",
            reason: "connection_changed",
          },
        ],
      });
    });

    it("names a stopped connection before a test that isn’t in use", async () => {
      const { first, setup } = await lives();
      await owners.losesProof(first, "connection_changed");
      await owners.routeProof(desk.tenant, setup);
      await owners.connects(desk.tenant, {
        state: "paused",
        reason: "paused",
        domains: { [domain]: "ready" },
      });

      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        unmet: [{ outcome: "connection_not_ready", reason: "paused" }],
      });
    });

    it("is only for an administrator of the organization", async () => {
      const setup = await forwards();
      const elsewhere = await newDesk("B");

      await expect(
        guide.readAddressReview(desk.ben.ports, setup.id),
      ).resolves.toStrictEqual({ allowed: false });
      await expect(
        guide.readAddressReview(elsewhere.admin.ports, setup.id),
      ).rejects.toMatchObject({ name: "SupportHubDbError" });
    });

    it("tells no other organization about its mail", async () => {
      const setup = await goesLive(await forwards());
      await waits({ to: [PUBLIC] });
      const elsewhere = await newDesk("B");
      const inbox = await namedInbox(elsewhere.tenant, "Care");

      const other = await save(elsewhere.admin, {
        path: "existing",
        inboxId: inbox,
        publicAddress: PUBLIC,
        mailService: "google",
      });

      await expect(reviewFor(elsewhere.admin, other)).resolves.toMatchObject({
        setup: other,
        unmet: [{ outcome: "not_registered" }],
        olderMail: NO_OLDER_MAIL,
      });
      await expect(reviewFor(desk.admin, setup)).resolves.toMatchObject({
        olderMail: { count: 1 },
      });
    });
  },
);
