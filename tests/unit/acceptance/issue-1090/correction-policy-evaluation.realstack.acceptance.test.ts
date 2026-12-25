import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { policyAdmission } from "../issue-1041/accounting-policy-harness";
import { rowCounts } from "../issue-1041/accounting-source-readiness-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  booksSince,
  hardClose,
  insertChange,
  month,
  softClose,
  tenantAdmin,
} from "../issue-3702/accounting-periods-harness";
import { asGuard } from "../issue-3702/chart-of-accounts-harness";
import { setTaxTimeZone } from "../issue-3702/native-books-harness";
import {
  BEFORE_OPENING_ANSWERS,
  CAUSES,
  EITHER,
  HARD_CLOSED_ANSWERS,
  ask,
  closedBooks,
  confirmCorrections,
  dayAfter,
  lastYearsBooks,
  movePreparation,
  today,
} from "./correction-policy-harness";

const POLICY_BOOKINGS = [
  ["correction", "subsequent_economic_event"],
  ["correction", "source_fact_correction"],
  ["correction", "accounting_policy_or_mapping_correction"],
  ["late_first_booking", null],
] as const;

interface Paper {
  status: string;
  because: string;
  date: string | null;
  treatments: readonly string[];
  recommended: string | null;
}

const A_DIGEST: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);

const FIRST = "first_open_month";

const REOPEN = "reopen_own_month";

const ownDate = (date: string): Paper => ({
  status: "recommended",
  because: "own_month_takes_it",
  date,
  treatments: ["own_date"],
  recommended: "own_date",
});

const WAITS: Paper = {
  status: "waits_for_person",
  because: "month_soft_closed",
  date: null,
  treatments: ["own_date"],
  recommended: null,
};

const REFUSED_FUTURE: Paper = {
  status: "refused",
  because: "date_in_future",
  date: null,
  treatments: [],
  recommended: null,
};

const ACCOUNTANT: Paper = {
  status: "accountant",
  because: "policy_names_no_treatment",
  date: null,
  treatments: [],
  recommended: null,
};

const NOT_FOR_ASYM: Paper = {
  ...ACCOUNTANT,
  status: "does_not_apply",
  because: "only_a_provider_causes_it",
};

const PRIOR_PERIOD: Paper = {
  ...ACCOUNTANT,
  because: "potential_prior_period_error",
};

const REOPENS: Paper = {
  status: "waits_for_person",
  because: "month_must_be_reopened",
  date: null,
  treatments: [REOPEN],
  recommended: REOPEN,
};

const crossesAYear = (...treatments: string[]): Paper => ({
  status: "choose",
  because: "later_fiscal_year",
  date: null,
  treatments,
  recommended: FIRST,
});

const inFirstOpenMonth = (date: string): Paper => ({
  status: "recommended",
  because: "own_month_takes_nothing",
  date,
  treatments: [FIRST],
  recommended: FIRST,
});

const seen = (answer: ReturnType<typeof readRow>) => ({
  status: answer.status,
  because: answer.because,
  date: answer.accounting_effective_date,
  treatments: answer.treatments,
  recommended: answer.recommended,
});

