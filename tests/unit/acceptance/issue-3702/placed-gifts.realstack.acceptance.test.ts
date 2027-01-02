import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { askWithProof } from "../issue-1041/accounting-policy-harness";
import { giftIn, reviewOf } from "../issue-1041/accounting-release-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  bookedFor,
  dayIn,
  giftOn,
  refunded,
  releaseRefunds,
  stateOf,
  waitsFor,
} from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  line as entryLine,
  posted,
  spending,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  NO_WORDS,
  PLAIN,
  callTerms,
  decide,
  termsKit,
  termsOf,
  termsParams,
  termsSql,
} from "./donor-terms-harness";
import {
  moved,
  movedKey,
  previewTransfer,
  transferOf,
} from "./fund-transfers-harness";
import { assigned, decided, givingOf } from "./missionary-gifts-harness";
import {
  FOR_A_PURPOSE,
  GIFTS_MIGRATION,
  answerWith,
  answered,
  answering,
  kindsOf,
  lineKey,
  linesOf,
  onlyLine,
  placed,
  placedBooks,
  placedIn,
} from "./placed-gifts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { linesFor, postedFor, released, sqlOf } from "./posted-gifts-harness";
import {
  behindTheGuards,
  checkAll,
  confirmCheck,
  faultsIn,
  holdBooks,
} from "./restore-check-harness";
import {
  TERMS_FAULT,
  faultsOf,
  onlyDecision,
  unproven,
} from "./restore-check-terms-harness";
import {
  dueIn,
  heldIn,
  linesOf as entryLinesOf,
  releasedFrom,
  settleAll,
  withoutFinanceAuthority,
} from "./restrictions-harness";

const DAY = dayIn(-1, 12);

const FREE = "without_donor_restrictions";

const WITH = "with_donor_restrictions";

const DENIED = { code: "42501" };

