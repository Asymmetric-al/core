import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  actorOf,
  answer,
  attempt,
  CORE_DONOR_NAME,
  donorAssignment,
  existingDonor,
  IN_MIGRATE_JOB,
  inTx,
  role,
  said,
  settledDonor,
  step,
  uniqueEmail,
  world,
} from "./n5-2-signed-in-checkout-harness";
import type { Giver, Side, Website } from "./n5-2-signed-in-checkout-harness";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const ZONE = "give.gifts.example.test";
const HIDDEN = /^[0-9a-f]{32}@donor-login\.invalid$/;

const reservedRow = z.tuple([z.object({ login_address: z.string() })]);

const loginRows = z.array(
  z.object({
    tenant_id: z.string(),
    login_address: z.string(),
    user_id: z.string().nullable(),
  }),
);

const contactRow = z.tuple([
  z.object({ email: z.string(), actor: z.string() }),
]);

const begunRow = z.tuple([
  z.object({ r: z.object({ outcome: z.string(), group_id: z.string() }) }),
]);

interface HiddenGiver extends Giver {
  loginAddress: string;
}

describe.skipIf(!ADMIN_URL)(
  "a gift of a donor whose login has a generated address reaches the donor's own record (AL-2671, FR-59)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function hiddenGiver(
      at: Side,
      { siteId }: Website,
      email = uniqueEmail("hidden"),
    ): Promise<HiddenGiver> {
      await role(db, null);
      await db.query(
        `INSERT INTO private.core_surface_hosts (surface, host, account_zone)
         VALUES ('donor_account', 'donor.gifts.example.test', $1)
         ON CONFLICT (surface) DO UPDATE SET account_zone = excluded.account_zone`,
        [ZONE],
      );
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");

      const { rows } = await db.query(
        "SELECT login_address FROM public.reserve_donor_login($1, $2, NULL)",
        [email, siteId],
      );

      await role(db, null);
      const loginAddress = reservedRow.parse(rows)[0].login_address;
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, loginAddress],
      );

      return {
        user,
        email,
        loginAddress,
        confirmed: true,
        assignments: {
          [at.tenant]: await donorAssignment(db, at.tenant, user),
        },
      };
    }

    async function owns(at: Side, giver: HiddenGiver, address: string) {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT private.own_giving_record($1, $2, $3::jsonb) IS TRUE AS id",
        [
          at.tenant,
          giver.user,
          JSON.stringify({ ...actorOf(giver), email: address }),
        ],
      );

      return z.tuple([z.object({ id: z.boolean() })]).parse(rows)[0].id;
    }

    async function linkTo(giver: HiddenGiver, own: string) {
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT tenant_id, $2, party_id, 'account_claim' FROM public.donors WHERE id = $1`,
        [own, giver.user],
      );
    }

    async function monthlyGift(at: Side, giver: HiddenGiver) {
      const command = recurringCommand(
        CORE_DONOR_NAME,
        {
          key: randomUUID(),
          mode: "signed_in",
          surface: "donor_account",
          cadence: "monthly",
          paymentMethod: "card",
          lines: [{ fundId: at.fund, amountCents: 2500 }],
          coverFees: false,
          isAnonymous: false,
          anchorDate: new Date().toISOString().slice(0, 10),
          contact: {
            email: "typed@example.test",
            firstName: "Own",
            lastName: "Giver",
          },
          challengeToken: "unused",
          fundTerms: [],
        },
        actorOf(giver),
      );

      expect(command.fn).toBe("signed_in_recurring_gift_for_fund");
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");

      const begun = await attempt(
        db,
        "SELECT public.signed_in_recurring_gift_for_fund($1, $2::jsonb) AS r",
        [
          at.fund,
          JSON.stringify("p_req" in command.args && command.args.p_req),
        ],
      );

      await role(db, null);
      expect(said(begun)).toBe("ok");
      const [{ r }] = begunRow.parse(begun.ok ? begun.rows : []);
      expect(r.outcome).toBe("created");

      return r.group_id;
    }

    it("counts the mailbox as the donor's own address, never the generated one", () =>
      inTx(db, async () => {
        const { A, siteA } = await world(db);
        const giver = await hiddenGiver(A, siteA);
        await existingDonor(db, A, { name: "Own", email: giver.email });

        expect(giver.loginAddress).toMatch(HIDDEN);
        await expect(owns(A, giver, giver.email)).resolves.toBe(true);
        await expect(owns(A, giver, giver.loginAddress)).resolves.toBe(false);
      }));

    it("books a single gift on the record that carries the mailbox, and begins none with the generated address", () =>
      inTx(db, async () => {
        const { A, siteA } = await world(db);
        const giver = await hiddenGiver(A, siteA);

        const own = await existingDonor(db, A, {
          name: "Own",
          email: giver.email,
        });

        const lines = [{ fund: A.fund, amount: 2500 }];

        const refused = await step(db, { fund: A.fund }, "begin", {
          actor: { ...actorOf(giver), email: giver.loginAddress },
          lines,
        });

        expect(said(refused)).toMatch(/^42501 /);

        const begun = answer(
          await step(db, { fund: A.fund }, "begin", { giver, lines }),
        );

        await expect(settledDonor(db, A, begun)).resolves.toMatchObject({
          outcome: "applied",
          donor: own,
        });
      }));

    it("begins a monthly gift with the mailbox as the giver's address", () =>
      inTx(db, async () => {
        const { A, siteA } = await world(db);
        const giver = await hiddenGiver(A, siteA);

        const own = await existingDonor(db, A, {
          name: "Own",
          email: giver.email,
        });

        await linkTo(giver, own);
        const group = await monthlyGift(A, giver);

        const { rows } = await db.query(
          "SELECT email, actor_email AS actor FROM public.recurring_intake_contacts WHERE group_id = $1",
          [group],
        );

        expect(contactRow.parse(rows)[0]).toEqual({
          email: giver.email,
          actor: giver.email,
        });
      }));

    it("keeps a donor who gave, once and monthly, until the account is gone, when the auth server marks the login deleted", () =>
      inTx(db, async () => {
        const { A, B, siteA, siteB } = await world(db);
        const giver = await hiddenGiver(A, siteA);
        const elsewhere = await hiddenGiver(B, siteB, giver.email);

        const own = await existingDonor(db, A, {
          name: "Own",
          email: giver.email,
        });

        const lines = [{ fund: A.fund, amount: 2500 }];

        const single = answer(
          await step(db, { fund: A.fund }, "begin", { giver, lines }),
        );

        await settledDonor(db, A, single);
        await linkTo(giver, own);
        await monthlyGift(A, giver);
        await db.query(
          "ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz",
        );

        const markDeleted = async () => {
          await role(db, null);

          return said(
            await attempt(
              db,
              `UPDATE auth.users SET email = $2, email_change = '', deleted_at = now()
                WHERE id = $1`,
              [giver.user, randomUUID()],
            ),
          );
        };

        const logins = async () => {
          const { rows } = await db.query(
            `SELECT tenant_id, login_address, user_id FROM private.donor_logins
              WHERE mailbox = $1 ORDER BY tenant_id = $2 DESC`,
            [giver.email, A.tenant],
          );

          return loginRows.parse(rows);
        };

        const atA = {
          tenant_id: A.tenant,
          login_address: giver.loginAddress,
          user_id: giver.user,
        };

        const atB = {
          tenant_id: B.tenant,
          login_address: elsewhere.loginAddress,
          user_id: elsewhere.user,
        };

        const refused = /^23503.*donor_login_has_an_account/;

        await expect(markDeleted()).resolves.toMatch(refused);
        await expect(logins()).resolves.toEqual([atA, atB]);
        expect(
          answer(await step(db, { fund: A.fund }, "begin", { giver, lines })),
        ).toMatchObject({ outcome: "created" });

        await role(db, null);
        await db.query("SAVEPOINT linked");
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE user_id = $1",
          [giver.user],
        );
        await expect(markDeleted()).resolves.toMatch(refused);
        await db.query("ROLLBACK TO SAVEPOINT linked");

        await db.query("DELETE FROM public.account_links WHERE user_id = $1", [
          giver.user,
        ]);
        await expect(markDeleted()).resolves.toMatch(refused);
        await expect(logins()).resolves.toEqual([atA, atB]);

        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE user_id = $1",
          [giver.user],
        );
        await expect(markDeleted()).resolves.toBe("ok");
        await expect(logins()).resolves.toEqual([atB]);
      }));
  },
);
