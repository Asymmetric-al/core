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
import { adminDatabase, dataApiClient, describeLive } from "./live-stack";

import type pg from "pg";

const listRow = z.looseObject({
  id: z.string(),
  amount: z.number(),
  donor_id: z.string().nullable(),
  pledge_id: z.string().nullable(),
  pledge_linked: z.boolean(),
  is_anonymous: z.boolean(),
  giver_withheld: z.boolean(),
  intake_first_name: z.string().nullable(),
  intake_last_name: z.string().nullable(),
  intake_email: z.string().nullable(),
});

const filteredRow = z.looseObject({
  id: z.string(),
  amount: z.number(),
  donor_id: z.string().nullable(),
  pledge_id: z.string().nullable(),
});

describeLive(
  "FR-101: the Contributions readers of the Data API withhold an anonymous gift's giver from staff without finance",
  (stack) => {
    let db: pg.Client;
    let f: AnonymousGiverFixture;

    beforeAll(async () => {
      db = await adminDatabase(stack);
      f = await createAnonymousGiverFixture(stack, db);
    });

    afterAll(async () => {
      await db?.end();
    });

    const clientOf = (reader: StaffReader) =>
      dataApiClient(stack, reader.token, reader.headers);

    const anonymous = () => [
      f.gifts.anonPosted,
      f.gifts.anonStaged,
      f.gifts.correctedToAnon,
      f.gifts.declinedAnon,
    ];

    const ownGifts = () => [
      ...anonymous(),
      f.gifts.named,
      f.gifts.declined,
      f.gifts.correctedToNamed,
    ];

    const leaks = (value: unknown, gift: FixtureGift) => {
      const strings = [...collectStrings(value)];

      const needles = [
        ...giverStrings(gift.giver),
        ...(gift.pledgeId ? [gift.pledgeId] : []),
      ];

      return needles.filter((needle) =>
        strings.some((text) => text.includes(needle)),
      );
    };

    async function listed(reader: StaffReader) {
      const answer = await clientOf(reader)
        .rpc("staff_contribution_list", {
          p_donation_ids: ownGifts().map((gift) => gift.donationId),
        })
        .select("*");

      expect(answer.error, `${reader.kind} staff_contribution_list`).toBeNull();

      return z.array(listRow).parse(answer.data);
    }

    async function filtered(reader: StaffReader) {
      const answer = await clientOf(reader)
        .rpc("staff_filtered_contributions", { p_fund_ids: [f.fx.A.fund] })
        .select("*");

      expect(
        answer.error,
        `${reader.kind} staff_filtered_contributions`,
      ).toBeNull();

      return z.array(filteredRow).parse(answer.data);
    }

    const rowOf = <T extends { id: string }>(rows: T[], gift: FixtureGift) => {
      const row = rows.find((candidate) => candidate.id === gift.donationId);

      expect(row, `row for ${gift.giver.first}`).toBeDefined();

      if (row === undefined) {
        throw new Error(`no row for ${gift.giver.first}`);
      }

      return row;
    };

    test("staff without finance get every anonymous gift and its amount from staff_contribution_list, and nothing that names its giver", async () => {
      const rows = await listed(f.readers.mobilizer);

      for (const gift of anonymous()) {
        const row = rowOf(rows, gift);

        expect(leaks(row, gift), gift.giver.first).toEqual([]);
        expect(row).toMatchObject({
          amount: gift.amount,
          donor_id: null,
          pledge_id: null,
          is_anonymous: true,
          giver_withheld: true,
          intake_first_name: null,
          intake_last_name: null,
          intake_email: null,
        });
      }

      expect(f.gifts.anonPosted.pledgeId).not.toBeNull();
      expect(rowOf(rows, f.gifts.anonPosted)).toMatchObject({
        pledge_id: null,
        pledge_linked: true,
      });

      expect(rowOf(rows, f.gifts.named)).toMatchObject({
        donor_id: f.gifts.named.giver.donorId,
        is_anonymous: false,
        giver_withheld: false,
      });

      expect(rowOf(rows, f.gifts.correctedToNamed)).toMatchObject({
        donor_id: f.gifts.correctedToNamed.giver.donorId,
        is_anonymous: false,
        giver_withheld: false,
      });

      expect(rowOf(rows, f.gifts.declined)).toMatchObject({
        donor_id: null,
        is_anonymous: false,
        giver_withheld: false,
        intake_last_name: f.gifts.declined.giver.last,
        intake_email: f.gifts.declined.giver.email,
      });
    });

    test("staff without finance get every anonymous gift and its amount from staff_filtered_contributions, and no donor", async () => {
      const rows = await filtered(f.readers.mobilizer);

      for (const gift of [
        f.gifts.anonPosted,
        f.gifts.anonStaged,
        f.gifts.correctedToAnon,
      ]) {
        const row = rowOf(rows, gift);

        expect(leaks(row, gift), gift.giver.first).toEqual([]);
        expect(row).toMatchObject({
          amount: gift.amount,
          donor_id: null,
          pledge_id: null,
        });
      }

      expect(rowOf(rows, f.gifts.named).donor_id).toBe(
        f.gifts.named.giver.donorId,
      );
    });

    test.each(["finance", "admin"] as const)(
      "%s sees each anonymous gift's giver and that the giver asked for anonymity",
      async (kind: StaffKind) => {
        const reader = f.readers[kind];
        const rows = await listed(reader);
        const filteredRows = await filtered(reader);

        for (const gift of [
          f.gifts.anonPosted,
          f.gifts.anonStaged,
          f.gifts.correctedToAnon,
        ]) {
          expect(rowOf(rows, gift)).toMatchObject({
            amount: gift.amount,
            donor_id: gift.giver.donorId,
            is_anonymous: true,
            giver_withheld: false,
          });
          expect(rowOf(filteredRows, gift).donor_id).toBe(gift.giver.donorId);
        }

        expect(rowOf(rows, f.gifts.anonPosted)).toMatchObject({
          pledge_id: f.gifts.anonPosted.pledgeId,
          pledge_linked: true,
        });
        expect(rowOf(filteredRows, f.gifts.anonPosted).pledge_id).toBe(
          f.gifts.anonPosted.pledgeId,
        );

        expect(rowOf(rows, f.gifts.declinedAnon)).toMatchObject({
          donor_id: null,
          is_anonymous: true,
          giver_withheld: false,
          intake_last_name: f.gifts.declinedAnon.giver.last,
          intake_email: f.gifts.declinedAnon.giver.email,
        });
      },
    );

    test("every reader gets the same gifts and amounts", async () => {
      const money = async (kind: StaffKind) =>
        (await listed(f.readers[kind]))
          .map((row) => `${row.id}:${row.amount}`)
          .toSorted();

      const mobilizer = await money("mobilizer");

      expect(mobilizer).toHaveLength(ownGifts().length);
      await expect(money("finance")).resolves.toEqual(mobilizer);
      await expect(money("admin")).resolves.toEqual(mobilizer);
    });

    test("another organization's finance reads none of these gifts", async () => {
      const rows = await listed(f.financeB);

      expect(rows).toEqual([]);
    });
  },
);
