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

import type { SupportAddressSetup } from "../../../../packages/api/src/admin/support-hub/address-setup-answers";
import { readText } from "../../../fixtures/pg-results";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { addressSetups, loadAddressSetup } from "./support-address-harness";
import type { AddressSetupService } from "./support-address-harness";
import { addressOwners } from "./support-address-owners";
import type { AddressOwners } from "./support-address-owners";
import { supportDesks } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 registering the address of a Support inbox",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const { tenants, users, person, newInbox, newDesk, holding } =
      supportDesks(db);

    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let bare: string;
    let domain: string;

    const {
      rowsOf,
      namedInbox,
      save,
      change,
      register,
      cancel,
      detailsFor,
      refusalOf,
      historyOf,
      asGuard,
    } = addressSetups(db, () => guide);

    const forwarding: unknown = expect.stringMatching(
      /^support-[0-9a-f]{32}@inbound\.harbor\.example$/,
    );

    const anyText: unknown = expect.any(String);

    const newAddress = () =>
      save(desk.admin, {
        path: "new",
        inboxId: bare,
        publicAddress: `care@${domain}`,
      });

    const existingAddress = (publicAddress = `care@${domain}`) =>
      save(desk.admin, {
        path: "existing",
        inboxId: bare,
        publicAddress,
        mailService: "google",
      });

    const route = (
      scope: "recipient" | "alias" | "domain_default",
      value: string,
      inbox: string,
    ) =>
      db.query(
        `INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id)
         VALUES ($1, $2, $3, $4)`,
        [desk.tenant, scope, value, inbox],
      );

    beforeAll(async () => {
      await db.connect();
      owners = await addressOwners(db);
      guide = await loadAddressSetup("true");
    });

    beforeEach(async () => {
      desk = await newDesk("A");
      bare = await namedInbox(desk.tenant, "Donor Care");
      domain = `${randomUUID().slice(0, 8)}.harbor.example`;
    });

    afterEach(() => vi.unstubAllEnvs());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, { tenants, users });
        await owners.leave();
      } finally {
        await db.end();
      }
    }, 300_000);

    describe("a new address", () => {
      it("keeps its mail before it shows what to put in the domain settings", async () => {
        await owners.connects(desk.tenant, {
          domains: { [domain]: "pending" },
        });
        await owners.records(desk.tenant, domain, [
          {
            type: "MX",
            name: domain,
            value: "inbound-smtp.mail.example",
            priority: 10,
          },
        ]);

        const draft = await newAddress();

        await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
          setup: draft,
          forwards: false,
          connection: {
            state: "ready",
            domains: [{ name: domain, state: "pending" }],
          },
          mailbox: null,
          records: [],
        });

        const registered = await register(desk.admin, draft);

        expect(registered).toMatchObject({
          id: draft.id,
          stage: "capturing",
          revision: 2,
          receivingAddress: `care@${domain}`,
        });
        await expect(detailsFor(desk.admin, registered)).resolves.toMatchObject(
          {
            setup: registered,
            records: [
              {
                type: "MX",
                name: domain,
                value: "inbound-smtp.mail.example",
                priority: 10,
                status: "pending",
              },
            ],
          },
        );
        await expect(historyOf(desk.tenant)).resolves.toStrictEqual([
          {
            verb: "address_setup_started",
            actor_profile_id: desk.admin.login,
            metadata: { setupId: draft.id, revision: 1 },
          },
          {
            verb: "address_setup_registered",
            actor_profile_id: desk.admin.login,
            metadata: { setupId: draft.id, revision: 2 },
          },
        ]);
      });

      it.each(["pending", "failed", "unknown", "unqualified"])(
        "does not wait for its domain, which is %s",
        async (state) => {
          await owners.connects(desk.tenant, { domains: { [domain]: state } });
          const draft = await newAddress();

          await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
            forwards: false,
            connection: { domains: [{ name: domain, state }] },
          });
          await expect(register(desk.admin, draft)).resolves.toMatchObject({
            stage: "capturing",
            receivingAddress: `care@${domain}`,
          });
        },
      );
    });

    describe("a domain that the old way into Asym still serves", () => {
      it.each([
        ["new", () => newAddress()],
        ["existing", () => existingAddress()],
      ] as const)(
        "has to be moved before its %s address is registered",
        async (_path, start) => {
          await owners.connects(desk.tenant, {
            domains: {
              [domain]: "not_moved",
              "inbound.harbor.example": "ready",
            },
          });
          const draft = await start();

          await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
            forwards: false,
            mailbox: null,
            connection: {
              domains: [
                { name: domain, state: "not_moved" },
                { name: "inbound.harbor.example", state: "ready" },
              ],
            },
          });
          await expect(
            refusalOf(register(desk.admin, draft)),
          ).resolves.toStrictEqual({ refusal: "domain_not_moved", domain });
        },
      );

      it("takes no forwarded mail, and is named when no other domain can", async () => {
        const served = "served.harbor.example";
        await owners.connects(desk.tenant, {
          domains: { [served]: "not_moved", "later.harbor.example": "pending" },
        });
        await owners.mailbox(desk.tenant, `care@${domain}`);
        const draft = await existingAddress();

        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toStrictEqual({
          refusal: "domain_not_moved",
          domain: served,
        });

        await owners.connects(desk.tenant, {
          domains: { [served]: "not_moved", "inbound.harbor.example": "ready" },
        });
        await expect(register(desk.admin, draft)).resolves.toMatchObject({
          receivingAddress: forwarding,
        });
      });
    });

    describe("a domain whose last check is old", () => {
      const checked = (domains: Record<string, string>) =>
        owners.checked(desk.tenant, domains);

      it("is checked again before anybody is asked to forward mail that may come to Asym already", async () => {
        await owners.connects(desk.tenant, {
          domains: { [domain]: "unknown", "inbound.harbor.example": "ready" },
        });
        await owners.mailbox(desk.tenant, `care@${domain}`);
        const draft = await existingAddress();

        await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
          forwards: null,
          mailbox: null,
        });
        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toStrictEqual({ refusal: "domain_unchecked", domain });

        await checked({ [domain]: "pending" });
        await expect(register(desk.admin, draft)).resolves.toMatchObject({
          receivingAddress: forwarding,
        });
      });

      it("keeps the forwarding address it already has, and gives another one only when the domain is lost", async () => {
        const later = "later.harbor.example";
        await owners.connects(desk.tenant, {
          domains: { "inbound.harbor.example": "ready", [later]: "pending" },
        });
        await owners.mailbox(desk.tenant, `care@${domain}`);
        const first = await register(desk.admin, await existingAddress());
        await cancel(desk.admin, first);
        const again = await existingAddress();

        await checked({
          "inbound.harbor.example": "unknown",
          [later]: "ready",
        });
        await expect(
          refusalOf(register(desk.admin, again)),
        ).resolves.toStrictEqual({
          refusal: "domain_unchecked",
          domain: "inbound.harbor.example",
        });

        await checked({ "inbound.harbor.example": "ready" });
        const kept = await register(desk.admin, again);
        expect(kept.receivingAddress).toBe(first.receivingAddress);

        await cancel(desk.admin, kept);
        await checked({ "inbound.harbor.example": "failed" });
        const moved = await register(desk.admin, await existingAddress());

        expect(moved.receivingAddress).toMatch(
          /^support-[0-9a-f]{32}@later\.harbor\.example$/,
        );
      });

      it("is named when no other domain is ready", async () => {
        await owners.connects(desk.tenant, {
          domains: {
            "inbound.harbor.example": "unknown",
            "later.harbor.example": "failed",
          },
        });
        await owners.mailbox(desk.tenant, `care@${domain}`);

        await expect(
          refusalOf(register(desk.admin, await existingAddress())),
        ).resolves.toStrictEqual({
          refusal: "domain_unchecked",
          domain: "inbound.harbor.example",
        });
      });

      it("asks nobody to forward while only the proof of our own receiving is missing", async () => {
        await owners.connects(desk.tenant, {
          state: "unproved",
          reason: "source_unqualified",
          domains: { [domain]: "unqualified" },
        });
        const draft = await existingAddress();

        await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
          forwards: false,
          connection: {
            state: "unproved",
            reason: "source_unqualified",
            domains: [{ name: domain, state: "unqualified" }],
          },
        });
        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toStrictEqual({
          refusal: "connection_not_ready",
          reason: "source_unqualified",
        });
      });
    });

    describe("an address people already use", () => {
      it("gives the forwarding address only after the mailbox is confirmed", async () => {
        await owners.connects(desk.tenant);
        const draft = await existingAddress();

        await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
          forwards: true,
          mailbox: { state: "missing" },
        });
        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toStrictEqual({
          refusal: "mailbox_unproved",
          state: "missing",
          reason: null,
        });
        await owners.mailbox(desk.tenant, `care@${domain}`, "checking");
        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toMatchObject({
          refusal: "mailbox_unproved",
          state: "checking",
        });

        await owners.mailbox(desk.tenant, `care@${domain}`);

        await expect(register(desk.admin, draft)).resolves.toMatchObject({
          stage: "capturing",
          publicAddress: `care@${domain}`,
          receivingAddress: forwarding,
        });
      });

      it("needs no forwarding and no mailbox check when its mail already comes to Asym", async () => {
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const draft = await existingAddress();

        await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
          forwards: false,
          mailbox: null,
        });
        await expect(register(desk.admin, draft)).resolves.toMatchObject({
          stage: "capturing",
          receivingAddress: `care@${domain}`,
        });
      });

      it("keeps one forwarding address for one public address, also after a cancel", async () => {
        await owners.connects(desk.tenant);
        await owners.mailbox(desk.tenant, `care@${domain}`);
        await owners.mailbox(desk.tenant, `help@${domain}`);

        const first = await register(desk.admin, await existingAddress());

        const other = await register(
          desk.admin,
          await change(desk.admin, first, { publicAddress: `help@${domain}` }),
        );

        const back = await register(
          desk.admin,
          await change(desk.admin, other, { publicAddress: `care@${domain}` }),
        );

        expect(other.receivingAddress).toStrictEqual(forwarding);
        expect(other.receivingAddress).not.toBe(first.receivingAddress);
        expect(back.receivingAddress).toBe(first.receivingAddress);

        await cancel(desk.admin, back);
        const again = await existingAddress();

        expect(again.receivingAddress).toBeNull();
        await expect(register(desk.admin, again)).resolves.toMatchObject({
          receivingAddress: first.receivingAddress,
        });
      });
    });

    it("gives a canceled address to the next setup, also in other capitals", async () => {
      await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
      const publicAddress = `Care@${domain}`;
      await cancel(desk.admin, await register(desk.admin, await newAddress()));

      const next = await save(desk.admin, {
        path: "new",
        inboxId: bare,
        publicAddress,
      });

      await expect(register(desk.admin, next)).resolves.toMatchObject({
        stage: "capturing",
        receivingAddress: publicAddress,
      });
    });

    describe("a change after registering", () => {
      it("asks to register again for another inbox or address, and not for another mail service", async () => {
        await owners.connects(desk.tenant);
        await owners.mailbox(desk.tenant, `care@${domain}`);
        const registered = await register(desk.admin, await existingAddress());
        await owners.routeProof(desk.tenant, registered);

        const service = await change(desk.admin, registered, {
          mailService: "microsoft",
        });

        expect(service).toMatchObject({
          stage: "capturing",
          revision: registered.revision + 1,
          generation: registered.generation,
          mailService: "microsoft",
          receivingAddress: registered.receivingAddress,
        });
        await expect(detailsFor(desk.admin, service)).resolves.toMatchObject({
          route: { state: "proved" },
        });

        const other = await namedInbox(desk.tenant, "Field Support");
        const moved = await change(desk.admin, service, { inboxId: other });

        expect(moved).toMatchObject({
          stage: "draft",
          generation: registered.generation + 1,
          inboxId: other,
          receivingAddress: null,
        });
        await expect(register(desk.admin, moved)).resolves.toMatchObject({
          stage: "capturing",
          receivingAddress: registered.receivingAddress,
        });
      });

      it("counts every choice that a proof belongs to, and nothing else", async () => {
        await owners.connects(desk.tenant);
        await owners.mailbox(desk.tenant, `care@${domain}`);
        const draft = await existingAddress();
        const registered = await register(desk.admin, draft);

        expect(draft).toMatchObject({ generation: 1 });
        expect(registered).toMatchObject({ generation: 2 });
        await expect(register(desk.admin, registered)).resolves.toStrictEqual(
          registered,
        );
        await expect(historyOf(desk.tenant)).resolves.toHaveLength(2);

        await owners.connects(desk.tenant);
        await expect(register(desk.admin, registered)).resolves.toMatchObject({
          revision: registered.revision + 1,
          generation: 3,
          receivingAddress: forwarding,
        });
      });
    });

    describe("what is still missing", () => {
      it("names every missing choice at once", async () => {
        await owners.connects(desk.tenant);

        await expect(
          refusalOf(register(desk.admin, await save(desk.admin))),
        ).resolves.toStrictEqual({
          refusal: "incomplete",
          missing: ["inbox", "path"],
        });

        const draft = await save(desk.admin, {
          path: "existing",
          inboxId: bare,
        });

        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toStrictEqual({
          refusal: "incomplete",
          missing: ["address"],
        });
        await expect(
          refusalOf(
            register(
              desk.admin,
              await change(desk.admin, draft, {
                publicAddress: `care@${domain}`,
              }),
            ),
          ),
        ).resolves.toStrictEqual({
          refusal: "incomplete",
          missing: ["mailService"],
        });
      });

      it("says why the email connection is not ready, and which domain is missing", async () => {
        const draft = await newAddress();

        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toStrictEqual({
          refusal: "connection_not_ready",
          reason: "missing",
        });
        await owners.connects(desk.tenant, {
          state: "unproved",
          reason: "no_key",
          domains: { [domain]: "ready" },
        });
        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toStrictEqual({
          refusal: "connection_not_ready",
          reason: "no_key",
        });
        await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
          connection: { state: "unproved", reason: "no_key" },
        });

        await owners.connects(desk.tenant);
        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toStrictEqual({ refusal: "domain_unknown" });

        await owners.connects(desk.tenant, {
          domains: { "inbound.harbor.example": "pending" },
        });
        await owners.mailbox(desk.tenant, `care@${domain}`);

        const existing = await change(desk.admin, draft, {
          path: "existing",
          publicAddress: `care@${domain}`,
          mailService: "other",
        });

        await expect(
          refusalOf(register(desk.admin, existing)),
        ).resolves.toStrictEqual({ refusal: "domain_not_ready" });
      });

      it.each([
        "private.mail_receiving_connections(uuid)",
        "private.mail_reply_destination_state(uuid, text, text, uuid, integer)",
      ] as const)("registers nothing while %s is absent", async (absent) => {
        await owners.connects(desk.tenant);
        await owners.mailbox(desk.tenant, `care@${domain}`);
        const draft = await existingAddress();

        await owners.without(absent, async () => {
          await expect(
            refusalOf(register(desk.admin, draft)),
          ).resolves.toStrictEqual({ refusal: "not_available" });
          await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
            setup: draft,
            records: [],
          });
        });
        await expect(register(desk.admin, draft)).resolves.toMatchObject({
          stage: "capturing",
        });
      });
    });

    describe("what the page is told before anybody registers", () => {
      const obstacleOf = async (draft: SupportAddressSetup) => {
        const { obstacle } = await detailsFor(desk.admin, draft);

        return obstacle;
      };

      it("is the next thing that stands in the way, until nothing does", async () => {
        const draft = await existingAddress();

        await expect(obstacleOf(draft)).resolves.toStrictEqual({
          outcome: "connection_not_ready",
          reason: "missing",
        });
        await owners.connects(desk.tenant);
        await expect(obstacleOf(draft)).resolves.toStrictEqual({
          outcome: "mailbox_unproved",
          state: "missing",
          reason: null,
        });
        await owners.mailbox(desk.tenant, `care@${domain}`);
        await expect(obstacleOf(draft)).resolves.toBeNull();

        const registered = await register(desk.admin, draft);
        await owners.connects(desk.tenant, {
          state: "unproved",
          reason: "no_key",
        });

        await expect(obstacleOf(registered)).resolves.toBeNull();
      });

      it("names an inbox that got the address after the draft was saved", async () => {
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const draft = await newAddress();
        await route("recipient", `care@${domain}`, desk.inbox);

        await expect(obstacleOf(draft)).resolves.toStrictEqual({
          outcome: "address_in_use",
          inboxId: desk.inbox,
        });

        await cancel(desk.admin, draft);

        await expect(obstacleOf(draft)).resolves.toBeNull();
      });

      it("leaves the inbox that gets the mail by a rule to the question about it", async () => {
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const draft = await newAddress();
        await route("domain_default", domain, desk.inbox);

        await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
          goesTo: { inboxId: desk.inbox, byDomainRule: true },
          obstacle: null,
        });
      });
    });

    describe("mail that an inbox gets today", () => {
      it.each(["recipient", "alias"] as const)(
        "is not taken from another inbox that a saved %s route sends it to",
        async (scope) => {
          await owners.connects(desk.tenant, {
            domains: { [domain]: "ready" },
          });
          const draft = await newAddress();
          await route(scope, `care@${domain}`, desk.inbox);

          await expect(
            refusalOf(register(desk.admin, draft)),
          ).resolves.toStrictEqual({
            refusal: "address_in_use",
            inboxId: desk.inbox,
          });
          await expect(
            refusalOf(
              save(desk.admin, {
                path: "new",
                publicAddress: `Care@${domain}`,
              }),
            ),
          ).resolves.toStrictEqual({
            refusal: "address_in_use",
            inboxId: desk.inbox,
          });
        },
      );

      it("lets an inbox keep the address it already has", async () => {
        await owners.connects(desk.tenant, {
          domains: { "help.example.test": "ready" },
        });
        const known = `${desk.inbox}@help.example.test`;

        const draft = await save(desk.admin, {
          path: "existing",
          inboxId: desk.inbox,
          publicAddress: known,
        });

        await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
          goesTo: { inboxId: desk.inbox, byDomainRule: false },
        });
        await expect(register(desk.admin, draft)).resolves.toMatchObject({
          stage: "capturing",
          inboxId: desk.inbox,
          receivingAddress: known,
        });
      });

      it("is taken from another inbox of the domain only when the administrator names that inbox", async () => {
        const other = await newInbox(desk.tenant, "Front Desk");
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const draft = await newAddress();
        await route("domain_default", domain, desk.inbox);

        await expect(detailsFor(desk.admin, draft)).resolves.toMatchObject({
          goesTo: { inboxId: desk.inbox, byDomainRule: true },
        });

        for (const takesFromInboxId of [null, other]) {
          await expect(
            refusalOf(register(desk.admin, draft, { takesFromInboxId })),
          ).resolves.toStrictEqual({
            refusal: "takes_from",
            inboxId: desk.inbox,
          });
        }

        await expect(
          register(desk.admin, draft, { takesFromInboxId: desk.inbox }),
        ).resolves.toMatchObject({ stage: "capturing" });
      });
    });

    describe("two organizations", () => {
      it("cannot register one address, however it is spelled, and neither hears of the other", async () => {
        const elsewhere = await newDesk("B");
        const theirs = await namedInbox(elsewhere.tenant, "Donor Care");

        for (const { tenant } of [desk, elsewhere]) {
          await owners.connects(tenant, { domains: { [domain]: "ready" } });
        }

        await register(desk.admin, await newAddress());

        for (const publicAddress of [`care@${domain}`, `Care@${domain}`]) {
          const draft = await save(elsewhere.admin, {
            path: "new",
            inboxId: theirs,
            publicAddress,
          });

          await expect(
            refusalOf(register(elsewhere.admin, draft)),
          ).resolves.toStrictEqual({ refusal: "address_unavailable" });
          await cancel(elsewhere.admin, draft);
        }
      });

      it("get one winner when both register the same address at the same moment", async () => {
        const elsewhere = await newDesk("B");
        const theirs = await namedInbox(elsewhere.tenant, "Donor Care");

        for (const { tenant } of [desk, elsewhere]) {
          await owners.connects(tenant, { domains: { [domain]: "ready" } });
        }

        const mine = await newAddress();

        const other = await save(elsewhere.admin, {
          path: "new",
          inboxId: theirs,
          publicAddress: `care@${domain}`,
        });

        const answers = await Promise.allSettled([
          register(desk.admin, mine),
          register(elsewhere.admin, other),
        ]);

        expect(answers.map(({ status }) => status).toSorted()).toStrictEqual([
          "fulfilled",
          "rejected",
        ]);
        expect(
          answers.filter(({ status }) => status === "rejected"),
        ).toMatchObject([{ reason: { code: "setup_address_unavailable" } }]);
      });
    });

    describe("a change of the email connection at the same moment", () => {
      it("is waited for, and counts", async () => {
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const draft = await newAddress();

        await holding(async (holder, waitedFor) => {
          await owners.disconnects(holder, desk.tenant);
          const refused = refusalOf(register(desk.admin, draft));

          await Promise.race([waitedFor(), refused]);
          await holder.query("COMMIT");
          await expect(refused).resolves.toStrictEqual({
            refusal: "connection_not_ready",
            reason: "disconnected",
          });
        });
      });
    });

    describe("asking again", () => {
      it("settles a lost answer, and refuses the same request for something else", async () => {
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const draft = await newAddress();
        const requestId = randomUUID();
        const registered = await register(desk.admin, draft, { requestId });

        await expect(
          register(desk.admin, draft, { requestId }),
        ).resolves.toStrictEqual(registered);
        await expect(historyOf(desk.tenant)).resolves.toHaveLength(2);
        await expect(
          register(desk.admin, registered, { requestId }),
        ).rejects.toMatchObject({ code: "22023" });
      });

      it("registers nothing for somebody who saw an older version, or after the end", async () => {
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const draft = await newAddress();

        const newer = await change(desk.admin, draft, {
          publicAddress: `help@${domain}`,
        });

        await expect(
          refusalOf(register(desk.admin, draft)),
        ).resolves.toStrictEqual({ refusal: "changed", current: newer });

        await cancel(desk.admin, newer);
        await expect(
          refusalOf(register(desk.admin, newer)),
        ).resolves.toMatchObject({
          refusal: "ended",
          current: { stage: "canceled" },
        });
      });
    });

    describe("who may register", () => {
      it("is a tenant administrator of this organization, while the switch is on", async () => {
        const elsewhere = await newDesk("B");
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        await owners.connects(elsewhere.tenant, {
          domains: { [domain]: "ready" },
        });
        const draft = await newAddress();
        const input = { requestId: randomUUID() };

        await expect(register(desk.ana, draft, input)).rejects.toMatchObject({
          code: "42501",
        });
        await expect(
          register(elsewhere.admin, draft, input),
        ).rejects.toMatchObject({ code: "P0002" });
        await expect(
          register(desk.admin, draft, {
            takesFromInboxId: elsewhere.inbox,
          }),
        ).rejects.toMatchObject({ code: "P0002" });
        await expect(
          guide.readAddressSetup(desk.ana.ports, draft.id),
        ).resolves.toStrictEqual({ allowed: false });
        await expect(
          guide.readAddressSetup(elsewhere.admin.ports, draft.id),
        ).rejects.toMatchObject({ code: "P0002" });

        const off = await loadAddressSetup("false");

        await expect(
          off.registerAddressSetup(desk.admin.ports, {
            requestId: randomUUID(),
            setupId: draft.id,
            expectedRevision: draft.revision,
            takesFromInboxId: null,
          }),
        ).rejects.toMatchObject({ code: "address_setup_off" });
        await expect(
          off.readAddressSetup(desk.admin.ports, draft.id),
        ).resolves.toMatchObject({ allowed: true, setup: draft });
      });

      it("cannot be decided around the commands", async () => {
        await expect(
          rowsOf(
            `SELECT DISTINCT held.grantee::regrole::text AS holder, c.relrowsecurity, c.relforcerowsecurity
               FROM pg_class AS c
               JOIN pg_attribute AS a ON a.attrelid = c.oid
              CROSS JOIN LATERAL (
                SELECT grantee FROM aclexplode(c.relacl) UNION SELECT grantee FROM aclexplode(a.attacl)) AS held
              WHERE c.oid = 'private.support_address_targets'::regclass AND held.grantee <> c.relowner`,
          ),
        ).resolves.toStrictEqual([
          {
            holder: "tenant_guard",
            relrowsecurity: true,
            relforcerowsecurity: true,
          },
        ]);
      });
    });

    describe("what the other owners of the mail path are told", () => {
      const targetOf = (address: string, tenant = desk.tenant) =>
        asGuard(
          tenant,
          "SELECT * FROM private.support_address_target($1, $2)",
          [tenant, address],
        );

      const candidateOf = (setup: string, tenant = desk.tenant) =>
        asGuard(
          tenant,
          "SELECT * FROM private.support_address_generation($1, $2)",
          [tenant, setup],
        );

      const says = async (
        what: "reserved" | "owns",
        address: string,
        tenant = desk.tenant,
      ) => {
        const name =
          what === "owns" ? "support_owns_address" : "support_address_reserved";

        const [row] = await asGuard(
          tenant,
          `SELECT private.${name}($1, $2) AS answer`,
          [tenant, address],
        );

        return row?.answer;
      };

      it("names the exact candidate from registration to its end", async () => {
        await owners.connects(desk.tenant);
        await owners.mailbox(desk.tenant, `care@${domain}`);
        const draft = await existingAddress();

        await expect(candidateOf(draft.id)).resolves.toStrictEqual([
          {
            generation: 1,
            path: "existing",
            public_address: `care@${domain}`,
            receiving_address: null,
            connection_id: null,
            inbox_id: bare,
            state: "draft",
          },
        ]);

        const registered = await register(desk.admin, draft);
        const receiving = readText(registered.receivingAddress);

        await expect(candidateOf(draft.id)).resolves.toMatchObject([
          {
            generation: 2,
            receiving_address: receiving,
            connection_id: anyText,
            state: "capturing",
          },
        ]);
        await expect(targetOf(receiving)).resolves.toStrictEqual([
          {
            setup_id: draft.id,
            generation: 2,
            inbox_id: bare,
            public_address: `care@${domain}`,
            state: "capturing",
          },
        ]);
        await expect(targetOf(receiving.toUpperCase())).resolves.toStrictEqual(
          [],
        );
        await expect(targetOf(`care@${domain}`)).resolves.toStrictEqual([]);

        await cancel(desk.admin, registered);
        await expect(targetOf(receiving)).resolves.toMatchObject([
          { setup_id: draft.id, state: "retired" },
        ]);
        await expect(candidateOf(draft.id)).resolves.toMatchObject([
          { state: "canceled" },
        ]);
      });

      it.each(["care", "Care"])(
        "reserves the address from registration on, in any spelling, and frees the public one after a cancel: %s",
        async (name) => {
          const address = `${name}@${domain}`;
          await owners.connects(desk.tenant);
          await owners.mailbox(desk.tenant, address);
          const draft = await existingAddress(address);
          await expect(says("reserved", address)).resolves.toBe(false);

          const registered = await register(desk.admin, draft);
          const receiving = readText(registered.receivingAddress);

          for (const held of [
            address,
            address.toLowerCase(),
            address.toUpperCase(),
            receiving,
            receiving.toUpperCase(),
          ]) {
            await expect(says("reserved", held)).resolves.toBe(true);
          }

          await expect(says("reserved", `help@${domain}`)).resolves.toBe(false);
          await expect(says("reserved", "no address")).resolves.toBe(false);

          await cancel(desk.admin, registered);
          await expect(says("reserved", address)).resolves.toBe(false);
          await expect(says("reserved", receiving)).resolves.toBe(true);
        },
      );

      it("knows which mail comes straight to Asym, and leaves the outside mailbox out", async () => {
        await owners.connects(desk.tenant);
        await owners.mailbox(desk.tenant, `care@${domain}`);

        const registered = await register(desk.admin, await existingAddress());

        await expect(says("owns", `care@${domain}`)).resolves.toBe(false);
        await expect(
          says("owns", readText(registered.receivingAddress)),
        ).resolves.toBe(true);
        await expect(
          says("owns", "anything@inbound.harbor.example"),
        ).resolves.toBe(true);
        await expect(
          says("owns", `${desk.inbox}@help.example.test`),
        ).resolves.toBe(true);

        await save(desk.admin, {
          path: "existing",
          inboxId: desk.inbox,
          publicAddress: `${desk.inbox}@help.example.test`,
        });
        await expect(
          says("owns", `${desk.inbox}@help.example.test`),
        ).resolves.toBe(false);
      });

      it.each([
        ["ready", true],
        ["unknown", true],
        ["unqualified", true],
        ["not_moved", true],
        ["pending", false],
        ["failed", false],
      ])(
        "counts every address on a domain that is %s as ours: %s",
        async (state, ours) => {
          await owners.connects(desk.tenant, { domains: { [domain]: state } });

          await expect(says("owns", `anything@${domain}`)).resolves.toBe(ours);
        },
      );

      it("says nothing about another organization", async () => {
        const elsewhere = await newDesk("B");
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const registered = await register(desk.admin, await newAddress());

        await expect(
          targetOf(`care@${domain}`, elsewhere.tenant),
        ).resolves.toStrictEqual([]);
        await expect(
          candidateOf(registered.id, elsewhere.tenant),
        ).resolves.toStrictEqual([]);

        for (const what of ["reserved", "owns"] as const) {
          await expect(
            says(what, `care@${domain}`, elsewhere.tenant),
          ).resolves.toBe(false);
        }
      });

      it("keeps the candidate as it is while a check of it is being written", async () => {
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
        const olga = await person(desk.tenant, "Olga", { admin: true });
        const registered = await register(desk.admin, await newAddress());

        await db.query("BEGIN");

        try {
          await db.query("SET LOCAL ROLE tenant_guard");
          await db.query("SELECT tenant_guard.enter($1)", [desk.tenant]);
          await db.query(
            "SELECT * FROM private.support_address_generation($1, $2)",
            [desk.tenant, registered.id],
          );

          const canceling = cancel(olga, registered);

          await expect(
            Promise.race([
              canceling.then(() => "canceled"),
              new Promise((resolve) => {
                setTimeout(() => resolve("waiting"), 1500);
              }),
            ]),
          ).resolves.toBe("waiting");
          await db.query("COMMIT");
          await expect(canceling).resolves.toMatchObject({ stage: "canceled" });
        } catch (error) {
          await db.query("ROLLBACK");

          throw error;
        }
      });
    });
  },
);
