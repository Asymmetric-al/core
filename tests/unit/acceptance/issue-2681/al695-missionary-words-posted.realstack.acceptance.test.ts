import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  NEW_STATEMENT,
  REASON,
  SAVE_SQL,
  STATEMENT,
  donorTermsOf,
  missionaryWordsKit,
  statementTerms,
} from "./al695-missionary-words-harness";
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
  requiredFixture,
  staff,
  twoSessions,
  worker,
} from "./wp8a-rest2a-harness";
import {
  NAMES,
  NOT_CAPTURED,
  missionGiftsKit,
} from "./al695-mission-gifts-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the words an organization gives everyone who gives toward a missionary (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { kit, withStatement, paidAndPosted } = missionGiftsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it("carries the words to the posted line of a missionary and of a Fund for one, also after a change", () =>
      inTx(db, async () => {
        const w = await withStatement();

        const gifts = [
          await paidAndPosted(w, { missionary: w.ada }),
          await paidAndPosted(w, { fund: w.fundOfBen }),
          await paidAndPosted(w, { missionary: w.ben }, async () => {
            await kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT);
          }),
        ];

        const [first] = gifts;

        for (const { donation, digest, terms } of gifts) {
          expect(digest).toBe(requiredFixture(first).digest);
          expect({ ...terms, evidence: null }).toEqual({
            ...statementTerms(w.A.entity, digest),
            evidence: null,
          });
          expect(terms).toMatchObject({
            evidence: { reference: { donation_id: donation } },
          });
          expect(JSON.stringify(terms)).not.toMatch(NAMES);
        }
      }));

    it("keeps the words and names nobody when the missionary was restricted between the gift and its posting", () =>
      inTx(db, async () => {
        const w = await withStatement();

        const gift = await paidAndPosted(w, { missionary: w.ada }, () =>
          kit.inReplica(
            `update public.parties set security_level='restricted'
              where id=(select party_id from public.missionaries where id=$1)`,
            [w.ada],
          ),
        );

        expect(gift.terms).toMatchObject(
          statementTerms(w.A.entity, gift.digest),
        );
        expect(JSON.stringify(gift.terms)).not.toMatch(NAMES);
      }));

    it("still takes a Fund's own words from the line when the Fund became a missionary's", () =>
      inTx(db, async () => {
        const w = await withStatement();

        const gift = await paidAndPosted(w, { fund: w.water }, () =>
          kit.inReplica(
            "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
            [w.water, w.ben],
          ),
        );

        expect(gift.terms).toMatchObject({
          state: "captured",
          text: null,
          digest: gift.digest,
        });
      }));

    it("doesn't claim the words for a line that staff moved to another Fund", () =>
      inTx(db, async () => {
        const w = await withStatement();

        const gift = await paidAndPosted(w, { missionary: w.ada }, (id) =>
          kit.moveTo(w.admin, id, w.water),
        );

        expect(gift.terms).toMatchObject(NOT_CAPTURED);
        expect(gift.terms).not.toHaveProperty("text");
        const [intake] = await kit.donationTerms(gift.donation);
        expect(donorTermsOf(intake)).toMatchObject(
          statementTerms(w.A.entity, gift.digest),
        );
      }));

    it("posts one signed-in gift to the missionary's Fund and a separate fee after a retry with new words", () =>
      inTx(db, async () => {
        const w = await withStatement();
        const target = { fund: w.fundOfBen };
        const lines = [{ ...target, cents: 10_000 }];

        const options = {
          key: randomUUID(),
          giver: w.giver,
          anonymous: true,
          coverFees: true,
          cardRateBps: 290,
          fundTerms: await kit.shownOn(w.hosts.site, [target]),
        };

        const gift = await kit.signUp(w.A, lines, options);
        const before = await kit.everythingSaved(w.A.tenant);
        await kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT);

        const retry = await kit.enter(w.A, lines, {
          ...options,
          fundTerms: await kit.shownOn(w.hosts.site, [target]),
        });

        expect(outcomeOf(retry.result)).toMatchObject({
          outcome: "replayed",
          group_id: gift.group,
        });
        await expect(kit.everythingSaved(w.A.tenant)).resolves.toEqual(before);

        const donation = await kit.paid(gift);
        const posted = await kit.post(w.A, w.admin, donation);

        const allocations = await kit.rows(
          `select g.id, g.is_anonymous, l.amount::int as cents, l.is_fee_cover as fee,
                  f.is_reserved_fee_cover as reserved, f.id=$3 as chosen
             from public.posted_gifts g
             join public.posted_gift_lines l on l.posted_gift_id=g.id
             join public.funds f on f.id=l.fund_id
             join public.donors d on d.id=g.donor_id
             join public.account_links a on (a.tenant_id,a.party_id)=(d.tenant_id,d.party_id)
            where g.donation_id=$1 and a.user_id=$2 order by l.line_number`,
          [donation, w.giver.user, target.fund],
        );

        const own = { id: posted, is_anonymous: true };
        expect(allocations).toEqual([
          { ...own, cents: 10_000, fee: false, reserved: false, chosen: true },
          { ...own, cents: 330, fee: true, reserved: true, chosen: false },
        ]);
        await expect(kit.entries(posted)).resolves.toEqual([]);
        const digest = requiredFixture(options.fundTerms[0]).digest;
        await expect(kit.signupOnPosted(posted)).resolves.toMatchObject([
          { donor_terms: statementTerms(w.A.entity, digest) },
          { donor_terms: { state: "not_applicable" } },
        ]);
      }));

    it("names the sign-up words on each monthly payment, and a change of amount keeps them after a change", () =>
      inTx(db, async () => {
        const w = await withStatement();

        for (const target of [{ missionary: w.ben }, { fund: w.fundOfBen }]) {
          await kit.saveStatement(w.admin, w.A.entity, STATEMENT);
          const { version } = await kit.savedStatement(w.admin, w.A.entity);
          const shown = await kit.shownOn(w.hosts.site, [target]);

          const gift = await kit.signUp(w.A, [{ ...target, cents: 2500 }], {
            fundTerms: shown,
          });

          const donation = await kit.paid(gift);
          await kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT);
          const effective = await kit.changeAmount(gift, 0, 4000);

          const words = statementTerms(
            w.A.entity,
            requiredFixture(shown[0]).digest,
            { version },
          );

          const [first, second] = (await kit.terms(gift.group)).map(
            donorTermsOf,
          );

          expect(first).toMatchObject(words);
          expect(second).toEqual(first);

          const later = await kit.paid(gift, { start: effective + 86_400 });

          for (const id of [donation, later]) {
            await expect(kit.signupOnIntake(id)).resolves.toMatchObject([
              { state: "found", donor_terms: words },
            ]);

            const posted = await kit.signupOnPosted(
              await kit.post(w.A, w.admin, id),
            );

            expect(posted).toMatchObject([
              { state: "found", donor_terms: words },
            ]);
            expect(JSON.stringify(posted)).not.toMatch(/Rest1 worker/);
          }
        }
      }));

    it.each([
      ["one-time", 0],
      ["monthly", 2],
    ] as const)(
      "waits for a statement that is being saved, and takes no %s gift with the old words after it",
      (_, place) =>
        twoSessions(db, ADMIN_URL ?? "", async (s1, s2, fx, hosts) => {
          const who = await staff(db, fx.A, "admin");
          const ada = await worker(db, fx.A, "standard");
          const giver = await kit.newGiver(fx.A);

          const save = (text: string, version: number) =>
            asCaller(s1, who, SAVE_SQL, [
              fx.A.tenant,
              fx.A.entity,
              text,
              version,
              REASON,
            ]);

          await s1.query("begin");
          outcomeOf(await save(STATEMENT, 0));
          await s1.query("commit");

          const shown = await inTx(db, () =>
            kit.shownOn(hosts.site, [{ missionary: ada }]),
          );

          await s1.query("begin");
          await s2.query("begin");
          outcomeOf(await save(NEW_STATEMENT, 1));
          const pid = await pidOf(s2);

          const gift = missionaryWordsKit(s2).ways[place].give(
            { A: fx.A, hosts, contact: guestContact(), giver },
            { lines: [{ missionary: ada, cents: 2500 }], shown },
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query("commit");
          await expect(gift).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "terms_changed",
          });
          await s2.query("rollback");
        }),
    );
  },
);
