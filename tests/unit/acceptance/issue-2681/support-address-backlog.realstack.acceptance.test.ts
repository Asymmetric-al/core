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
import { supportDesks } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import { dispatchClient } from "./wp8b-3-inbound-transport";
import { ADMIN_URL, IN_MIGRATE_JOB, serviceClient } from "./wp8b-3-p3-harness";

const PUBLIC = "care@church.example";
const GIFTS = "gifts@church.example";
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 mail that waited for a live Support address",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const { tenants, users, newDesk, newInbox, agent, covers, leaves } =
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
      register,
      activate,
      cancel,
      olderMailFor,
      letIn,
      refusalOf,
      historyOf,
    } = addressSetups(db, () => guide);

    const { worker, arrives, route, inboxOf, reviewsOf, savedRoute } =
      addressMail(db, () => ({ owners, tenant: desk.tenant, domain }));

    const addressOf = (inbox: string) => `${inbox}@help.example.test`;

    const receives = async (inbox = bare, address = `care@${domain}`) =>
      await register(
        desk.admin,
        await save(desk.admin, {
          path: "new",
          inboxId: inbox,
          publicAddress: address,
        }),
      );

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

    async function goesLive(setup: SupportAddressSetup) {
      await covers(desk.ana, { ...desk, inbox: readText(setup.inboxId) });
      await db.query(
        `INSERT INTO public.tenant_email_settings (tenant_id, is_connected, default_from_email, default_from_name)
         VALUES ($1, true, 'office@harbor.example', 'Harbor Mission') ON CONFLICT (tenant_id) DO NOTHING`,
        [desk.tenant],
      );
      await owners.routeProof(desk.tenant, setup);

      return await activate(desk.admin, setup);
    }

    async function waits(arrival: Arrival) {
      const mail = await arrives(arrival);
      await route(mail);

      return mail;
    }

    const givesAddress = (inbox: string, address: string) =>
      db.query(
        `UPDATE public.support_inboxes SET inbound_address = $3
          WHERE tenant_id = $1 AND id = $2`,
        [desk.tenant, inbox, address],
      );

    async function closeLooks() {
      const looks = async () => {
        const [row] = await rowsOf(
          `SELECT COALESCE(sum(calls), 0)::integer AS calls FROM pg_stat_xact_user_functions
            WHERE schemaname = 'private' AND funcname IN ('support_named_addresses', 'support_route_matches')`,
        );

        return Number(row?.calls);
      };

      await db.query("BEGIN");

      try {
        await db.query("SET LOCAL track_functions = 'all'");
        const before = await looks();
        await db.query("SELECT public.support_mail_due(500, NULL)");

        return (await looks()) - before;
      } finally {
        await db.query("ROLLBACK");
      }
    }

    async function waitsForAPerson(names: string[]) {
      const mail = await waits({ to: names });

      await expect(reviewsOf(mail)).resolves.toMatchObject([
        { status: "pending" },
      ]);

      return mail;
    }

    async function letInAfter(setup: SupportAddressSetup, names: string[]) {
      await waitsForAPerson(names);

      return await letIn(desk.admin, setup);
    }

    function withoutAnswerFor(mail: string) {
      const service = serviceClient(ADMIN_URL);

      return dispatchClient({
        ...service,
        rpc: async (name, params) =>
          name === "support_take_inbound_mail" &&
          params?.p_inbound_email_id === mail
            ? {
                data: null,
                error: {
                  code: "57014",
                  message: "canceling statement due to statement timeout",
                  details: undefined,
                },
              }
            : await service.rpc(name, params),
      });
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

    describe("mail that Support kept", () => {
      it("goes in with its own times, every page of it and each message once", async () => {
        const setup = await forwards();
        const at = readText(setup.receivingAddress);
        const times = [90, 70, 50, 30, 10].map(ago);
        const mails: string[] = [];

        for (const received of times.toReversed()) {
          mails.unshift(await waits({ at, to: [PUBLIC], received }));
        }

        await goesLive(setup);

        await expect(
          releaseDueSupportMail(worker, { pageSize: 2 }),
        ).resolves.toStrictEqual({
          asked: 5,
          delivered: 5,
          failed: 0,
          finished: true,
        });

        for (const [place, mail] of mails.entries()) {
          await expect(inboxOf(mail)).resolves.toStrictEqual([
            { inbox: bare, posted: times[place], linked: true },
          ]);
        }

        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          asked: 0,
        });
      });

      it("leaves test mail, copies and unclear mail outside", async () => {
        const setup = await receives();
        const at = `care@${domain}`;
        const messageId = `<${randomUUID()}@writer.example>`;
        const check = await arrives({ at });
        await owners.isCheck(desk.tenant, check, "counted");
        await route(check);
        const unclear = await waits({ unclear: "several_addresses", to: [at] });
        const real = await waits({ at, messageId, received: ago(2) });
        const copy = await waits({ at, messageId, received: ago(1) });

        await goesLive(setup);
        await releaseDueSupportMail(worker);

        await expect(inboxOf(real)).resolves.toMatchObject([{ inbox: bare }]);

        for (const mail of [check, unclear, copy]) {
          await expect(inboxOf(mail)).resolves.toStrictEqual([]);
        }
      });

      it("goes in under other capitals only once the address is live", async () => {
        const setup = await receives();
        const mail = await waits({ at: `Care@${domain}` });

        await releaseDueSupportMail(worker);
        await expect(inboxOf(mail)).resolves.toStrictEqual([]);

        await goesLive(setup);
        await releaseDueSupportMail(worker);

        await expect(inboxOf(mail)).resolves.toMatchObject([{ inbox: bare }]);
      });
    });

    describe("mail that arrived the older way", () => {
      it("checks ten reviews with 5000 recipients each without parsing unrelated names", async () => {
        await forwards();
        await givesAddress(desk.inbox, GIFTS);
        const other = "second@church.example";
        await givesAddress(await newInbox(desk.tenant, "Second"), other);
        const reviews = [];

        for (let n = 0; n < 10; n += 1) {
          reviews.push(await waitsForAPerson([PUBLIC, GIFTS, other]));
        }

        desk = await newDesk("B");
        domain = `${randomUUID().slice(0, 8)}.harbor.example`;
        await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });

        const at = `ready@${domain}`;
        const ready = await waits({ at });
        await savedRoute("recipient", at, desk.inbox);
        await db.query("BEGIN");

        try {
          await db.query(
            `UPDATE public.email_inbound_messages SET cc_recipients = ARRAY(
               SELECT 'extra' || n || '@outside.example' FROM generate_series(1, 4997) AS n)
             WHERE id = ANY($1)`,
            [reviews],
          );
          await db.query("SET LOCAL track_functions = 'all'");
          await expect(
            rowsOf("SELECT public.support_mail_due(100, NULL) AS due"),
          ).resolves.toEqual([
            { due: [{ tenantId: desk.tenant, inboundEmailId: ready }] },
          ]);
          await expect(
            rowsOf(
              "SELECT count(*)::integer AS checked FROM public.support_inbound_routing_reviews WHERE inbound_email_id = ANY($1) AND looked_at IS NOT NULL",
              [reviews],
            ),
          ).resolves.toEqual([{ checked: 10 }]);

          const [parsed] = await rowsOf(
            "SELECT sum(calls)::integer AS calls FROM pg_stat_xact_user_functions WHERE funcname = 'mail_bare_address'",
          );

          expect(parsed?.calls).toBeGreaterThanOrEqual(30);
          expect(parsed?.calls).toBeLessThan(1000);
        } finally {
          await db.query("ROLLBACK");
          await route(ready);
        }
      });

      it("waits for a person when it names only the live address", async () => {
        await savedRoute("domain_default", "church.example", desk.inbox);
        await owners.mailbox(desk.tenant, PUBLIC);

        const setup = await register(
          desk.admin,
          await save(desk.admin, {
            path: "existing",
            inboxId: bare,
            publicAddress: PUBLIC,
            mailService: "google",
          }),
          { takesFromInboxId: desk.inbox },
        );

        await goesLive(setup);

        for (const to of [[PUBLIC], [PUBLIC, "someone@church.example"]]) {
          const mail = await arrives({ to });

          await expect(route(mail), to.join(" ")).resolves.toMatchObject({
            status: "review_pending",
          });
          await expect(reviewsOf(mail)).resolves.toStrictEqual([
            { status: "pending", reason: "address_in_setup", inboxes: [bare] },
          ]);
          await releaseDueSupportMail(worker);
          await expect(inboxOf(mail)).resolves.toStrictEqual([]);
        }
      });

      it("goes where it went before when it names another inbox too", async () => {
        await goesLive(await forwards());

        const mail = await waits({ to: [PUBLIC, addressOf(desk.inbox)] });

        await expect(inboxOf(mail)).resolves.toMatchObject([
          { inbox: desk.inbox },
        ]);
      });

      it.each([
        {
          setting: "a saved route",
          gives: () => savedRoute("recipient", GIFTS, desk.inbox),
          reached: true,
        },
        {
          setting: "a saved route for an alias",
          gives: () => savedRoute("alias", GIFTS, desk.inbox),
          reached: true,
        },
        {
          setting: "an inbox of its own",
          gives: () => givesAddress(desk.inbox, GIFTS),
          reached: true,
        },
        {
          setting: "only a rule for its domain",
          gives: () =>
            savedRoute("domain_default", "church.example", desk.inbox),
          reached: false,
        },
      ])(
        "follows the older settings when another address it names gets $setting later",
        async ({ gives, reached }) => {
          await forwards();

          const mail = await waitsForAPerson([
            PUBLIC,
            "Gifts <Gifts@church.example>",
          ]);

          await gives();
          await releaseDueSupportMail(worker);

          await expect(inboxOf(mail)).resolves.toMatchObject(
            reached ? [{ inbox: desk.inbox, linked: true }] : [],
          );
        },
      );

      it("is left to the older settings when it names no address of a setup", async () => {
        await forwards();
        const mail = await waitsForAPerson([`health${PUBLIC}`, GIFTS]);

        await savedRoute("recipient", GIFTS, desk.inbox);

        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          asked: 0,
        });
        await expect(reviewsOf(mail)).resolves.toMatchObject([
          { status: "pending", reason: "no_route" },
        ]);
      });

      it("costs the schedule nothing while no setting can decide about it", async () => {
        await forwards();
        const before = await closeLooks();
        const names = [[PUBLIC], [PUBLIC, GIFTS], ["someone@church.example"]];

        for (const to of names) {
          await waitsForAPerson(to);
        }

        await expect(closeLooks()).resolves.toStrictEqual(before);

        await savedRoute("recipient", GIFTS, desk.inbox);

        await expect(closeLooks()).resolves.not.toStrictEqual(before);
      });

      it("still reaches an inbox that had the address before", async () => {
        const inbox = await newInbox(desk.tenant, "Care");
        await goesLive(await forwards(inbox, addressOf(inbox)));

        const mail = await waits({ to: [addressOf(inbox)] });

        await expect(inboxOf(mail)).resolves.toMatchObject([{ inbox }]);
      });
    });

    describe("once an administrator lets the older mail in", () => {
      it("goes in when it names this address and no other inbox, whenever it arrived", async () => {
        const before = await waitsForAPerson([PUBLIC]);
        const setup = await forwards();
        const during = await waitsForAPerson([`Care <${PUBLIC}>`]);
        const other = await namedInbox(desk.tenant, "Gifts");
        await forwards(other, GIFTS);
        const both = await waitsForAPerson([PUBLIC, GIFTS]);
        const unrelated = await waitsForAPerson(["someone@church.example"]);
        const live = await goesLive(setup);
        const after = await waitsForAPerson([PUBLIC]);

        await releaseDueSupportMail(worker);

        for (const mail of [before, during, after]) {
          await expect(inboxOf(mail)).resolves.toStrictEqual([]);
        }

        const allowed = await letIn(desk.admin, live);
        expect(allowed).toStrictEqual({
          ...live,
          revision: live.revision + 1,
          changedAt: allowed.changedAt,
        });

        await expect(releaseDueSupportMail(worker)).resolves.toStrictEqual({
          asked: 4,
          delivered: 4,
          failed: 0,
          finished: true,
        });

        for (const mail of [before, during, both, after]) {
          await expect(inboxOf(mail)).resolves.toMatchObject([
            { inbox: bare, linked: true },
          ]);
          await expect(reviewsOf(mail)).resolves.toMatchObject([
            { status: "resolved" },
          ]);
        }

        await expect(inboxOf(unrelated)).resolves.toStrictEqual([]);
        await expect(reviewsOf(unrelated)).resolves.toMatchObject([
          { status: "pending" },
        ]);
      });

      describe("and it names two live addresses", () => {
        let other: string;
        let care: SupportAddressSetup;
        let gifts: SupportAddressSetup;

        beforeEach(async () => {
          other = await namedInbox(desk.tenant, "Gifts");
          gifts = await goesLive(await forwards(other, GIFTS));
          care = await goesLive(await forwards());
        });

        it.each(["care", "gifts"])(
          "counts at both, and goes only to the first that lets it in (%s)",
          async (name) => {
            const [first, second, inbox] =
              name === "care" ? [care, gifts, bare] : [gifts, care, other];

            const both = await waitsForAPerson([PUBLIC, GIFTS]);

            for (const setup of [first, second]) {
              await expect(
                olderMailFor(desk.admin, setup),
              ).resolves.toMatchObject({ count: 1, onItsWay: 0 });
            }

            const seen = await olderMailFor(desk.admin, second);
            await letIn(desk.admin, first);

            await expect(
              refusalOf(letIn(desk.admin, second, { seen })),
            ).resolves.toMatchObject({ refusal: "older_mail_changed" });
            await expect(
              olderMailFor(desk.admin, second),
            ).resolves.toMatchObject({ count: 0, onItsWay: 0 });

            await waitsForAPerson([name === "care" ? GIFTS : PUBLIC]);
            await letIn(desk.admin, second);
            await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
              asked: 2,
              delivered: 2,
            });
            await expect(inboxOf(both)).resolves.toMatchObject([{ inbox }]);
          },
        );

        it("goes to one of them when both let it in at the same moment", async () => {
          const both = await waitsForAPerson([PUBLIC, GIFTS]);

          const answers = await Promise.allSettled(
            (
              await Promise.all(
                [care, gifts].map(async (setup) => ({
                  setup,
                  seen: await olderMailFor(desk.admin, setup),
                })),
              )
            ).map(({ setup, seen }) => letIn(desk.admin, setup, { seen })),
          );

          expect(answers.map(({ status }) => status).toSorted()).toStrictEqual([
            "fulfilled",
            "rejected",
          ]);

          await releaseDueSupportMail(worker);
          await expect(inboxOf(both)).resolves.toStrictEqual([
            {
              inbox: answers[0]?.status === "fulfilled" ? bare : other,
              posted: expect.any(Date) as unknown,
              linked: true,
            },
          ]);
        });
      });

      it("keeps what one address let in out of the other inbox after a cancel", async () => {
        const other = await namedInbox(desk.tenant, "Gifts");
        const gifts = await forwards(other, GIFTS);
        const live = await goesLive(await forwards());
        const care = await letInAfter(live, [PUBLIC]);
        const both = await waitsForAPerson([PUBLIC, GIFTS]);

        await cancel(desk.admin, gifts);
        await releaseDueSupportMail(worker);
        await expect(inboxOf(both)).resolves.toStrictEqual([]);
        await expect(olderMailFor(desk.admin, care)).resolves.toMatchObject({
          count: 1,
        });

        await letIn(desk.admin, care);
        await releaseDueSupportMail(worker);
        await expect(inboxOf(both)).resolves.toMatchObject([{ inbox: bare }]);
      });

      it("counts mail that also names an address still in setup, before it goes in", async () => {
        const other = await namedInbox(desk.tenant, "Gifts");
        const gifts = await forwards(other, GIFTS);
        const both = await waitsForAPerson([PUBLIC, GIFTS]);
        const care = await goesLive(await forwards());
        const seen = await olderMailFor(desk.admin, care);

        expect(seen).toMatchObject({ count: 1 });
        await letIn(desk.admin, care, { seen });
        await cancel(desk.admin, gifts);
        await releaseDueSupportMail(worker);

        await expect(inboxOf(both)).resolves.toMatchObject([{ inbox: bare }]);
      });

      it("asks for each message once a run, also when one gets no answer", async () => {
        const stuck = await waitsForAPerson([PUBLIC]);
        const next = await waitsForAPerson([PUBLIC]);
        await letIn(desk.admin, await goesLive(await forwards()));

        await expect(
          releaseDueSupportMail(withoutAnswerFor(stuck), { pageSize: 1 }),
        ).resolves.toStrictEqual({
          asked: 2,
          delivered: 1,
          failed: 1,
          finished: true,
        });
        await expect(inboxOf(next)).resolves.toMatchObject([{ inbox: bare }]);
        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          asked: 1,
          delivered: 1,
        });
      });

      it("brings nothing in twice", async () => {
        const setup = await forwards();
        const messageId = `<${randomUUID()}@writer.example>`;
        const older = await waits({ to: [PUBLIC], messageId });

        const exact = await waits({
          at: readText(setup.receivingAddress),
          to: [PUBLIC],
          messageId,
        });

        const live = await goesLive(setup);
        await letIn(desk.admin, live);
        await releaseDueSupportMail(worker);

        await expect(inboxOf(exact)).resolves.toMatchObject([{ inbox: bare }]);
        await expect(inboxOf(older)).resolves.toStrictEqual([]);
        await expect(reviewsOf(older)).resolves.toMatchObject([
          { status: "dismissed" },
        ]);
        await expect(releaseDueSupportMail(worker)).resolves.toMatchObject({
          asked: 0,
        });
      });

      it("asks again for mail that arrives later", async () => {
        const live = await goesLive(await forwards());
        await waitsForAPerson([PUBLIC]);
        const allowed = await letIn(desk.admin, live);

        const later = await waitsForAPerson([PUBLIC]);
        await releaseDueSupportMail(worker);
        await expect(inboxOf(later)).resolves.toStrictEqual([]);

        await letIn(desk.admin, allowed);
        await releaseDueSupportMail(worker);

        await expect(inboxOf(later)).resolves.toMatchObject([{ inbox: bare }]);
      });

      it("is a choice of an administrator about a live address, recorded once", async () => {
        const setup = await forwards();
        await waitsForAPerson([PUBLIC]);

        await expect(
          refusalOf(letIn(desk.admin, setup)),
        ).resolves.toMatchObject({ refusal: "not_live" });

        const live = await goesLive(setup);
        const seen = await olderMailFor(desk.admin, live);

        await expect(letIn(desk.ben, live, { seen })).rejects.toMatchObject({
          name: "SupportHubDbError",
        });

        const choice = { requestId: randomUUID(), seen };
        const allowed = await letIn(desk.admin, live, choice);
        await expect(letIn(desk.admin, live, choice)).resolves.toStrictEqual(
          allowed,
        );
        await expect(
          refusalOf(letIn(desk.admin, live, { seen })),
        ).resolves.toMatchObject({ refusal: "changed" });

        const history = await historyOf(desk.tenant);

        expect(history.at(-1)).toStrictEqual({
          verb: "address_older_mail_let_in",
          actor_profile_id: desk.admin.login,
          metadata: {
            setupId: live.id,
            revision: allowed.revision,
            until: seen.until,
            count: 1,
            more: false,
          },
        });
        expect(
          history.filter(({ verb }) => verb === "address_older_mail_let_in"),
        ).toHaveLength(1);
      });

      it("works while the setup of addresses is switched off", async () => {
        const live = await goesLive(await forwards());
        const mail = await waitsForAPerson([PUBLIC]);
        const { until, count } = await olderMailFor(desk.admin, live);
        const off = await loadAddressSetup("false");

        await off.letInOlderSupportMail(desk.admin.ports, {
          requestId: randomUUID(),
          setupId: live.id,
          expectedRevision: live.revision,
          until,
          count,
        });
        await releaseDueSupportMail(worker);

        await expect(inboxOf(mail)).resolves.toMatchObject([{ inbox: bare }]);
      });

      it("is refused for somebody who left", async () => {
        const live = await goesLive(await forwards());
        const mail = await waitsForAPerson([PUBLIC]);
        const seen = await olderMailFor(desk.admin, live);
        await leaves(desk.admin);

        await expect(letIn(desk.admin, live, { seen })).rejects.toMatchObject({
          name: "SupportHubDbError",
        });
        await releaseDueSupportMail(worker);
        await expect(inboxOf(mail)).resolves.toStrictEqual([]);
      });
    });

    it("changes nothing about the mail and the inboxes that worked before", async () => {
      const accepted = await waits({
        to: [addressOf(desk.inbox)],
        received: ago(20),
      });

      const seen = async () => ({
        messages: await rowsOf(
          "SELECT to_jsonb(m) AS row FROM public.support_messages AS m WHERE m.tenant_id = $1",
          [desk.tenant],
        ),
        conversations: await rowsOf(
          "SELECT to_jsonb(c) AS row FROM public.support_conversations AS c WHERE c.tenant_id = $1",
          [desk.tenant],
        ),
        mail: await rowsOf(
          "SELECT to_jsonb(i) AS row FROM public.email_inbound_messages AS i WHERE i.tenant_id = $1",
          [desk.tenant],
        ),
        inbox: await rowsOf(
          "SELECT to_jsonb(i) AS row FROM public.support_inboxes AS i WHERE i.id = $1",
          [desk.inbox],
        ),
      });

      const before = await seen();
      await expect(inboxOf(accepted)).resolves.toMatchObject([
        { inbox: desk.inbox },
      ]);

      await goesLive(await forwards());
      await releaseDueSupportMail(worker);

      await expect(seen()).resolves.toStrictEqual(before);

      const next = await waits({ to: [addressOf(desk.inbox)] });

      await expect(inboxOf(next)).resolves.toMatchObject([
        { inbox: desk.inbox },
      ]);
    });
  },
);
