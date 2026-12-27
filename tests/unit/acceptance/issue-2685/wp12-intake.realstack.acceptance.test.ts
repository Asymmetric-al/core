import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRow, readText } from "../../../fixtures/pg-results";
import { isObject } from "../../helpers/workflow-values";
import { firstMonthlyCheckout } from "./monthly-checkout-fixture";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  CORE_DONOR_NAME,
  actorOf,
  attempt,
  donorAssignment,
  existingDonor,
  giver,
  inTx,
  person,
  role,
  world,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import { endClean } from "../issue-2681/wp8a-rest2a-harness";

import type { Json } from "@asym/database/types";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("starting a monthly gift", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  async function service(command: ReturnType<typeof recurringCommand>) {
    const values = Object.entries<Json | undefined>(command.args);

    const params = values
      .map(([name], index) => `${name} => $${index + 1}`)
      .join(",");

    const sql = `SELECT public.${command.fn}(${params}) AS r`;

    const args = values.map(([, value]) =>
      isObject(value) ? JSON.stringify(value) : value,
    );

    await role(db, null);
    await db.query("SELECT set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);

    return result;
  }

  it("freezes two destinations and fee cover into one pending group, one occurrence and one send", () =>
    inTx(db, async () => {
      const { A, siteA, workerA, workerB } = await world(db);
      const key = randomUUID();

      const begin = (worker: string, cents: number, anchorDate: string) =>
        service(
          recurringCommand(
            siteA.host,
            {
              key,
              surface: "website",
              mode: "guest",
              cadence: "monthly",
              anchorDate,
              paymentMethod: "card",
              isAnonymous: false,
              coverFees: true,
              sourceCode: "appeal",
              lines: [
                { fundId: A.fund, amountCents: 3000 },
                { missionaryId: worker, amountCents: cents },
              ],
              contact: { email: "guest@example.test", firstName: "Guest" },
              challengeToken: "test",
            },
            null,
          ),
        );

      for (const date of ["2000-01-31", "2099-01-31"]) {
        await expect(begin(workerA, 2000, date)).resolves.toMatchObject({
          code: "22023",
          message: "schedule_changed",
        });
      }

      await expect(
        begin(workerB, 2000, new Date().toISOString().slice(0, 10)),
      ).resolves.toMatchObject({
        code: "22023",
        message: "target_not_found",
      });
      expect(
        (
          await db.query(
            `SELECT (SELECT count(*)::int FROM public.recurring_groups WHERE tenant_id=$1) AS gifts,
                    (SELECT count(*)::int FROM public.recurring_provider_ops WHERE tenant_id=$1) AS sends`,
            [A.tenant],
          )
        ).rows,
      ).toEqual([{ gifts: 0, sends: 0 }]);

      const { result: first, anchor: today } = await firstMonthlyCheckout(
        db,
        (anchor) => begin(workerA, 2000, anchor),
      );

      expect(first).toMatchObject({
        ok: true,
        rows: [
          {
            r: {
              outcome: "created",
              amount_cents: 5180,
              status: "pending",
              anchor_date: today,
            },
          },
        ],
      });
      const replay = await begin(workerA, 2000, today);
      expect(replay).toMatchObject({
        ok: true,
        rows: [
          {
            r: {
              outcome: "replayed",
              first_invoice_paid: false,
              anchor_date: today,
            },
          },
        ],
      });
      await expect(begin(workerA, 2000, "2000-01-31")).resolves.toMatchObject({
        code: "23505",
      });
      await expect(begin(workerA, 2100, today)).resolves.toMatchObject({
        code: "23505",
      });

      const result = await db.query(
        `
 SELECT g.id,g.commitment_status AS status,g.site_id,g.donor_id,g.provider_account_id,g.livemode,
 o.expected_cents::int,o.occ_num,op.id AS op_id,op.idem_key,op.request_kind,op.status AS op_state,
 (SELECT count(*)::int FROM public.recurring_line_terms t WHERE t.tenant_id=g.tenant_id AND t.group_id=g.id AND t.term_rev=1) AS terms
 FROM public.recurring_groups g JOIN public.recurring_provider_ops op ON op.tenant_id=g.tenant_id AND op.group_id=g.id
 JOIN public.recurring_occurrences o ON o.tenant_id=g.tenant_id AND o.cohort_id=op.cohort_id
 WHERE g.tenant_id=$1`,
        [A.tenant],
      );

      expect(result.rows).toHaveLength(1);
      const row = readRow(result.rows[0]);
      expect(row).toMatchObject({
        status: "pending",
        site_id: siteA.siteId,
        donor_id: null,
        provider_account_id: A.account,
        livemode: false,
        expected_cents: 5180,
        occ_num: 1,
        request_kind: "create_subscription",
        op_state: "queued",
        terms: 3,
        idem_key: `rec:${readText(row.id)}:create_subscription`,
      });
    }));

  it("requires a linked account in the target organization before any signed-in subscription and binds each login to its key", () =>
    inTx(db, async () => {
      const { A, B, workerA } = await world(db);
      const key = randomUUID();

      const begin = (
        who: Parameters<typeof actorOf>[0],
        anchorDate = new Date().toISOString().slice(0, 10),
      ) =>
        service(
          recurringCommand(
            CORE_DONOR_NAME,
            {
              key,
              surface: "donor_account",
              mode: "signed_in",
              cadence: "monthly",
              anchorDate,
              paymentMethod: "card",
              isAnonymous: false,
              coverFees: false,
              lines: [{ missionaryId: workerA, amountCents: 2500 }],
              contact: {
                email: who.email,
                firstName: "Example",
                lastName: "Donor",
              },
              challengeToken: "test",
            },
            actorOf(who),
          ),
        );

      const linked = async (side: typeof A) => {
        const login = await person(db, side, { link: true });
        await donorAssignment(db, side.tenant, login.user);

        return { ...login, confirmed: true };
      };

      const elsewhere = await linked(B);
      await expect(begin(elsewhere)).resolves.toMatchObject({ code: "42501" });
      await donorAssignment(db, A.tenant, elsewhere.user);
      await expect(begin(elsewhere)).resolves.toMatchObject({ code: "42501" });
      const unlinked = await giver(db, [A]);
      await expect(begin(unlinked)).resolves.toMatchObject({
        code: "42501",
        message: "donor_assignment_required",
      });
      await existingDonor(db, A, {
        name: "Example Donor",
        email: unlinked.email,
      });
      await expect(begin(unlinked)).resolves.toMatchObject({
        code: "42501",
        message: "donor_assignment_required",
      });
      expect(
        (
          await db.query(
            `SELECT (SELECT count(*)::int FROM public.recurring_groups WHERE tenant_id=$1) AS gifts,
                  (SELECT count(*)::int FROM public.recurring_provider_ops WHERE tenant_id=$1) AS sends,
                  (SELECT count(*)::int FROM public.account_links WHERE tenant_id=$1 AND user_id=$2) AS links`,
            [A.tenant, unlinked.user],
          )
        ).rows,
      ).toEqual([{ gifts: 0, sends: 0, links: 0 }]);

      const who = await linked(A);
      await expect(begin(who, "2000-01-31")).resolves.toMatchObject({
        code: "22023",
        message: "schedule_changed",
      });
      const first = await firstMonthlyCheckout(db, (date) => begin(who, date));

      expect(first.result).toMatchObject({ ok: true });
      await expect(begin(who, first.anchor)).resolves.toMatchObject({
        ok: true,
      });

      const other = await linked(A);

      const second = await firstMonthlyCheckout(db, (date) =>
        begin(other, date),
      );

      expect(second.result).toMatchObject({ ok: true });

      const contacts = await db.query(
        "SELECT actor_user_id FROM public.recurring_intake_contacts WHERE tenant_id=$1",
        [A.tenant],
      );

      expect(contacts.rows).toHaveLength(2);
      expect(contacts.rows).toContainEqual({ actor_user_id: who.user });
    }));
});
