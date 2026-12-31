import { createHash, randomUUID } from "node:crypto";
import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  BEGIN_SQL,
  IN_MIGRATE_JOB,
  attempt,
  beginArgs,
  endClean,
  inTx,
  outcomeOf,
  pay,
  requiredFixture,
  role,
  signedInStep,
  worker,
} from "./wp8a-rest2a-harness";
import {
  NOTE,
  WORDS,
  CLASS_WORDS,
  uuidText,
  savedSnapshot,
  digestsOf,
  checkoutTermsKit,
} from "./al695-checkout-terms-harness";
import type {
  Target,
  CheckoutTermsWorld,
} from "./al695-checkout-terms-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the words a donor saw at checkout (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      kit,
      world,
      fundOf,
      rename,
      savedOn,
      shownOn,
      oneTime,
      donationTerms,
      WAYS,
      given,
      everythingSaved,
      captured,
      notCaptured,
    } = checkoutTermsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it("builds the words from a fund's name and public note, and has none without a note", () =>
      inTx(db, async () => {
        const w = await world();
        const missionary = await worker(db, w.A, "restricted");

        const words = async (target: Target) =>
          (await shownOn(w.hosts.site, [target])).map(({ text }) => text);

        for (const kind of ["organization", "project", "campaign", "other"]) {
          for (const restriction of ["purpose_restricted", "unrestricted"]) {
            const about = `${kind} ${restriction}`;
            await expect(
              words({ fund: await fundOf(w.A, { kind, restriction }) }),
              about,
            ).resolves.toEqual([WORDS]);

            for (const note of [null, " "]) {
              await expect(
                words({ fund: await fundOf(w.A, { kind, restriction, note }) }),
                about,
              ).resolves.toEqual([]);
            }
          }
        }

        await expect(words({ missionary })).resolves.toEqual([]);
        await expect(
          words({
            fund: await fundOf(w.A, {
              name: "Rest1 worker family fund",
              note: "Support Rest1 worker",
              kind: "missionary",
              restriction: "unrestricted",
              missionary,
            }),
          }),
        ).resolves.toEqual([]);
      }));

    it("gives a digest of the words and their reference that anyone can check", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);

        const text = JSON.stringify(WORDS);

        await expect(savedOn(w.hosts.site, [{ fund }])).resolves.toEqual([
          {
            fund_id: fund,
            name: "Clean water",
            text: WORDS,
            reference: {
              kind: "checkout_fund_terms",
              version: 1,
              fund_id: fund,
            },
            digest: createHash("sha256")
              .update(
                `{"text": ${text}, "reference": {"kind": "checkout_fund_terms", "fund_id": "${fund}", "version": 1}}`,
              )
              .digest("hex"),
          },
        ]);
      }));

    it("answers a signed-in checkout with the same words, and an unknown host or another organization's fund with none", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);

        const config = outcomeOf(
          await signedInStep(
            db,
            {
              host: w.hosts.home,
              actor: w.actor,
              lines: [{ fund, amount: 2500 }],
            },
            "config",
            { targets: [{ fund_id: fund }] },
          ),
        );

        const words = await savedOn(w.hosts.site, [{ fund }]);
        expect(config.fund_terms).toEqual(words);
        expect(JSON.stringify(words)).toContain(NOTE);
        expect(JSON.stringify([config, words])).not.toMatch(CLASS_WORDS);

        for (const host of ["unknown.example.test", w.hostsB.site]) {
          await role(db, "service_role");
          await expect(
            attempt(
              db,
              "select public.checkout_shown_terms($1,$2::jsonb,null) as fund_terms",
              [host, JSON.stringify([{ fund_id: fund }])],
            ),
          ).resolves.toMatchObject({
            ok: true,
            rows: [{ fund_terms: null }],
          });
        }
      }));

    it("names a hidden fund to the donor who already started a gift to it, without its words", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const key = randomUUID();
        await given(WAYS[1], w, { lines: [{ fund, cents: 2500 }], key });
        await kit.rows(
          "update public.funds set public_visibility='hidden', public_note='Not for the public' where id=$1",
          [fund],
        );

        const config = outcomeOf(
          await signedInStep(
            db,
            {
              host: w.hosts.home,
              actor: w.actor,
              key,
              lines: [{ fund, amount: 2500 }],
            },
            "config",
            { targets: [{ fund_id: fund }] },
          ),
        );

        expect(config).toMatchObject({
          recipient_name: "Clean water",
          verified_held_key: key,
          fund_terms: [],
        });
      }));

    describe.each(WAYS)("$way", (way) => {
      it("saves exactly the words of each fund when the digests match", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);

          const general = await fundOf(w.A, {
            name: "General fund",
            note: "Where it is needed most",
            restriction: "unrestricted",
          });

          const project = await fundOf(w.A, { kind: "project", note: null });
          const missionary = await worker(db, w.A, "standard");

          const targets = [
            { fund },
            { missionary },
            { fund: general },
            { fund: project },
          ];

          const shown = await shownOn(w.hosts.site, targets);
          expect(shown).toHaveLength(2);

          const gift = await given(way, w, {
            lines: targets.map((target) => ({ ...target, cents: 2500 })),
            shown: digestsOf(shown),
          });

          expect(gift.terms).toMatchObject([
            captured(fund, WORDS, requiredFixture(shown[0]).digest),
            notCaptured,
            captured(
              general,
              "General fund\nWhere it is needed most",
              requiredFixture(shown[1]).digest,
            ),
            notCaptured,
          ]);

          for (const line of [gift.terms[1], gift.terms[3]]) {
            expect(line).not.toHaveProperty("text");
          }
        }));

      it("saves nothing and answers with the new words when a fund changed after the donor saw it", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const other = await fundOf(w.A, { name: "Schools" });
          const targets = [{ fund: other }, { fund }];
          const shown = digestsOf(await shownOn(w.hosts.site, targets));
          await rename(fund);
          const before = await everythingSaved(w.A.tenant);

          const request = {
            lines: targets.map((target) => ({ ...target, cents: 2500 })),
            shown,
            key: randomUUID(),
          };

          await expect(way.give(w, request)).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "terms_changed",
          });
          await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);

          const again = await given(way, w, {
            ...request,
            shown: digestsOf(await shownOn(w.hosts.site, targets)),
          });

          expect(again.outcome).toBe("created");
          expect(again.terms).toMatchObject([
            { state: "captured" },
            {
              state: "captured",
              text: "Clean water and schools\nSchools in the south",
            },
          ]);
        }));

      it("takes a gift from a page that sends no digest, or one for a fund that is not in the gift, as not captured", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const other = await fundOf(w.A, { name: "Schools" });
          const foreign = await fundOf(w.B, { name: "Other organization" });

          const elsewhere = [
            undefined,
            digestsOf(await shownOn(w.hosts.site, [{ fund: other }])),
            digestsOf(await shownOn(w.hostsB.site, [{ fund: foreign }])),
          ];

          for (const shown of elsewhere) {
            const { terms } = await given(way, w, {
              lines: [{ fund, cents: 2500 }],
              shown,
            });

            expect(terms).toMatchObject([notCaptured]);
            expect(terms[0]).not.toHaveProperty("text");
            expect(terms[0]).toHaveProperty("evidence");
          }
        }));

      it("refuses the digest of another fund or of another organization's fund as words the donor did not see here", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const other = await fundOf(w.A, { name: "Schools" });
          const foreign = await fundOf(w.B);

          const [own] = await shownOn(w.hosts.site, [{ fund: other }]);
          const [theirs] = await shownOn(w.hostsB.site, [{ fund: foreign }]);
          const before = await everythingSaved(w.A.tenant);

          for (const terms of [own, theirs]) {
            await expect(
              way.give(w, {
                lines: [{ fund, cents: 2500 }],
                shown: [
                  { fundId: fund, digest: requiredFixture(terms).digest },
                ],
              }),
            ).resolves.toMatchObject({ ok: false, message: "terms_changed" });
          }

          await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
        }));

      it("gives a fund that was closed or hidden in between the same answer as without digests", () =>
        inTx(db, async () => {
          const w = await world();

          for (const change of [
            "is_active=false",
            "public_visibility='hidden'",
          ]) {
            const fund = await fundOf(w.A);
            const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));
            await kit.rows(`update public.funds set ${change} where id=$1`, [
              fund,
            ]);
            const before = await everythingSaved(w.A.tenant);
            const lines = [{ fund, cents: 2500 }];
            const plain = await way.give(w, { lines });
            expect(plain, change).toMatchObject({
              ok: false,
              message: "target_not_found",
            });
            await expect(
              way.give(w, { lines, shown }),
              change,
            ).resolves.toEqual(plain);
            await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
          }
        }));

      it("takes a gift to a worker and to a worker's fund without words, and names no one", () =>
        inTx(db, async () => {
          const w = await world();
          const missionary = await worker(db, w.A, "restricted");

          const fund = await fundOf(w.A, {
            name: "Rest1 worker family fund",
            note: "Support Rest1 worker",
            kind: "missionary",
            restriction: "unrestricted",
            missionary,
          });

          const lines = [
            { missionary, cents: 2500 },
            { fund, cents: 2500 },
          ];

          const gift = await given(way, w, { lines });
          expect(gift.terms).toMatchObject([notCaptured, notCaptured]);
          expect(JSON.stringify(await way.terms(gift.id))).not.toMatch(
            /Rest1 worker/,
          );

          await expect(
            way.give(w, {
              lines,
              shown: [{ fundId: fund, digest: "a".repeat(64) }],
            }),
          ).resolves.toMatchObject({ ok: false, message: "terms_changed" });
        }));

      it("goes on without words when the fund's name is gone", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));
          await kit.inReplica("update public.funds set name=' ' where id=$1", [
            fund,
          ]);
          const lines = [{ fund, cents: 2500 }];
          await expect(shownOn(w.hosts.site, [{ fund }])).resolves.toEqual([]);
          await expect(way.give(w, { lines, shown })).resolves.toMatchObject({
            ok: false,
            message: "terms_changed",
          });
          await expect(given(way, w, { lines })).resolves.toMatchObject({
            terms: [notCaptured],
          });
        }));

      it("answers a repeated request with the same gift and the same saved words, also after a rename", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));

          const request = {
            lines: [{ fund, cents: 2500 }],
            shown,
            key: randomUUID(),
          };

          const first = await given(way, w, request);
          await rename(fund);
          const reloaded = digestsOf(await shownOn(w.hosts.site, [{ fund }]));
          expect(reloaded).not.toEqual(shown);
          const before = await everythingSaved(w.A.tenant);

          for (const again of [shown, reloaded, undefined]) {
            await expect(
              given(way, w, { ...request, shown: again }),
            ).resolves.toEqual({ ...first, outcome: "replayed" });
          }

          await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
          await expect(
            way.give(w, { ...request, lines: [{ fund, cents: 2600 }] }),
          ).resolves.toMatchObject({
            ok: false,
            message: "idempotency_key_reused",
          });
        }));
    });

    it("tells the page every line's new words and nothing else", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const other = await fundOf(w.A, { name: "Schools" });
        const targets = [{ fund: other }, { fund }];
        const shown = digestsOf(await shownOn(w.hosts.site, targets));
        await rename(fund);
        const now = await savedOn(w.hosts.site, targets);
        await role(db, "service_role");
        await db.query("savepoint refused");

        const detail = await db
          .query(
            BEGIN_SQL,
            beginArgs({
              host: w.hosts.site,
              ...oneTime(w, {
                lines: targets.map((target) => ({ ...target, cents: 2500 })),
                shown,
              }),
            }),
          )
          .then(() => null)
          .catch(
            (error: unknown) =>
              z.looseObject({ detail: z.string() }).parse(error).detail,
          );

        await db.query("rollback to savepoint refused");
        expect(JSON.parse(detail ?? "null")).toEqual(now);
      }));

    const paidAndPosted = async (
      w: CheckoutTermsWorld,
      fund: string,
      between?: (donation: string) => Promise<void>,
    ) => {
      const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));

      const { id } = await given(WAYS[0], w, {
        lines: [{ fund, cents: 2500 }],
        shown,
      });

      await pay(db, {
        side: w.A,
        donationId: uuidText.parse(id),
        amount: 2500,
        lines: [{ fund, amount: 2500 }],
        contact: null,
      });
      await between?.(id);
      const posted = await kit.post(w.A, w.admin, id);

      const [value] = await kit.saved(
        "select purpose_snapshot as v from public.posted_gift_lines where posted_gift_id=$1",
        posted,
      );

      const [digest] = shown;

      return {
        donation: id,
        posted,
        digest: requiredFixture(digest).digest,
        terms: savedSnapshot.parse(value).donor_terms,
      };
    };

    it("carries the words to the posted line, also after a rename", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);

        const gift = await paidAndPosted(w, fund, async () => {
          await rename(fund);
        });

        expect(gift.terms).toMatchObject({
          state: "captured",
          text: WORDS,
          digest: gift.digest,
          reference: { kind: "checkout_fund_terms", version: 1, fund_id: fund },
          evidence: { reference: { donation_id: gift.donation } },
        });
      }));

    it("does not claim the donor's words for a line that review moved to another fund", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const other = await fundOf(w.A, { name: "Schools" });

        const gift = await paidAndPosted(w, fund, (donation) =>
          kit.inReplica(
            "update public.staged_gift_allocations set fund_id=$2 where staged_gift_id=(select id from public.staged_gifts where donation_id=$1)",
            [donation, other],
          ),
        );

        expect(gift.terms.state).toBe("not_captured");
        expect(gift.terms).not.toHaveProperty("text");
        await expect(donationTerms(gift.donation)).resolves.toMatchObject([
          { donor_terms: { state: "captured", text: WORDS } },
        ]);
      }));

    it("does not repeat the words on the posted line of a fund that became a restricted worker's", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const missionary = await worker(db, w.A, "restricted");

        const gift = await paidAndPosted(w, fund, () =>
          kit.inReplica(
            "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
            [fund, missionary],
          ),
        );

        expect(gift.terms).toMatchObject({
          state: "captured",
          text: null,
          digest: gift.digest,
        });
      }));

    it("names the sign-up words on each monthly payment, and a change of amount keeps them after a rename", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));

        const gift = await kit.signUp(w.A, [{ fund, cents: 2500 }], {
          fundTerms: shown,
        });

        const donation = await kit.paid(gift);
        await rename(fund);
        const effective = await kit.changeAmount(gift, 0, 4000);
        const [first, second] = await kit.terms(gift.group);
        const signedUp = savedSnapshot.parse(first).donor_terms;
        expect(signedUp).toMatchObject({ state: "captured", text: WORDS });
        expect(savedSnapshot.parse(second).donor_terms).toEqual(signedUp);

        const later = await kit.paid(gift, { start: effective + 86_400 });

        for (const id of [donation, later]) {
          const words = {
            state: "found",
            donor_terms: {
              state: "captured",
              text: WORDS,
              digest: requiredFixture(shown[0]).digest,
            },
          };

          await expect(kit.signupOnIntake(id)).resolves.toMatchObject([words]);
          await expect(donationTerms(id)).resolves.toMatchObject([
            { donor_terms: notCaptured },
          ]);
          await expect(
            kit.signupOnPosted(await kit.post(w.A, w.admin, id)),
          ).resolves.toMatchObject([words]);
        }
      }));

    it("never keeps text that a caller puts on the row itself, and refuses a digest that fits no words", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);

        const { id } = await given(WAYS[0], w, {
          lines: [{ fund, cents: 2500 }],
        });

        const write = async (sent: JsonObject) => {
          await kit.guard(w.A.tenant);

          return await attempt(
            db,
            `insert into public.donation_intake_lines
               (tenant_id,donation_id,legal_entity_id,line_number,fund_id,amount,is_fee_cover,purpose_snapshot)
             select tenant_id,donation_id,legal_entity_id,line_number+$2,fund_id,amount,false,$3::jsonb
               from (select tenant_id,donation_id,legal_entity_id,line_number,fund_id,amount
                       from public.donation_intake_lines where donation_id=$1 order by line_number desc limit 1) l`,
            [id, 1, JSON.stringify(sent)],
          );
        };

        await expect(
          write({ shown_digest: "a".repeat(64) }),
        ).resolves.toMatchObject({
          ok: false,
          code: "22023",
          message: "terms_changed",
        });
        await expect(
          write({ donor_terms: { state: "captured", text: "My own words" } }),
        ).resolves.toMatchObject({ ok: true });

        const lines = await donationTerms(id);
        expect(lines).toHaveLength(2);

        for (const line of lines) {
          expect(line).toMatchObject({ donor_terms: notCaptured });
          expect(JSON.stringify(line)).not.toMatch(/My own words|shown_digest/);
        }
      }));
  },
);
