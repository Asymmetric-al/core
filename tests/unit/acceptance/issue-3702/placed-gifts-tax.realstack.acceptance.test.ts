import * as fc from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { enter } from "../issue-1041/accounting-effects-harness";
import { listOf } from "../issue-1041/accounting-release-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { dayIn, noonOf } from "../issue-1091/refunds-harness";
import type { Line } from "../issue-1091/refunds-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { termsKit } from "./donor-terms-harness";
import { givingKit } from "./openings-harness";
import {
  answered,
  changedInReview,
  kindsOf,
  lineKey,
  linesOf,
  placed,
  placedBooks,
} from "./placed-gifts-harness";
import { released } from "./posted-gifts-harness";

const DAY = dayIn(-1, 12);

const ANSWERS = {
  nothing_back: { deductibility_policy: "fully_deductible" },
  not_deductible: { deductibility_policy: "non_deductible" },
  a_meal: {
    deductibility_policy: "has_goods_services",
    goods_services_fmv: 500,
    quid_pro_quo: "A banquet meal",
  },
  in_kind: {
    deductibility_policy: "in_kind",
    in_kind_description: "Used computers",
  },
} as const;

type Answer = keyof typeof ANSWERS;

const { nothing_back, not_deductible, a_meal, in_kind } = ANSWERS;

const WAITS = new Set(["contribution_not_confirmed", "exchange_payment"]);

const GOES_IN = "goes in";

const RECEIPT_ALONE = "waits for the receipt alone";

const EACH_GIVEN = 30_000;

const giftsTo = (funds: string[]) => {
  const line = fc.record({
    fund: fc.constantFrom(...funds),
    share: fc.integer({ min: 1, max: 3 }),
  });

  const said = fc.option(
    fc.oneof(
      { weight: 3, arbitrary: fc.constant<Answer>("nothing_back") },
      { weight: 3, arbitrary: fc.constant<Answer>("not_deductible") },
      { weight: 1, arbitrary: fc.constant<Answer>("a_meal") },
      { weight: 1, arbitrary: fc.constant<Answer>("in_kind") },
    ),
    { nil: undefined, freq: 3 },
  );

  return fc.record({
    hasDefault: fc.boolean(),
    saysMore: fc.boolean(),
    given: fc.array(
      fc.record({ fund: fc.constantFrom(...funds), before: said, after: said }),
      { minLength: 1, maxLength: 3 },
    ),
    isChanged: fc.integer({ min: 0, max: 3 }).map((one) => one > 0),
    changed: fc.array(line, { minLength: 1, maxLength: 3 }),
  });
};

interface Generated {
  given: readonly { fund: string }[];
  changed: readonly { fund: string; share: number }[];
}

function linesFor({ given, changed }: Generated) {
  const total = given.length * EACH_GIVEN;
  const shares = changed.reduce((sum, { share }) => sum + share, 0);
  let left = total;

  return {
    given: given.map(({ fund }): Line => ({ amount: EACH_GIVEN, fund })),
    changed: changed.map(({ fund, share }, index): Line => {
      const isLast = index === changed.length - 1;
      const amount = isLast ? left : Math.floor((total * share) / shares);
      left -= amount;

      return { amount, fund };
    }),
  };
}

const isOpen = (policy?: string) =>
  policy === undefined || policy === "in_kind";

