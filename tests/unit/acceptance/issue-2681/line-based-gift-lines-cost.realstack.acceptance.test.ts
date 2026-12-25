import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { postingKit } from "./donor-giving-posting-harness";
import { givingKit } from "./staff-report-kit";
import {
  ADMIN_URL,
  asCaller,
  explainPlan,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "./wp8a-rest2a-harness";

type Plan = ReturnType<typeof explainPlan>;

const LEDGER = new Set([
  "posted_gifts",
  "posted_gift_lines",
  "posted_gift_entries",
]);

const nodes = (plan: Plan): Plan[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

const rowsRead = (plan: Plan) =>
  (plan["Actual Rows"] +
    (plan["Rows Removed by Filter"] ?? 0) +
    (plan["Rows Removed by Index Recheck"] ?? 0)) *
  plan["Actual Loops"];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: the gift lines of one page cost that page, not the organization's whole ledger (real stack)",
  { timeout: 60_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const posting = postingKit(db);
    const kit = givingKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function plansOf(read: () => Promise<void>) {
      const plans: Plan[] = [];

      const collect = ({ message }: { message?: string }) => {
        if (message?.includes('"Query Text"')) {
          plans.push(...nodes(explainPlan(message)));
        }
      };

      await db.query(`LOAD 'auto_explain';
        SET LOCAL auto_explain.log_analyze = on; SET LOCAL auto_explain.log_timing = off;
        SET LOCAL auto_explain.log_nested_statements = on; SET LOCAL auto_explain.log_format = 'json';
        SET LOCAL client_min_messages = 'log'; SET LOCAL auto_explain.log_min_duration = 0`);
      db.on("notice", collect);

      try {
        await read();
      } finally {
        db.off("notice", collect);
        await role(db, null);
        await db.query(
          "SET LOCAL auto_explain.log_min_duration = -1; SET LOCAL client_min_messages = 'notice'",
        );
      }

      return plans.filter((plan) => LEDGER.has(plan["Relation Name"] ?? ""));
    }

    it("reads the asked gifts by index for the staff Contributions list and for one gift's detail", () =>
      inTx(db, async () => {
        const { A, admin } = await posting.world();
        const finance = await staff(db, A, "finance");
        const giver = await posting.giver(A);
        const page: string[] = [];

        for (let n = 0; n < 3; n += 1) {
          const stage = await posting.stage(A, admin, { giver });
          await posting.approve(stage);
          page.push(stage.donation);
        }

        const busy = await kit.donor(A, { name: "Busy Giver" });

        const gifts = await kit.postDonatedGifts(
          A,
          busy,
          3000,
          100,
          "DATE '2020-01-01' + n % 900",
        );

        await role(db, null);
        await db.query(
          `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,
             legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
           SELECT tenant_id,posted_gift_id,id,legal_entity_id,currency,'refund_reversal',-1,gen_random_uuid()::text
             FROM public.posted_gift_lines
            WHERE tenant_id = $1 AND posted_gift_id = ANY($2::uuid[])`,
          [A.tenant, gifts],
        );
        await db.query(
          "ANALYZE public.donations, public.staged_gifts, public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries",
        );

        const reads = {
          "Contributions list": async () => {
            const list = await asCaller(
              db,
              finance,
              "SELECT donation_id, line_count FROM public.staff_posted_contribution_rows($1, $2)",
              [A.tenant, page],
            );

            expect(list.message).toBeUndefined();
            expect(list.rows).toHaveLength(page.length);
            expect(list.rows.map((row) => row.line_count)).toEqual([3, 3, 3]);
          },
          "gift detail": async () => {
            await role(db, "service_role");

            const { rows } = await db.query(
              "SELECT line_number FROM public.line_based_gift_lines($1, $2)",
              [A.tenant, page.slice(0, 1)],
            );

            expect(rows).toHaveLength(3);
          },
        };

        for (const [name, read] of Object.entries(reads)) {
          const ledger = await plansOf(read);
          const most = Math.max(...ledger.map(rowsRead));

          expect(ledger.length, name).toBeGreaterThan(3);
          expect(most, name).toBeGreaterThan(0);
          expect(most, name).toBeLessThan(200);
        }
      }));
  },
);
