import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";

import {
  createAnonymousGiverFixture,
  giverStrings,
} from "./anonymous-giver-fixture";
import type {
  AnonymousGiverFixture,
  FixtureGift,
  StaffKind,
  StaffReader,
} from "./anonymous-giver-fixture";
import { collectStrings } from "./fixtures";
import {
  adminDatabase,
  claimsClient,
  dataApiClient,
  describeLive,
  serviceClient,
  userClient,
} from "./live-stack";
import { loadContributionDetailFromSupabase } from "../../../packages/api/src/admin/contribution-operations/operations";
import {
  person,
  worker,
} from "../../unit/acceptance/issue-2681/wp8a-rest1-harness";
import {
  commitment,
  linkInvoice,
} from "../../unit/acceptance/issue-2685/monthly-commitment-fixture";
import { readRowId } from "../../fixtures/pg-results";

import type pg from "pg";
import type { Monthly } from "../../unit/acceptance/issue-2685/monthly-commitment-fixture";

const WITHHELD = { linked: true, commitment: null };

const NOT_LINKED = { linked: false, commitment: null };

const CALENDAR_DATE: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);

const KINDS: StaffKind[] = ["mobilizer", "finance", "admin"];

type GiftName = Exclude<keyof AnonymousGiverFixture["gifts"], "declinedAnon">;

const listedRow = z.looseObject({
  group_id: z.string(),
  donor_id: z.string().nullable(),
  is_anonymous: z.boolean().nullable(),
});