function expectedFor(
  policies: readonly (string | undefined)[],
  said: readonly (Answer | undefined)[],
  isWaiting: boolean,
) {
  if (said.includes("a_meal") || policies.includes("has_goods_services")) {
    return "exchange_payment";
  }

  return isWaiting || policies.some(isOpen)
    ? "contribution_not_confirmed"
    : GOES_IN;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the books take the tax answer of each line from the gift's receipt",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = termsKit(db);
    const giving = givingKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function onReceipt(org: Books, gift: string) {
      await enter(db, org.tenant);

      const { rows } = await db.query(
        `SELECT private.answered_receipt_lines(r, true) AS lines
           FROM public.gift_receipt_facts AS r
          WHERE r.posted_gift_id = $1 AND r.fact_reason <> 'void'
          ORDER BY r.facts_version DESC LIMIT 1`,
        [gift],
      );

      await role(db, null);

      return listOf(readRow(rows.at(0)).lines).map((line) => {
        const { source, answer, is_confirmed } = readRow(line.deductibility);

        return is_confirmed === true
          ? ([readText(readRow(answer).deductibility_policy), source] as const)
          : null;
      });
    }

    async function asWritten(gift: string) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT r.facts_version::int AS version, r.disclosure, r.lines_snapshot,
                r.tax_deductible_amount_cents::int AS deductible,
                (SELECT f.status FROM public.gift_receipt_files AS f WHERE f.facts_id = r.id) AS file
           FROM public.gift_receipt_facts AS r
          WHERE r.posted_gift_id = $1 AND r.fact_reason <> 'void'
          ORDER BY r.facts_version DESC LIMIT 1`,
        [gift],
      );

      const { lines_snapshot: saved, ...receipt } = readRow(rows.at(0));

      return {
        ...receipt,
        version: readInteger(receipt.version),
        disclosure: readText(receipt.disclosure),
        lines: listOf(saved).map(({ deductibility }) => {
          const { answer, is_confirmed: isConfirmed } = readRow(deductibility);
          const policy = readText(readRow(answer).deductibility_policy);

          return { policy, isConfirmed: isConfirmed === true };
        }),
      };
    }

    async function byTheSystem(sql: string, values: unknown[]) {
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', '', true)");
      await role(db, "service_role");
      const { ok, message, rows } = await attempt(db, sql, values);
      await role(db, null);
      expect(ok, message).toBe(true);

      return readRow(readRow(rows.at(0)).r);
    }

    async function issued(org: Books, gift: string) {
      const { rows } = await byTheSystem(
        "SELECT public.gift_receipt_file_claim(25, 4, '{}'::uuid[]) AS r",
        [],
      );

      const { id, claim_token: token } = readRow(
        listOf(rows).find((file) => file.tenant_id === org.tenant),
      );

      await db.query(
        `INSERT INTO storage.objects (bucket_id, name, metadata)
         SELECT 'gift-files', r.storage_key,
                jsonb_build_object('size', 1000, 'receiptProjection', p.expected_digests[1])
           FROM public.gift_receipt_files AS r
           JOIN public.gift_receipt_facts AS f ON f.id = r.facts_id
          CROSS JOIN LATERAL private.receipt_file_projection_proof(f.tenant_id, f.lines_snapshot) AS p
          WHERE r.id = $1`,
        [id],
      );
      await byTheSystem(
        "SELECT public.gift_receipt_file_finish($1, $2, $3, 1000) AS r",
        [id, token, "d".repeat(64)],
      );

      return await asWritten(gift);
    }

    async function bookedWith(gift: string) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT intent_content::jsonb -> 'eligibility' AS used
           FROM private.accounting_posting_intents
          WHERE posted_gift_id = $1 AND source_event = 'gift_posted'`,
        [gift],
      );

      const used = readRow(readRow(rows.at(0)).used);

      return {
        version: used.receipt_facts_version,
        lines: listOf(used.lines).map((line) => [
          line.deductibility_policy,
          line.deductibility_source,
        ]),
      };
    }

    async function say(
      org: Books,
      donation: string,
      place: number,
      answer: Answer,
    ) {
      const [found] = await kit.rows(
        "select id from public.donation_intake_lines where donation_id=$1 and line_number=$2",
        [donation, place],
      );

      const { ok } = await asCaller(
        db,
        org.admin,
        "select public.set_gift_line_deductibility($1,$2,$3::jsonb,'Reviewed') as r",
        [org.tenant, readRowId(found), JSON.stringify(ANSWERS[answer])],
      );

      await role(db, null);
      expect(ok).toBe(true);
    }

    async function booksWithReceipts() {
      const { org, relief } = await placedBooks(db);
      await kit.rows(
        "update public.legal_entities set tax_id='99-0011223' where id=$1",
        [org.entity],
      );

      return { org, relief };
    }

    async function inBooks(org: Books, gift: string) {
      await enter(db, org.tenant);

      const { rows } = await db.query(
        "SELECT k.kind, k.lines FROM private.accounting_gift_kind($1, $2) AS k",
        [org.tenant, gift],
      );

      await role(db, null);
      const { kind, lines } = readRow(rows.at(0));

      return {
        kind: readText(kind),
        lines: listOf(lines).map(
          ({ deductibility_policy: policy, deductibility_source: source }) =>
            policy === null ? null : [policy, source],
        ),
      };
    }

    async function decided(org: Books, gift: string) {
      for (const { id, fund } of await linesOf(db, gift)) {
        await answered(db, org, `${fund}`, [lineKey(id)]);
      }
    }

    const sameOnBoth = async (org: Books, gift: string) => ({
      receipt: await onReceipt(org, gift),
      books: (await inBooks(org, gift)).lines,
      state: await kindsOf(db, org),
    });

    const bothSay = (
      gift: string,
      lines: [policy: string, source: string][],
      state: [state: string, reason: string | null] = ["in", null],
    ) => ({ receipt: lines, books: lines, state: [[gift, ...state]] });

    it("takes what staff said about the money for a part that they put into a Fund for gifts in kind", () =>
      inTx(db, async () => {
        const { org } = await placedBooks(db);
        const computers = await addFund(db, org, "Used computers");
        await kit.answerFund({ ...org, fund: computers }, in_kind);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000 }],
          [{ amount: 6000 }, { amount: 4000, fund: computers }],
        );

        await decided(org, gift);
        await expect(kindsOf(db, org)).resolves.toStrictEqual([
          [gift, "waits", "contribution_not_confirmed"],
        ]);
        await expect(onReceipt(org, gift)).resolves.toStrictEqual([
          ["fully_deductible", "legal_entity"],
          ["in_kind", "fund"],
        ]);
        await kit.answerLine(org, gift, 1, nothing_back);
        await expect(sameOnBoth(org, gift)).resolves.toStrictEqual(
          bothSay(gift, [
            ["fully_deductible", "line"],
            ["fully_deductible", "line"],
          ]),
        );
      }));

    it("keeps the answer of a Fund whose gifts aren't tax-deductible for the part that staff put into it", () =>
      inTx(db, async () => {
        const { org } = await placedBooks(db);
        const school = await addFund(db, org, "School");
        await kit.answerFund({ ...org, fund: school }, not_deductible);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000 }],
          [{ amount: 6000 }, { amount: 4000, fund: school }],
        );

        await decided(org, gift);
        await kit.answerLine(org, gift, 1, nothing_back);
        await expect(sameOnBoth(org, gift)).resolves.toStrictEqual(
          bothSay(gift, [
            ["fully_deductible", "line"],
            ["non_deductible", "fund"],
          ]),
        );
      }));

    it("lets a gift to a Fund with a meal in once staff say that this donor got none, also when they split it", () =>
      inTx(db, async () => {
        const { org, relief: banquet } = await placedBooks(db);
        await kit.answerFund({ ...org, fund: banquet }, a_meal);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000, fund: banquet }],
          [{ amount: 6000 }, { amount: 4000, fund: banquet }],
        );

        await decided(org, gift);
        await expect(kindsOf(db, org)).resolves.toStrictEqual([
          [gift, "waits", "exchange_payment"],
        ]);
        await kit.answerLine(org, gift, 1, nothing_back);
        await expect(sameOnBoth(org, gift)).resolves.toStrictEqual(
          bothSay(gift, [
            ["fully_deductible", "line"],
            ["fully_deductible", "line"],
          ]),
        );
      }));

    it("lets a split gift in whose lines have two different true answers", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const computers = await addFund(db, org, "Used computers");
        await kit.answerFund({ ...org, fund: computers }, in_kind);
        await kit.answerFund({ ...org, fund: relief }, not_deductible);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 6000 }, { amount: 4000, fund: relief }],
          [
            { amount: 3000 },
            { amount: 3000, fund: computers },
            { amount: 4000, fund: relief },
          ],
        );

        await decided(org, gift);
        await kit.answerLine(org, gift, 1, nothing_back);
        await kit.answerLine(org, gift, 2, not_deductible);
        await expect(sameOnBoth(org, gift)).resolves.toStrictEqual(
          bothSay(gift, [
            ["fully_deductible", "line"],
            ["fully_deductible", "line"],
            ["non_deductible", "line"],
          ]),
        );
      }));

    it("lets a gift wait as a payment for something when staff said so and no line of its receipt carries it", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const school = await addFund(db, org, "School");
        await kit.answerFund({ ...org, fund: relief }, not_deductible);
        await kit.answerFund({ ...org, fund: school }, not_deductible);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000 }],
          [
            { amount: 6000, fund: relief },
            { amount: 4000, fund: school },
          ],
        );

        await decided(org, gift);
        await kit.answerLine(org, gift, 1, a_meal);
        await expect(sameOnBoth(org, gift)).resolves.toStrictEqual(
          bothSay(
            gift,
            [
              ["non_deductible", "fund"],
              ["non_deductible", "fund"],
            ],
            ["waits", "exchange_payment"],
          ),
        );
      }));

    it("books what staff say after the receipt with a meal was issued, and leaves that receipt as it is", () =>
      inTx(db, async () => {
        const { org, relief: banquet } = await booksWithReceipts();
        await kit.answerFund({ ...org, fund: banquet }, a_meal);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 30_000, fund: banquet }],
          [{ amount: 18_000 }, { amount: 12_000, fund: banquet }],
        );

        await decided(org, gift);
        const receipt = await issued(org, gift);
        expect(receipt).toStrictEqual({
          version: 1,
          disclosure: "stated",
          deductible: 29_500,
          file: "ready",
          lines: [
            { policy: "fully_deductible", isConfirmed: true },
            { policy: "has_goods_services", isConfirmed: true },
          ],
        });
        await expect(kindsOf(db, org)).resolves.toStrictEqual([
          [gift, "waits", "exchange_payment"],
        ]);

        await kit.answerLine(org, gift, 1, nothing_back);
        await released(db, org);
        await expect(bookedWith(gift)).resolves.toStrictEqual({
          version: 1,
          lines: [
            ["fully_deductible", "line"],
            ["fully_deductible", "line"],
          ],
        });
        await expect(asWritten(gift)).resolves.toStrictEqual(receipt);
      }));

    const splitOfTwo = async (answers: Answer[] = []) => {
      const { org, relief } = await booksWithReceipts();
      const computers = await addFund(db, org, "Used computers");
      const school = await addFund(db, org, "School");
      await kit.answerFund({ ...org, fund: computers }, in_kind);
      await kit.answerFund({ ...org, fund: relief }, not_deductible);
      await kit.answerFund({ ...org, fund: school }, not_deductible);

      const stage = await giving.given(org, noonOf(DAY), [
        { amount: 30_000, fund: org.fund },
        { amount: 5000, fund: school },
      ]);

      for (const [index, answer] of answers.entries()) {
        await say(org, stage.donation, index + 1, answer);
      }

      await changedInReview(db, org, stage, [
        { amount: 18_000, fund: relief },
        { amount: 12_000, fund: computers },
        { amount: 5000, fund: school },
      ]);

      const gift = (await giving.approve(stage)).posted_gift_id;
      await decided(org, gift);

      return { org, gift };
    };

    it("books two answers that staff gave after the receipt was issued, and leaves that receipt as it is", () =>
      inTx(db, async () => {
        const { org, gift } = await splitOfTwo();
        const receipt = await issued(org, gift);
        expect(receipt).toStrictEqual({
          version: 1,
          disclosure: "stated",
          deductible: 0,
          file: "ready",
          lines: [
            { policy: "non_deductible", isConfirmed: true },
            { policy: "in_kind", isConfirmed: true },
            { policy: "non_deductible", isConfirmed: true },
          ],
        });
        await expect(kindsOf(db, org)).resolves.toStrictEqual([
          [gift, "waits", "contribution_not_confirmed"],
        ]);

        await kit.answerLine(org, gift, 1, nothing_back);
        await kit.answerLine(org, gift, 2, not_deductible);
        await released(db, org);
        await expect(bookedWith(gift)).resolves.toStrictEqual({
          version: 1,
          lines: [
            ["non_deductible", "fund"],
            ["fully_deductible", "line"],
            ["non_deductible", "line"],
          ],
        });
        await expect(asWritten(gift)).resolves.toStrictEqual(receipt);
      }));

    it("waits as long as the receipt waits, and books the version that ends the wait", () =>
      inTx(db, async () => {
        const { org, gift } = await splitOfTwo([
          "not_deductible",
          "nothing_back",
        ]);

        await expect(asWritten(gift)).resolves.toMatchObject({
          version: 1,
          disclosure: "waiting",
        });
        await expect(kindsOf(db, org)).resolves.toStrictEqual([
          [gift, "waits", "contribution_not_confirmed"],
        ]);

        await kit.answerLine(org, gift, 1, not_deductible);
        const receipt = await asWritten(gift);
        expect(receipt).toMatchObject({ version: 2, disclosure: "stated" });
        await released(db, org);
        const booked = await bookedWith(gift);
        expect(booked).toStrictEqual({
          version: 2,
          lines: [
            ["non_deductible", "fund"],
            ["non_deductible", "line"],
            ["fully_deductible", "line"],
          ],
        });
        expect(receipt.lines).toStrictEqual(
          booked.lines.map(([policy]) => ({ policy, isConfirmed: true })),
        );
      }));

    it(
      "books each line by its receipt and what staff said since, whatever the Funds say and however staff split the gift",
      () =>
        inTx(db, async () => {
          const { org } = await placedBooks(db);
          const funds = [org.fund];
          const withMeal = new Set<string>();

          for (const answer of Object.values(ANSWERS)) {
            const fund = await addFund(db, org, answer.deductibility_policy);
            await kit.answerFund({ ...org, fund }, answer);
            funds.push(fund);

            if (answer === a_meal) {
              withMeal.add(fund);
            }
          }

          const seen = new Set<string>();
          const kept: string[] = [];

          await fc.assert(
            fc.asyncProperty(giftsTo(funds), async (one) => {
              await kit.rows(
                "update public.legal_entities set deductibility_policy=$2 where id=$1",
                [org.entity, one.hasDefault ? "fully_deductible" : null],
              );

              const { given, changed } = linesFor(one);
              const stage = await giving.given(org, noonOf(DAY), given);
              const { donation } = stage;

              for (const [index, { before }] of one.given.entries()) {
                if (before) {
                  await say(org, donation, index + 1, before);
                }
              }

              if (one.isChanged) {
                await changedInReview(db, org, stage, changed);
              }

              const gift = (await giving.approve(stage)).posted_gift_id;
              let written = await asWritten(gift);
              let isNewest = true;

              const later = one.given.map(({ after }) =>
                one.saysMore ? after : undefined,
              );

              for (const [index, after] of later.entries()) {
                if (after) {
                  await say(org, donation, index + 1, after);
                  const { version } = written;
                  written = await asWritten(gift);
                  isNewest = written.version !== version;
                }
              }

              const said = one.given.map(
                ({ before }, index) => later[index] ?? before,
              );

              const receipt = await onReceipt(org, gift);
              const books = await inBooks(org, gift);
              const policies = receipt.map((entry) => entry?.[0]);
              const isWaiting = written.disclosure === "waiting";
              const expected = expectedFor(policies, said, isWaiting);
              const posted = one.isChanged ? changed : given;

              const mayHaveMeal = receipt.some(
                (entry, index) =>
                  entry === null && withMeal.has(posted[index]?.fund ?? ""),
              );

              expect(
                books.lines.map((line) => (line?.[1] === null ? null : line)),
              ).toStrictEqual(receipt);
              expect(
                expected === "contribution_not_confirmed" && mayHaveMeal
                  ? [expected, "exchange_payment"]
                  : [expected],
              ).toContain(WAITS.has(books.kind) ? books.kind : GOES_IN);
              expect(
                said.every((answer) => answer === "nothing_back") &&
                  policies.some(isOpen),
              ).toBe(false);

              seen.add(
                isWaiting &&
                  expected !== "exchange_payment" &&
                  !policies.some(isOpen)
                  ? RECEIPT_ALONE
                  : expected,
              );

              const confirmed = written.lines.flatMap((line, index) =>
                isNewest && written.disclosure === "stated" && line.isConfirmed
                  ? [{ policy: line.policy, booked: books.lines[index]?.[0] }]
                  : [],
              );

              expect(confirmed.map(({ booked }) => booked)).toStrictEqual(
                confirmed.map(({ policy }) => policy),
              );
              kept.push(...confirmed.map(({ policy }) => policy));
            }),
            { numRuns: 40, seed: 3702, endOnFailure: true },
          );

          expect([...seen].toSorted()).toStrictEqual([
            "contribution_not_confirmed",
            "exchange_payment",
            "goes in",
            RECEIPT_ALONE,
          ]);
          expect(new Set(kept).size).toBe(Object.keys(ANSWERS).length);
        }),
      120_000,
    );
  },
);