const refusedFor = (reason: string) => ({
  data: { outcome: "refused", reason },
  error: null,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: Finance decides each gift line that staff placed by itself",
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

    const entryFor = async (gift: string) =>
      readText((await postedFor(db, gift))[0]?.id);

    const movedToRelief = async (cents = 10_000, day = DAY) => {
      const { org, relief } = await placedBooks(db);

      const { stage, gift } = await placed(
        db,
        org,
        day,
        [{ amount: cents }],
        [{ amount: cents, fund: relief }],
      );

      return { org, relief, stage, gift, line: await onlyLine(db, gift) };
    };

    const spend = async (org: Books, fund: string, cents: number) =>
      await posted(db, org, {
        entry_date: month(0),
        entry_kind: "ordinary",
        reason: "Tents.",
        reference: null,
        correction: null,
        corrects_entry_id: null,
        lines: spending(
          {
            bank: await accountFor(db, org, "bank"),
            expense: await accountFor(db, org, "expense"),
          },
          fund,
          cents,
        ),
      });

    describe("what a decision says about the money", () => {
      it("books two lines of one gift by their own answers", () =>
        inTx(db, async () => {
          const { org, relief } = await placedBooks(db);

          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount: 10_000 }],
            [{ amount: 6000 }, { amount: 4000, fund: relief }],
          );

          const [general, other] = await linesOf(db, gift);
          await answered(db, org, org.fund, [lineKey(`${general?.id}`)]);
          await answered(
            db,
            org,
            relief,
            [lineKey(`${other?.id}`)],
            FOR_A_PURPOSE,
          );
          await released(db, org);
          await expect(
            entryLinesOf(db, await entryFor(gift)),
          ).resolves.toMatchObject([
            { account_role: "processor_clearing", restriction_key: null },
            { account_role: "processor_clearing", restriction_key: null },
            {
              fund_id: org.fund,
              credit: 6000,
              donor_restriction: FREE,
              restriction_key: null,
            },
            {
              fund_id: relief,
              credit: 4000,
              donor_restriction: WITH,
              restriction_key: lineKey(`${other?.id}`),
            },
          ]);
          await expect(termsKit(db).termsUsedOf(gift)).resolves.toMatchObject([
            { named: true, key: lineKey(`${general?.id}`), version: 1 },
            { named: true, key: lineKey(`${other?.id}`), version: 1 },
          ]);
        }));

      it("holds what the donor restricted, releases it for what was spent, and moves the rest to another Fund", () =>
        inTx(db, async () => {
          const { org, relief, gift, line: placedLine } = await movedToRelief();
          const tents = { fund: relief, key: lineKey(placedLine) };
          await answered(db, org, relief, [tents.key], FOR_A_PURPOSE);
          await released(db, org);
          await expect(heldIn(db, org, tents)).resolves.toMatchObject({
            held: 10_000,
            ends_by: "purpose",
            version: 1,
            first_on: String((await postedFor(db, gift))[0]?.date),
          });

          const cost = await spend(org, relief, 2500);
          await expect(dueIn(db, org, relief)).resolves.toStrictEqual([
            { key: tents.key, entry: cost, cents: 2500, since: month(0) },
          ]);
          await releasedFrom(db, org, tents, [{ entry: cost, cents: 2500 }]);
          await expect(heldIn(db, org, tents)).resolves.toMatchObject({
            held: 7500,
          });

          const bank = await accountFor(db, org, "bank");

          await posted(db, org, {
            entry_date: month(-1),
            entry_kind: "ordinary",
            reason: "Money for tents reached the bank.",
            reference: null,
            correction: null,
            corrects_entry_id: null,
            lines: [
              entryLine(bank, relief, "debit", 10_000),
              entryLine(
                await accountFor(db, org, "other_income"),
                relief,
                "credit",
                10_000,
                { donor_restriction: FREE },
              ),
            ],
          });

          const camp = await placed(
            db,
            org,
            dayIn(-1, 13),
            [{ amount: 700, fund: relief }],
            [{ amount: 700 }],
          );

          const refusing = transferOf({ bank }, tents, org.fund, 7500);
          await expect(
            previewTransfer(db, org, refusing),
          ).resolves.toMatchObject({
            refusals: [{ reason: "fund_terms_differ" }],
          });
          await answered(
            db,
            org,
            org.fund,
            [lineKey(await onlyLine(db, camp.gift))],
            FOR_A_PURPOSE,
          );
          await moved(db, org, refusing);
          await expect(
            heldIn(db, org, { fund: org.fund, key: movedKey(tents) }),
          ).resolves.toMatchObject({ held: 7500, ends_by: "purpose" });
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await holdBooks(db, { tenant: org.tenant });
          await checkAll(db, org);
          await expect(confirmCheck(db, org)).resolves.toMatchObject({
            ended: "passed",
          });
        }));

      it("takes a refund from the restriction that the line filled", () =>
        inTx(db, async () => {
          const { org, relief, stage, gift, line } = await movedToRelief();
          const tents = { fund: relief, key: lineKey(line) };
          await refunded(db, org, { stage }, 10_000, dayIn(-1, 20));
          await expect(stateOf(db, org)).resolves.toStrictEqual(
            waitsFor("gift_not_released"),
          );
          await answered(db, org, relief, [tents.key], FOR_A_PURPOSE);
          await released(db, org);
          await expect(heldIn(db, org, tents)).resolves.toMatchObject({
            held: 10_000,
          });
          await releaseRefunds(db, org);
          await settleAll(db);
          await expect(bookedFor(db, gift)).resolves.toMatchObject([
            {
              event: "refund",
              lines: [
                ["contribution_income", relief, -10_000, WITH],
                ["processor_clearing", relief, 10_000, "not_applicable"],
              ],
            },
          ]);
          await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }));

      const TERMS = "private.accounting_terms_decisions";

      it.each([
        ["is gone", `DELETE FROM ${TERMS} WHERE terms_key = $1`, false],
        [
          "says something else now",
          `UPDATE ${TERMS} SET support_condition = 'conditional' WHERE terms_key = $1`,
          true,
        ],
        [
          "has another number now",
          `UPDATE ${TERMS} SET version = 2, replaces_version = 1 WHERE terms_key = $1`,
          true,
        ],
      ])(
        "misses the decision about a booked line in a restored copy when it %s",
        (_what, change, isThere) =>
          inTx(db, async () => {
            const { org, relief, gift, line } = await movedToRelief();
            await answered(db, org, relief, [lineKey(line)], FOR_A_PURPOSE);
            const decision = await onlyDecision(db, org);
            await released(db, org);
            await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
            await behindTheGuards(db, [TERMS], change, [lineKey(line)]);
            await expect(faultsOf(db, org)).resolves.toStrictEqual({
              entries: [[TERMS_FAULT, await entryFor(gift)]],
              decisions: isThere ? [unproven(decision)] : [],
            });
          }),
      );

      it("finds the decision of a gift whose Fund became a missionary’s before the release", () =>
        inTx(db, async () => {
          const { org, relief } = await placedBooks(db);
          const program = await addFund(db, org, "Field work");
          const ada = await addMissionary(db, org, "Ada Field");

          const { gift } = await giftOn(db, org, DAY, [
            { amount: 5000, fund: relief },
          ]);

          await decided(db, org, relief, NO_WORDS);
          await role(db, null);
          await db.query(
            "UPDATE public.funds SET missionary_id = $2, fund_kind = 'missionary' WHERE id = $1",
            [relief, ada],
          );
          await assigned(db, org, { [ada]: program });
          await released(db, org);
          await expect(linesFor(db, gift)).resolves.toStrictEqual([
            ["processor_clearing", program, "debit", 5000, "not_applicable"],
            ["contribution_income", program, "credit", 5000, FREE],
          ]);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await behindTheGuards(
            db,
            [TERMS],
            `DELETE FROM ${TERMS} WHERE fund_id = $1`,
            [relief],
          );
          await expect(faultsOf(db, org)).resolves.toStrictEqual({
            entries: [[TERMS_FAULT, await entryFor(gift)]],
            decisions: [],
          });
        }));

      it("asks a correction for the decision in the Fund that it names", () =>
        inTx(db, async () => {
          const { org, relief, gift, line } = await movedToRelief();
          await answered(db, org, relief, [lineKey(line)], FOR_A_PURPOSE);
          await released(db, org);

          const toRelief = {
            fund_id: relief,
            missionary_id: null,
            donor_restriction: WITH,
            terms_key: lineKey(line),
            terms_version: 1,
          };

          const holdsFor = async (target: JsonObject) => {
            await role(db, null);

            const { rows } = await db.query(
              `SELECT private.native_decisions_hold(jsonb_populate_record(i, jsonb_build_object(
                        'source_event', 'fund_corrected',
                        'intent_content', jsonb_build_object('terms', NULL, 'correction', $2::jsonb)::text
                      ))) AS holds
                 FROM private.accounting_posting_intents AS i WHERE i.posted_gift_id = $1`,
              [gift, { lines: [{ posted_gift_line_id: line, target }] }],
            );

            return readRow(rows[0]).holds;
          };

          await expect(holdsFor(toRelief)).resolves.toBe(true);

          for (const other of [
            { fund_id: org.fund },
            { terms_key: NO_WORDS },
            { terms_version: 2 },
            { donor_restriction: FREE },
          ]) {
            await expect(holdsFor({ ...toRelief, ...other })).resolves.toBe(
              false,
            );
          }
        }));

      it("changes nothing in Giving", () =>
        inTx(db, async () => {
          const { org, relief, line } = await movedToRelief();
          const before = await givingOf(db, org.tenant);
          await answered(db, org, relief, [lineKey(line)], FOR_A_PURPOSE);
          await released(db, org);
          await expect(givingOf(db, org.tenant)).resolves.toStrictEqual(before);
        }));
    });

    describe("one line, one answer", () => {
      it("keeps the books as they were when the answer changes after the release", () =>
        inTx(db, async () => {
          const { org, relief, gift, line } = await movedToRelief();
          const tents = { fund: relief, key: lineKey(line) };
          await answered(db, org, relief, [tents.key], FOR_A_PURPOSE);
          await released(db, org);
          const before = await entryLinesOf(db, await entryFor(gift));

          await expect(
            answerWith(db, answering(org, relief, [tents.key]), org.finance),
          ).resolves.toStrictEqual({
            data: { outcome: "stale", version: 1 },
            error: null,
          });
          await expect(
            answerWith(
              db,
              answering(
                org,
                relief,
                { keys: [tents.key], version: 1 },
                FOR_A_PURPOSE,
              ),
              org.finance,
            ),
          ).resolves.toStrictEqual(refusedFor("nothing_changed"));
          await expect(
            answered(db, org, relief, { keys: [tents.key], version: 1 }),
          ).resolves.toMatchObject({
            lines: [{ terms_key: tents.key, version: 2 }],
          });

          await expect(
            entryLinesOf(db, await entryFor(gift)),
          ).resolves.toStrictEqual(before);
          await expect(termsKit(db).termsUsedOf(gift)).resolves.toMatchObject([
            { key: tents.key, version: 1 },
          ]);
          await expect(heldIn(db, org, tents)).resolves.toMatchObject({
            held: 10_000,
          });
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await expect(placedIn(db, org, relief)).resolves.toMatchObject([
            {
              terms_key: tents.key,
              waiting: false,
              in_books: true,
              decisions: [
                { version: 2, donor_restriction: FREE },
                { version: 1, donor_restriction: WITH, ends_by: "purpose" },
              ],
            },
          ]);
        }));

      it("answers several lines of one Fund at once, each with a record of its own, and never the same command for another list", () =>
        inTx(db, async () => {
          const kit = termsKit(db);
          const { org, relief } = await placedBooks(db);
          const gifts: { gift: string; line: string }[] = [];

          for (const day of [3, 4, 5]) {
            const { gift } = await placed(
              db,
              org,
              dayIn(-1, day),
              [{ amount: 1000 }],
              [{ amount: 1000, fund: relief }],
            );

            gifts.push({ gift, line: await onlyLine(db, gift) });
          }

          const sorted = gifts.map(({ line }) => line).toSorted();
          const lines = sorted.slice(0, 2);
          const last = `${sorted[2]}`;

          const args = answering(org, relief, lines.map(lineKey));
          const { data } = await answerWith(db, args, org.finance);
          expect(data).toMatchObject({
            outcome: "applied",
            tenant_id: org.tenant,
            legal_entity_id: org.entity,
            fund_id: relief,
            lines: lines.map((id) => ({ terms_key: lineKey(id), version: 1 })),
          });
          const stored = await kit.stored(org.tenant);
          expect(stored).toHaveLength(2);
          expect(
            Object.fromEntries(
              stored.map((row) => [
                readText(row.terms_key),
                [row.read_from_line_id, row.reason],
              ]),
            ),
          ).toStrictEqual(
            Object.fromEntries(
              lines.map((id) => [
                lineKey(id),
                [id, "The donor asked for this by e-mail."],
              ]),
            ),
          );
          await expect(kit.audits(org.tenant)).resolves.toHaveLength(2);
          await expect(kindsOf(db, org)).resolves.toStrictEqual(
            gifts.map(({ gift, line }) =>
              line === last
                ? [gift, "waits", "gift_with_undecided_terms"]
                : [gift, "in", null],
            ),
          );

          await expect(
            answerWith(db, args, org.finance),
          ).resolves.toStrictEqual({
            data: { ...readRow(data), outcome: "exact_replay" },
            error: null,
          });

          const third = lineKey(last);

          for (const other of [
            [lineKey(`${lines[0]}`), third],
            [lineKey(`${lines[0]}`)],
            [lineKey(`${lines[1]}`)],
            [...lines.map(lineKey), third],
            [third],
          ]) {
            await expect(
              answerWith(
                db,
                {
                  ...answering(org, relief, other),
                  p_command_id: args.p_command_id ?? null,
                },
                org.finance,
              ),
            ).resolves.toStrictEqual({
              data: { outcome: "semantic_conflict" },
              error: null,
            });
          }

          await expect(kit.stored(org.tenant)).resolves.toHaveLength(2);
        }));

      it("calls any other list under the same command a conflict, whatever its other lines would answer", () =>
        inTx(db, async () => {
          const { org, relief } = await placedBooks(db);

          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount: 15_000 }],
            Array.from({ length: 5 }, () => ({ amount: 3000, fund: relief })),
          );

          const lines = (await linesOf(db, gift)).map(({ id }) => lineKey(id));

          const [early = "", one = "", two = "", three = "", four = ""] =
            lines.toSorted();

          const asked = (key: string, version = 0) => ({
            terms_key: key,
            expected_version: version,
          });

          const [first, second, third] = [asked(one), asked(two), asked(three)];

          const args = {
            ...answering(org, relief, []),
            p_lines: [first, second],
          };

          const saved = await answerWith(db, args, org.finance);
          expect(saved.data).toMatchObject({ outcome: "applied" });
          await answered(db, org, relief, [early, three]);
          const unknown = "line:ffffffff-ffff-4fff-8fff-ffffffffffff";

          for (const [name, list] of Object.entries({
            "an extra line that was decided meanwhile": [first, second, third],
            "an extra line that says the same already": [
              first,
              second,
              asked(three, 1),
            ],
            "an extra line that nobody has": [first, second, asked(unknown)],
            "another second line that was decided meanwhile": [first, third],
            "another first line that was decided meanwhile": [
              asked(early),
              first,
              second,
            ],
            "another version of a line": [first, asked(two, 1)],
            "two extra lines, of which one could be decided": [
              first,
              second,
              third,
              asked(four),
            ],
          })) {
            await expect(
              answerWith(db, { ...args, p_lines: list }, org.finance),
              name,
            ).resolves.toStrictEqual({
              data: { outcome: "semantic_conflict" },
              error: null,
            });
          }

          await expect(
            answerWith(db, { ...args, p_lines: [second, first] }, org.finance),
          ).resolves.toStrictEqual({
            data: { ...readRow(saved.data), outcome: "exact_replay" },
            error: null,
          });
          await expect(termsKit(db).stored(org.tenant)).resolves.toHaveLength(
            4,
          );
        }));

      it("decides all the lines it was asked about or none", () =>
        inTx(db, async () => {
          const kit = termsKit(db);
          const { org, relief } = await placedBooks(db);

          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount: 10_000 }],
            [
              { amount: 6000, fund: relief },
              { amount: 3000, fund: relief },
              { amount: 1000 },
            ],
          );

          const [first, second, general] = (await linesOf(db, gift)).map(
            ({ id }) => lineKey(id),
          );

          await answered(db, org, relief, [`${first}`]);

          for (const [keys, outcome] of [
            [[`${first}`, `${second}`], { outcome: "stale", version: 1 }],
            [
              [`${second}`, `${general}`],
              { outcome: "refused", reason: "terms_not_found" },
            ],
            [
              [`${second}`, lineKey(randomUUID())],
              { outcome: "refused", reason: "terms_not_found" },
            ],
          ] as const) {
            await expect(
              answerWith(db, answering(org, relief, [...keys]), org.finance),
            ).resolves.toStrictEqual({ data: outcome, error: null });
          }

          await expect(kit.stored(org.tenant)).resolves.toHaveLength(1);
          await expect(kit.audits(org.tenant)).resolves.toHaveLength(1);
        }));

      it("raises on lines that are no list of 1 to 100 different line keys with their versions", () =>
        inTx(db, async () => {
          const { org, relief, line } = await movedToRelief();
          const one = { terms_key: lineKey(line), expected_version: 0 };

          const wrong: JsonObject[] = [
            { p_lines: null },
            { p_lines: {} },
            { p_lines: [] },
            { p_lines: [one, one] },
            { p_lines: [lineKey(line)] },
            { p_lines: [{ ...one, version: 1 }] },
            { p_lines: [{ terms_key: one.terms_key }] },
            { p_lines: [{ ...one, expected_version: "0" }] },
            { p_lines: [{ ...one, expected_version: -1 }] },
            { p_lines: [{ ...one, expected_version: 0.5 }] },
            { p_lines: [{ ...one, terms_key: NO_WORDS }] },
            { p_lines: [{ ...one, terms_key: "a".repeat(64) }] },
            { p_lines: [{ ...one, terms_key: `line:${"-".repeat(36)}` }] },
            { p_lines: [{ ...one, terms_key: `${one.terms_key}\n` }] },
            {
              p_lines: Array.from({ length: 101 }, () => ({
                ...one,
                terms_key: lineKey(randomUUID()),
              })),
            },
            { p_command_id: null },
            { p_correlation_id: null },
            { p_fund_id: null },
            { p_held_as: "nobody" },
          ];

          for (const extra of wrong) {
            await expect(
              answerWith(
                db,
                { ...answering(org, relief, [one.terms_key]), ...extra },
                org.finance,
              ),
              JSON.stringify(extra).slice(0, 200),
            ).resolves.toMatchObject({
              error: {
                code: "22023",
                message: "accounting_donor_terms_invalid",
              },
            });
          }

          for (const extra of [
            { p_skip: -1 },
            { p_skip: null },
            { p_toward_missionaries: null },
          ]) {
            await expect(
              callTerms(db, org.finance, "read_accounting_placed_gifts", {
                p_tenant_id: org.tenant,
                p_legal_entity_id: org.entity,
                p_fund_id: null,
                p_toward_missionaries: false,
                p_skip: 0,
                ...extra,
              }),
            ).resolves.toMatchObject({ error: { code: "22023" } });
          }

          await expect(termsKit(db).stored(org.tenant)).resolves.toHaveLength(
            0,
          );
        }));

      it("asks for a reason in one plain line, as every decision does", () =>
        inTx(db, async () => {
          const { org, relief, line } = await movedToRelief();

          for (const [reason, refusal] of [
            [null, "reason_missing"],
            ["Two\nlines", "reason_not_plain"],
            ["x".repeat(501), "reason_too_long"],
          ] as const) {
            await expect(
              answerWith(
                db,
                {
                  ...answering(org, relief, [lineKey(line)]),
                  p_reason: reason,
                },
                org.finance,
              ),
            ).resolves.toStrictEqual(refusedFor(refusal));
          }
        }));
    });

    describe("whose question it is", () => {
      it("takes no answer from somebody without the right or without a fresh sign-in check", () =>
        inTx(db, async () => {
          const { org, relief, line } = await movedToRelief();
          const args = answering(org, relief, [lineKey(line)]);

          const reading = {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_fund_id: relief,
            p_toward_missionaries: false,
            p_skip: 0,
          };

          for (const kind of ["development", "member_care"] as const) {
            const who = await staff(db, org, kind);
            await expect(answerWith(db, args, who)).resolves.toMatchObject({
              error: DENIED,
            });
            await expect(
              callTerms(db, who, "read_accounting_placed_gifts", reading),
            ).resolves.toMatchObject({ error: DENIED });
          }

          for (const proof of ["missing", "old"] as const) {
            await expect(
              askWithProof(
                db,
                org.finance,
                proof,
                termsSql("decide_accounting_placed_gifts"),
                termsParams("decide_accounting_placed_gifts", args),
              ),
              proof,
            ).resolves.toMatchObject({
              ...DENIED,
              hint: "FRESH_PROOF_REQUIRED",
            });
          }

          await withoutFinanceAuthority(db);
          await expect(
            answerWith(db, args, org.finance),
          ).resolves.toMatchObject({ error: DENIED });
          await expect(
            callTerms(db, org.finance, "read_accounting_placed_gifts", reading),
          ).resolves.toMatchObject({
            data: { outcome: "found", lines: [{ terms_key: lineKey(line) }] },
          });
          await expect(termsKit(db).stored(org.tenant)).resolves.toHaveLength(
            0,
          );
        }));

      it("finds no line of another organization, in no Fund of its own and in none of theirs", () =>
        inTx(db, async () => {
          const theirs = await movedToRelief();
          const { org, relief } = await placedBooks(db);
          const key = lineKey(theirs.line);

          for (const fund of [relief, org.fund, theirs.relief]) {
            await expect(
              answerWith(db, answering(org, fund, [key]), org.finance),
            ).resolves.toStrictEqual(refusedFor("terms_not_found"));
          }

          await expect(
            answerWith(
              db,
              answering(theirs.org, theirs.relief, [key]),
              org.finance,
            ),
          ).resolves.toMatchObject({ error: DENIED });
          await expect(placedIn(db, org, theirs.relief)).resolves.toStrictEqual(
            [],
          );
          await expect(
            callTerms(db, org.finance, "read_accounting_placed_gifts", {
              p_tenant_id: org.tenant,
              p_legal_entity_id: theirs.org.entity,
              p_fund_id: null,
              p_toward_missionaries: false,
              p_skip: 0,
            }),
          ).resolves.not.toMatchObject({ data: { outcome: "found" } });
        }));

      it("finds a line for its own Legal Entity alone", () =>
        inTx(db, async () => {
          const { org, relief, line } = await movedToRelief();
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          const foundFor = async (entity: string) => {
            const { rows } = await db.query(
              "SELECT line_id FROM private.accounting_terms_line($1, $2, $3, $4)",
              [org.tenant, entity, relief, lineKey(line)],
            );

            return readRow(rows[0]).line_id;
          };

          await expect(foundFor(org.entity)).resolves.toBe(line);
          await expect(foundFor(randomUUID())).resolves.toBeNull();
        }));

      it("keeps a line that staff placed apart from the words of its Fund, and the other way round", () =>
        inTx(db, async () => {
          const { org, relief, gift, line } = await movedToRelief();
          const kit = termsKit(db);

          const plain = await kit.gift(org, [{ fund: relief, amount: 700 }], {
            shown: false,
          });

          await expect(termsOf(db, org)).resolves.toMatchObject({
            sets: [
              { fund_id: relief, terms_key: NO_WORDS, waiting: [{ gifts: 1 }] },
            ],
            other_waiting: [],
          });
          await decided(db, org, relief, NO_WORDS);
          await expect(kit.kindOf(gift, org.tenant)).resolves.toBe(
            "gift_with_undecided_terms",
          );
          await expect(kit.kindOf(plain, org.tenant)).resolves.toBe(
            "gift_posted",
          );

          await expect(
            decide(db, org, {
              fund: relief,
              key: lineKey(await onlyLine(db, plain)),
            }),
          ).resolves.toMatchObject(refusedFor("terms_not_found"));
          await expect(
            decide(db, org, { fund: relief, key: `missionary:line:${line}` }),
          ).resolves.toMatchObject(refusedFor("terms_not_found"));
          await expect(
            decide(db, org, { fund: relief, key: lineKey(line) }),
          ).resolves.toMatchObject({ data: { outcome: "applied" } });
          await expect(kit.kindOf(gift, org.tenant)).resolves.toBe(
            "gift_posted",
          );
        }));

      it("makes a review from before the answer too old to release", () =>
        inTx(db, async () => {
          const { org, relief, line } = await movedToRelief();
          await answered(db, org, relief, [lineKey(line)]);
          const old = await reviewOf(db, org);
          await answered(
            db,
            org,
            relief,
            { keys: [lineKey(line)], version: 1 },
            FOR_A_PURPOSE,
          );
          const fresh = await reviewOf(db, org);
          expect(fresh.recorded).not.toStrictEqual(old.recorded);
        }));
    });

    it("books money given with a condition, or held for others, as a liability", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        await confirmNativePolicy(db, org, {
          gifts_held_as_agent: "accepted_terms_decide",
        });

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 1000 }],
          [
            { amount: 700, fund: relief },
            { amount: 300, fund: relief },
          ],
        );

        const [promised, passedOn] = await linesOf(db, gift);
        await answered(db, org, relief, [lineKey(`${promised?.id}`)], {
          ...PLAIN,
          support_condition: "conditional",
        });
        await answered(db, org, relief, [lineKey(`${passedOn?.id}`)], {
          ...PLAIN,
          held_as: "agent",
        });
        await released(db, org);
        expect(
          (await linesFor(db, gift)).filter((one) => one[2] === "credit"),
        ).toStrictEqual([
          [
            "conditional_gift_liability",
            relief,
            "credit",
            700,
            "not_applicable",
          ],
          ["agent_gift_liability", relief, "credit", 300, "not_applicable"],
        ]);
      }));

    describe("taking the migration back", () => {
      const takenBack = async () => {
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");

        return await attempt(db, sqlOf(`rollback_${GIFTS_MIGRATION}`));
      };

      it("is refused while a line that staff placed has a decision of its own", () =>
        inTx(db, async () => {
          const { org, relief, line: placedLine } = await movedToRelief();
          await answered(db, org, relief, [lineKey(placedLine)]);
          await expect(takenBack()).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message:
              "a gift line that staff placed has a decision of its own; repair forward instead",
          });
        }));

      it("is refused while the books hold a gift that isn't tax-deductible, and works before", () =>
        inTx(db, async () => {
          const { org } = await placedBooks(db);
          await termsKit(db).answerFund(org, {
            deductibility_policy: "non_deductible",
          });
          await giftIn(db, org, -1);
          await decided(db, org, org.fund, NO_WORDS);
          await db.query("SAVEPOINT before_the_release");
          await expect(takenBack()).resolves.toMatchObject({ ok: true });
          await db.query("ROLLBACK TO SAVEPOINT before_the_release");
          await released(db, org);
          await expect(takenBack()).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message:
              "the books hold a gift that isn't tax-deductible; repair forward instead",
          });
        }));
    });
  },
);
