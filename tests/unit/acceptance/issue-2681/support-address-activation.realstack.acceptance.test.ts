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

const NO_ADDRESS = {
  inbound_address: null,
  from_address: null,
  from_name: null,
};

describe.skipIf(!ADMIN_URL)(
  "AL-1806 a Support address goes live",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      tenants,
      users,
      person,
      newDesk,
      newInbox,
      agent,
      covers,
      leaves,
      holding,
    } = supportDesks(db);

    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let bare: string;
    let domain: string;

    const {
      rowsOf,
      namedInbox,
      save,
      register,
      activate,
      cancel,
      setupsFor,
      detailsFor,
      refusalOf,
      historyOf,
    } = addressSetups(db, () => guide);

    const anyText: unknown = expect.any(String);

    const starts = (inbox = bare, address = `care@${domain}`) =>
      save(desk.admin, {
        path: "new",
        inboxId: inbox,
        publicAddress: address,
      });

    async function covered(inbox = bare) {
      await agent(desk.ana, desk.tenant);
      await covers(desk.ana, { ...desk, inbox });
    }

    const sends = (
      email: string | null = `Office <office@${domain}>`,
      name: string | null = "Harbor Mission",
    ) =>
      db.query(
        `INSERT INTO public.tenant_email_settings (tenant_id, is_connected, default_from_email, default_from_name)
         VALUES ($1, true, $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE
           SET default_from_email = excluded.default_from_email, default_from_name = excluded.default_from_name`,
        [desk.tenant, email, name],
      );

    async function isReady(inbox = bare, address = `care@${domain}`) {
      const setup = await register(desk.admin, await starts(inbox, address));
      await covered(inbox);
      await sends();

      return { setup, proof: await owners.routeProof(desk.tenant, setup) };
    }

    async function goesLive() {
      const { setup, proof } = await isReady();

      return { live: await activate(desk.admin, setup), proof };
    }

    async function addressesOf(inbox: string) {
      const [row] = await rowsOf(
        "SELECT inbound_address, from_address, from_name FROM public.support_inboxes WHERE tenant_id = $1 AND id = $2",
        [desk.tenant, inbox],
      );

      return row;
    }

    async function proofOf({ id }: SupportAddressSetup) {
      const [row] = await rowsOf(
        "SELECT route_proof_id AS proof FROM private.support_address_setups WHERE id = $1",
        [id],
      );

      return row?.proof;
    }

    async function missingFor(setup: SupportAddressSetup) {
      const { refusal, unmet = refusal } = await refusalOf(
        activate(desk.admin, setup),
      );

      return unmet;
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
      await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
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

    describe("once everything is there", () => {
      it("gives an inbox without an address the public one and the organization's own sender", async () => {
        const { setup } = await isReady();

        const live = await activate(desk.admin, setup);

        expect(live).toStrictEqual({
          ...setup,
          stage: "active",
          revision: setup.revision + 1,
          changedAt: anyText,
          activatedAt: anyText,
          activatedBy: { id: desk.admin.login, name: "Ada" },
        });
        await expect(addressesOf(bare)).resolves.toStrictEqual({
          inbound_address: `care@${domain}`,
          from_address: `office@${domain}`,
          from_name: "Harbor Mission",
        });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([]);
        await expect(detailsFor(desk.admin, live)).resolves.toMatchObject({
          setup: live,
        });
        await expect(
          guide.readAddressSetups(desk.admin.ports),
        ).resolves.toMatchObject({
          inboxes: [
            {
              id: bare,
              name: "Donor Care",
              address: `care@${domain}`,
              activeSetupId: setup.id,
            },
            { id: desk.inbox, name: "Help", activeSetupId: null },
          ],
        });

        const history = await historyOf(desk.tenant);

        expect(history.at(-1)).toStrictEqual({
          verb: "address_setup_activated",
          actor_profile_id: desk.admin.login,
          metadata: { setupId: setup.id, revision: live.revision },
        });
      });

      it("leaves an inbox that has this address already as it is, however it is spelled", async () => {
        const known = await namedInbox(desk.tenant, "Care Team");

        const own = {
          inbound_address: `Care@${domain}`,
          from_address: `team@${domain}`,
          from_name: "Care Team",
        };

        await db.query(
          `UPDATE public.support_inboxes
              SET inbound_address = $3, from_address = $4, from_name = $5
            WHERE tenant_id = $1 AND id = $2`,
          [desk.tenant, known, ...Object.values(own)],
        );
        const { setup } = await isReady(known);

        await expect(activate(desk.admin, setup)).resolves.toMatchObject({
          stage: "active",
          publicAddress: `care@${domain}`,
        });
        await expect(addressesOf(known)).resolves.toStrictEqual(own);
      });
    });

    describe("while something is missing", () => {
      it("names all of it, changes nothing, and takes the same request later", async () => {
        const setup = await register(desk.admin, await starts());
        await owners.checked(desk.tenant, { [domain]: "unknown" });
        const history = await historyOf(desk.tenant);
        const requestId = randomUUID();

        await expect(
          refusalOf(activate(desk.admin, setup, requestId)),
        ).resolves.toStrictEqual({
          refusal: "not_ready",
          unmet: [
            { outcome: "domain_unchecked", domain },
            { outcome: "inbox_not_covered" },
            { outcome: "sender_missing" },
          ],
        });
        await expect(addressesOf(bare)).resolves.toStrictEqual(NO_ADDRESS);
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([setup]);
        await expect(historyOf(desk.tenant)).resolves.toStrictEqual(history);

        await owners.checked(desk.tenant, { [domain]: "ready" });
        await covered();
        await sends();
        await owners.routeProof(desk.tenant, setup);

        await expect(
          activate(desk.admin, setup, requestId),
        ).resolves.toMatchObject({ stage: "active" });
      });

      it("asks again whether the address and the inbox are still free", async () => {
        const { setup } = await isReady();
        const other = await namedInbox(desk.tenant, "Front Desk");

        const gives = (inbox: string, address: string | null) =>
          db.query(
            `UPDATE public.support_inboxes
                SET inbound_address = $2::text, from_address = $2::text,
                    from_name = CASE WHEN $2::text IS NOT NULL THEN 'Help' END
              WHERE id = $1`,
            [inbox, address],
          );

        await gives(other, `Care@${domain}`);

        await expect(missingFor(setup)).resolves.toStrictEqual([
          { outcome: "address_in_use", inboxId: other },
        ]);

        await gives(other, null);
        await gives(bare, `help@${domain}`);

        await expect(missingFor(setup)).resolves.toStrictEqual([
          { outcome: "inbox_has_address" },
        ]);
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([setup]);
      });

      it("asks for the registration first", async () => {
        await covered();
        await sends();

        await expect(missingFor(await starts())).resolves.toStrictEqual([
          { outcome: "not_registered" },
        ]);
      });

      it("asks for the registration again when the email connection is another one", async () => {
        const { setup } = await isReady();
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });

        await expect(missingFor(setup)).resolves.toStrictEqual([
          { outcome: "not_registered" },
        ]);
      });

      it("asks for a working email connection before anything that depends on it", async () => {
        const { setup, proof } = await isReady();
        await owners.disconnects(db, desk.tenant);
        await owners.losesProof(proof, "receiving_not_ready");

        await expect(missingFor(setup)).resolves.toStrictEqual([
          {
            outcome: "connection_not_ready",
            reason: "disconnected",
          },
        ]);
      });

      it.each([
        ["unknown", "domain_unchecked"],
        ["not_moved", "domain_not_moved"],
        ["pending", "domain_not_ready"],
        ["failed", "domain_not_ready"],
        ["unqualified", "domain_not_ready"],
      ])("does not count a domain that is %s: %s", async (state, outcome) => {
        const { setup } = await isReady();
        await owners.checked(desk.tenant, { [domain]: state });

        await expect(missingFor(setup)).resolves.toStrictEqual([
          { outcome, domain },
        ]);
      });

      it("names a domain that left the email connection", async () => {
        const { setup } = await isReady();
        await db.query(
          "UPDATE address_owner_doubles.connections SET receiving_domain = 'other.harbor.example' WHERE tenant_id = $1",
          [desk.tenant],
        );

        await expect(missingFor(setup)).resolves.toStrictEqual([
          { outcome: "domain_unknown" },
        ]);
      });

      it.each([
        ["checking", "not_accepted"],
        ["expired", "check_expired"],
        ["refused", "mail_returned"],
        ["unknown", null],
      ])(
        "does not take a test that is %s for a proof (%s)",
        async (state, reason) => {
          const { setup } = await isReady();
          await owners.routeProof(desk.tenant, setup, { state, reason });

          await expect(missingFor(setup)).resolves.toStrictEqual([
            { outcome: "route_unproved", state, reason },
          ]);
        },
      );

      it("does not take a proof of an earlier choice", async () => {
        const setup = await register(desk.admin, await starts());
        await covered();
        await sends();
        await owners.routeProof(desk.tenant, setup, { generation: 1 });

        await expect(missingFor(setup)).resolves.toStrictEqual([
          {
            outcome: "route_unproved",
            state: "missing",
            reason: null,
          },
        ]);
      });

      it("does not take a proof that no longer holds", async () => {
        const { setup, proof } = await isReady();
        await owners.losesProof(proof, "connection_changed");

        await expect(missingFor(setup)).resolves.toStrictEqual([
          {
            outcome: "route_unproved",
            state: "expired",
            reason: "connection_changed",
          },
        ]);
      });

      it.each([
        "private.mail_receiving_connections(uuid)",
        "private.mail_reply_destination_state(uuid, text, text, uuid, integer)",
        "private.mail_reply_proof_current(uuid, uuid)",
      ] as const)("goes nowhere without %s", async (owner) => {
        const { setup } = await isReady();

        await owners.without(owner, () =>
          expect(missingFor(setup)).resolves.toStrictEqual([
            { outcome: "not_available" },
          ]),
        );
      });

      it("counts only somebody who still works in Support as the team of the inbox", async () => {
        const { setup } = await isReady();
        await covers(desk.ben, { ...desk, inbox: bare });
        await leaves(desk.ana);

        await expect(missingFor(setup)).resolves.toStrictEqual([
          { outcome: "inbox_not_covered" },
        ]);

        await agent(desk.ben, desk.tenant);
        await expect(activate(desk.admin, setup)).resolves.toMatchObject({
          stage: "active",
        });
      });

      it.each([
        [null, "Harbor Mission"],
        ["office", "Harbor Mission"],
        ["office@harbor.example", null],
        ["office@harbor.example", " "],
      ])("asks for a sender when it is %s and %s", async (email, name) => {
        const { setup } = await isReady();
        await sends(email, name);

        await expect(missingFor(setup)).resolves.toStrictEqual([
          { outcome: "sender_missing" },
        ]);
        await expect(addressesOf(bare)).resolves.toStrictEqual(NO_ADDRESS);
      });
    });

    describe("two things at the same moment", () => {
      it("goes live once when two administrators activate it", async () => {
        const olga = await person(desk.tenant, "Olga", { admin: true });
        const { setup } = await isReady();

        const answers = await Promise.allSettled([
          activate(desk.admin, setup),
          activate(olga, setup),
        ]);

        expect(answers.map(({ status }) => status).toSorted()).toStrictEqual([
          "fulfilled",
          "rejected",
        ]);
        expect(
          answers.filter(({ status }) => status === "rejected"),
        ).toMatchObject([
          {
            reason: {
              refusal: "changed",
              details: { current: { id: setup.id, stage: "active" } },
            },
          },
        ]);

        const history = await historyOf(desk.tenant);

        expect(
          history.filter(({ verb }) => verb === "address_setup_activated"),
        ).toHaveLength(1);
      });

      it("is either live or canceled, never half of both", async () => {
        const olga = await person(desk.tenant, "Olga", { admin: true });
        const { setup } = await isReady();

        const [activated, canceled] = await Promise.allSettled([
          activate(desk.admin, setup),
          cancel(olga, setup),
        ]);

        const wasActivated = activated.status === "fulfilled";

        expect(canceled.status).toBe(wasActivated ? "rejected" : "fulfilled");
        await expect(detailsFor(desk.admin, setup)).resolves.toMatchObject({
          setup: { stage: wasActivated ? "active" : "canceled" },
        });
        await expect(addressesOf(bare)).resolves.toMatchObject({
          inbound_address: wasActivated ? `care@${domain}` : null,
        });
      });

      it("waits for a change of the email connection, and counts it", async () => {
        const { setup } = await isReady();

        await holding(async (holder, waitedFor) => {
          await owners.disconnects(holder, desk.tenant);
          const refused = refusalOf(activate(desk.admin, setup));

          await Promise.race([waitedFor(), refused]);
          await holder.query("COMMIT");
          await expect(refused).resolves.toStrictEqual({
            refusal: "not_ready",
            unmet: [
              { outcome: "connection_not_ready", reason: "disconnected" },
            ],
          });
        });
      });
    });

    describe("asking again", () => {
      it("settles a lost answer, and refuses the same request for something else", async () => {
        const { setup } = await isReady();
        const requestId = randomUUID();
        const live = await activate(desk.admin, setup, requestId);
        const history = await historyOf(desk.tenant);

        await expect(
          activate(desk.admin, setup, requestId),
        ).resolves.toStrictEqual(live);
        await expect(historyOf(desk.tenant)).resolves.toStrictEqual(history);
        await expect(
          activate(desk.admin, live, requestId),
        ).rejects.toMatchObject({ code: "22023" });
      });

      it("activates nothing for somebody who saw an older version, or after a cancel", async () => {
        const { setup } = await isReady();

        await expect(
          refusalOf(activate(desk.admin, { ...setup, revision: 1 })),
        ).resolves.toStrictEqual({ refusal: "changed", current: setup });

        const canceled = await cancel(desk.admin, setup);

        await expect(
          refusalOf(activate(desk.admin, canceled)),
        ).resolves.toStrictEqual({ refusal: "ended", current: canceled });
        await expect(addressesOf(bare)).resolves.toStrictEqual(NO_ADDRESS);
      });
    });

    describe("a live address", () => {
      it("belongs to one inbox, and this inbox to one address", async () => {
        const { live } = await goesLive();
        const other = await namedInbox(desk.tenant, "Front Desk");

        for (const publicAddress of [
          null,
          `care@${domain}`,
          `help@${domain}`,
        ]) {
          await expect(
            refusalOf(
              save(desk.admin, { path: "new", inboxId: bare, publicAddress }),
            ),
          ).resolves.toStrictEqual({ refusal: "inbox_has_address" });
        }

        await expect(
          refusalOf(starts(other, `CARE@${domain}`)),
        ).resolves.toStrictEqual({ refusal: "address_in_use", inboxId: bare });

        const draft = await save(desk.admin, { inboxId: other });

        await expect(
          refusalOf(
            save(desk.admin, {
              setupId: draft.id,
              expectedRevision: draft.revision,
              inboxId: bare,
            }),
          ),
        ).resolves.toStrictEqual({ refusal: "inbox_has_address" });
        await expect(detailsFor(desk.admin, live)).resolves.toMatchObject({
          setup: live,
        });
      });

      it("is not changed, registered again or canceled as if it were a draft", async () => {
        const { live } = await goesLive();
        const over = { refusal: "ended", current: live };

        await expect(
          refusalOf(
            save(desk.admin, {
              setupId: live.id,
              expectedRevision: live.revision,
              inboxId: bare,
            }),
          ),
        ).resolves.toStrictEqual(over);
        await expect(
          refusalOf(register(desk.admin, live)),
        ).resolves.toStrictEqual(over);
        await expect(
          refusalOf(cancel(desk.admin, live)),
        ).resolves.toStrictEqual(over);
      });

      it("is not taken from its inbox by any other writer", async () => {
        const { live } = await goesLive();

        await expect(
          db.query(
            "UPDATE public.support_inboxes SET inbound_address = 'help@elsewhere.example' WHERE id = $1",
            [bare],
          ),
        ).rejects.toMatchObject({
          code: "55000",
          message: "support_address_is_live",
        });
        await db.query(
          "UPDATE public.support_inboxes SET name = 'Care', from_name = 'Care' WHERE id = $1",
          [bare],
        );
        await db.query(
          "UPDATE public.support_inboxes SET inbound_address = 'front@elsewhere.example' WHERE id = $1",
          [desk.inbox],
        );
        await expect(addressesOf(bare)).resolves.toMatchObject({
          inbound_address: live.publicAddress,
          from_name: "Care",
        });
      });

      it("keeps its proof while it holds, and takes a newer one only once that was accepted", async () => {
        const { live, proof } = await goesLive();
        await owners.provedLongAgo(proof);

        await expect(activate(desk.admin, live)).resolves.toStrictEqual(live);

        await owners.losesProof(proof, "connection_changed");
        await expect(missingFor(live)).resolves.toStrictEqual([
          {
            outcome: "route_unproved",
            state: "expired",
            reason: "connection_changed",
          },
        ]);
        await owners.routeProof(desk.tenant, live, {
          state: "checking",
          reason: "not_accepted",
        });
        await expect(missingFor(live)).resolves.toStrictEqual([
          {
            outcome: "route_unproved",
            state: "checking",
            reason: "not_accepted",
          },
        ]);
        await expect(proofOf(live)).resolves.toBe(proof);

        const newer = await owners.routeProof(desk.tenant, live);
        await owners.checked(desk.tenant, { [domain]: "unknown" });
        await leaves(desk.ana);
        const confirmed = await activate(desk.admin, live);

        expect(confirmed).toMatchObject({
          stage: "active",
          revision: live.revision + 1,
          activatedAt: live.activatedAt,
        });
        await expect(proofOf(live)).resolves.toBe(newer);

        const history = await historyOf(desk.tenant);

        expect(history.at(-1)).toMatchObject({
          verb: "address_setup_confirmed",
          metadata: { setupId: live.id, revision: confirmed.revision },
        });
      });

      it("says what is wrong with its connection, and does not mind an old check of its domain", async () => {
        const { live, proof } = await goesLive();
        await owners.checked(desk.tenant, { [domain]: "unknown" });
        await expect(activate(desk.admin, live)).resolves.toStrictEqual(live);

        await owners.checked(desk.tenant, { [domain]: "failed" });
        await owners.losesProof(proof, "receiving_not_ready");
        await expect(missingFor(live)).resolves.toStrictEqual([
          { outcome: "domain_not_ready", domain },
        ]);
      });
    });

    describe("who may activate", () => {
      it("is a tenant administrator of this organization, while the switch is on", async () => {
        const elsewhere = await newDesk("B");
        const { setup } = await isReady();

        await expect(activate(desk.ana, setup)).rejects.toMatchObject({
          code: "42501",
        });
        await expect(activate(elsewhere.admin, setup)).rejects.toMatchObject({
          code: "P0002",
        });

        const off = await loadAddressSetup("false");

        await expect(
          off.activateAddressSetup(desk.admin.ports, {
            requestId: randomUUID(),
            setupId: setup.id,
            expectedRevision: setup.revision,
          }),
        ).rejects.toMatchObject({ code: "address_setup_off" });
        await expect(addressesOf(bare)).resolves.toStrictEqual(NO_ADDRESS);
      });
    });

    it("leaves the inboxes of the older way as they are", async () => {
      const older = await newInbox(desk.tenant, "Front Desk");
      const before = await addressesOf(older);
      await goesLive();

      await expect(addressesOf(older)).resolves.toStrictEqual(before);
      await expect(addressesOf(desk.inbox)).resolves.toMatchObject({
        inbound_address: `${desk.inbox}@help.example.test`,
      });
    });
  },
);
