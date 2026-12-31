import { readFileSync } from "node:fs";
import path from "node:path";

import type { Client } from "pg";
import { expect } from "vitest";

import { readRequiredRow } from "../../../fixtures/pg-results";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readRow, readRowId, readRows } from "../issue-2681/postgres-result";
import { asCaller, outcomeOf, role } from "../issue-2681/wp8a-rest2a-harness";
import {
  assignmentFor,
  setDirectly,
  settingArguments,
  source,
} from "./support-sources-harness";

export { LIVE_BALANCE_MIGRATION as migration } from "../issue-1140/occurrences-harness";

export const inside = (name: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", name),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

export function liveBalanceKit(db: Client) {
  const kit = postingKit(db);

  const at = (instant: string) =>
    postingKit(db, () => Date.parse(instant) / 1000);

  async function flush() {
    await role(db, null);
    await db.query(
      "SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED",
    );
  }

  async function start(when = "'2000-01-01'", zone = "UTC") {
    await role(db, null);
    await db.query(`CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT started_at timestamptz, OUT cutover_zone text)
      RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
      SELECT (${when})::timestamptz, '${zone}'::text $$`);
  }

  async function setup() {
    const { A, admin } = await kit.world();
    await grantAllEntities(db, admin);
    const org = { ...A, finance: admin };
    const x = await assignmentFor(db, org, "Field work");
    const y = await assignmentFor(db, org, "Clean water", false);
    const missionary = await addMissionary(db, org, "Alex Test");

    const link = async (
      to: string | null,
      ...targets: ReturnType<typeof source>[]
    ) => {
      const saved = await setDirectly(
        db,
        admin,
        settingArguments(org, to, targets),
      );

      expect(saved.data).toMatchObject({ outcome: "applied" });
      await role(db, null);
    };

    await link(x, source("missionary", missionary));
    await link(y, source("fund", A.fund));
    await kit.directCorrections(admin);
    await role(db, null);

    const post = async (amount = 10_000, fund = A.fund) => {
      const staged = await kit.stage(A, admin, { lines: [{ amount, fund }] });
      const gift = (await kit.approve(staged)).posted_gift_id;
      await flush();

      return { staged, gift };
    };

    const setZone = async (zone: string) => {
      const saved = await asCaller(
        db,
        admin,
        "SELECT public.set_legal_entity_tax_time_zone($1,$2,$3,$4) AS r",
        [A.tenant, A.entity, zone, "Issuer tax time zone for receipts"],
      );

      expect(outcomeOf(saved)).toMatchObject({ tax_time_zone: zone });
      await role(db, null);
    };

    return { A, admin, x, y, link, missionary, post, setZone };
  }

  async function figures(tenant: string) {
    const { rows } = await db.query(
      `SELECT a.support_assignment_id, b.amount_minor::text AS cents, b.pending_count::int AS pending
         FROM private.field_accounts a
         CROSS JOIN LATERAL private.field_account_live_balance(a.tenant_id,a.id) b
        WHERE a.tenant_id=$1`,
      [tenant],
    );

    return readRows(rows);
  }

  async function kinds(gift: string) {
    const { rows } = await db.query<{ kind: string }>(
      "SELECT kind FROM private.field_account_occurrences WHERE posted_gift_id=$1 ORDER BY recorded_at",
      [gift],
    );

    return rows.map(({ kind }) => kind);
  }

  async function work(gift: string) {
    return (
      await db.query<{ reason: string; last_error_code: string | null }>(
        "SELECT reason, last_error_code FROM private.field_account_gift_work WHERE posted_gift_id=$1",
        [gift],
      )
    ).rows;
  }

  async function history(gift: string) {
    const { rows } = await db.query(
      `SELECT o.kind, a.amount_minor::int AS cents,
              (SELECT count(*)::int FROM private.field_account_coverage c
                WHERE c.occurrence_id=o.id) AS facts
         FROM private.field_account_occurrences o
         JOIN private.field_account_entries a ON a.occurrence_id=o.id AND a.side='account'
        WHERE o.posted_gift_id=$1 ORDER BY o.recorded_at,a.amount_minor`,
      [gift],
    );

    return readRows(rows);
  }

  async function expectExactEntries(gift: string) {
    const { rows } = await db.query(
      `SELECT e.id FROM public.posted_gift_entries e
         JOIN public.posted_gift_lines l ON l.id=e.posted_gift_line_id
         LEFT JOIN private.field_account_coverage c ON c.source_kind='entry'
          AND c.source_id=e.id AND c.posted_gift_line_id=l.id
         LEFT JOIN private.field_account_entries a ON a.occurrence_id=c.occurrence_id
          AND a.posted_gift_line_id=l.id AND a.side='account' AND a.amount_minor=e.amount_delta_cents
        WHERE e.posted_gift_id=$1 GROUP BY e.id,l.is_fee_cover
       HAVING count(a.id)<>CASE WHEN l.is_fee_cover THEN 0 ELSE 1 END
           OR (l.is_fee_cover AND count(c.source_id)<>0)`,
      [gift],
    );

    expect(rows).toEqual([]);
  }

  function onLine(account: string, line: string) {
    return (
      day: string,
      kind: string,
      cents: number,
      control: number,
      ...sources: string[]
    ) => ({ account, line, day, kind, cents, control, sources });
  }

  async function activity(gift: string, splitTransfer = false) {
    const { rows } = await db.query(
      `SELECT o.kind, o.occurred_on::text AS day, a.support_assignment_id AS account,
              e.posted_gift_line_id AS line, e.amount_minor::int AS cents,
              (SELECT c.amount_minor::int FROM private.field_account_entries c
                WHERE c.occurrence_id=o.id AND c.posted_gift_line_id=e.posted_gift_line_id
                  AND c.side='control' AND (NOT $2 OR c.amount_minor=-e.amount_minor)) AS control,
              ARRAY(SELECT CASE WHEN c.source_kind='entry' THEN p.source_key
                                ELSE c.source_kind || ':' || c.source_id END
                      FROM private.field_account_coverage c
                      LEFT JOIN public.posted_gift_entries p ON p.id=c.source_id
                       AND p.posted_gift_id=o.posted_gift_id AND p.posted_gift_line_id=c.posted_gift_line_id
                     WHERE c.occurrence_id=o.id AND c.posted_gift_line_id=e.posted_gift_line_id
                       AND (NOT $2 OR o.kind<>'gift_moved' OR p.amount_delta_cents=e.amount_minor
                            OR (c.source_kind='successor' AND e.amount_minor>0))
                     ORDER BY c.source_kind) AS sources
         FROM private.field_account_occurrences o
         JOIN private.field_account_entries e ON e.occurrence_id=o.id AND e.side='account'
         JOIN private.field_accounts a ON a.id=e.field_account_id
         JOIN public.posted_gift_lines l ON l.id=e.posted_gift_line_id
        WHERE o.posted_gift_id=$1 ORDER BY o.recorded_at,l.line_number`,
      [gift, splitTransfer],
    );

    return readRows(rows);
  }

  async function retry(gift: string) {
    await role(db, null);
    await db.query("SELECT set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");

    const { rows } = await db.query(
      "SELECT public.settle_due_field_account_gift($1) AS result",
      [gift],
    );

    await flush();

    return readRow(rows[0]);
  }

  async function dueGifts() {
    await role(db, "service_role");

    const { rows } = await db.query<{ gift_id: string }>(
      "SELECT gift_id FROM public.due_field_account_gifts(100)",
    );

    await role(db, null);

    return rows.map((row) => row.gift_id);
  }

  async function firstLine(gift: string) {
    const { rows } = await db.query(
      "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id=$1 AND line_number=1",
      [gift],
    );

    return readRowId(rows[0]);
  }

  async function roundTrip(
    refundBeforeReturn: boolean,
    firstLink?: "early" | "late",
  ) {
    const { A, admin, link, x, y } = await setup();
    await start();
    const origin = firstLink ? await addFund(db, A, "Original fund") : A.fund;
    const target = await addFund(db, A, "Intermediate fund");

    const { rows } = await db.query<{ day: string; seconds: number }>(
      "SELECT (now() AT TIME ZONE 'UTC')::date::text AS day, floor(extract(epoch FROM now()))::int AS seconds",
    );

    const { day, seconds } = readRequiredRow(rows[0]);
    const timed = postingKit(db, () => seconds);

    const staged = await timed.stage(A, admin, {
      lines: [{ amount: 10_000, fund: origin }],
    });

    const gift = (await timed.approve(staged)).posted_gift_id;
    await flush();
    const line = await firstLine(gift);

    const move = async (fundId: string) => {
      const result = await kit.correct(admin, gift, "fund_correction", {
        lineId: line,
        fundId,
      });

      await flush();

      return readRowId(result);
    };

    const refund = async () => {
      const result = await timed.event(staged, "refund", "succeeded", 1000);
      await flush();

      return result.id;
    };

    const outbound = await move(target);
    const early = refundBeforeReturn ? await refund() : null;

    if (firstLink === "early") {
      await link(x, source("fund", target));
      await retry(gift);
    }

    const back = await move(A.fund);

    return {
      A,
      admin,
      origin,
      link,
      x,
      y,
      target,
      gift,
      line,
      day,
      outbound,
      back,
      early,
      refund,
    };
  }

  return {
    activity,
    at,
    dueGifts,
    expectExactEntries,
    figures,
    firstLine,
    flush,
    history,
    kinds,
    kit,
    onLine,
    retry,
    roundTrip,
    setup,
    start,
    work,
  };
}
