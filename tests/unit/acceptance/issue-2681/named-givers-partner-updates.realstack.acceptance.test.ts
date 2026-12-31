import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { migrationBody } from "../issue-2674/harness";
import { postingKit } from "./donor-giving-posting-harness";
import { readBoolean, readRow, readRowId, readText } from "./postgres-result";
import { expectNoTrace, namedGiversKit } from "./worker-named-givers-fixture";
import type { Supporter, Worker } from "./worker-named-givers-fixture";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  role,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const MIGRATIONS = "supabase/migrations";

async function filesOfTheReaders() {
  const files = await readdir(MIGRATIONS);

  const [up, down, ...others] = files
    .filter((file) => file.endsWith("_al2671_missionary_named_givers.sql"))
    .toSorted();

  assert.isDefined(up);
  assert.isDefined(down);
  expect(others).toEqual([]);

  return {
    up: migrationBody(`${MIGRATIONS}/${up}`),
    down: migrationBody(`${MIGRATIONS}/${down}`),
  };
}

const SHOWN = { defaultAnonymousToRecipient: false };
const NOT_SHOWN = { defaultAnonymousToRecipient: true };

describe.skipIf(!ADMIN_URL)(
  "a missionary decides about partners-only updates for everyone they see by name, and for nobody else (real stack)",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = postingKit(db);
    const givers = namedGiversKit(db, kit);
    const { supporter, give, read, setUpdateAccess } = givers;

    beforeAll(() => db.connect());

    afterAll(async () => {
      vi.unstubAllGlobals();
      await endClean(db);
    });

    async function world() {
      const w = await kit.world();
      await kit.directCorrections(w.admin);
      const owner = await givers.missionaryIn(w.A);

      return {
        ...w,
        owner,
        other: await givers.missionaryIn(w.A),
        ownerInB: await givers.alsoIn(owner, w.B),
      };
    }

    const to = (who: Worker, amount: number) => [
      { amount, missionary: who.worker },
    ];

    const rowOf = async (who: Worker, giver: Supporter) =>
      (await read.partners(who)).donors.find((donor) => donor.id === giver.id);

    async function signInFor(side: Side, giver: Supporter) {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, giver.email],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT $1, $2, donor.party_id, 'invitation' FROM public.donors AS donor WHERE donor.id = $3`,
        [side.tenant, user, giver.id],
      );

      return user;
    }

    async function readsUpdatesOf(user: string, worker: Worker) {
      await role(db, null);

      return readBoolean(
        readRow(
          (
            await db.query(
              `SELECT EXISTS (
                 SELECT 1 FROM private.update_partner_assignments($1, $2, $3)
               ) AS admitted`,
              [worker.tenant, user, worker.worker],
            )
          ).rows[0],
        ).admitted,
      );
    }

    async function removals(worker: Worker, people: readonly Supporter[]) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT donor_id FROM public.follows
          WHERE ministry_assignment_id = $1 AND status = 'removed'
            AND donor_id = ANY ($2::uuid[]) ORDER BY donor_id`,
        [worker.worker, people.map((giver) => giver.id)],
      );

      return rows.map((row) => readText(readRow(row).donor_id));
    }

    async function auditOf(giver: Supporter) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT action FROM public.audit_logs
          WHERE resource_id = $1 AND action LIKE 'ministry_update.partner_%' ORDER BY action`,
        [giver.id],
      );

      return rows.map((row) => readText(readRow(row).action));
    }

    async function command(who: Worker, donorId: string, removed: boolean) {
      const answer = await asCaller(
        db,
        who,
        "SELECT public.set_partner_update_access($1, $2, $3) AS answer",
        [who.tenant, donorId, removed],
      );

      expect(answer.ok, answer.message).toBe(true);

      return readRow(answer.rows[0]).answer;
    }

    async function idsFrom(who: Worker, reader: string, asked: string[]) {
      const answer = await asCaller(
        db,
        who,
        `SELECT * FROM public.${reader}($1::uuid[])`,
        [asked],
      );

      expect(answer.ok, answer.message).toBe(true);

      return answer.rows
        .map(readRow)
        .map((row) => readText(row.id ?? row.donor_id))
        .toSorted();
    }

    async function removedByStaff(giver: Supporter, worker: Worker) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.follows (tenant_id, donor_id, ministry_assignment_id, status)
         SELECT donor.tenant_id, donor.id, $2, 'removed' FROM public.donors AS donor WHERE donor.id = $1`,
        [giver.id, worker.worker],
      );
    }

    async function postedOn(
      side: Side,
      giver: Supporter,
      worker: Worker,
      daysAgo: number,
      anonymous = false,
    ) {
      await role(db, null);
      await db.query(
        `WITH gift AS (
           INSERT INTO public.posted_gifts (tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
             amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, receipt_ineligibility_reason,
             posted_by_mode, is_anonymous)
           VALUES ($1, gen_random_uuid()::text, 'manual', $2, $3, 2500, 0, 'usd', current_date - $5::integer,
             'issuer_tax_id_missing', 'issuer_tax_id_missing', 'human', $6)
           RETURNING id
         )
         INSERT INTO public.posted_gift_lines (tenant_id, posted_gift_id, legal_entity_id, currency, line_number,
           missionary_id, amount, is_fee_cover)
         SELECT $1, gift.id, $3, 'usd', 1, $4, 2500, false FROM gift`,
        [side.tenant, giver.id, side.entity, worker.worker, daysAgo, anonymous],
      );
    }

    async function olderGiftOn(
      side: Side,
      giver: Supporter,
      worker: Worker,
      daysAgo: number,
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.donations
               (tenant_id, donor_id, missionary_id, amount, currency, status, intake_format, gift_date)
             VALUES ($1, $2, $3, 7100, 'usd', 'completed', 'legacy_header', current_date - $4::integer)
             RETURNING id`,
            [side.tenant, giver.id, worker.worker, daysAgo],
          )
        ).rows[0],
      );
    }

    async function dayBefore(daysAgo: number) {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query("SELECT (current_date - $1::integer)::text AS day", [
              daysAgo,
            ])
          ).rows[0],
        ).day,
      );
    }

    it("removes a giver who is nobody's partner, for this missionary only, and lets them back in", () =>
      inTx(db, async () => {
        const { A, admin, owner, other } = await world();
        const giver = await supporter(A, { preferences: NOT_SHOWN });

        const quiet = await supporter(A, {
          partnerOf: owner,
          preferences: NOT_SHOWN,
        });

        for (const person of [giver, quiet]) {
          await give(admin, A, person, [
            ...to(owner, 5000),
            ...to(other, 3000),
          ]);
          const user = await signInFor(A, person);
          await expect(rowOf(owner, person)).resolves.toMatchObject({
            name: `Ada ${person.last}`,
            can_edit: false,
            updates_removed: false,
          });
          await expect(readsUpdatesOf(user, owner)).resolves.toBe(true);

          for (const removed of [true, true]) {
            await expect(
              setUpdateAccess(owner, person.id, removed),
            ).resolves.toEqual({ status: 200, body: { ok: true } });
          }

          await expect(rowOf(owner, person)).resolves.toMatchObject({
            updates_removed: true,
            can_edit: false,
          });
          await expect(rowOf(other, person)).resolves.toMatchObject({
            updates_removed: false,
          });
          await expect(readsUpdatesOf(user, owner)).resolves.toBe(false);
          await expect(readsUpdatesOf(user, other)).resolves.toBe(true);

          await expect(
            setUpdateAccess(owner, person.id, false),
          ).resolves.toMatchObject({ status: 200 });
          await expect(rowOf(owner, person)).resolves.toMatchObject({
            updates_removed: false,
          });
          await expect(readsUpdatesOf(user, owner)).resolves.toBe(true);
          await expect(removals(owner, [person])).resolves.toEqual([]);
          await expect(auditOf(person)).resolves.toEqual([
            "ministry_update.partner_removed",
            "ministry_update.partner_restored",
          ]);
        }
      }));

    it("answers about anyone it does not name as about nobody, and changes nothing", () =>
      inTx(db, async () => {
        const { A, B, admin, adminB, owner, other, ownerInB } = await world();
        const anonymous = await supporter(A, { preferences: SHOWN });
        const restricted = await supporter(A);
        const highRisk = await supporter(A);
        const older = await supporter(A, { preferences: SHOWN });
        const theirs = await supporter(A, { partnerOf: other });
        const foreign = await supporter(B);
        const returned = await supporter(A);
        const stranger = await supporter(A, { preferences: SHOWN });

        const quiet = await supporter(A, {
          partnerOf: owner,
          preferences: NOT_SHOWN,
        });

        await give(admin, A, anonymous, to(owner, 5000), true);
        await give(admin, A, quiet, to(owner, 5000), true);

        for (const giver of [restricted, highRisk]) {
          await give(admin, A, giver, to(owner, 5000));
        }

        await givers.restrict(restricted);
        await givers.restrict(highRisk, "high_risk");
        await olderGiftOn(A, older, owner, 40);
        await give(admin, A, theirs, to(other, 5000));
        await give(adminB, B, foreign, to(ownerInB, 5000));
        const undone = await give(admin, A, returned, to(owner, 5000));
        await kit.event(undone.stage, "refund", "succeeded", 5000);

        const hidden = [
          anonymous,
          restricted,
          highRisk,
          older,
          theirs,
          foreign,
          returned,
          stranger,
          quiet,
        ];

        const nobody = randomUUID();
        const refusal = await setUpdateAccess(owner, nobody, true);
        expect(refusal.status).toBe(404);

        const refusesAll = async () => {
          for (const donorId of [nobody, ...hidden.map((giver) => giver.id)]) {
            for (const removed of [true, false]) {
              await expect(
                command(owner, donorId, removed),
              ).resolves.toBeNull();
              await expect(
                setUpdateAccess(owner, donorId, removed),
              ).resolves.toEqual(refusal);
            }
          }
        };

        await refusesAll();
        await expect(removals(owner, hidden)).resolves.toEqual([]);

        for (const giver of hidden.filter((one) => one !== foreign)) {
          await removedByStaff(giver, owner);
        }

        await refusesAll();
        await expect(removals(owner, hidden)).resolves.toHaveLength(
          hidden.length - 1,
        );

        for (const giver of hidden) {
          await expect(auditOf(giver)).resolves.toEqual([]);
        }

        await expect(
          idsFrom(owner, "missionary_removed_update_readers", [
            nobody,
            ...hidden.map((giver) => giver.id),
          ]),
        ).resolves.toEqual([]);
        await expect(rowOf(owner, quiet)).resolves.toMatchObject({
          name: "Anonymous partner",
          updates_removed: null,
        });

        const unlisted = hidden.filter((giver) => giver !== quiet);
        expectNoTrace(await givers.shown(owner, unlisted), unlisted);
      }));

    it("keeps a removal in force, and out of sight, once the giver can't be named any more", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const corrected = await supporter(A);
        const refunded = await supporter(A);

        const gift = await give(admin, A, corrected, to(owner, 5000));
        const undone = await give(admin, A, refunded, to(owner, 5000));
        const user = await signInFor(A, corrected);

        for (const giver of [corrected, refunded]) {
          await expect(command(owner, giver.id, true)).resolves.toBe(true);
        }

        await expect(
          idsFrom(owner, "missionary_removed_update_readers", [
            corrected.id,
            refunded.id,
          ]),
        ).resolves.toEqual([corrected.id, refunded.id].toSorted());

        await kit.correct(admin, gift.id, "anonymity_correction", {
          anonymous: true,
        });
        await kit.event(undone.stage, "refund", "succeeded", 5000);

        for (const giver of [corrected, refunded]) {
          await expect(rowOf(owner, giver)).resolves.toBeUndefined();
          await expect(command(owner, giver.id, false)).resolves.toBeNull();
        }

        const gone = [corrected, refunded];
        expectNoTrace(await givers.shown(owner, gone), gone);
        await expect(removals(owner, gone)).resolves.toHaveLength(2);
        await expect(readsUpdatesOf(user, owner)).resolves.toBe(false);

        await kit.correct(admin, gift.id, "anonymity_correction", {
          anonymous: false,
        });
        await expect(rowOf(owner, corrected)).resolves.toMatchObject({
          updates_removed: true,
        });
        await expect(command(owner, corrected.id, false)).resolves.toBe(true);
        await expect(readsUpdatesOf(user, owner)).resolves.toBe(true);
      }));

    it("names, lists and lets decide about exactly the same people", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const people: Supporter[] = [];

        for (const partnerOf of [owner, undefined]) {
          for (const preferences of [SHOWN, NOT_SHOWN]) {
            for (const gave of ["by name", "anonymously", "nothing"]) {
              const person = await supporter(A, { partnerOf, preferences });

              if (gave !== "nothing") {
                await give(
                  admin,
                  A,
                  person,
                  to(owner, 2500),
                  gave === "anonymously",
                );
              }

              people.push(person);
            }
          }
        }

        const asked = people.map((person) => person.id);

        const onPartners = (await read.partners(owner)).donors
          .filter((donor) => !donor.is_anonymous)
          .map((donor) => donor.id)
          .toSorted();

        const decided: string[] = [];

        for (const donorId of asked) {
          if ((await command(owner, donorId, true)) === true) {
            decided.push(donorId);
          }
        }

        expect(onPartners).toHaveLength(6);
        expect(decided.toSorted()).toEqual(onPartners);
        await expect(
          idsFrom(owner, "missionary_supporter_names", asked),
        ).resolves.toEqual(onPartners);
        await expect(
          idsFrom(owner, "missionary_removed_update_readers", asked),
        ).resolves.toEqual(onPartners);
      }));

    it("keeps every removal when the readers are taken back, and lets the missionary decide again once they are back", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const giver = await supporter(A);

        const partner = await supporter(A, {
          partnerOf: owner,
          preferences: SHOWN,
        });

        await give(admin, A, giver, to(owner, 5000));
        const user = await signInFor(A, giver);

        for (const person of [giver, partner]) {
          await expect(command(owner, person.id, true)).resolves.toBe(true);
        }

        const asked = [giver.id, partner.id];
        const { up, down } = await filesOfTheReaders();
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await db.query(down);

        await expect(command(owner, giver.id, false)).resolves.toBeNull();
        await expect(command(owner, partner.id, true)).resolves.toBe(true);
        await expect(
          idsFrom(owner, "missionary_removed_update_readers", asked),
        ).resolves.toEqual([partner.id]);
        await expect(removals(owner, [giver, partner])).resolves.toHaveLength(
          2,
        );
        await expect(readsUpdatesOf(user, owner)).resolves.toBe(false);

        await db.query(up);

        await expect(
          idsFrom(owner, "missionary_removed_update_readers", asked),
        ).resolves.toEqual(asked.toSorted());
        await expect(command(owner, giver.id, false)).resolves.toBe(true);
        await expect(readsUpdatesOf(user, owner)).resolves.toBe(true);
      }));

    it("dates the last gift only from gifts that may carry the name", () =>
      inTx(db, async () => {
        const { A, owner } = await world();
        const giver = await supporter(A);

        const quietGiver = await supporter(A, {
          partnerOf: owner,
          preferences: NOT_SHOWN,
        });

        const quiet = await supporter(A, {
          partnerOf: owner,
          preferences: NOT_SHOWN,
        });

        const added = await supporter(A, {
          partnerOf: owner,
          preferences: SHOWN,
        });

        for (const person of [giver, quietGiver, added]) {
          await postedOn(A, person, owner, 60);
        }

        for (const person of [giver, quietGiver, quiet, added]) {
          await postedOn(A, person, owner, 3, true);
          await olderGiftOn(A, person, owner, 20);
        }

        const posted = await dayBefore(60);

        for (const person of [giver, quietGiver]) {
          expect((await rowOf(owner, person))?.last_gift_date).toContain(
            posted,
          );
        }

        await expect(rowOf(owner, added)).resolves.toMatchObject({
          last_gift_date: await dayBefore(20),
        });
        await expect(rowOf(owner, quiet)).resolves.toMatchObject({
          name: "Anonymous partner",
          last_gift_date: null,
        });
      }));
  },
);