describe.skipIf(!ADMIN_URL)("AL-1090: the correction policy evaluator", () => {
  let db: Client;

  beforeAll(async () => {
    db = new Client({ connectionString: ADMIN_URL });
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  type Fixture = Awaited<ReturnType<typeof booksSince>>;

  async function comparedWithPaper(
    org: Fixture,
    paper: [
      happened: string,
      expected: (hard: string, before: string) => Paper,
    ][],
  ) {
    const answers: unknown[] = [];
    const onPaper: unknown[] = [];
    let version = 0;

    for (const hard of HARD_CLOSED_ANSWERS) {
      for (const before of BEFORE_OPENING_ANSWERS) {
        version += 1;
        await expect(
          confirmCorrections(db, org, {
            hard_closed_month: hard,
            before_opening: before,
          }),
        ).resolves.toMatchObject({ outcome: "applied", version });

        for (const [happened, expected] of paper) {
          const discovered = happened > today() ? happened : today();

          for (const [booking, cause, always] of [
            ...POLICY_BOOKINGS.map(
              ([one, other]) => [one, other, null] as const,
            ),
            ["correction", "delivery_duplicate_or_omission", NOT_FOR_ASYM],
            ["correction", "provider_record_drift", NOT_FOR_ASYM],
            ["correction", "potential_prior_period_error", PRIOR_PERIOD],
          ] as const) {
            const at = `${booking} ${cause} ${happened} hard=${hard} before=${before}`;

            const answer = await ask(db, org, {
              booking,
              cause,
              happened,
              discovered,
            });

            answers.push({ at, ...seen(answer) });
            onPaper.push({ at, ...(always ?? expected(hard, before)) });
          }
        }
      }
    }

    return { answers, onPaper };
  }

  const hardClosedIn = (sameYear: boolean) => (hard: string) => {
    if (hard === "accountant_decides") {
      return ACCOUNTANT;
    }

    if (hard === REOPEN) {
      return REOPENS;
    }

    if (hard === FIRST) {
      return sameYear ? inFirstOpenMonth(month(-2)) : crossesAYear(FIRST);
    }

    return sameYear
      ? {
          ...crossesAYear(FIRST, REOPEN),
          because: "several_ways",
          recommended: FIRST,
        }
      : crossesAYear(FIRST, REOPEN);
  };

  it("follows the paper table when books opened this fiscal year", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      const inSoft = `${month(-3).slice(0, 8)}17`;
      const inHard = `${month(-4).slice(0, 8)}17`;

      const { answers, onPaper } = await comparedWithPaper(org, [
        [today(), () => ownDate(today())],
        [month(-2), () => ownDate(month(-2))],
        [inSoft, () => WAITS],
        [inHard, hardClosedIn(true)],
        [month(-5), hardClosedIn(true)],
        [
          dayAfter(month(-5), -1),
          (_hard, before) =>
            before === FIRST ? crossesAYear(FIRST) : ACCOUNTANT,
        ],
        [dayAfter(today()), () => REFUSED_FUTURE],
      ]);

      expect(answers).toEqual(onPaper);
    });
  }, 120_000);

  it("follows the paper table when the previous fiscal year is closed", async () => {
    await inTx(db, async () => {
      const org = await lastYearsBooks(db);

      const { answers, onPaper } = await comparedWithPaper(org, [
        [month(-1), () => ownDate(month(-1))],
        [dayAfter(month(-2), -1), hardClosedIn(false)],
        [month(-14), hardClosedIn(false)],
        [
          dayAfter(month(-14), -1),
          (_hard, before) =>
            before === FIRST ? crossesAYear(FIRST) : ACCOUNTANT,
        ],
      ]);

      expect(answers).toEqual(onPaper);
    });
  }, 120_000);

  it("recommends the first open month for an event before an opening in the middle of the same fiscal year", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      await movePreparation(db, org, month(-5), month(-6));
      await confirmCorrections(db, org);
      expect(
        seen(await ask(db, org, { happened: dayAfter(month(-5), -1) })),
      ).toEqual(inFirstOpenMonth(month(-2)));
      expect(
        seen(await ask(db, org, { happened: dayAfter(month(-6), -1) })),
      ).toEqual(crossesAYear(FIRST));
    });
  });

  it("never uses a month that was reopened before a closed one for another month", async () => {
    await inTx(db, async () => {
      const lastYear = await lastYearsBooks(db);
      await confirmCorrections(db, lastYear);
      const reopened = month(-6);
      await expect(
        insertChange(db, lastYear, {
          sequence: 25,
          start: reopened,
          from: "hard_closed",
          to: "open",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        ask(db, lastYear, { happened: month(-10) }),
      ).resolves.toMatchObject({
        status: "choose",
        because: "later_fiscal_year",
        later_fiscal_year: true,
        first_open_month: month(-2),
        accounting_effective_date: null,
      });
      expect(seen(await ask(db, lastYear, { happened: reopened }))).toEqual(
        ownDate(reopened),
      );
    });
  });

  it.each([
    ["hard closed", [-5, -4, -3, -2], 9, "hard_closed"],
    ["soft closed", [-5], 6, "soft_closed"],
  ] as const)(
    "looks past a reopened month when the months after it are %s",
    async (_closed, hard, sequence, from) => {
      await inTx(db, async () => {
        const org = await booksSince(db, 5);
        await softClose(db, org, month(-5), month(-4), month(-3), month(-2));
        await hardClose(db, org, ...hard.map((at) => month(at)));
        await confirmCorrections(db, org);
        await expect(
          insertChange(db, org, {
            sequence,
            start: month(-4),
            from,
            to: "open",
          }),
        ).resolves.toMatchObject({ ok: true });
        expect(seen(await ask(db, org, { happened: month(-5) }))).toEqual(
          inFirstOpenMonth(month(-1)),
        );
        expect(seen(await ask(db, org, { happened: month(-4) }))).toEqual(
          ownDate(month(-4)),
        );
      });
    },
  );

  it("counts fiscal years from the first month of the books, not from January", async () => {
    await inTx(db, async () => {
      const org = await lastYearsBooks(db);
      await movePreparation(db, org, month(-14), month(-13));
      await confirmCorrections(db, org);

      for (const happened of [month(-13), month(-8), month(-3)]) {
        expect(seen(await ask(db, org, { happened }))).toEqual(
          inFirstOpenMonth(month(-2)),
        );
      }

      expect(
        seen(await ask(db, org, { happened: dayAfter(month(-13), -1) })),
      ).toEqual(crossesAYear(FIRST));
    });
  });

  it("keeps the four dates apart, and says why the provider's date is empty", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      await confirmCorrections(db, org);
      const happened = `${month(-4).slice(0, 8)}09`;
      const discovered = month(-1);

      await expect(ask(db, org, { happened, discovered })).resolves.toEqual({
        status: "recommended",
        because: "own_month_takes_nothing",
        treatments: [FIRST],
        recommended: FIRST,
        treatment: FIRST,
        first_open_month: month(-2),
        later_fiscal_year: false,
        period_state: "hard_closed",
        source_effective_date: happened,
        discovered_on: discovered,
        accounting_effective_date: month(-2),
        provider_posting_date: null,
        provider_posting_date_is_empty_because: "these_books_have_no_provider",
        policy_version: 1,
        content_sha256: A_DIGEST,
      });
      await expect(
        ask(db, org, { happened, providerDate: today() }),
      ).resolves.toMatchObject({
        status: "refused",
        because: "provider_date_not_expected",
        accounting_effective_date: null,
      });
      await expect(
        ask(db, org, { happened, discovered: dayAfter(today(), 2) }),
      ).resolves.toMatchObject({
        status: "refused",
        because: "date_in_future",
      });
      await expect(
        ask(db, org, { happened, discovered: dayAfter(happened, -1) }),
      ).resolves.toMatchObject({
        status: "refused",
        because: "discovered_before_it_happened",
        accounting_effective_date: null,
      });
      await expect(
        ask(db, org, { happened, discovered: happened }),
      ).resolves.toMatchObject({ status: "recommended" });
    });
  });

  it("refuses an unknown cause, a missing one, and a cause for a gift that is booked late", async () => {
    await inTx(db, async () => {
      const org = await booksSince(db, 1);
      await confirmCorrections(db, org);

      for (const cause of ["late_first_booking", "refund", "", null]) {
        await expect(
          ask(db, org, { cause, happened: today() }),
        ).resolves.toMatchObject({
          status: "refused",
          because: "cause_unknown",
          accounting_effective_date: null,
        });
      }

      await expect(
        ask(db, org, { booking: "late_first_booking", happened: today() }),
      ).resolves.toMatchObject({
        status: "refused",
        because: "cause_not_expected",
      });
    });
  });

  it("raises on a question without a booking or a real date", async () => {
    await inTx(db, async () => {
      const org = await booksSince(db, 1);

      for (const wrong of [
        { booking: "refund", happened: today() },
        { booking: null, happened: today() },
        { happened: null },
        { happened: "infinity" },
        { happened: today(), discovered: null },
        { happened: today(), discovered: "-infinity" },
      ]) {
        await expect(ask(db, org, wrong)).resolves.toMatchObject({
          code: "22023",
          message: "correction_question_invalid",
        });
      }
    });
  });

  it("lets a person choose only a named way, and asks for a reason off the suggestion", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      const admin = await tenantAdmin(db, org);
      const reader = await staff(db, org, "development");
      await confirmCorrections(db, org, EITHER);
      const happened = month(-4);
      const reason = "Our accountant wants the month itself corrected.";

      for (const [question, because] of [
        [{ treatment: "own_date", person: admin }, "treatment_not_permitted"],
        [{ treatment: "", person: admin }, "treatment_not_permitted"],
        [{ treatment: FIRST }, "person_needed"],
        [{ treatment: FIRST, person: reader }, "permission_needed"],
        [{ treatment: REOPEN, person: admin }, "reason_missing"],
        [{ treatment: REOPEN, person: admin, reason: " \n" }, "reason_missing"],
        [
          { treatment: REOPEN, person: admin, reason: "a".repeat(501) },
          "reason_too_long",
        ],
      ] as const) {
        const answer = await ask(db, org, { happened, ...question });
        expect(answer).toMatchObject({
          status: "refused",
          because,
          accounting_effective_date: null,
        });
      }

      await expect(
        ask(db, org, { happened, treatment: FIRST, person: admin }),
      ).resolves.toMatchObject({
        status: "chosen",
        treatment: FIRST,
        accounting_effective_date: month(-2),
      });
      await expect(
        ask(db, org, { happened, treatment: REOPEN, person: admin, reason }),
      ).resolves.toMatchObject({
        status: "waits_for_person",
        because: "month_must_be_reopened",
        accounting_effective_date: null,
      });
    });
  });

  it("puts nothing into a later fiscal year without a person and a reason each time", async () => {
    await inTx(db, async () => {
      const org = await lastYearsBooks(db);
      const admin = await tenantAdmin(db, org);
      await confirmCorrections(db, org);
      const question = { happened: month(-5), treatment: FIRST };

      await expect(ask(db, org, question)).resolves.toMatchObject({
        status: "refused",
        because: "person_needed",
      });
      await expect(
        ask(db, org, { ...question, person: admin }),
      ).resolves.toMatchObject({
        status: "refused",
        because: "reason_missing",
        accounting_effective_date: null,
      });
      await expect(
        ask(db, org, { ...question, person: admin, reason: "Agreed." }),
      ).resolves.toMatchObject({
        status: "chosen",
        later_fiscal_year: true,
        accounting_effective_date: month(-2),
      });
    });
  });

  it("lets a person with the right date an event in a soft-closed month, and nobody else", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      const admin = await tenantAdmin(db, org);
      const reader = await staff(db, org, "development");
      await confirmCorrections(db, org);
      await expect(
        ask(db, org, { happened: month(-3), person: reader }),
      ).resolves.toMatchObject({
        status: "waits_for_person",
        because: "month_soft_closed",
      });
      await expect(
        ask(db, org, { happened: month(-3), person: admin }),
      ).resolves.toMatchObject({
        status: "recommended",
        accounting_effective_date: month(-3),
        period_state: "soft_closed",
      });
    });
  });

  it("asks a reason for a correction of our own rules or mapping in a soft-closed month, and none for a corrected fact", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      const admin = await tenantAdmin(db, org);
      await confirmCorrections(db, org);

      const own = {
        cause: "accounting_policy_or_mapping_correction",
        happened: month(-3),
      };

      await expect(ask(db, org, own)).resolves.toMatchObject({
        status: "waits_for_person",
        because: "month_soft_closed",
      });

      for (const [reason, because] of [
        [null, "reason_missing"],
        [" \n", "reason_missing"],
        ["a".repeat(501), "reason_too_long"],
      ]) {
        await expect(
          ask(db, org, { ...own, person: admin, reason }),
        ).resolves.toMatchObject({
          status: "refused",
          because,
          accounting_effective_date: null,
        });
      }

      await expect(
        ask(db, org, { ...own, person: admin, reason: "Wrong account." }),
      ).resolves.toMatchObject({
        status: "recommended",
        accounting_effective_date: month(-3),
        period_state: "soft_closed",
      });
      await expect(
        ask(db, org, {
          cause: "source_fact_correction",
          happened: month(-3),
          person: admin,
        }),
      ).resolves.toMatchObject({ status: "recommended" });
    });
  });

  it("hands an event to the accountant when no month is open", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      await softClose(db, org, month(-2), month(-1));
      await expect(
        insertChange(db, org, {
          sequence: 8,
          start: month(0),
          from: "open",
          to: "soft_closed",
        }),
      ).resolves.toMatchObject({ ok: true });
      await confirmCorrections(db, org);
      await expect(
        ask(db, org, { happened: month(-4) }),
      ).resolves.toMatchObject({
        status: "accountant",
        because: "no_open_month",
        treatments: [],
        accounting_effective_date: null,
      });
      await expect(
        insertChange(db, org, {
          sequence: 9,
          start: month(-4),
          from: "hard_closed",
          to: "open",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        ask(db, org, { happened: month(-5) }),
      ).resolves.toMatchObject({
        status: "accountant",
        because: "no_open_month",
        first_open_month: null,
      });
    });
  });

  it("answers a pinned version as it was, and the version in force otherwise", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      const happened = month(-4);
      await confirmCorrections(db, org);
      const first = await ask(db, org, { happened, version: 1 });
      await confirmCorrections(db, org, {
        hard_closed_month: "accountant_decides",
        before_opening: "accountant_decides",
      });
      await expect(ask(db, org, { happened, version: 1 })).resolves.toEqual(
        first,
      );
      expect(first).toMatchObject({ status: "recommended", policy_version: 1 });
      await expect(ask(db, org, { happened })).resolves.toMatchObject({
        status: "accountant",
        policy_version: 2,
      });
      await expect(
        ask(db, org, { happened, version: 9 }),
      ).resolves.toMatchObject({
        status: "not_confirmed",
        policy_version: null,
      });
    });
  });

  it("asks for a confirmation when the books have none, and a rule for gifts is no substitute", async () => {
    await inTx(db, async () => {
      const org = await booksSince(db, 1);
      await expect(policyAdmission(db, org)).resolves.toMatchObject({
        status: "confirmed",
      });

      await expect(ask(db, org, { happened: today() })).resolves.toMatchObject({
        status: "not_confirmed",
        because: "no_version_for_these_books",
        accounting_effective_date: null,
        policy_version: null,
      });
      await expect(
        ask(db, org, { happened: today(), version: 1 }),
      ).resolves.toMatchObject({ status: "not_confirmed" });
    });
  });

  it("decides today in the time zone of the organization's books", async () => {
    await inTx(db, async () => {
      const org = await booksSince(db, 1);
      await confirmCorrections(db, org);

      const ahead = new Date(Date.now() + 14 * 3_600_000)
        .toISOString()
        .slice(0, 10);

      const behind = new Date(Date.now() - 12 * 3_600_000)
        .toISOString()
        .slice(0, 10);

      await setTaxTimeZone(db, org.entity, "Pacific/Kiritimati");
      await expect(
        ask(db, org, { happened: ahead, discovered: ahead }),
      ).resolves.toMatchObject({ status: "recommended" });
      await expect(
        ask(db, org, { happened: dayAfter(ahead) }),
      ).resolves.toMatchObject({ because: "date_in_future" });
      await setTaxTimeZone(db, org.entity, "Etc/GMT+12");
      await expect(
        ask(db, org, { happened: dayAfter(behind), discovered: behind }),
      ).resolves.toMatchObject({ because: "date_in_future" });
    });
  });

  it("writes nothing, and nobody but the command lane may ask", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      await confirmCorrections(db, org);
      const before = await rowCounts(db);
      await ask(db, org, { happened: month(-4) });
      await expect(rowCounts(db)).resolves.toEqual(before);
      await role(db, null);

      const { rows } = await db.query(
        `SELECT p.proname, r.rolname FROM pg_proc AS p
          CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(rolname)
          WHERE p.pronamespace = 'private'::regnamespace
            AND (p.proname LIKE 'correction\\_%' OR p.proname = 'accounting_policy_books_problem')
            AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')`,
      );

      expect(rows).toEqual([]);
    });
  });

  it("answers another organization's IDs as if nothing were there", async () => {
    await inTx(db, async () => {
      const org = await closedBooks(db);
      await confirmCorrections(db, org);
      const { B } = await seedTwoTenants(db);

      await expect(
        ask(
          db,
          { tenant: B.tenant, entity: org.entity },
          { happened: month(-4) },
        ),
      ).resolves.toMatchObject({
        status: "not_confirmed",
        policy_version: null,
        accounting_effective_date: null,
      });

      const stolen = await asGuard(
        db,
        B.tenant,
        async () =>
          await attempt(
            db,
            `SELECT private.correction_policy_evaluation($1, $2, 'correction',
               'subsequent_economic_event', $3, $3, NULL, NULL, NULL, NULL, NULL) AS r`,
            [org.tenant, org.entity, month(-4)],
          ),
      );

      expect(
        stolen.ok ? readRow(stolen.rows[0]?.r).policy_version : null,
      ).toBeNull();
    });
  });

  it("answers each organization from its own version", async () => {
    await inTx(db, async () => {
      const one = await closedBooks(db);
      const two = await closedBooks(db);
      const question = { happened: month(-4) };
      await confirmCorrections(db, one);
      await expect(
        ask(db, two, { ...question, version: 1 }),
      ).resolves.toMatchObject({
        status: "not_confirmed",
        policy_version: null,
      });
      await confirmCorrections(db, two, {
        hard_closed_month: "accountant_decides",
        before_opening: "accountant_decides",
      });
      await expect(ask(db, one, question)).resolves.toMatchObject({
        status: "recommended",
      });
      await expect(ask(db, two, question)).resolves.toMatchObject({
        status: "accountant",
      });
    });
  });

  it("keeps the closed list of causes", async () => {
    await inTx(db, async () => {
      const { rows } = await db.query(
        "SELECT cause FROM private.correction_causes() ORDER BY place",
      );

      expect(readRows(rows).map(({ cause }) => cause)).toEqual([...CAUSES]);
    });
  });

  it("refuses another isolation level", async () => {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");

    try {
      await expect(
        ask(
          db,
          {
            tenant: "00000000-0000-4000-8000-000000000001",
            entity: "00000000-0000-4000-8000-000000000002",
          },
          { happened: today() },
        ),
      ).resolves.toMatchObject({ code: "25001" });
    } finally {
      await db.query("ROLLBACK");
    }
  });
});

test.runIf(IN_MIGRATE_JOB)(
  "the migrate job's database is there for the evaluator",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);
