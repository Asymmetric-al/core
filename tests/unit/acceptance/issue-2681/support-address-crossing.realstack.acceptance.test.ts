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
import { addressJourneys, OUTSIDE } from "./support-address-journeys";
import { addressMail } from "./support-address-mail-harness";
import { addressOwners } from "./support-address-owners";
import type { AddressOwners } from "./support-address-owners";
import { supportDesks } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const newMessageId = () => `<${randomUUID()}@writer.example>`;

const UNPROVED = [
  "source_unqualified",
  "not_read",
  "no_original",
  "no_trusted_hop",
  "several_addresses",
  "outside_domain",
  "connection_changed",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 mail never crosses from one Support address to another",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const desks = supportDesks(db);
    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let bare: string;
    let gifts: string;
    let domain: string;

    const setups = addressSetups(db, () => guide);

    const mail = addressMail(db, () => ({
      owners,
      tenant: desk.tenant,
      domain,
    }));

    const {
      rowsOf,
      namedInbox,
      save,
      register,
      activate,
      cancel,
      letIn,
      olderMailFor,
      refusalOf,
      historyOf,
    } = setups;

    const { worker, arrives, route, inboxOf, reviewsOf } = mail;

    const { receives, forwards, readied, goesLive, waits, keptOf } =
      addressJourneys(db, { desks, setups, mail }, () => ({
        owners,
        desk,
        bare,
        domain,
      }));

    const addressOf = (inbox: string) => `${inbox}@help.example.test`;

    const shownFor = (setup: SupportAddressSetup) =>
      olderMailFor(desk.admin, setup);

    async function letsIn(setup: SupportAddressSetup) {
      await letIn(desk.admin, setup);
      await releaseDueSupportMail(worker);
    }

    async function takes(holder: Client, id: string) {
      await holder.query("SET LOCAL ROLE service_role");
      await holder.query("SELECT public.support_take_inbound_mail($1, $2)", [
        desk.tenant,
        id,
      ]);
      await holder.query("RESET ROLE");
    }

    const dueMail = () =>
      rowsOf(
        `SELECT mail ->> 'inboundEmailId' AS id
           FROM jsonb_array_elements(public.support_mail_due(500, NULL)) AS due (mail)
          WHERE mail ->> 'tenantId' = $1::text`,
        [desk.tenant],
      );

    const conversationsOf = (inbox: string) =>
      rowsOf(
        `SELECT message_count AS messages FROM public.support_conversations
          WHERE tenant_id = $1 AND inbox_id = $2 ORDER BY created_at`,
        [desk.tenant, inbox],
      );

    beforeAll(async () => {
      await db.connect();
      owners = await addressOwners(db);
      guide = await loadAddressSetup("true");
    });

    beforeEach(async () => {
      desk = await desks.newDesk("A");
      bare = await namedInbox(desk.tenant, "Donor Care");
      gifts = await namedInbox(desk.tenant, "Donor Care");
      domain = `${randomUUID().slice(0, 8)}.harbor.example`;
      await desks.agent(desk.ana, desk.tenant);
      await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
    });

    afterEach(() => vi.unstubAllEnvs());

    afterAll(async () => {
      try {
        await db.query(
          "DELETE FROM private.support_address_mail WHERE tenant_id = ANY ($1)",
          [desks.tenants],
        );
        await removeTenantsAndLogins(db, desks);
        await owners.leave();
      } finally {
        await db.end();
      }
    }, 300_000);

    describe("capital letters", () => {
      it("make another address until the setup is live, and the same one afterwards", async () => {
        const setup = await receives();

        const before = await waits({
          at: `Care@${domain}`,
          to: [`care@${domain}`],
        });

        await expect(keptOf(before)).resolves.toStrictEqual([
          {
            state: "held",
            reason: "address_unknown",
            setup: null,
            address: `Care@${domain}`,
          },
        ]);
        await releaseDueSupportMail(worker);
        await expect(inboxOf(before)).resolves.toStrictEqual([]);

        await goesLive(setup);
        const after = await waits({ at: `CARE@${domain}` });
        await releaseDueSupportMail(worker);

        for (const id of [before, after]) {
          await expect(inboxOf(id)).resolves.toMatchObject([{ inbox: bare }]);
        }
      });

      it("never lead mail to a forwarding address, also when it is live", async () => {
        const setup = await forwards();
        const live = await goesLive(setup);
        const at = readText(live.receivingAddress);

        const id = await waits({
          at: at.toUpperCase().replace(/@.*/, `@${domain}`),
        });

        await expect(keptOf(id)).resolves.toMatchObject([
          { state: "held", reason: "address_unknown", setup: null },
        ]);
        await releaseDueSupportMail(worker);
        await expect(inboxOf(id)).resolves.toStrictEqual([]);
      });

      it("never make a second setup of one address, here or in another organization", async () => {
        const setup = await receives();
        const stranger = await desks.newDesk("B");
        const theirs = await namedInbox(stranger.tenant, "Donor Care");
        await owners.connects(stranger.tenant, {
          domains: { [domain]: "ready" },
        });

        const twin = {
          path: "new",
          inboxId: gifts,
          publicAddress: `Care@${domain}`,
        } as const;

        const abroad = await save(stranger.admin, { ...twin, inboxId: theirs });

        await expect(refusalOf(save(desk.admin, twin))).resolves.toStrictEqual({
          refusal: "address_in_setup",
          setupId: setup.id,
        });
        await expect(
          refusalOf(register(stranger.admin, abroad)),
        ).resolves.toStrictEqual({ refusal: "address_unavailable" });

        await goesLive(setup);

        await expect(refusalOf(save(desk.admin, twin))).resolves.toStrictEqual({
          refusal: "address_in_use",
          inboxId: bare,
        });
        await expect(
          refusalOf(register(stranger.admin, abroad)),
        ).resolves.toStrictEqual({ refusal: "address_unavailable" });
      });

      it("in a To line wait for an administrator before and after the address is live", async () => {
        const setup = await forwards();
        const before = await waits({ to: ["CARE@church.example"] });

        await expect(
          refusalOf(letIn(desk.admin, setup)),
        ).resolves.toMatchObject({ refusal: "not_live" });

        const live = await goesLive(setup);
        const after = await waits({ to: ["Care@Church.Example"] });
        await releaseDueSupportMail(worker);

        for (const id of [before, after]) {
          await expect(inboxOf(id)).resolves.toStrictEqual([]);
          await expect(reviewsOf(id)).resolves.toStrictEqual([
            { status: "pending", reason: "address_in_setup", inboxes: [bare] },
          ]);
        }

        await letsIn(live);

        for (const id of [before, after]) {
          await expect(inboxOf(id)).resolves.toMatchObject([{ inbox: bare }]);
        }
      });
    });

    describe("addresses and inboxes that look alike", () => {
      it("stay apart when the inboxes and the names in the addresses are the same", async () => {
        const second = `${randomUUID().slice(0, 8)}.harbor.example`;
        await owners.connects(desk.tenant, {
          domains: { [domain]: "ready", [second]: "ready" },
        });
        const here = `care@${domain}`;
        const there = `care@${second}`;
        const care = await goesLive(await receives(bare, here));
        const other = await goesLive(await receives(gifts, there));
        const signedHere = await waits({ at: here, to: [there] });
        const signedThere = await waits({ at: there, to: [here] });
        const namedHere = await waits({ to: [here] });
        const namedThere = await waits({ to: [there] });

        await expect(inboxOf(signedHere)).resolves.toMatchObject([
          { inbox: bare },
        ]);
        await expect(inboxOf(signedThere)).resolves.toMatchObject([
          { inbox: gifts },
        ]);

        await letsIn(care);

        await expect(inboxOf(namedHere)).resolves.toMatchObject([
          { inbox: bare },
        ]);
        await expect(inboxOf(namedThere)).resolves.toStrictEqual([]);

        await letsIn(other);

        await expect(inboxOf(namedThere)).resolves.toMatchObject([
          { inbox: gifts },
        ]);
      });

      it.each(["before", "after"])(
        "never let a second setup take a forwarding address, %s it is live",
        async (moment) => {
          const setup = await forwards();
          const at = readText(setup.receivingAddress);
          const live = moment === "after" ? await goesLive(setup) : setup;

          for (const publicAddress of [
            at,
            at.replace("support-", "SUPPORT-"),
          ]) {
            for (const path of ["new", "existing"] as const) {
              await expect(
                refusalOf(
                  save(desk.admin, { path, inboxId: gifts, publicAddress }),
                ),
                `${path} ${publicAddress}`,
              ).resolves.toStrictEqual({ refusal: "address_forwards" });
            }
          }

          const forwarded = await waits({ at, to: [OUTSIDE] });

          if (moment === "before") {
            await goesLive(live);
            await releaseDueSupportMail(worker);
          }

          await expect(inboxOf(forwarded)).resolves.toMatchObject([
            { inbox: bare },
          ]);
        },
      );

      it("are never read from a name before an address or from a longer address", async () => {
        const live = await goesLive(await forwards());

        const id = await waits({
          to: [`"${OUTSIDE}" <office@elsewhere.example>`, `health${OUTSIDE}`],
        });

        await expect(reviewsOf(id)).resolves.toStrictEqual([
          { status: "pending", reason: "no_route", inboxes: [] },
        ]);
        await expect(shownFor(live)).resolves.toMatchObject({ count: 0 });

        await waits({ to: [OUTSIDE] });
        await letsIn(live);

        await expect(inboxOf(id)).resolves.toStrictEqual([]);
      });
    });

    describe("mail that came to a signed address", () => {
      it("goes by where it arrived, whatever its To and Cc lines say", async () => {
        await goesLive(await receives(gifts, `gifts@${domain}`));
        const setup = await receives();
        const at = `care@${domain}`;
        const ids: string[] = [];

        for (const names of [
          { to: [`gifts@${domain}`] },
          { to: [`GIFTS@${domain}`], cc: [at] },
          { to: [at], cc: [`Gifts@${domain}`] },
        ]) {
          const id = await waits({ at, ...names });
          ids.push(id);

          await expect(keptOf(id)).resolves.toStrictEqual([
            { state: "held", reason: "in_setup", setup: setup.id, address: at },
          ]);
          await expect(reviewsOf(id)).resolves.toStrictEqual([]);
        }

        await goesLive(setup);
        await releaseDueSupportMail(worker);

        for (const id of ids) {
          await expect(inboxOf(id)).resolves.toMatchObject([{ inbox: bare }]);
        }

        await expect(conversationsOf(gifts)).resolves.toStrictEqual([]);
      });

      it.each(UNPROVED)(
        "stays outside with the reason %s, although it names a live address",
        async (unclear) => {
          const live = await goesLive(await receives());

          const id = await waits({
            unclear,
            to: [`care@${domain}`],
            cc: [`Care@${domain}`],
          });

          await waits({ to: [`care@${domain}`] });
          await expect(shownFor(live)).resolves.toMatchObject({ count: 1 });
          await letsIn(live);

          await expect(inboxOf(id)).resolves.toStrictEqual([]);
          await expect(reviewsOf(id)).resolves.toStrictEqual([]);
          await expect(keptOf(id)).resolves.toMatchObject([
            { reason: unclear, setup: null, address: null },
          ]);
        },
      );

      it.each([
        { how: "only names it", names: (id: string) => ({ answers: id }) },
        {
          how: "names it among others",
          names: (id: string) => ({ references: [newMessageId(), id] }),
        },
      ])(
        "starts its own conversation when it answers one of another address and $how",
        async ({ names }) => {
          const messageId = newMessageId();
          await goesLive(await receives(gifts, `gifts@${domain}`));
          await goesLive(await receives());
          await waits({ at: `gifts@${domain}`, messageId });

          const answer = await waits({
            at: `care@${domain}`,
            ...names(messageId),
          });

          await expect(inboxOf(answer)).resolves.toMatchObject([
            { inbox: bare },
          ]);

          for (const inbox of [bare, gifts]) {
            await expect(conversationsOf(inbox)).resolves.toStrictEqual([
              { messages: 1 },
            ]);
          }
        },
      );
    });

    describe("mail that came the older way", () => {
      it.each(["before", "after"])(
        "never follows an answer to the conversation of an address it does not name, %s its own is live",
        async (moment) => {
          const messageId = newMessageId();
          await goesLive(await receives(gifts, `gifts@${domain}`));
          await waits({ at: `gifts@${domain}`, messageId });
          const setup = await forwards();
          const live = moment === "after" ? await goesLive(setup) : setup;

          const id = await waits({ to: [OUTSIDE], answers: messageId });

          await expect(inboxOf(id)).resolves.toStrictEqual([]);
          await expect(reviewsOf(id)).resolves.toStrictEqual([
            { status: "pending", reason: "address_in_setup", inboxes: [bare] },
          ]);

          await letsIn(moment === "after" ? live : await goesLive(live));

          await expect(inboxOf(id)).resolves.toMatchObject([{ inbox: bare }]);
          await expect(conversationsOf(gifts)).resolves.toStrictEqual([
            { messages: 1 },
          ]);
        },
      );

      it("still follows an answer in an older inbox and in the inbox it names", async () => {
        const older = newMessageId();
        const signed = newMessageId();
        const address = `Gifts@${domain}`;
        await goesLive(await receives(gifts, address));
        await goesLive(await forwards());
        await waits({ to: [addressOf(desk.inbox)], messageId: older });
        await waits({ at: address, messageId: signed });

        const toOlder = await waits({ to: [OUTSIDE], answers: older });

        const toNamed = await waits({
          to: [OUTSIDE],
          cc: [`gifts@${domain}`],
          answers: signed,
        });

        await expect(inboxOf(toOlder)).resolves.toMatchObject([
          { inbox: desk.inbox },
        ]);
        await expect(inboxOf(toNamed)).resolves.toMatchObject([
          { inbox: gifts },
        ]);
        await expect(conversationsOf(gifts)).resolves.toStrictEqual([
          { messages: 2 },
        ]);
      });

      it.each([
        {
          state: "a draft",
          begins: (address: string) =>
            save(desk.admin, {
              path: "existing",
              inboxId: desk.inbox,
              publicAddress: address,
              mailService: "google",
            }),
        },
        {
          state: "canceled",
          begins: async (address: string) =>
            await cancel(desk.admin, await forwards(desk.inbox, address)),
        },
      ])(
        "still follows an answer in an inbox whose setup is $state",
        async ({ begins }) => {
          const messageId = newMessageId();
          const address = addressOf(desk.inbox);
          await waits({ to: [address], messageId });
          await begins(address);
          await forwards();

          const id = await waits({ to: [OUTSIDE], answers: messageId });

          await expect(inboxOf(id)).resolves.toMatchObject([
            { inbox: desk.inbox },
          ]);
        },
      );

      it("is not let in when it names only the forwarding address", async () => {
        const setup = await forwards();
        const at = readText(setup.receivingAddress);
        const live = await goesLive(setup);
        const alone = await waits({ to: [`"${OUTSIDE}" <${at}>`] });
        const both = await waits({ to: [OUTSIDE], cc: [at] });

        await expect(shownFor(live)).resolves.toMatchObject({ count: 1 });
        await letsIn(live);
        await route(alone);

        await expect(inboxOf(both)).resolves.toMatchObject([{ inbox: bare }]);
        await expect(inboxOf(alone)).resolves.toStrictEqual([]);
        await expect(reviewsOf(alone)).resolves.toStrictEqual([
          { status: "pending", reason: "address_in_setup", inboxes: [bare] },
        ]);
      });
    });

    describe("the choice to let older mail in", () => {
      it("covers what the review counted and nothing that joined it later", async () => {
        const live = await goesLive(await forwards());
        const counted = await waits({ to: [OUTSIDE] });
        const onItsWay = await arrives({ to: [OUTSIDE] });
        const shown = await shownFor(live);
        const later = await waits({ to: [OUTSIDE] });
        await route(onItsWay);

        const allowed = await letIn(desk.admin, live, { seen: shown });

        expect(shown).toMatchObject({ count: 1, more: false });
        await expect(dueMail()).resolves.toStrictEqual([{ id: counted }]);
        await releaseDueSupportMail(worker);
        await expect(inboxOf(counted)).resolves.toMatchObject([
          { inbox: bare },
        ]);

        for (const id of [onItsWay, later]) {
          await route(id);
          await expect(inboxOf(id)).resolves.toStrictEqual([]);
          await expect(reviewsOf(id)).resolves.toMatchObject([
            { status: "pending" },
          ]);
        }

        const history = await historyOf(desk.tenant);

        expect(history.at(-1)).toStrictEqual({
          verb: "address_older_mail_let_in",
          actor_profile_id: desk.admin.login,
          metadata: {
            setupId: live.id,
            revision: allowed.revision,
            until: shown.until,
            count: 1,
            more: false,
          },
        });
        await expect(shownFor(live)).resolves.toMatchObject({
          count: 2,
          onItsWay: 0,
        });
      });

      it("keeps what an earlier choice covered", async () => {
        const live = await goesLive(await forwards());
        const covered = await waits({ to: [OUTSIDE] });
        await letIn(desk.admin, live);
        const later = await waits({ to: [OUTSIDE] });

        await expect(shownFor(live)).resolves.toMatchObject({
          count: 1,
          onItsWay: 1,
        });
        await releaseDueSupportMail(worker);

        await expect(inboxOf(covered)).resolves.toMatchObject([
          { inbox: bare },
        ]);
        await expect(inboxOf(later)).resolves.toStrictEqual([]);
      });

      it("is refused once other mail waits than the review counted", async () => {
        const live = await goesLive(await forwards());
        const counted = await waits({ to: [OUTSIDE] });
        const arriving = await arrives({ to: [OUTSIDE] });

        const seen = await desks.holding(async (holder) => {
          await takes(holder, arriving);
          const shown = await shownFor(live);
          await holder.query("COMMIT");

          return shown;
        });

        const before = await historyOf(desk.tenant);

        expect(seen).toMatchObject({ count: 1 });
        await expect(
          refusalOf(letIn(desk.admin, live, { seen })),
        ).resolves.toStrictEqual({ refusal: "older_mail_changed" });
        await expect(historyOf(desk.tenant)).resolves.toStrictEqual(before);
        await releaseDueSupportMail(worker);

        for (const id of [counted, arriving]) {
          await expect(inboxOf(id)).resolves.toStrictEqual([]);
        }

        await letsIn(live);

        for (const id of [counted, arriving]) {
          await expect(inboxOf(id)).resolves.toMatchObject([{ inbox: bare }]);
        }
      });

      it("does not cover a message whose turn began before it and ended after it", async () => {
        const live = await goesLive(await forwards());
        const slow = await arrives({ to: [OUTSIDE] });

        const covered = await desks.holding(async (holder) => {
          const quick = await waits({ to: [OUTSIDE] });
          await letIn(desk.admin, live);
          await takes(holder, slow);
          await holder.query("COMMIT");

          return quick;
        });

        await releaseDueSupportMail(worker);

        await expect(inboxOf(covered)).resolves.toMatchObject([
          { inbox: bare },
        ]);
        await expect(inboxOf(slow)).resolves.toStrictEqual([]);
        await expect(reviewsOf(slow)).resolves.toMatchObject([
          { status: "pending" },
        ]);
      });

      it("is refused when no mail waits", async () => {
        const live = await goesLive(await forwards());
        const before = await historyOf(desk.tenant);

        await expect(letIn(desk.admin, live)).rejects.toMatchObject({
          code: "22023",
        });
        await expect(historyOf(desk.tenant)).resolves.toStrictEqual(before);
      });

      it("is one choice when it is sent again, and no other choice", async () => {
        const live = await goesLive(await forwards());
        await waits({ to: [OUTSIDE] });
        const seen = await shownFor(live);
        const requestId = randomUUID();
        const allowed = await letIn(desk.admin, live, { requestId, seen });
        await waits({ to: [OUTSIDE] });
        const { until } = await shownFor(live);

        await expect(
          letIn(desk.admin, live, { requestId, seen }),
        ).resolves.toStrictEqual(allowed);

        for (const other of [
          { ...seen, count: 2 },
          { ...seen, until },
        ]) {
          await expect(
            letIn(desk.admin, live, { requestId, seen: other }),
          ).rejects.toMatchObject({ code: "22023" });
        }
      });

      it("cannot cover a time that has not come", async () => {
        const live = await goesLive(await forwards());
        const id = await waits({ to: [OUTSIDE] });
        const soon = new Date(Date.now() + 3_600_000).toISOString();

        await expect(
          letIn(desk.admin, live, { seen: { until: soon, count: 1 } }),
        ).rejects.toMatchObject({ name: "SupportHubDbError" });

        await releaseDueSupportMail(worker);
        await expect(inboxOf(id)).resolves.toStrictEqual([]);
      });

      it("waits until the test of the live address holds again", async () => {
        const setup = await forwards();
        const proof = await readied(setup);
        const live = await activate(desk.admin, setup);
        const id = await waits({ to: [OUTSIDE] });
        await owners.losesProof(proof, "monitor_gone");

        await expect(refusalOf(letIn(desk.admin, live))).resolves.toStrictEqual(
          {
            refusal: "not_ready",
            unmet: [
              {
                outcome: "route_unproved",
                state: "expired",
                reason: "monitor_gone",
              },
            ],
          },
        );
        await releaseDueSupportMail(worker);
        await expect(inboxOf(id)).resolves.toStrictEqual([]);

        await owners.losesProof(proof, null);
        await letsIn(live);

        await expect(inboxOf(id)).resolves.toMatchObject([{ inbox: bare }]);
      });
    });
  },
);
