import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  admit,
  copyOfDatabase,
  copyWithBooksOwner,
} from "../issue-1041/accounting-effects-harness";
import {
  NOTHING,
  RELEASES,
  callReleases,
  included,
  listOf,
  mapFunds,
  release,
  releasing,
  reviewOf,
  settle,
  storedReleases,
} from "../issue-1041/accounting-release-harness";
import {
  askWithProof,
  confirm,
  startedOrg,
} from "../issue-1041/accounting-policy-harness";
import { preparedWorld } from "../issue-1055/fund-mapping-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  feeFund,
  inTx,
  launch,
  pidOf,
  requiredFixture,
  role,
  staff,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import { booksSince } from "./accounting-periods-harness";
import {
  DECISIONS,
  NO_WORDS,
  PLAIN,
  RESTRICTED,
  decide,
  decideWith,
  decision,
  readTerms,
  termsKit,
  termsOf,
  termsParams,
  termsSql,
} from "./donor-terms-harness";

const WORDS = "Clean water\nWells in the north";

const APPLIED = { outcome: "applied" };

const DENIED = { code: "42501" };

const refused = (reason: string) => ({ outcome: "refused", reason });

const answers = (
  restriction: string | null,
  condition: string | null,
  held: string | null,
) => ({ restriction, condition, held });

const OPEN = answers(null, null, null);