describeLive(
  "AL-2671 FR-113: the Data API answers which monthly commitment a gift came from only to staff who may see its giver",
  (stack) => {
    let db: pg.Client;
    let f: AnonymousGiverFixture;
    let legacyGift: string;

    let monthly: Record<
      Exclude<GiftName, "declined"> | "restrictedWorker",
      Monthly
    >;

    async function monthlyFrom(
      gift: FixtureGift,
      options: { anonymous?: boolean; worker?: string; side?: "A" | "B" } = {},
    ) {
      const side = f.fx[options.side ?? "A"];

      const c = await commitment(db, side, {
        donor: gift.giver.donorId,
        anonymous: options.anonymous,
        worker: options.worker,
        invoice: null,
      });

      await db.query(
        "UPDATE public.donations SET is_recurring=true WHERE id=$1",
        [gift.donationId],
      );
      await linkInvoice(db, side, c, { donation: gift.donationId });

      return c;
    }

    beforeAll(async () => {
      db = await adminDatabase(stack);
      f = await createAnonymousGiverFixture(stack, db);

      monthly = {
        named: await monthlyFrom(f.gifts.named),
        anonPosted: await monthlyFrom(f.gifts.anonPosted),
        anonStaged: await monthlyFrom(f.gifts.anonStaged, { anonymous: true }),
        correctedToAnon: await monthlyFrom(f.gifts.correctedToAnon),
        correctedToNamed: await monthlyFrom(f.gifts.correctedToNamed, {
          anonymous: true,
        }),
        otherOrg: await monthlyFrom(f.gifts.otherOrg, { side: "B" }),
        restrictedWorker: await commitment(db, f.fx.A, {
          donor: f.gifts.named.giver.donorId,
          worker: await worker(db, f.fx.A, "high_risk"),
          invoice: null,
        }),
      };

      legacyGift = readRowId(
        (
          await db.query(
            `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, donation_type, is_recurring, recurring_interval, pledge_id, intake_format)
             VALUES ($1,$2,2500,'usd','completed','recurring',true,'monthly',$3,'legacy_header') RETURNING id`,
            [
              f.fx.A.tenant,
              f.gifts.anonPosted.giver.donorId,
              f.gifts.anonPosted.pledgeId,
            ],
          )
        ).rows[0],
      );
    });

    afterAll(async () => {
      await db?.end();
    });

    const clientOf = (reader: StaffReader) =>
      dataApiClient(stack, reader.token, reader.headers);

    async function read(reader: StaffReader, donation: string) {
      const answer = await clientOf(reader).rpc("staff_gift_commitment", {
        p_donation_id: donation,
      });

      expect(answer.error, reader.kind).toBeNull();

      return answer.data;
    }

    const shown = (c: Monthly) => ({
      linked: true,
      commitment: {
        group_id: c.group,
        status: "active",
        cadence: "monthly",
        amount_cents: 2500,
        currency: "usd",
        labels: ["R1a fund"],
        next_date: CALENDAR_DATE,
        gift_count: 1,
        last_gift_date: CALENDAR_DATE,
      },
    });

    test("finance and the administrator get every commitment of their organization, and other staff only a named one", async () => {
      const anonymous = [
        "anonPosted",
        "anonStaged",
        "correctedToAnon",
        "correctedToNamed",
      ] as const;

      for (const kind of KINDS) {
        await expect(
          read(f.readers[kind], f.gifts.named.donationId),
          kind,
        ).resolves.toEqual(shown(monthly.named));
      }

      for (const name of anonymous) {
        const gift = f.gifts[name];

        for (const kind of ["finance", "admin"] as const) {
          await expect(
            read(f.readers[kind], gift.donationId),
            `${kind} ${name}`,
          ).resolves.toEqual(shown(monthly[name]));
        }

        const answer = await read(f.readers.mobilizer, gift.donationId);
        const strings = [...collectStrings(answer)];

        expect(answer, name).toEqual(WITHHELD);
        expect(
          [monthly[name].group, ...giverStrings(gift.giver)].filter((x) =>
            strings.some((text) => text.includes(x)),
          ),
        ).toEqual([]);
      }
    });

    test("no organization reads another organization's commitment, and a gift without one answers the same", async () => {
      for (const kind of KINDS) {
        for (const donation of [
          f.gifts.otherOrg.donationId,
          f.gifts.declined.donationId,
          legacyGift,
        ]) {
          await expect(read(f.readers[kind], donation), kind).resolves.toEqual(
            NOT_LINKED,
          );
        }
      }

      await expect(read(f.financeB, f.gifts.named.donationId)).resolves.toEqual(
        NOT_LINKED,
      );
      await expect(
        read(f.financeB, f.gifts.otherOrg.donationId),
      ).resolves.toEqual(shown(monthly.otherOrg));

      const borrowed = await dataApiClient(stack, f.financeB.token, {
        ...f.financeB.headers,
        "x-asym-tenant": f.fx.A.tenant,
      }).rpc("staff_gift_commitment", {
        p_donation_id: f.gifts.named.donationId,
      });

      expect(borrowed.data).toBeNull();
      expect(borrowed.error?.code).toBe("42501");
    });

    test("a donor, a missionary, a visitor, the service role and a session without an assignment are refused", async () => {
      const side = f.fx.A;
      const field = await person(db, side, { link: true, worker: true });

      const membership = async (user: string, role: string) =>
        readRowId(
          (
            await db.query(
              `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1,$2,$3::authz.membership_role,true)
               ON CONFLICT DO NOTHING RETURNING id`,
              [user, side.tenant, role],
            )
          ).rows[0] ??
            (
              await db.query(
                "SELECT id FROM authz.memberships WHERE user_id=$1 AND tenant_id=$2",
                [user, side.tenant],
              )
            ).rows[0],
        );

      const giver = z.string().parse(f.gifts.named.giver.login?.id);

      const headersFor = (assignment: string) => ({
        "x-asym-tenant": side.tenant,
        "x-asym-assignment": assignment,
      });

      const callers = {
        donor: await userClient(
          stack,
          db,
          giver,
          headersFor(await membership(giver, "donor")),
        ),
        missionary: await userClient(
          stack,
          db,
          field.user,
          headersFor(await membership(field.user, "missionary")),
        ),
        visitor: claimsClient(stack, { role: "anon" }),
        "service role": serviceClient(stack),
        "finance without an assignment": dataApiClient(
          stack,
          f.readers.finance.token,
        ),
      };

      for (const [name, client] of Object.entries(callers)) {
        const answer = await client.rpc("staff_gift_commitment", {
          p_donation_id: f.gifts.named.donationId,
        });

        expect(answer.data, name).toBeNull();
        expect(answer.error?.code, name).toBe("42501");
      }
    });

    test("a saved choice to hide from missionaries withholds the commitment from other staff, and a restricted giver from everyone", async () => {
      const { donorId, partyId } = f.gifts.named.giver;
      const { donationId } = f.gifts.named;

      const answers = async () => ({
        mobilizer: await read(f.readers.mobilizer, donationId),
        finance: await read(f.readers.finance, donationId),
        admin: await read(f.readers.admin, donationId),
      });

      await db.query(
        `UPDATE public.donors SET giving_preferences='{"defaultAnonymousToRecipient": true}'::jsonb WHERE id=$1`,
        [donorId],
      );

      try {
        await expect(answers()).resolves.toEqual({
          mobilizer: WITHHELD,
          finance: shown(monthly.named),
          admin: shown(monthly.named),
        });
      } finally {
        await db.query(
          "UPDATE public.donors SET giving_preferences='{}'::jsonb WHERE id=$1",
          [donorId],
        );
      }

      await db.query(
        `UPDATE public.parties SET security_level='restricted', security_level_source='manual', public_alias='Private giver' WHERE id=$1`,
        [partyId],
      );

      try {
        await expect(answers()).resolves.toEqual({
          mobilizer: WITHHELD,
          finance: WITHHELD,
          admin: WITHHELD,
        });
      } finally {
        await db.query(
          "UPDATE public.parties SET security_level='standard' WHERE id=$1",
          [partyId],
        );
      }

      await expect(read(f.readers.mobilizer, donationId)).resolves.toEqual(
        shown(monthly.named),
      );
    });

    test("the gift detail shows the commitment, a link without details, or the missing link", async () => {
      const recurringOf = async (kind: StaffKind, donation: string) =>
        (
          await loadContributionDetailFromSupabase({
            sessionClient: clientOf(f.readers[kind]),
            tenantId: f.fx.A.tenant,
            contributionId: donation,
          })
        ).recurring;

      await expect(
        recurringOf("mobilizer", f.gifts.named.donationId),
      ).resolves.toMatchObject({
        isRecurring: true,
        providerRecurrenceWithoutAgreement: false,
        agreement: {
          id: monthly.named.group,
          status: "active",
          frequency: "monthly",
          amountCents: 2500,
          currencyCode: "USD",
          fundName: "R1a fund",
          stripeSubscriptionId: null,
          linkedGiftCount: 1,
        },
      });
      await expect(
        recurringOf("mobilizer", f.gifts.anonStaged.donationId),
      ).resolves.toMatchObject({
        providerRecurrenceWithoutAgreement: false,
        agreement: null,
      });
      await expect(
        recurringOf("finance", f.gifts.anonStaged.donationId),
      ).resolves.toMatchObject({
        providerRecurrenceWithoutAgreement: false,
        agreement: { id: monthly.anonStaged.group },
      });

      await db.query(
        "UPDATE public.recurring_invoices SET donation_id=NULL WHERE donation_id=$1",
        [f.gifts.correctedToAnon.donationId],
      );
      await expect(
        recurringOf("finance", f.gifts.correctedToAnon.donationId),
      ).resolves.toMatchObject({
        providerRecurrenceWithoutAgreement: true,
        agreement: null,
      });
    });

    test("the monthly gift list marks an anonymous commitment only for staff who see its donor", async () => {
      const marks = async (kind: StaffKind) => {
        const answer = await clientOf(f.readers[kind]).rpc(
          "staff_recurring_commitments",
          { p_tenant: f.fx.A.tenant },
        );

        expect(answer.error, kind).toBeNull();
        const rows = z.array(listedRow).parse(answer.data);

        return (["named", "anonStaged"] as const).map((name) => {
          const row = rows.find((x) => x.group_id === monthly[name].group);

          return [row?.donor_id, row?.is_anonymous];
        });
      };

      const named = [f.gifts.named.giver.donorId, false];

      await expect(marks("mobilizer")).resolves.toEqual([named, [null, null]]);

      for (const kind of ["finance", "admin"] as const) {
        await expect(marks(kind)).resolves.toEqual([
          named,
          [f.gifts.anonStaged.giver.donorId, true],
        ]);
      }
    });

    test("a restricted worker is named by the public alias", async () => {
      await db.query(
        "UPDATE public.recurring_invoices SET group_id=$2, leg_id=$3 WHERE donation_id=$1",
        [
          f.gifts.named.donationId,
          monthly.restrictedWorker.group,
          monthly.restrictedWorker.leg,
        ],
      );

      for (const kind of KINDS) {
        await expect(
          read(f.readers[kind], f.gifts.named.donationId),
          kind,
        ).resolves.toMatchObject({
          commitment: {
            group_id: monthly.restrictedWorker.group,
            labels: ["Field partner"],
          },
        });
      }
    });
  },
);
