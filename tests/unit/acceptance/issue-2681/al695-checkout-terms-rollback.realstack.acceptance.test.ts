import { transactionBody } from "../shared/migration-sql";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readText } from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  requiredFixture,
  role,
} from "./wp8a-rest2a-harness";
import {
  MIGRATION,
  LATER_MIGRATIONS,
  WORDS,
  digestsOf,
  checkoutTermsKit,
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
      shownOn,
      donationTerms,
      WAYS,
      given,
      notCaptured,
    } = checkoutTermsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it("keeps the building blocks closed to every role that sends requests", () =>
      inTx(db, async () => {
        await role(db, null);
        await expect(
          kit.rows(
            `select p.proname as name, r.rolname as role
               from pg_proc p cross join pg_roles r
              where p.proname in ('checkout_fund_terms','checkout_terms_for','shown_terms_changed','with_shown_terms',
                                  'donor_terms_at_posting','shown_terms_of_posted_line','checkout_shown_terms')
                and r.rolname in ('anon','authenticated','service_role','tenant_guard','cms_runtime')
                and has_function_privilege(r.oid,p.oid,'EXECUTE')
              order by p.proname collate "C", r.rolname collate "C"`,
          ),
        ).resolves.toEqual([
          { name: "checkout_shown_terms", role: "service_role" },
          { name: "checkout_terms_for", role: "tenant_guard" },
          { name: "shown_terms_changed", role: "tenant_guard" },
        ]);
      }));

    it("goes back to the commands of before with the saved words kept, and forward again", () =>
      inTx(db, async () => {
        const functions = () =>
          kit.rows(
            `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body, p.proacl::text as acl
               from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where n.nspname in ('private','tenant_guard','public') and p.prokind='f' order by 1`,
          );

        const apply = async (file: string) => {
          await role(db, null);
          await db.query("set constraints all immediate");
          await db.query(transactionBody(file));
          await db.query("set constraints all deferred");
        };

        const w = await world();
        const fund = await fundOf(w.A);
        const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));
        const request = { lines: [{ fund, cents: 2500 }], shown };
        const kept = await given(WAYS[0], w, request);

        for (const later of LATER_MIGRATIONS) {
          await apply(`rollback_${later}`);
        }

        const after = await functions();
        await apply(`rollback_${MIGRATION}`);

        const before = new Map(
          (await functions()).map((row) => [row.name, row.body]),
        );

        expect(
          after.filter((row) => !before.has(row.name)).map((row) => row.name),
        ).toHaveLength(7);
        expect(
          after
            .filter(
              (row) =>
                before.has(row.name) && before.get(row.name) !== row.body,
            )
            .map((row) => readText(row.name).split("(")[0]),
        ).toEqual([
          "private.monthly_signup_terms",
          "private.purpose_donation_intake_line",
          "private.purpose_recurring_line_term",
          "tenant_guard.begin_line_gift",
          "tenant_guard.begin_recurring_gift",
          "tenant_guard.signed_in_gift",
        ]);
        await expect(donationTerms(kept.id)).resolves.toMatchObject([
          { donor_terms: { state: "captured", text: WORDS } },
        ]);

        for (const way of WAYS) {
          await expect(given(way, w, request), way.way).resolves.toMatchObject({
            terms: [notCaptured],
          });
        }

        await apply(MIGRATION);
        await expect(functions()).resolves.toEqual(after);
        await expect(given(WAYS[0], w, request)).resolves.toMatchObject({
          terms: [{ state: "captured" }],
        });
      }));

    it("says in the catalogue what each column keeps and where a correction's donor words are", () =>
      inTx(db, async () => {
        const comments = await kit.rows(
          `select a.attrelid::regclass::text as name, col_description(a.attrelid,a.attnum) as about
             from pg_attribute a
            where a.attname='purpose_snapshot' and a.attnum>0 and col_description(a.attrelid,a.attnum) is not null`,
        );

        const about = (table: string) =>
          readText(
            requiredFixture(
              comments.find((row) => String(row.name).endsWith(table)),
            ).about,
          );

        expect(about("donation_intake_lines")).toContain(
          "text is exactly what checkout showed for this fund when the gift was started; a repeated request keeps it",
        );
        expect(about("posted_gift_lines")).not.toMatch(
          /changed_in_review when staff changed the split of a gift whose donor saw words/,
        );
        expect(about("posted_gift_successors")).toContain(
          "monthly_signup_terms.donor_terms",
        );
        expect(about("posted_gift_successors")).not.toContain(
          "not_captured today",
        );
      }));

    it("lets staff read nothing new: the saved words stay closed to signed-in callers", () =>
      inTx(db, async () => {
        const w = await world();
        await expect(
          asCaller(
            db,
            w.admin,
            "select purpose_snapshot from public.donation_intake_lines",
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      }));
  },
);
