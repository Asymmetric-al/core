import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  COMBINATIONS,
  callAccounting,
  confirmWithProof,
  policyAdmission,
  policyEffects,
  startedOrg,
  versionsOf,
} from "../issue-1041/accounting-policy-harness";
import { rowCounts } from "../issue-1041/accounting-source-readiness-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  booksSince,
  changing,
  month,
  send,
  softClose,
} from "../issue-3702/accounting-periods-harness";
import { filesFrom, undoing } from "../issue-3702/books-files";
import {
  abandon,
  confirmNativePolicy,
  insertOutsideBooks,
  preparedOrg,
} from "../issue-3702/native-books-harness";
import { sqlOf } from "../issue-3702/posted-gifts-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  CAUSES,
  EITHER,
  FIRST_OPEN,
  ask,
  closedBooks,
  confirmCorrections,
  correcting,
  correctionVersions,
  dayAfter,
  readCorrections,
  today,
  withTwoClosingSessions,
} from "./correction-policy-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const refused = (reason: string) => ({ outcome: "refused", reason });

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const STORED_GIFT_DIGESTS = [
  [
    "7b55c08f9d9edc28a73a144758222ba6d7ee66a8b7680cbfcf9b5028384b5f19",
    "72acabddf38885052306b95ccd1dc7f7ddd6afde8e9cd9fcaa2d657a6d833e2f",
  ],
  [
    "c740f4ba3feaa2dc0ae83d16f77f41294f8ebfd8c98b9c688f5b5f78a6efa218",
    "0b59eec8fd0da85ea93bee83e71a5f1323acd9b75f0a1c8627769508981beb60",
  ],
  [
    "183a691604da5a159eb48fbae840695deaebc00cd3458e63aa8955b7c028a997",
    "78022d6cffbf8a5f891a2d9b255a30fa2ca388c8b8c6f22a81cc11694a2547d7",
  ],
  [
    "be267bd0267d9cff5b69d8d4da04122a14b0b85aca1c805736e8b0392c34432f",
    "23ec244aab92ab8ab68cfce50d4135df236f5749c092312af01efce6416ff5d5",
  ],
];

const OUTSIDE_ANSWERS = {
  subsequent_economic_event: "not_confirmed",
  source_fact_correction: "not_confirmed",
  accounting_policy_or_mapping_correction: "not_confirmed",
  delivery_duplicate_or_omission: "not_covered_yet",
  provider_record_drift: "not_covered_yet",
  potential_prior_period_error: "accountant",
} as const;

const examplesIn = (answer: ReturnType<typeof readRow>) =>
  readRows(Array.isArray(answer.preview) ? answer.preview : []);

