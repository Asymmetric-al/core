import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { PROTECTED_NAME_JOINERS, undoing } from "../issue-1133/field-files";
import { transactionBody } from "../shared/migration-sql";
import {
  MIGRATION,
  STATEMENT,
  donorTermsOf,
  statementTerms,
} from "./al695-missionary-words-harness";
import { readText } from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  endClean,
  inTx,
  role,
} from "./wp8a-rest2a-harness";
import { NOT_CAPTURED, missionGiftsKit } from "./al695-mission-gifts-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the words an organization gives everyone who gives toward a missionary (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { kit, mission, withStatement, paidAndPosted } = missionGiftsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const functions = () =>
      kit.rows(
        `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body, p.proacl::text as acl
           from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname in ('private','tenant_guard','public') and p.prokind='f' order by 1`,
      );

    const comments = () =>
      kit.rows(
        `select a.attrelid::regclass::text as name, col_description(a.attrelid,a.attnum) as about
           from pg_attribute a
          where a.attname='purpose_snapshot' and a.attnum>0
            and col_description(a.attrelid,a.attnum) is not null order by 1`,
      );

    const apply = async (file: string) => {
      await role(db, null);
      await db.query("set constraints all immediate");
      const answer = await attempt(db, transactionBody(file));
      await role(db, null);
      await db.query("set constraints all deferred");

      return answer;
    };

    it("goes back to the commands of before while no statement was ever saved, and forward again", () =>
      inTx(db, async () => {
        const w = await mission();

        const lines = [
          { missionary: w.ada, cents: 2500 },
          { fund: w.water, cents: 2500 },
        ];

        for (const later of undoing(PROTECTED_NAME_JOINERS)) {
          await expect(apply(later)).resolves.toMatchObject({ ok: true });
        }

        await db.query("set local search_path to default");

        const after = await functions();
        const saidAfter = await comments();
        await expect(apply(`rollback_${MIGRATION}`)).resolves.toMatchObject({
          ok: true,
        });

        const before = new Map(
          (await functions()).map((row) => [row.name, row.body]),
        );

        const names = (rows: typeof after) =>
          rows.map((row) => readText(row.name).split("(")[0]);

        expect(names(after.filter((row) => !before.has(row.name)))).toEqual([
          "private.checkout_line_terms",
          "private.names_withheld_worker",
          "private.shown_line_digest",
          "private.texts_naming_withheld_worker",
          "set_missionary_gift_statement",
          "tenant_guard.set_missionary_gift_statement",
        ]);
        expect(
          names(
            after.filter(
              (row) =>
                before.has(row.name) && before.get(row.name) !== row.body,
            ),
          ),
        ).toEqual([
          "checkout_shown_terms",
          "private.checkout_terms_for",
          "private.donor_terms_at_posting",
          "private.shown_terms_changed",
          "private.with_shown_terms",
          "tenant_guard.begin_line_gift",
          "tenant_guard.begin_recurring_gift",
          "tenant_guard.list_payment_legal_entities",
          "tenant_guard.read_accounting_donor_terms",
        ]);
        await expect(comments()).resolves.not.toEqual(saidAfter);

        for (const way of kit.ways) {
          const shown = await kit.shownOn(w.hosts.site, [{ fund: w.water }]);
          await expect(
            kit.given(way, w, { lines, shown }),
            way.way,
          ).resolves.toMatchObject({
            terms: [NOT_CAPTURED, { state: "captured" }],
          });
        }

        await expect(apply(MIGRATION)).resolves.toMatchObject({ ok: true });
        await expect(functions()).resolves.toEqual(after);
        await expect(comments()).resolves.toEqual(saidAfter);
        await kit.saveStatement(w.admin, w.A.entity, STATEMENT);
        await expect(
          kit.savedOn(w.hosts.site, [{ missionary: w.ada }]),
        ).resolves.toMatchObject([{ text: STATEMENT }]);
      }));

    it("doesn't go back once a statement was saved, also when it was cleared since, and a gift keeps its words", () =>
      inTx(db, async () => {
        const w = await withStatement();
        const gift = await paidAndPosted(w, { missionary: w.ada });
        await kit.saveStatement(w.admin, w.A.entity, "");
        const before = await functions();

        const advice: unknown = expect.stringContaining(
          "repair forward instead",
        );

        await expect(apply(`rollback_${MIGRATION}`)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: advice,
        });
        await expect(functions()).resolves.toEqual(before);

        const [posted] = await kit.saved(
          "select purpose_snapshot as v from public.posted_gift_lines where posted_gift_id=$1",
          gift.posted,
        );

        expect(donorTermsOf(posted)).toMatchObject(
          statementTerms(w.A.entity, gift.digest),
        );
        await expect(
          kit.rows(
            "select statement from private.missionary_gift_statements where tenant_id=$1 and legal_entity_id=$2 and version=1",
            [w.A.tenant, w.A.entity],
          ),
        ).resolves.toEqual([{ statement: STATEMENT }]);
      }));

    it("keeps the statements and the building blocks closed to every role that sends requests", () =>
      inTx(db, async () => {
        await expect(
          kit.rows(
            `select n.nspname||'.'||p.proname as name, r.rolname::text as role
               from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join pg_roles r
              where p.proname in ('checkout_line_terms','checkout_terms_for','checkout_shown_terms','shown_terms_changed',
                                  'names_withheld_worker','shown_line_digest','texts_naming_withheld_worker',
                                  'with_shown_terms','donor_terms_at_posting','set_missionary_gift_statement')
                and r.rolname in ('anon','authenticated','service_role','tenant_guard','cms_runtime')
                and has_function_privilege(r.oid,p.oid,'EXECUTE')
              order by n.nspname, p.proname, r.rolname`,
          ),
        ).resolves.toEqual([
          { name: "private.checkout_terms_for", role: "tenant_guard" },
          { name: "private.names_withheld_worker", role: "tenant_guard" },
          { name: "private.shown_line_digest", role: "tenant_guard" },
          { name: "private.shown_terms_changed", role: "tenant_guard" },
          {
            name: "private.texts_naming_withheld_worker",
            role: "tenant_guard",
          },
          {
            name: "public.checkout_shown_terms",
            role: "service_role",
          },
          {
            name: "public.set_missionary_gift_statement",
            role: "authenticated",
          },
          {
            name: "tenant_guard.set_missionary_gift_statement",
            role: "authenticated",
          },
          {
            name: "tenant_guard.set_missionary_gift_statement",
            role: "tenant_guard",
          },
        ]);
        await expect(
          kit.rows(
            `select r.rolname::text as role, privilege
               from pg_roles r cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) as privilege
              where r.rolname in ('anon','authenticated','service_role','tenant_guard','cms_runtime')
                and has_table_privilege(r.oid,'private.missionary_gift_statements',privilege)
              order by 1, 2`,
          ),
        ).resolves.toEqual([
          { role: "tenant_guard", privilege: "INSERT" },
          { role: "tenant_guard", privilege: "SELECT" },
        ]);
      }));
  },
);
