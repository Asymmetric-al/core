import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  NAMING_STATEMENT,
  NEW_STATEMENT,
  PERSON,
  REASON,
  SAVE_SQL,
  donorTermsOf,
  missionaryWordsKit,
} from "./al695-missionary-words-harness";
import { readText } from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  endClean,
  guestContact,
  inTx,
  outcomeOf,
  pidOf,
  role,
  staff,
  twoSessions,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import { missionGiftsKit } from "./al695-mission-gifts-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the words an organization gives everyone who gives toward a missionary (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { kit } = missionGiftsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const INTAKES = [
      {
        kind: "one-time",
        place: 0,
        table: "public.donations",
        queued:
          "select count(*)::int as queued from public.donation_saga_outbox where donation_id=$1",
      },
      {
        kind: "monthly",
        place: 2,
        table: "public.recurring_groups",
        queued:
          "select count(*)::int as queued from public.recurring_provider_ops where group_id=$1",
      },
    ] as const;

    async function betweenCheckAndLines(
      { place, table, queued }: (typeof INTAKES)[number],
      meanwhile: (
        s1: Client,
        w: { side: Side; admin: Staff; taylor: string },
      ) => Promise<() => Promise<void>>,
    ) {
      return await twoSessions(
        db,
        ADMIN_URL ?? "",
        async (s1, s2, fx, hosts) => {
          const admin = await staff(db, fx.A, "admin");
          const ada = await worker(db, fx.A, "standard");

          const taylor = await addMissionary(db, fx.A, PERSON, {
            alias: "Field partner",
          });

          const giver = await kit.newGiver(fx.A);
          await s1.query("begin");
          outcomeOf(
            await asCaller(s1, admin, SAVE_SQL, [
              fx.A.tenant,
              fx.A.entity,
              NAMING_STATEMENT,
              0,
              REASON,
            ]),
          );
          await s1.query("commit");

          const shown = await inTx(db, () =>
            kit.shownOn(hosts.site, [{ missionary: ada }]),
          );

          await s1.query("begin");
          await s1.query(`lock table ${table} in share mode`);
          await s2.query("begin");
          const intakePid = await pidOf(s2);
          const own = missionaryWordsKit(s2);
          const way = own.ways[place];

          const gift = way.give(
            { A: fx.A, hosts, contact: guestContact(), giver },
            { lines: [{ missionary: ada, cents: 2500 }], shown },
          );

          await expect(blockedBy(db, intakePid)).resolves.toBe(true);

          const afterwards = await meanwhile(s1, {
            side: fx.A,
            admin,
            taylor,
          });

          await s1.query("commit");
          const command = outcomeOf(await gift);
          const id = readText(command[way.id]);
          await role(s2, null);
          const terms = (await way.terms(id)).map(donorTermsOf);
          const { rows } = await s2.query(queued, [id]);
          await s2.query("rollback");
          await afterwards();

          return { outcome: command.outcome, terms, rows };
        },
      );
    }

    const KEPT_AS_CONFIRMED = {
      outcome: "created",
      terms: [{ state: "captured", text: NAMING_STATEMENT }],
      rows: [{ queued: 1 }],
    };

    it.each(INTAKES)(
      "writes the words that a $kind gift was checked with, also when the person they name is withheld before the lines are written",
      async (intake) => {
        await expect(
          betweenCheckAndLines(intake, async (s1, { taylor }) => {
            await s1.query(
              "update public.parties set security_level='restricted' where id=(select party_id from public.missionaries where id=$1)",
              [taylor],
            );

            return () => Promise.resolve();
          }),
        ).resolves.toMatchObject(KEPT_AS_CONFIRMED);
      },
    );

    it.each(INTAKES)(
      "writes the words that a $kind gift was checked with, and lets staff save others only after it",
      async (intake) => {
        const s3 = new Client({ connectionString: ADMIN_URL });
        await s3.connect();

        try {
          await expect(
            betweenCheckAndLines(intake, async (_s1, { side, admin }) => {
              await s3.query("begin");
              const saver = await pidOf(s3);

              const saving = asCaller(s3, admin, SAVE_SQL, [
                side.tenant,
                side.entity,
                NEW_STATEMENT,
                1,
                REASON,
              ]);

              await expect(blockedBy(db, saver)).resolves.toBe(true);

              return async () => {
                outcomeOf(await saving);
                await s3.query("rollback");
              };
            }),
          ).resolves.toMatchObject(KEPT_AS_CONFIRMED);
        } finally {
          await s3.end();
        }
      },
    );
  },
);