const usd = (gifts: number, amount: number) => [
  { currency: "usd", gifts, amount },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a person decides how gifts under a donor's terms are booked",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = termsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    describe("which decision answers for a gift line", () => {
      it("answers for exactly the words of that line, and nothing before a decision", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          const terms = await kit.shownTerms(world, fund);
          const first = await kit.gift(world, [{ fund, amount: 2550 }]);
          await expect(kit.kindOf(first, world.tenant)).resolves.toBe(
            "gift_with_undecided_terms",
          );
          await expect(kit.lineTerms(first, world.tenant)).resolves.toEqual([
            OPEN,
          ]);

          await kit.rows(
            "update public.funds set public_note='Schools in the south' where id=$1",
            [fund],
          );
          const later = await kit.gift(world, [{ fund, amount: 1050 }]);

          const wordless = await kit.gift(world, [{ fund, amount: 730 }], {
            shown: false,
          });

          expect(
            (await decide(db, world, terms, { p_held_as: "agent" })).data,
          ).toMatchObject(APPLIED);
          await expect(kit.lineTerms(first, world.tenant)).resolves.toEqual([
            answers("without_donor_restrictions", "unconditional", "agent"),
          ]);
          await expect(kit.lineTerms(later, world.tenant)).resolves.toEqual([
            OPEN,
          ]);
          await expect(kit.lineTerms(wordless, world.tenant)).resolves.toEqual([
            OPEN,
          ]);
        }));

      it("keeps the same words of two Funds apart, and the same gift's lines", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const one = await kit.fund(world);
          const two = await kit.fund(world);

          const gift = await kit.gift(world, [
            { fund: one, amount: 2550 },
            { fund: two, amount: 1050 },
          ]);

          await decide(db, world, await kit.shownTerms(world, one), {
            p_donor_restriction: RESTRICTED.donor_restriction,
          });
          await expect(kit.lineTerms(gift, world.tenant)).resolves.toEqual([
            answers("with_donor_restrictions", "unconditional", "own"),
            OPEN,
          ]);
          await expect(kit.kindOf(gift, world.tenant)).resolves.toBe(
            "gift_with_undecided_terms",
          );
          await decide(db, world, await kit.shownTerms(world, two));
          await expect(kit.kindOf(gift, world.tenant)).resolves.toBe(
            "books_or_owner_not_recorded",
          );
        }));

      it("never takes the class the organization gave its Fund as an answer", () =>
        inTx(db, async () => {
          const world = await kit.books();

          for (const restriction of ["purpose_restricted", "unrestricted"]) {
            const fund = await kit.fund(world, { restriction });
            const gift = await kit.gift(world, [{ fund, amount: 2550 }]);
            await expect(kit.lineTerms(gift, world.tenant)).resolves.toEqual([
              OPEN,
            ]);
          }
        }));

      it("follows the newest decision, and a change of the Fund's settings changes nothing", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          const terms = await kit.shownTerms(world, fund);
          const gift = await kit.gift(world, [{ fund, amount: 2550 }]);
          await decide(db, world, terms);
          expect(
            (
              await decide(db, world, terms, {
                p_expected_version: 1,
                p_donor_restriction: RESTRICTED.donor_restriction,
              })
            ).data,
          ).toMatchObject({ ...APPLIED, version: 2 });
          await kit.rows(
            "update public.funds set name='Renamed', public_note=null, restriction_class='unrestricted' where id=$1",
            [fund],
          );
          await expect(kit.lineTerms(gift, world.tenant)).resolves.toEqual([
            answers("with_donor_restrictions", "unconditional", "own"),
          ]);
        }));

      it("keeps the answer for a fee-cover line", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fee = await feeFund(db, world);

          const { posted_gift_id: posted } = await kit.approve(
            await kit.stage(world, world.admin, {
              lines: [{ amount: 3900 }, { amount: 100, fund: fee, fee: true }],
            }),
          );

          const shown = await termsOf(db, world);
          expect(shown.sets).toHaveLength(1);
          expect(shown).toMatchObject({
            sets: [{ waiting: usd(1, 3900) }],
            other_waiting: [],
          });

          await decide(db, world, { fund: world.fund, key: NO_WORDS });
          await expect(kit.lineTerms(posted, world.tenant)).resolves.toEqual([
            answers("without_donor_restrictions", "unconditional", "own"),
            answers("not_applicable", null, null),
          ]);
          expect(
            (await decide(db, world, { fund: fee, key: NO_WORDS })).data,
          ).toEqual(refused("terms_not_found"));
        }));

      it("asks only for the books once a gift is decided as conditional or as held for others", () =>
        inTx(db, async () => {
          const world = await kit.books();

          for (const extra of [
            { p_support_condition: "conditional" },
            { p_held_as: "agent" },
          ]) {
            const fund = await kit.fund(world);
            const gift = await kit.gift(world, [{ fund, amount: 2550 }]);
            await decide(db, world, await kit.shownTerms(world, fund), extra);
            await expect(kit.kindOf(gift, world.tenant)).resolves.toBe(
              "books_or_owner_not_recorded",
            );
          }
        }));

      it("lets a gift without saved words wait until somebody decides on that set by itself", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const quiet = await kit.fund(world, { note: null });
          const gift = await kit.gift(world, [{ fund: quiet, amount: 2550 }]);
          await expect(termsOf(db, world)).resolves.toMatchObject({
            sets: [
              {
                fund_id: quiet,
                terms_key: NO_WORDS,
                words: null,
                words_state: "none_saved",
                waiting: usd(1, 2550),
              },
            ],
          });
          await decide(db, world, { fund: quiet, key: NO_WORDS });
          await expect(kit.lineTerms(gift, world.tenant)).resolves.toEqual([
            answers("without_donor_restrictions", "unconditional", "own"),
          ]);

          const other = await kit.fund(world, { name: "Relief", note: null });
          const apart = await kit.gift(world, [{ fund: other, amount: 1050 }]);
          await expect(kit.lineTerms(apart, world.tenant)).resolves.toEqual([
            OPEN,
          ]);
        }));

      it.each([
        [
          "a fund that was a missionary's when the donor gave",
          `jsonb_set(purpose_snapshot,'{identity,fund_kind}','"missionary"')`,
        ],
        [
          "a missionary the donor gave for",
          `jsonb_set(purpose_snapshot,'{identity,missionary_id}','"b0000000-0000-4000-8000-000000000001"')`,
        ],
      ])(
        "keeps a gift with %s waiting, counted by itself, whatever is decided",
        (_, value) =>
          inTx(db, async () => {
            const world = await kit.books();
            const quiet = await kit.fund(world, { note: null });
            await kit.gift(world, [{ fund: quiet, amount: 1050 }]);
            const gift = await kit.gift(world, [{ fund: quiet, amount: 2550 }]);
            await kit.changeLines(gift, value);
            await decide(db, world, { fund: quiet, key: NO_WORDS });
            await expect(kit.lineTerms(gift, world.tenant)).resolves.toEqual([
              OPEN,
            ]);
            await expect(termsOf(db, world)).resolves.toMatchObject({
              sets: [{ terms_key: NO_WORDS, waiting: usd(1, 1050) }],
              other_waiting: usd(1, 2550),
            });
          }),
      );

      it.each([
        [
          "a split that review changed",
          `jsonb_set(purpose_snapshot,'{allocation,state}','"changed_in_review"')`,
        ],
        [
          "a purpose that staff chose",
          `jsonb_set(purpose_snapshot,'{allocation,state}','"chosen_by_staff"')`,
        ],
        ["no saved purpose", "null"],
        [
          "a payment that staff divided",
          `jsonb_set(purpose_snapshot,'{monthly_signup_terms}','{"state":"allocated_by_staff"}')`,
        ],
        [
          "a line of the sign-up that is not known",
          `jsonb_set(purpose_snapshot,'{monthly_signup_terms}','{"state":"line_not_identified"}')`,
        ],
        [
          "a sign-up that was not found",
          `jsonb_set(purpose_snapshot,'{monthly_signup_terms}','{"state":"terms_version_not_found"}')`,
        ],
      ])(
        "takes no answer to the words of a Fund for a gift with %s, and asks for one of its own",
        (_, value) =>
          inTx(db, async () => {
            const world = await kit.books();
            const quiet = await kit.fund(world, { note: null });
            await kit.gift(world, [{ fund: quiet, amount: 1050 }]);
            const gift = await kit.gift(world, [{ fund: quiet, amount: 2550 }]);
            await kit.changeLines(gift, value);
            await decide(db, world, { fund: quiet, key: NO_WORDS });
            await expect(kit.lineTerms(gift, world.tenant)).resolves.toEqual([
              OPEN,
            ]);
            await expect(termsOf(db, world)).resolves.toMatchObject({
              sets: [{ terms_key: NO_WORDS, waiting: usd(1, 1050) }],
              other_waiting: [],
            });
            expect(
              (
                await decide(db, world, {
                  fund: quiet,
                  key: `line:${await kit.lineId(gift, 1)}`,
                })
              ).data,
            ).toMatchObject(APPLIED);
            await expect(kit.lineTerms(gift, world.tenant)).resolves.toEqual([
              answers("without_donor_restrictions", "unconditional", "own"),
            ]);
          }),
      );

      it("takes the words of a monthly gift from its sign-up, also after a rename", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const monthly = monthlyKit(db);
          const fund = await kit.fund(world);
          const terms = await kit.shownTerms(world, fund);

          const pledge = await monthly.signUp(world, [{ fund, cents: 2500 }], {
            fundTerms: [{ fundId: fund, digest: terms.key }],
          });

          await kit.rows("update public.funds set name='Renamed' where id=$1", [
            fund,
          ]);

          const gift = await monthly.post(
            world,
            world.admin,
            await monthly.paid(pledge),
          );

          await expect(termsOf(db, world)).resolves.toMatchObject({
            sets: [
              {
                fund_id: fund,
                fund_name: "Renamed",
                terms_key: terms.key,
                words: WORDS,
                waiting: usd(1, 2500),
              },
            ],
          });
          await decide(db, world, terms);
          await expect(kit.lineTerms(gift, world.tenant)).resolves.toEqual([
            answers("without_donor_restrictions", "unconditional", "own"),
          ]);

          const silent = await monthly.signUp(world, [{ fund, cents: 700 }]);
          await monthly.post(world, world.admin, await monthly.paid(silent));

          const older = await monthly.post(
            world,
            world.admin,
            await monthly.paid(silent),
          );

          await kit.changeLines(
            older,
            `jsonb_set(purpose_snapshot,'{monthly_signup_terms}','{"state":"signup_older_than_record"}')`,
          );
          await expect(termsOf(db, world)).resolves.toMatchObject({
            sets: [
              { terms_key: NO_WORDS, waiting: usd(2, 1400) },
              { terms_key: terms.key },
            ],
            other_waiting: [],
          });
        }));
    });

    describe("what the page reads", () => {
      it("shows each set with its Fund, the words, the gifts that wait and their sum, undecided first", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const alpha = await kit.fund(world, { name: "Alpha" });

          const beta = await kit.fund(world, {
            name: "Beta",
            note: '<b>Roofs</b> & "walls"',
          });

          await kit.gift(world, [{ fund: alpha, amount: 2550 }]);
          await kit.gift(world, [
            { fund: alpha, amount: 1050 },
            { fund: alpha, amount: 101 },
            { fund: beta, amount: 730 },
          ]);
          const terms = await kit.shownTerms(world, alpha);
          await decide(db, world, terms);

          const { data } = await readTerms(db, world);
          expect(data).toMatchObject({
            outcome: "found",
            legal_entity_id: world.entity,
            waiting_since: null,
            sets: [
              {
                fund_id: beta,
                fund_name: "Beta",
                fund_state: "open",
                words: 'Beta\n<b>Roofs</b> & "walls"',
                words_state: "shown",
                waiting: usd(1, 730),
                decisions: [],
              },
              {
                fund_id: alpha,
                terms_key: terms.key,
                words: "Alpha\nWells in the north",
                waiting: usd(2, 3701),
                decisions: [
                  {
                    version: 1,
                    ...PLAIN,
                    reason: "Our accountant read these words.",
                  },
                ],
              },
            ],
            other_waiting: [],
          });
        }));

      it("tells nobody which gift or donor it counts, one gift included", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          const staged = await kit.intake(world, [{ fund, amount: 2550 }]);
          const { posted_gift_id: posted } = await kit.approve(staged);
          await decide(db, world, await kit.shownTerms(world, fund));
          const { data } = await readTerms(db, world);
          const text = JSON.stringify(data);

          for (const secret of [
            posted,
            await kit.lineId(posted, 1),
            staged.donation,
            staged.stageId,
            staged.giver.id,
            staged.giver.email,
            staged.giver.last,
            world.finance.user,
          ]) {
            expect(text).not.toContain(secret);
          }

          expect(text).not.toMatch(/restriction_class|purpose_restricted/u);
        }));

      it("counts no void, written-off, imported or corrected-away money, and none that moved to a missionary", () =>
        inTx(db, async () => {
          const world = await kit.books();
          await kit.directCorrections(world.admin);
          const fund = await kit.fund(world);
          const line = { fund, amount: 2550 };
          await kit.gift(world, [line]);

          for (const kind of ["void", "write_off"]) {
            const undone = await kit.gift(world, [line]);
            await kit.rows(
              `insert into public.posted_gift_entries
                 (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
               values ($1,$2,$3,$4,'usd',$5,-100,$6)`,
              [
                world.tenant,
                undone,
                await kit.lineId(undone, 1),
                world.entity,
                kind,
                randomUUID(),
              ],
            );
          }

          await kit.correct(
            world.admin,
            await kit.gift(world, [line]),
            "amount_correction",
            { amountCents: 1300 },
          );

          const theirs = await kit.fund(world);
          await kit.giveToWorker(theirs, await worker(db, world, "restricted"));

          for (const fundId of [theirs, await kit.fund(world)]) {
            await kit.correct(
              world.admin,
              await kit.gift(world, [line]),
              "fund_correction",
              { fundId },
            );
          }

          await kit.importedGift({ ...world, fund }, [100]);
          const manual = await kit.importedGift({ ...world, fund }, [100]);
          const voided = await kit.gift(world, [line]);
          await kit.rows("set constraints all immediate");
          await kit.rows(
            "alter table public.posted_gifts disable trigger posted_gifts_no_mutate",
          );
          await kit.rows(
            "update public.posted_gifts set posting_kind='manual', recorded_outside_asym=false, receipt_eligibility='eligible', receipt_ineligibility_reason=null where id=$1",
            [manual.id],
          );
          await kit.rows(
            `insert into public.posted_gift_successors
               (tenant_id,posted_gift_id,revision,command_id,command_digest,action,reason,actor_user_id,actor_assignment_id)
             values ($1,$2,1,gen_random_uuid(),decode(repeat('00',32),'hex'),'imported_void','fixture',$3,$4)`,
            [world.tenant, voided, world.admin.user, world.admin.assignment],
          );
          await expect(termsOf(db, world)).resolves.toMatchObject({
            sets: [{ waiting: usd(3, 6400) }],
            other_waiting: [],
          });

          await kit.rows("update platform.environment set kind='production'");
          await expect(termsOf(db, world)).resolves.toMatchObject({
            sets: [],
            other_waiting: [],
          });
        }));

      it("starts counting at the opening date where Core's books have one", () =>
        inTx(db, async () => {
          const world = await preparedWorld(db);
          const fund = await kit.fund(world);
          await kit.gift(world, [{ fund, amount: 2550 }]);

          const waitingFrom = async (from: string | null) => {
            await kit.rows(
              "select set_config('app.current_tenant_id', $1, true)",
              [world.tenant],
            );

            return await kit.rows(
              "select waiting from private.accounting_terms_sets($1,$2,$3)",
              [world.tenant, world.entity, from],
            );
          };

          await expect(waitingFrom(null)).resolves.toEqual([
            { waiting: usd(1, 2550) },
          ]);
          await expect(waitingFrom("9999-01-01")).resolves.toEqual([]);
          const { data } = await readTerms(db, world);
          expect(readText(readRow(data).waiting_since)).toMatch(
            /^\d{4}-\d{2}-\d{2}$/u,
          );
        }));

      it("answers for one legal entity and one organization alone", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const other = await kit.books();
          const theirs = await kit.fund(other);
          await kit.gift(other, [{ fund: theirs, amount: 2550 }]);
          await expect(termsOf(db, world)).resolves.toMatchObject({ sets: [] });
          expect(
            (await readTerms(db, { ...world, entity: other.entity })).data,
          ).toEqual({ outcome: "not_found" });
          expect(
            (
              await decide(
                db,
                { ...world, entity: other.entity },
                await kit.shownTerms(other, theirs),
              )
            ).data,
          ).toEqual({ outcome: "not_found" });
          expect(
            (await decide(db, world, await kit.shownTerms(other, theirs))).data,
          ).toEqual(refused("terms_not_found"));

          await kit.gift(world, [
            { fund: await kit.fund(world), amount: 2550 },
          ]);
          const second = await addEntity(db, world.tenant);
          await kit.rows(
            "select set_config('app.current_tenant_id', $1, true)",
            [world.tenant],
          );

          for (const [entity, sets] of [
            [world.entity, 1],
            [second, 0],
          ] as const) {
            await expect(
              kit.rows(
                "select 1 from private.accounting_terms_sets($1,$2,null)",
                [world.tenant, entity],
              ),
            ).resolves.toHaveLength(sets);
          }

          await expect(
            readTerms(db, { ...world, entity: second }, world.admin),
          ).resolves.toMatchObject({
            data: { outcome: "multi_entity_not_ready" },
          });
          await kit.rows(
            "select set_config('app.current_tenant_id', $1, true)",
            [other.tenant],
          );

          for (const sql of [
            "select * from private.accounting_terms_sets($1,$2,null)",
            "select * from private.accounting_terms_line($1,$2,gen_random_uuid(),'no_words_saved')",
          ]) {
            await expect(
              attempt(db, sql, [world.tenant, world.entity]),
            ).resolves.toMatchObject(DENIED);
          }
        }));

      it("answers setup_not_started before accounting is set up", () =>
        inTx(db, async () => {
          const early = await oneEntityTenant(db);
          const outcome = { outcome: "setup_not_started" };
          expect((await readTerms(db, early)).data).toEqual(outcome);
          expect(
            (
              await decideWith(
                db,
                early.finance,
                decision(early, { fund: randomUUID(), key: NO_WORDS }),
              )
            ).data,
          ).toEqual(outcome);
        }));
    });

    describe("a Fund that became a missionary's", () => {
      it("shows neither the words, the name, the money nor the reason, and takes no decision", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const NAME = "Quiet Worker Family";
          const fund = await kit.fund(world, { name: NAME, note: NAME });
          const undecided = await kit.fund(world, { name: NAME, note: NAME });
          const terms = await kit.shownTerms(world, fund);
          const left = await kit.shownTerms(world, undecided);
          await kit.gift(world, [
            { fund, amount: 2550 },
            { fund: undecided, amount: 1050 },
          ]);
          await decide(db, world, terms, {
            p_reason: `Asked about ${NAME}`,
          });
          const missionary = await worker(db, world, "restricted");
          await kit.giveToWorker(fund, missionary);
          await kit.giveToWorker(undecided, missionary);

          const { data } = await readTerms(db, world);
          expect(data).toMatchObject({
            sets: [
              {
                fund_id: fund,
                fund_name: null,
                fund_state: "missionary",
                words: null,
                words_state: "removed",
                words_kept_back: false,
                waiting: [],
                decisions: [
                  { version: 1, reason: null, reason_kept_back: false },
                ],
              },
            ],
            other_waiting: [],
          });
          expect(JSON.stringify(data)).not.toContain(NAME);

          for (const [set, version] of [
            [terms, 1],
            [left, 0],
          ] as const) {
            expect(
              (
                await decide(db, world, set, {
                  p_expected_version: version,
                  p_held_as: "agent",
                })
              ).data,
            ).toEqual(refused("fund_is_a_missionarys"));
          }
        }));

      it("keeps the words out of the record and the audit row, and never brings back words Giving removed", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          const terms = await kit.shownTerms(world, fund);
          const kept = await kit.gift(world, [{ fund, amount: 2550 }]);
          await decide(db, world, terms);
          const stored = JSON.stringify(await kit.stored(world.tenant));
          const audits = JSON.stringify(await kit.audits(world.tenant));
          expect(stored).toContain(terms.key);
          expect(stored + audits).not.toMatch(/Clean water|Wells/u);
          expect(audits).not.toContain("accountant read");

          const removed = await kit.gift(world, [{ fund, amount: 1050 }]);
          await kit.changeLines(
            removed,
            `jsonb_set(purpose_snapshot,'{donor_terms,text}','null')`,
          );
          await expect(termsOf(db, world)).resolves.toMatchObject({
            sets: [
              { words: null, words_state: "removed", words_kept_back: false },
            ],
          });
          await kit.changeLines(
            kept,
            `jsonb_set(purpose_snapshot,'{donor_terms,text}','null')`,
          );
          expect(
            (
              await decide(db, world, terms, {
                p_expected_version: 1,
                p_held_as: "agent",
              })
            ).data,
          ).toEqual(refused("words_not_shown"));
        }));
    });

    describe("deciding", () => {
      it("keeps who, when, why, the set and the line it was read from, and one audit row", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          const terms = await kit.shownTerms(world, fund);
          const gift = await kit.gift(world, [{ fund, amount: 2550 }]);

          const args = decision(world, terms, {
            p_reason: "  Our board agreed.  ",
          });

          expect(
            (await decideWith(db, world.finance, args)).data,
          ).toMatchObject({
            ...APPLIED,
            tenant_id: world.tenant,
            legal_entity_id: world.entity,
            fund_id: fund,
            terms_key: terms.key,
            version: 1,
          });
          await expect(kit.stored(world.tenant)).resolves.toMatchObject([
            {
              legal_entity_id: world.entity,
              fund_id: fund,
              terms_key: terms.key,
              version: 1,
              replaces_version: 0,
              read_from_line_id: await kit.lineId(gift, 1),
              ...PLAIN,
              reason: "Our board agreed.",
              decided_by: world.finance.user,
              decided_by_assignment_id: world.finance.assignment,
              command_id: args.p_command_id,
            },
          ]);
          await expect(kit.audits(world.tenant)).resolves.toEqual([
            {
              user_id: world.finance.user,
              resource_type: "legal_entity",
              resource_id: world.entity,
              details: {
                assignment_id: world.finance.assignment,
                fund_id: fund,
                terms_key: terms.key,
                version: 1,
                ...PLAIN,
                ends_by: null,
                ends_on: null,
                command_id: args.p_command_id,
                correlation_id: args.p_correlation_id,
              },
            },
          ]);
        }));

      it("works once per command key, and says when a key was used for something else", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          const terms = await kit.shownTerms(world, fund);
          await kit.gift(world, [{ fund, amount: 2550 }]);
          const args = decision(world, terms);
          const { data } = await decideWith(db, world.finance, args);
          await decide(db, world, terms, {
            p_expected_version: 1,
            p_held_as: "agent",
          });
          expect((await decideWith(db, world.finance, args)).data).toEqual({
            ...readRow(data),
            outcome: "exact_replay",
          });

          const used: JsonObject[] = [
            { p_held_as: "agent" },
            { p_donor_restriction: RESTRICTED.donor_restriction },
            { p_support_condition: "conditional" },
            { p_reason: "Another reason." },
            { p_expected_version: 1 },
            { p_terms_key: NO_WORDS },
            { p_fund_id: world.fund },
          ];

          for (const change of used) {
            expect(
              (await decideWith(db, world.finance, { ...args, ...change }))
                .data,
              JSON.stringify(change),
            ).toEqual({ outcome: "semantic_conflict" });
          }

          expect((await decideWith(db, world.admin, args)).data).toEqual({
            outcome: "semantic_conflict",
          });
          await expect(kit.stored(world.tenant)).resolves.toHaveLength(2);
          await expect(kit.audits(world.tenant)).resolves.toHaveLength(2);
        }));

      it("lets Finance decide how to book a gift with no saved words before one arrives", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);

          expect(
            (await decide(db, world, { fund, key: NO_WORDS })).data,
          ).toMatchObject({ ...APPLIED, fund_id: fund, terms_key: NO_WORDS });
          await expect(kit.stored(world.tenant)).resolves.toMatchObject([
            { fund_id: fund, terms_key: NO_WORDS, read_from_line_id: null },
          ]);
        }));

      it("refuses other words, a late version, no change and a reason that is no plain short text, and writes nothing", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          const terms = await kit.shownTerms(world, fund);
          await kit.gift(world, [{ fund, amount: 2550 }]);

          for (const [extra, reason] of [
            [{ p_terms_key: "a".repeat(64) }, "terms_not_found"],
            [
              { p_fund_id: randomUUID(), p_terms_key: NO_WORDS },
              "terms_not_found",
            ],
            [{ p_fund_id: randomUUID() }, "terms_not_found"],
            [{ p_fund_id: world.fund }, "terms_not_found"],
            [{ p_reason: null }, "reason_missing"],
            [{ p_reason: " \t " }, "reason_missing"],
            [{ p_reason: "Two\nlines" }, "reason_not_plain"],
            [{ p_reason: "Bell\u0007" }, "reason_not_plain"],
            [{ p_reason: "x".repeat(501) }, "reason_too_long"],
          ] as const) {
            expect(
              (await decide(db, world, terms, extra)).data,
              JSON.stringify(extra),
            ).toEqual(refused(reason));
          }

          expect(
            (await decide(db, world, terms, { p_expected_version: 1 })).data,
          ).toEqual({ outcome: "stale", version: 0 });
          await expect(kit.stored(world.tenant)).resolves.toEqual([]);
          await expect(kit.audits(world.tenant)).resolves.toEqual([]);

          expect(
            (await decide(db, world, terms, { p_reason: "x".repeat(500) }))
              .data,
          ).toMatchObject(APPLIED);
          expect((await decide(db, world, terms)).data).toEqual({
            outcome: "stale",
            version: 1,
          });
          expect(
            (await decide(db, world, terms, { p_expected_version: 1 })).data,
          ).toEqual(refused("nothing_changed"));
        }));

      it("raises on a missing or unknown argument", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const terms = { fund: world.fund, key: NO_WORDS };

          const wrong: JsonObject[] = [
            { p_fund_id: null },
            { p_terms_key: null },
            { p_terms_key: "none" },
            { p_expected_version: null },
            { p_expected_version: -1 },
            { p_donor_restriction: null },
            { p_donor_restriction: "restricted" },
            { p_support_condition: "maybe" },
            { p_held_as: null },
            { p_command_id: null },
            { p_correlation_id: null },
          ];

          for (const extra of wrong) {
            expect(
              (await decide(db, world, terms, extra)).error,
              JSON.stringify(extra),
            ).toMatchObject({
              code: "22023",
              message: "accounting_donor_terms_invalid",
            });
          }
        }));

      it("lets the people who confirm the rules decide, after a fresh sign-in check, and nobody else", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          const terms = await kit.shownTerms(world, fund);
          await kit.gift(world, [{ fund, amount: 2550 }]);

          for (const kind of ["development", "member_care"] as const) {
            const who = await staff(db, world, kind);
            expect((await readTerms(db, world, who)).error).toMatchObject(
              DENIED,
            );
            expect(
              (await decide(db, world, terms, {}, who)).error,
            ).toMatchObject(DENIED);
          }

          const outsider = (await startedOrg(db)).finance;
          expect(
            (await decide(db, world, terms, {}, outsider)).error,
          ).toMatchObject(DENIED);

          for (const proof of ["missing", "old"] as const) {
            await expect(
              askWithProof(
                db,
                world.finance,
                proof,
                termsSql("decide_accounting_donor_terms"),
                termsParams(
                  "decide_accounting_donor_terms",
                  decision(world, terms),
                ),
              ),
              proof,
            ).resolves.toMatchObject({
              ...DENIED,
              hint: "FRESH_PROOF_REQUIRED",
            });
          }

          await expect(kit.stored(world.tenant)).resolves.toEqual([]);
          expect(
            (await decide(db, world, terms, {}, world.admin)).data,
          ).toMatchObject(APPLIED);
          await expect(
            kit.rows(
              `select p.proname name,
                      array(select m[1] from regexp_matches(p.prosrc, '''(accounting\\.[a-z_]+)''', 'g') m) asked
                 from pg_proc p where p.pronamespace='tenant_guard'::regnamespace
                  and p.proname like '%accounting_donor_terms' order by 1`,
            ),
          ).resolves.toEqual([
            {
              name: "decide_accounting_donor_terms",
              asked: ["accounting.confirm_policy", "accounting.confirm_policy"],
            },
            { name: "read_accounting_donor_terms", asked: ["accounting.view"] },
          ]);
        }));

      it("needs neither confirmed rules nor books in Asym", () =>
        inTx(db, async () => {
          const world = await kit.books({ confirmed: false, ready: false });
          const fund = await kit.fund(world);
          const terms = await kit.shownTerms(world, fund);
          await kit.gift(world, [{ fund, amount: 2550 }]);
          expect((await decide(db, world, terms)).data).toMatchObject(APPLIED);
        }));
    });

    describe("what the database itself refuses", () => {
      it("changes and removes nothing, whoever asks", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          await kit.gift(world, [{ fund, amount: 2550 }]);
          await decide(db, world, await kit.shownTerms(world, fund));

          for (const replica of ["origin", "replica"]) {
            await kit.rows(`set local session_replication_role=${replica}`);

            for (const sql of [
              `update ${DECISIONS} set held_as='agent'`,
              `delete from ${DECISIONS}`,
              `truncate ${DECISIONS}`,
            ]) {
              expect((await attempt(db, sql)).ok, `${replica}: ${sql}`).toBe(
                false,
              );
            }
          }

          await kit.rows("set local session_replication_role=origin");

          for (const who of ["anon", "authenticated", "service_role"]) {
            await expect(
              kit.rows(
                "select has_table_privilege($1, $2, 'select, insert, update, delete, truncate') as held",
                [who, DECISIONS],
              ),
              who,
            ).resolves.toEqual([{ held: false }]);
            await role(db, who);
            await expect(
              attempt(db, `select 1 from ${DECISIONS}`),
              who,
            ).resolves.toMatchObject(DENIED);
          }

          await role(db, null);
        }));

      it("takes no reason with a line break, no copied version and no words in place of a digest", () =>
        inTx(db, async () => {
          const world = await kit.books();
          const fund = await kit.fund(world);
          await kit.gift(world, [{ fund, amount: 2550 }]);
          await decide(db, world, await kit.shownTerms(world, fund));

          for (const [changes, constraint] of [
            [`'{"version":3}'`, "accounting_terms_decisions_lineage_check"],
            [
              `'{"version":2,"replaces_version":1,"reason":"a\\nb"}'`,
              "accounting_terms_decisions_reason_check",
            ],
            [
              `'{"terms_key":"Clean water"}'`,
              "accounting_terms_decisions_key_check",
            ],
          ]) {
            const broken = await attempt(
              db,
              `insert into ${DECISIONS}
                 select r.* from ${DECISIONS} d,
                   jsonb_populate_record(null::${DECISIONS},
                     to_jsonb(d) || jsonb_build_object('command_id', gen_random_uuid()) || ${changes}::jsonb) r`,
            );

            expect(broken.ok).toBe(false);
            expect(broken.message).toContain(requiredFixture(constraint));
          }
        }));

      it("is read by accounting alone, so Giving never notices", async () => {
        const { rows } = await db.query<{ name: string }>(
          `SELECT n.nspname || '.' || p.proname AS name
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE p.prosrc ~ 'accounting_(terms_|line_terms|gift_line_terms|donor_terms)'
            ORDER BY 1`,
        );

        expect(rows.map(({ name }) => name)).toEqual([
          "private.accounting_decisions_unproven",
          "private.accounting_gift_kind",
          "private.accounting_gift_line_terms",
          "private.accounting_goods_and_days_hold",
          "private.accounting_history_gifts",
          "private.accounting_line_decision_key",
          "private.accounting_named_problems",
          "private.accounting_placed_gifts",
          "private.accounting_posted_terms",
          "private.accounting_refund_release_complete",
          "private.accounting_release_complete",
          "private.accounting_report_gaps",
          "private.accounting_terms_line",
          "private.accounting_terms_not_decided",
          "private.accounting_terms_sets",
          "private.accounting_year_record",
          "private.native_decisions_hold",
          "private.native_restriction_ends",
          "private.native_restriction_is_known",
          "public.decide_accounting_donor_terms",
          "public.read_accounting_donor_terms",
          "tenant_guard.decide_accounting_donor_terms",
          "tenant_guard.decide_accounting_placed_gifts",
          "tenant_guard.read_accounting_donor_terms",
          "tenant_guard.read_accounting_placed_gifts",
        ]);

        const { rows: locks } = await db.query<{ source: string }>(
          "SELECT prosrc AS source FROM pg_proc WHERE oid = 'tenant_guard.decide_accounting_donor_terms'::regproc",
        );

        expect(requiredFixture(locks[0]).source).not.toMatch(
          /accounting_(intent|source|books|mapping):|legal_entities|FOR UPDATE/u,
        );
      });
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a decision beside the step into the books",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithBooksOwner>>;
    let db: Client;
    let s1: Client;
    let s2: Client;

    beforeAll(async () => {
      copy = await copyWithBooksOwner();
      db = new Client({ connectionString: copy.url });
      s1 = new Client({ connectionString: copy.url });
      s2 = new Client({ connectionString: copy.url });
      await Promise.all([db.connect(), s1.connect(), s2.connect()]);
    }, 300_000);

    afterAll(async () => {
      await Promise.all([db.end(), s1.end(), s2.end()]);
      await copy.drop();
    }, 60_000);

    const setting = async () => {
      await db.query("BEGIN");
      const kit = termsKit(db);
      const world = await kit.books();
      const fund = await kit.fund(world);
      const terms = await kit.shownTerms(world, fund);
      const gift = await kit.gift(world, [{ fund, amount: 2550 }]);
      await role(db, null);
      await db.query("COMMIT");

      return { world, fund, terms, gift };
    };

    const both = async (run: (pid: number) => Promise<void>) => {
      await Promise.all([s1.query("BEGIN"), s2.query("BEGIN")]);

      try {
        await run(await pidOf(s2));
      } finally {
        await Promise.all([s1.query("ROLLBACK"), s2.query("ROLLBACK")]);
      }
    };

    const restrictionOf = async (gift: string) =>
      (await termsKit(db).linesOf(gift)).map((line) => line.donor_restriction);

    const WAITS = {
      outcome: "waits",
      reason: "gift_with_undecided_terms",
    };

    it("lets the gift into the books by the decision, and a later decision changes nothing there", async () => {
      const { world, terms, gift } = await setting();
      const kit = termsKit(db);
      const work = { ...world, gift, command: randomUUID() };
      await db.query("BEGIN");
      await expect(admit(db, work)).resolves.toMatchObject(WAITS);
      await decide(db, world, terms, {
        p_donor_restriction: RESTRICTED.donor_restriction,
      });
      await expect(admit(db, work)).resolves.toMatchObject(APPLIED);
      const intent = await kit.intentOf(gift);
      const lines = await kit.linesOf(gift);
      await expect(kit.termsUsedOf(gift)).resolves.toEqual([
        { fee: false, named: true, key: terms.key, version: 1 },
      ]);
      await expect(restrictionOf(gift)).resolves.toContain(
        "with_donor_restrictions",
      );
      expect(
        (await decide(db, world, terms, { p_expected_version: 1 })).data,
      ).toMatchObject({ ...APPLIED, version: 2 });
      await expect(kit.intentOf(gift)).resolves.toEqual(intent);
      await expect(kit.linesOf(gift)).resolves.toEqual(lines);
      await expect(admit(db, work)).resolves.toMatchObject({
        outcome: "exact_replay",
      });
      await expect(termsOf(db, world)).resolves.toMatchObject({
        sets: [{ words: WORDS, waiting: [] }],
      });
      await db.query("ROLLBACK");
    });

    it("makes an admission wait for a decision that is being written, and use it", async () => {
      const { world, terms, gift } = await setting();
      await both(async (pid) => {
        expect(
          (
            await decide(s1, world, terms, {
              p_donor_restriction: RESTRICTED.donor_restriction,
            })
          ).data,
        ).toMatchObject(APPLIED);
        const waiting = admit(s2, { ...world, gift });
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject(APPLIED);
        await s2.query("COMMIT");

        await expect(restrictionOf(gift)).resolves.toContain(
          "with_donor_restrictions",
        );
        await expect(termsKit(db).termsUsedOf(gift)).resolves.toEqual([
          { fee: false, named: true, key: terms.key, version: 1 },
        ]);
      });
    });

    it("makes a new decision wait for an admission that came first, which keeps the old one", async () => {
      const { world, terms, gift } = await setting();
      await db.query("BEGIN");
      await decide(db, world, terms);
      await db.query("COMMIT");
      await both(async (pid) => {
        await expect(admit(s1, { ...world, gift })).resolves.toMatchObject(
          APPLIED,
        );

        const waiting = decide(s2, world, terms, {
          p_expected_version: 1,
          p_donor_restriction: RESTRICTED.donor_restriction,
        });

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toMatchObject({ ...APPLIED, version: 2 });
        await s2.query("COMMIT");
        const kept = await restrictionOf(gift);
        expect(kept).toContain("without_donor_restrictions");
        expect(kept).not.toContain("with_donor_restrictions");
      });
    });

    it("lets one of two decisions on one set through, whoever comes first", async () => {
      const { world, terms } = await setting();
      await both(async (pid) => {
        expect((await decide(s1, world, terms)).data).toMatchObject(APPLIED);

        const waiting = decide(
          s2,
          world,
          terms,
          { p_held_as: "agent" },
          world.admin,
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({ outcome: "stale", version: 1 });
        await s2.query("COMMIT");
        await expect(termsKit(db).stored(world.tenant)).resolves.toHaveLength(
          1,
        );
      });
    });

    it("writes one decision when one command arrives twice at once", async () => {
      const { world, terms } = await setting();
      const args = decision(world, terms);
      await both(async (pid) => {
        expect((await decideWith(s1, world.finance, args)).data).toMatchObject(
          APPLIED,
        );
        const waiting = decideWith(s2, world.finance, args);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toMatchObject({
          outcome: "exact_replay",
          version: 1,
        });
        await s2.query("COMMIT");
        await expect(termsKit(db).audits(world.tenant)).resolves.toHaveLength(
          1,
        );
      });
    });

    it("decides beside rules that are being confirmed, one after the other", async () => {
      const { world, terms } = await setting();
      await both(async (pid) => {
        expect(
          (
            await confirm(s1, world, {
              refunds: "separate_reduction_line",
              lost_disputes: "within_contribution_income",
            })
          ).data,
        ).toMatchObject(APPLIED);
        const waiting = decide(s2, world, terms);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toMatchObject(APPLIED);
      });
    });

    it("never makes Giving wait: a gift to the same Fund is posted beside an open decision", async () => {
      const { world, fund, terms } = await setting();
      await both(async () => {
        expect((await decide(s1, world, terms)).data).toMatchObject(APPLIED);
        await s2.query("SET LOCAL lock_timeout = '2s'");

        const gift = await termsKit(s2).gift(world, [{ fund, amount: 1050 }]);

        assert.notEqual(gift, "");
        await s2.query("COMMIT");
      });
    });

    it("refuses to run outside read committed", async () => {
      const { world, terms } = await setting();
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      expect((await decide(db, world, terms)).error).toMatchObject({
        code: "25001",
        message: "read_committed_required",
      });
      await db.query("ROLLBACK");
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1063: a release keeps which decision on the donor's terms it used",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const keptWorld = async () => {
      const kit = termsKit(db);
      const world = await kit.books({ confirmed: false });
      await booksSince(db, 3, world);
      await mapFunds(db, world);
      const fund = await kit.fund(world);
      const terms = await kit.shownTerms(world, fund);
      const gift = await kit.gift(world, [{ fund, amount: 2550 }]);

      return { kit, world, terms, gift };
    };

    const RESTRICTING = {
      p_donor_restriction: RESTRICTED.donor_restriction,
    };

    const reviewedTerms = async (tenant: string) => {
      await role(db, null);

      const { rows } = await db.query<{ terms: unknown }>(
        `SELECT review_content::jsonb -> 'terms' AS terms FROM ${RELEASES} WHERE tenant_id = $1`,
        [tenant],
      );

      return rows.map(({ terms }) => terms);
    };

    it("walks a gift the whole way: posted, waiting, decided, reviewed, released, frozen", () =>
      inTx(db, async () => {
        const { kit, world, terms, gift } = await keptWorld();
        const waiting = await reviewOf(db, world);
        expect(waiting.review_sha256).toBeNull();
        expect(listOf(waiting.gifts)).toMatchObject([
          {
            posted_gift_id: gift,
            state: "waits",
            reason: "gift_with_undecided_terms",
          },
        ]);

        await decide(db, world, terms, RESTRICTING);
        const review = await reviewOf(db, world);
        expect(included(review)).toEqual([gift]);
        const made = await release(db, world, releasing(world, review));
        expect(made).toMatchObject(APPLIED);
        await settle(db);

        const used = [{ fee: false, named: true, key: terms.key, version: 1 }];
        await expect(kit.termsUsedOf(gift)).resolves.toEqual(used);

        const [line] = await kit.postedLines(gift);

        const shown = [
          [
            {
              posted_gift_line_id: line?.id,
              terms_key: terms.key,
              terms_version: 1,
            },
          ],
        ];

        await expect(reviewedTerms(world.tenant)).resolves.toEqual(shown);

        const read = async () =>
          await callReleases(db, world.finance, "read_accounting_release", {
            p_tenant_id: world.tenant,
            p_legal_entity_id: world.entity,
            p_release_id: "release_id" in made ? readText(made.release_id) : "",
          });

        const before = await read();
        expect(before).toMatchObject({ data: { outcome: "found" } });
        const intent = await kit.intentOf(gift);

        expect(
          (await decide(db, world, terms, { p_expected_version: 1 })).data,
        ).toMatchObject({ ...APPLIED, version: 2 });
        await expect(kit.intentOf(gift)).resolves.toEqual(intent);
        await expect(kit.termsUsedOf(gift)).resolves.toEqual(used);
        await expect(reviewedTerms(world.tenant)).resolves.toEqual(shown);
        await expect(read()).resolves.toEqual(before);

        const audits = await kit.rows(
          "select details from public.audit_logs where tenant_id=$1 and action='accounting_release_created'",
          [world.tenant],
        );

        expect(audits).toHaveLength(1);

        for (const answer of [waiting, review, made, before, audits]) {
          const said = JSON.stringify(answer);
          expect(said).not.toContain(terms.key);
          expect(said).not.toContain("terms_key");
          expect(said).not.toContain("terms_version");
        }
      }));

    it("takes no old review after a decision was changed there and back", () =>
      inTx(db, async () => {
        const { kit, world, terms, gift } = await keptWorld();
        await decide(db, world, terms, RESTRICTING);
        const old = await reviewOf(db, world);
        await decide(db, world, terms, { p_expected_version: 1 });
        expect(
          (
            await decide(
              db,
              world,
              terms,
              { ...RESTRICTING, p_expected_version: 2 },
              world.admin,
            )
          ).data,
        ).toMatchObject({ ...APPLIED, version: 3 });

        await expect(
          release(db, world, releasing(world, old)),
        ).resolves.toEqual({ outcome: "stale" });
        await expect(storedReleases(db, world.tenant)).resolves.toEqual(
          NOTHING,
        );

        const fresh = await reviewOf(db, world);
        expect(fresh.recorded).toEqual(old.recorded);
        await expect(
          release(db, world, releasing(world, fresh)),
        ).resolves.toMatchObject(APPLIED);
        await settle(db);
        await expect(kit.termsUsedOf(gift)).resolves.toEqual([
          { fee: false, named: true, key: terms.key, version: 3 },
        ]);
      }));

    it("names no decision on a fee-cover line", () =>
      inTx(db, async () => {
        const { kit, world } = await keptWorld();
        const fee = await feeFund(db, world);

        const { posted_gift_id: gift } = await kit.approve(
          await kit.stage(world, world.admin, {
            lines: [{ amount: 3900 }, { amount: 100, fund: fee, fee: true }],
          }),
        );

        await decide(db, world, { fund: world.fund, key: NO_WORDS });
        const review = await reviewOf(db, world);
        expect(included(review)).toEqual([gift]);
        await expect(
          release(db, world, releasing(world, review)),
        ).resolves.toMatchObject(APPLIED);
        await settle(db);
        await expect(kit.termsUsedOf(gift)).resolves.toEqual([
          { fee: false, named: true, key: NO_WORDS, version: 1 },
          { fee: true, named: true, key: null, version: null },
        ]);
        await expect(reviewedTerms(world.tenant)).resolves.toMatchObject([
          [
            { terms_key: NO_WORDS, terms_version: 1 },
            { terms_key: null, terms_version: null },
          ],
        ]);
      }));

    it("makes a release wait for a decision that is being written, and takes no review from before it", async () => {
      const s1 = new Client({ connectionString: copy.url });
      const s2 = new Client({ connectionString: copy.url });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await db.query("BEGIN");
        const { world, terms, gift } = await keptWorld();
        await decide(db, world, terms, RESTRICTING);
        await role(db, null);
        await db.query("COMMIT");

        await db.query("BEGIN");
        await decide(db, world, terms, { p_expected_version: 1 });
        await role(db, null);
        const old = await reviewOf(db, world);
        await role(db, null);
        await db.query("COMMIT");

        await Promise.all([s1.query("BEGIN"), s2.query("BEGIN")]);
        const pid = await pidOf(s2);

        expect(
          (
            await decide(s1, world, terms, {
              ...RESTRICTING,
              p_expected_version: 2,
            })
          ).data,
        ).toMatchObject({ ...APPLIED, version: 3 });

        const late = release(s2, world, releasing(world, old));
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(late).resolves.toEqual({ outcome: "stale" });

        await expect(
          release(s2, world, releasing(world, await reviewOf(s2, world))),
        ).resolves.toMatchObject(APPLIED);
        await role(s2, null);
        await s2.query("COMMIT");

        await expect(termsKit(db).termsUsedOf(gift)).resolves.toEqual([
          { fee: false, named: true, key: terms.key, version: 3 },
        ]);
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    });
  },
);