describe.skipIf(!ADMIN_URL)(
  "AL-1090: the correction policy is confirmed like the rules for gifts",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
        assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
      } finally {
        await db.end();
      }
    });

    it("shows two questions without an answer, and proposes nothing until both have one", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        const first = readRow((await readCorrections(db, org)).data);
        expect(first).toMatchObject({
          outcome: "found",
          version: 0,
          proposed: null,
          versions: [],
        });
        await role(db, null);

        const { rows } = await db.query(
          `SELECT choice, answers, starting_answer FROM private.accounting_policy_choices()
            WHERE source_family = 'corrections'`,
        );

        expect(rows).toEqual([
          {
            choice: "hard_closed_month",
            answers: [
              "first_open_month",
              "reopen_own_month",
              "either_first_open_month_suggested",
              "accountant_decides",
            ],
            starting_answer: null,
          },
          {
            choice: "before_opening",
            answers: ["first_open_month", "accountant_decides"],
            starting_answer: null,
          },
        ]);
      });
    });

    it("keeps the version with the shown text, its digest, its kind of books and who confirmed it", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        await expect(confirmCorrections(db, org)).resolves.toMatchObject({
          outcome: "applied",
          version: 1,
        });

        const stored = readRow(
          (await correctionVersions(db, org.tenant)).at(0),
        );

        expect(stored).toMatchObject({
          version: 1,
          replaces_version: 0,
          books_kind: "core_ledger",
          reason: null,
          rules_version: 1,
          contract_version: 1,
          confirmed_by: org.finance.user,
          content_sha256: sha256(String(stored.content)),
        });

        const content = readRow(JSON.parse(String(stored.content)));
        expect(content).toMatchObject({
          source_family: "corrections",
          books: "core_ledger",
          choices: FIRST_OPEN,
          also_for: ["late_first_booking"],
          first_open_month: "first_after_the_last_closed_month",
          into_a_later_fiscal_year: "person_decides_each_time_with_a_reason",
          provider_posting_date: "none_these_books_have_no_provider",
        });
        expect(Object.keys(readRow(content.causes)).toSorted()).toEqual(
          CAUSES.toSorted(),
        );
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual({
          policies: 2,
          audits: 2,
        });
      });
    });

    it("appends a version with a reason, and never changes the earlier one", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        await confirmCorrections(db, org);
        const [first] = await correctionVersions(db, org.tenant);
        await expect(
          confirmCorrections(db, org, EITHER, { p_reason: "  " }),
        ).resolves.toEqual(refused("reason_missing"));
        await expect(
          confirmCorrections(db, org, EITHER),
        ).resolves.toMatchObject({ outcome: "applied", version: 2 });
        const versions = await correctionVersions(db, org.tenant);
        expect(versions).toHaveLength(2);
        expect(versions[0]).toEqual(first);

        const overwritten = await attempt(
          db,
          "UPDATE private.accounting_policy_versions SET books_kind = 'xero' WHERE tenant_id = $1",
          [org.tenant],
        );

        expect(overwritten.ok).toBe(false);
      });
    });

    it.each<[string, JsonObject, JsonObject]>([
      [
        "a missing answer",
        { hard_closed_month: "first_open_month" },
        refused("choice_missing"),
      ],
      [
        "an unknown question",
        { ...FIRST_OPEN, late_gift: "own_date" },
        refused("choice_unknown"),
      ],
      [
        "answers about books in Asym",
        { ...FIRST_OPEN, native_books: {} },
        refused("choice_unknown"),
      ],
      [
        "an unknown answer",
        { ...FIRST_OPEN, hard_closed_month: "own_date" },
        refused("choice_answer_unknown"),
      ],
      [
        "reopening a month before the opening",
        { ...FIRST_OPEN, before_opening: "reopen_own_month" },
        refused("choice_answer_unknown"),
      ],
      [
        "an empty answer",
        { ...FIRST_OPEN, before_opening: null },
        refused("choice_answer_unknown"),
      ],
    ])("refuses %s", async (_what, choices, answer) => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        const command = await correcting(db, org);
        expect((await readCorrections(db, org, choices)).data).toEqual(answer);
        expect(
          (
            await callAccounting(db, org.finance, "confirm_accounting_policy", {
              ...command,
              p_choices: choices,
            })
          ).data,
        ).toEqual(answer);
        await expect(correctionVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("refuses a stale version, a stale digest, no tick, and a reason nobody asked for", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);

        for (const [extra, answer] of [
          [
            { p_content_sha256: "0".repeat(64) },
            { outcome: "stale", version: 0 },
          ],
          [{ p_expected_version: 1 }, { outcome: "stale", version: 0 }],
          [{ p_accepted: false }, refused("acceptance_missing")],
          [{ p_reason: "Because." }, refused("reason_not_expected")],
          [{ p_contract_version: 2 }, refused("contract_unsupported")],
        ] as const) {
          await expect(
            confirmCorrections(db, org, FIRST_OPEN, extra),
          ).resolves.toEqual(answer);
        }

        await expect(correctionVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("answers the same request once, and refuses its ID for something else", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        const command = await correcting(db, org);

        const again = async (extra: JsonObject = {}) =>
          (
            await callAccounting(db, org.finance, "confirm_accounting_policy", {
              ...command,
              ...extra,
            })
          ).data;

        await expect(again()).resolves.toMatchObject({ outcome: "applied" });
        await expect(again()).resolves.toMatchObject({
          outcome: "exact_replay",
          version: 1,
        });
        await expect(again({ p_choices: EITHER })).resolves.toEqual({
          outcome: "semantic_conflict",
        });
        await expect(correctionVersions(db, org.tenant)).resolves.toHaveLength(
          1,
        );
      });
    });

    it("needs the right to confirm and a fresh proof of identity", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        const command = await correcting(db, org);

        for (const proof of ["missing", "old"] as const) {
          const answer = await confirmWithProof(
            db,
            org.finance,
            proof,
            command,
          );

          expect(answer.ok).toBe(false);
        }

        for (const kind of ["development", "member_care"] as const) {
          const who = await staff(db, org, kind);
          await expect(
            callAccounting(db, who, "confirm_accounting_policy", command),
          ).resolves.toMatchObject({ data: null, error: { code: "42501" } });
        }

        await expect(correctionVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("tells another organization nothing, with its own IDs or with these", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        await confirmCorrections(db, org);
        const { B } = await seedTwoTenants(db);
        const outsider = await staff(db, B, "finance");
        const command = await correcting(db, org, EITHER);

        await expect(
          readCorrections(db, org, null, outsider),
        ).resolves.toMatchObject({ data: null, error: { code: "42501" } });
        await expect(
          callAccounting(db, outsider, "confirm_accounting_policy", command),
        ).resolves.toMatchObject({ data: null, error: { code: "42501" } });
        await expect(
          readCorrections(db, { ...org, tenant: B.tenant }, null, outsider),
        ).resolves.toMatchObject({ data: { outcome: "not_found" } });
        await expect(
          callAccounting(db, outsider, "confirm_accounting_policy", {
            ...command,
            p_tenant_id: B.tenant,
          }),
        ).resolves.toMatchObject({ data: { outcome: "not_found" } });
        await expect(correctionVersions(db, org.tenant)).resolves.toHaveLength(
          1,
        );
        await expect(correctionVersions(db, B.tenant)).resolves.toEqual([]);
      });
    });

    it("can be confirmed only for books kept in Asym", async () => {
      await inTx(db, async () => {
        const nowhere = await startedOrg(db);
        const abandoned = await preparedOrg(db);
        await abandon(db, abandoned);
        const outside = await startedOrg(db);
        await insertOutsideBooks(db, outside, "quickbooks_online");
        const command = await correcting(db, await booksSince(db, 1));

        for (const org of [nowhere, abandoned, outside]) {
          for (const choices of [null, FIRST_OPEN]) {
            expect((await readCorrections(db, org, choices)).data).toEqual(
              refused("books_not_covered"),
            );
          }

          await expect(
            callAccounting(db, org.finance, "confirm_accounting_policy", {
              ...command,
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
            }),
          ).resolves.toMatchObject({ data: refused("books_not_covered") });
          await expect(correctionVersions(db, org.tenant)).resolves.toEqual([]);
        }

        await expect(
          confirmCorrections(db, await preparedOrg(db)),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it("counts for the kind of books it was confirmed for, while the rules for gifts keep counting", async () => {
      await inTx(db, async () => {
        const org = await preparedOrg(db);
        await confirmCorrections(db, org);
        await abandon(db, org);
        await expect(
          insertOutsideBooks(db, org, "xero"),
        ).resolves.toMatchObject({ ok: true });
        await expect(policyAdmission(db, org)).resolves.toMatchObject({
          status: "confirmed",
          version: 1,
        });

        for (const cause of CAUSES) {
          await expect(
            ask(db, org, { cause, happened: today() }),
          ).resolves.toMatchObject({
            status: OUTSIDE_ANSWERS[cause],
            accounting_effective_date: null,
            provider_posting_date_is_empty_because: "not_covered_yet",
            policy_version: null,
            content_sha256: null,
          });
        }

        await expect(
          ask(db, org, { happened: today(), version: 1 }),
        ).resolves.toMatchObject({
          status: "not_confirmed",
          policy_version: null,
          content_sha256: null,
        });
      });
    });

    it("refuses a stored version whose kind of books isn't the one in its text", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        await confirmCorrections(db, org);
        await role(db, null);

        const copy = async (kind: string | null, family = "corrections") =>
          await attempt(
            db,
            `INSERT INTO private.accounting_policy_versions
             SELECT (jsonb_populate_record(v, jsonb_build_object(
                      'version', v.version + 1, 'replaces_version', v.version,
                      'reason', 'Planted.', 'command_id', gen_random_uuid(),
                      'effective_from', v.effective_from + interval '1 second',
                      'confirmed_at', v.effective_from + interval '1 second',
                      'books_kind', $2::text))).*
               FROM private.accounting_policy_versions AS v
              WHERE v.tenant_id = $1 AND v.source_family = $3`,
            [org.tenant, kind, family],
          );

        for (const [kind, family] of [
          ["xero", "corrections"],
          [null, "corrections"],
          ["core_ledger", "posted_contributions"],
        ] as const) {
          await expect(copy(kind, family)).resolves.toMatchObject({
            ok: false,
            code: "23514",
          });
        }

        await expect(copy("core_ledger")).resolves.toMatchObject({ ok: true });
      });
    });

    it("changes only the retired fee choice in native gift rules and restores every previous byte on undo", async () => {
      await inTx(db, async () => {
        await role(db, null);

        const digestsOf = async (choices: string) =>
          readRow(
            (
              await db.query(
                `SELECT encode(sha256(convert_to(c.content, 'UTF8')), 'hex') AS digest,
                        encode(sha256(convert_to(
                          (c.content::jsonb #- '{choices,native_books,processor_fee_fund}')::text,
                          'UTF8')), 'hex') AS without_fee
                   FROM (SELECT jsonb_object_agg(k.choice, k.starting_answer) AS native
                           FROM private.accounting_native_policy_choices() AS k) AS n
                  CROSS JOIN LATERAL private.accounting_policy_content(
                    'posted_contributions', 1,
                    CASE WHEN $1::jsonb ? 'native_books'
                      THEN $1::jsonb || jsonb_build_object('native_books', n.native)
                      ELSE $1::jsonb END) AS c`,
                [choices],
              )
            ).rows[0],
          );

        const rules = async () => {
          const results = [];

          for (const gifts of COMBINATIONS) {
            const outside = await digestsOf(JSON.stringify(gifts));

            const native = await digestsOf(
              JSON.stringify({ ...gifts, native_books: true }),
            );

            results.push({ outside: outside.digest, native });
          }

          return results;
        };

        const current = await rules();

        for (const file of undoing(
          filesFrom("20270357367003_al3702_fee_fund.sql"),
        )) {
          await db.query(sqlOf(file));
        }

        const previous = await rules();

        const digests = previous.map(({ outside, native }) => [
          outside,
          native.digest,
        ]);

        expect(
          current.map(({ outside, native }) => [outside, native.digest]),
        ).toEqual(
          previous.map(({ outside, native }) => [outside, native.without_fee]),
        );
        expect(digests).toEqual(STORED_GIFT_DIGESTS);
      });
    });

    it("keeps the rules for gifts apart: neither moves the other", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        await confirmCorrections(db, org);
        await confirmNativePolicy(db, org);
        const versions = await versionsOf(db, org.tenant);
        expect(
          versions.map(({ source_family: family, version }) => [
            family,
            version,
          ]),
        ).toEqual([
          ["corrections", 1],
          ["posted_contributions", 1],
          ["posted_contributions", 2],
        ]);
        await expect(
          ask(db, org, { happened: today() }),
        ).resolves.toMatchObject({ status: "recommended", policy_version: 1 });
      });
    });

    it("previews the real months, for the confirmed and the proposed rules side by side", async () => {
      await inTx(db, async () => {
        const org = await closedBooks(db);
        await confirmCorrections(db, org);

        const answer = readRow(
          (
            await readCorrections(db, org, {
              hard_closed_month: "accountant_decides",
              before_opening: "accountant_decides",
            })
          ).data,
        );

        const said = (value: unknown) => {
          const outcome = readRow(value);

          return [outcome.status, outcome.accounting_effective_date];
        };

        expect(
          examplesIn(answer).map(
            ({ example, happened_on, active, proposed }) => [
              example,
              happened_on,
              ...said(active),
              ...said(proposed),
            ],
          ),
        ).toEqual([
          [
            "refund_now",
            today(),
            "recommended",
            today(),
            "recommended",
            today(),
          ],
          [
            "refund_soft_closed",
            dayAfter(month(-2), -1),
            "waits_for_person",
            null,
            "waits_for_person",
            null,
          ],
          [
            "refund_hard_closed",
            dayAfter(month(-3), -1),
            "recommended",
            month(-2),
            "accountant",
            null,
          ],
          [
            "refund_before_opening",
            dayAfter(month(-5), -1),
            "choose",
            null,
            "accountant",
            null,
          ],
          [
            "late_gift",
            dayAfter(month(-3), -1),
            "recommended",
            month(-2),
            "accountant",
            null,
          ],
          [
            "possible_error_last_year",
            examplesIn(answer).at(-1)?.happened_on,
            "accountant",
            null,
            "accountant",
            null,
          ],
        ]);
      });
    });

    it("previews nothing about closed months while there are none, and nothing at all before the books start", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        const answer = readRow((await readCorrections(db, org, EITHER)).data);
        expect(
          examplesIn(answer).map(({ example, active }) => [example, active]),
        ).toEqual([
          ["refund_now", null],
          ["refund_before_opening", null],
          ["late_gift", null],
          ["possible_error_last_year", null],
        ]);

        const preparing = await preparedOrg(db);
        expect(
          readRow((await readCorrections(db, preparing, EITHER)).data).preview,
        ).toEqual([]);
      });
    });

    it("reads without writing", async () => {
      await inTx(db, async () => {
        const org = await closedBooks(db);

        const counts = async () => ({
          ...(await rowCounts(db)),
          "private.staff_session_proofs": "one for each call of the fixture",
          "private.staff_sessions": "one for each call of the fixture",
        });

        const before = await counts();
        await readCorrections(db, org, EITHER);
        await expect(counts()).resolves.toEqual(before);
      });
    });

    it("lets one of two people win when both confirm at once", async () => {
      await withTwoClosingSessions(
        db,
        committed,
        async ({ org, s1, s2, pid }) => {
          const one = await correcting(s1, org, FIRST_OPEN);
          const two = await correcting(s2, org, EITHER);
          await s1.query("COMMIT");
          await s2.query("COMMIT");
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await expect(
            callAccounting(s1, org.finance, "confirm_accounting_policy", one),
          ).resolves.toMatchObject({ data: { outcome: "applied" } });

          const waiting = callAccounting(
            s2,
            org.finance,
            "confirm_accounting_policy",
            two,
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual({
            outcome: "stale",
            version: 1,
          });
          await s2.query("COMMIT");
          await expect(
            correctionVersions(db, org.tenant),
          ).resolves.toHaveLength(1);
        },
      );
    });

    it("lets a confirmation and a close of a month both stand, and answers from both", async () => {
      await withTwoClosingSessions(
        db,
        committed,
        async ({ org, s1, s2, pid }) => {
          const command = await correcting(s1, org);
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          await callAccounting(
            s1,
            org.finance,
            "confirm_accounting_policy",
            command,
          );
          await s2.query("SET LOCAL lock_timeout = '5s'");
          await expect(
            send(s2, org, changing(org, "soft_close", month(-2), 0)),
          ).resolves.toMatchObject({ outcome: "applied" });
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          const asker = await pidOf(s1);
          const asking = ask(s1, org, { happened: month(-2) });
          await expect(blockedBy(db, asker)).resolves.toBe(true);
          await launch(s2, "COMMIT");
          await expect(asking).resolves.toMatchObject({
            status: "waits_for_person",
            because: "month_soft_closed",
            policy_version: 1,
          });
          await s2.query("BEGIN");

          const closing = send(
            s2,
            org,
            changing(org, "soft_close", month(-1), 1),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(closing).resolves.toMatchObject({ outcome: "applied" });
        },
      );
    });

    it("waits for a period close in progress before it takes the policy, and then answers for the closed month", async () => {
      await withTwoClosingSessions(
        db,
        committed,
        async ({ org, s1, s2, pid }) => {
          await confirmCorrections(s1, org);
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          await softClose(s1, org, month(-2));
          const asking = ask(s2, org, { happened: month(-2) });
          await expect(blockedBy(db, pid)).resolves.toBe(true);

          const { rows } = await db.query(
            "SELECT pg_try_advisory_xact_lock(hashtextextended('accounting_policy:' || $1::text, 0)) AS free",
            [org.tenant],
          );

          expect(rows).toEqual([{ free: true }]);
          await launch(s1, "COMMIT");
          await expect(asking).resolves.toMatchObject({
            status: "waits_for_person",
            because: "month_soft_closed",
            period_state: "soft_closed",
            policy_version: 1,
          });
          await s2.query("COMMIT");
        },
      );
    });

    it("keeps the version a caller asked about until that caller finishes, and makes a caller wait for one in progress", async () => {
      await withTwoClosingSessions(
        db,
        committed,
        async ({ org, s1, s2, pid }) => {
          await confirmCorrections(s1, org);
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          await expect(
            ask(s1, org, { happened: today() }),
          ).resolves.toMatchObject({ policy_version: 1 });
          const waiting = confirmCorrections(s2, org, EITHER);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await expect(
            ask(s1, org, { happened: today() }),
          ).resolves.toMatchObject({ policy_version: 1 });
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({ version: 2 });
          await s1.query("BEGIN");
          const asker = await pidOf(s1);
          const asking = ask(s1, org, { happened: today() });
          await expect(blockedBy(db, asker)).resolves.toBe(true);
          await launch(s2, "COMMIT");
          await expect(asking).resolves.toMatchObject({ policy_version: 2 });
          await s1.query("COMMIT");
        },
      );
    });
  },
);

test.runIf(IN_MIGRATE_JOB)(
  "the migrate job's database is there for the correction policy",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);
