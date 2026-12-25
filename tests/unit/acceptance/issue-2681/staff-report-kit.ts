import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { postgrestOverPg } from "../issue-2671/postgrest-over-pg";
import { readRow, readRowId, readText } from "./postgres-result";
import { enterAs, feeFund, role } from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const LEDGER_ROUTE =
  /^\/rest\/v1\/(?:rpc\/|donations$|contribution_adjustments$)/;

export type LedgerRead = { route: string; nth: number };

export function staffSession(
  db: Client,
  who: Staff,
  afterRead?: (read: LedgerRead) => Promise<void>,
) {
  const ledgerReads: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  const answer = postgrestOverPg({
    db,
    caller: who,
    maxRows: 1000,
  });

  async function serve(request: Request) {
    const address = new URL(request.url);
    const response = await answer(address, request);

    if (LEDGER_ROUTE.test(address.pathname)) {
      const route = address.pathname.slice("/rest/v1/".length);
      ledgerReads.push(route);
      await afterRead?.({
        route,
        nth: ledgerReads.filter((read) => read === route).length,
      });
    }

    return response;
  }

  const client = createFakeSupabaseClient((input, init) => {
    const request = new Request(input, init);
    const next = queue.then(() => serve(request));
    queue = next.catch(() => null);

    return next;
  });

  return { client, ledgerReads };
}

export type GiftLine = {
  cents: number;
  fund?: string;
  missionary?: string;
  fee?: boolean;
};

export type Books = { entity: string; currency: string; fund: string };

export function givingKit(db: Client) {
  let clock = 0;

  async function donor(
    side: Side,
    values: {
      name?: string | null;
      organization?: string | null;
      preferences?: JsonObject;
    } = {},
  ) {
    await role(db, null);
    const party = randomUUID();
    await db.query(
      "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Giver party')",
      [party, side.tenant],
    );

    const created = await db.query(
      `INSERT INTO public.donors (tenant_id, party_id, name, organization, giving_preferences)
       VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
      [
        side.tenant,
        party,
        values.name ?? null,
        values.organization ?? null,
        JSON.stringify(values.preferences ?? {}),
      ],
    );

    return readRowId(created.rows[0]);
  }

  async function gift(
    side: Side,
    giver: string,
    date: string,
    lines: GiftLine[],
    options: {
      anonymous?: boolean;
      books?: Books;
      donation?: string;
      imported?: boolean;
    } = {},
  ) {
    const entity = options.books?.entity ?? side.entity;
    const currency = options.books?.currency ?? "usd";
    const fee = lines.some((line) => line.fee) ? await feeFund(db, side) : null;

    function fundOf(line: GiftLine) {
      if (line.fee) {
        return fee;
      }

      return line.missionary
        ? null
        : (line.fund ?? options.books?.fund ?? side.fund);
    }

    await role(db, null);
    const id = randomUUID();
    await db.query(
      `INSERT INTO public.posted_gifts(id,tenant_id,donation_id,source_occurrence_key,posting_kind,donor_id,
         legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,
         import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
       VALUES($1,$2,$3,$1::uuid::text,$4,$5,$6,$7,$8,$9,$10::date,$11,$12,$13,$14,$14,$15)`,
      [
        id,
        side.tenant,
        options.donation ?? null,
        options.imported ? "import" : "manual",
        giver,
        entity,
        lines.reduce((sum, line) => sum + line.cents, 0),
        lines.reduce((sum, line) => sum + (line.fee ? line.cents : 0), 0),
        currency,
        date,
        options.anonymous ?? false,
        options.imported ?? false,
        options.imported ? randomUUID() : null,
        options.imported ? "recorded_outside_asym" : "issuer_tax_id_missing",
        options.imported ? "import" : "human",
      ],
    );
    await db.query(
      `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
         fund_id,missionary_id,amount,is_fee_cover)
       SELECT $1,$2,$3,$4,a.n,a.fund,a.missionary,a.cents,a.fee
         FROM jsonb_to_recordset($5::jsonb) AS a(n int,fund uuid,missionary uuid,cents bigint,fee boolean)`,
      [
        side.tenant,
        id,
        entity,
        currency,
        JSON.stringify(
          lines.map((line, index) => ({
            n: index + 1,
            fund: fundOf(line),
            missionary: line.missionary ?? null,
            cents: line.cents,
            fee: line.fee ?? false,
          })),
        ),
      ],
    );
    await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
    await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

    return id;
  }

  async function postGifts(
    side: Side,
    giver: string,
    count: number,
    firstCents: number,
    dateSql: string,
    donations: readonly string[] = [],
  ) {
    await role(db, null);

    const posted = await db.query(
      `WITH gifts AS (
         INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode,donation_id)
         SELECT $1,gen_random_uuid()::text,'manual',$2,$3,$5::bigint + n * 3,'usd',${dateSql},
           'issuer_tax_id_missing','issuer_tax_id_missing','human',($7::uuid[])[n + 1]
           FROM generate_series(0,$6::int - 1) AS n RETURNING id, amount
       ), lines AS (
         INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
         SELECT $1,id,$3,'usd',1,$4,amount FROM gifts
         RETURNING posted_gift_id
       )
       SELECT id::text AS id FROM gifts`,
      [
        side.tenant,
        giver,
        side.entity,
        side.fund,
        firstCents,
        count,
        donations,
      ],
    );

    await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
    await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

    return posted.rows.map((row) => readRowId(row));
  }

  async function postDonatedGifts(
    side: Side,
    giver: string,
    count: number,
    firstCents: number,
    dateSql: string,
  ) {
    await enterAs(db, "tenant_guard", side.tenant);

    const donated = await db.query(
      `INSERT INTO public.donations(tenant_id,legal_entity_id,payment_account_binding_id,
         provider_account_ref,livemode,amount,currency)
       SELECT $1,$2,$3,$4,false,$5::bigint + n * 3,'usd' FROM generate_series(0,$6::int - 1) AS n
       RETURNING id::text AS id`,
      [side.tenant, side.entity, side.binding, side.account, firstCents, count],
    );

    return await postGifts(
      side,
      giver,
      count,
      firstCents,
      dateSql,
      donated.rows.map((row) => readRowId(row)),
    );
  }

  async function book(giftId: string, kind: string, cents: number, line = 0) {
    await role(db, null);
    clock += 1;

    const booked = await db.query(
      `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,
         legal_entity_id,currency,entry_kind,amount_delta_cents,source_key,effective_at,created_at)
       SELECT l.tenant_id,l.posted_gift_id,l.id,l.legal_entity_id,l.currency,$3,$2,gen_random_uuid()::text,
              now() + make_interval(secs => $4), now() + make_interval(secs => $4)
         FROM public.posted_gift_lines AS l
        WHERE l.posted_gift_id = $1 AND NOT l.is_fee_cover
        ORDER BY l.line_number
        LIMIT 1 OFFSET $5`,
      [giftId, cents, kind, clock, line],
    );

    if (booked.rowCount !== 1) {
      throw new Error(`No designation line to book on for ${giftId}`);
    }
  }

  const refund = (giftId: string, cents: number, line = 0) =>
    book(giftId, "refund_reversal", -Math.abs(cents), line);

  const reinstate = (giftId: string, cents: number, line = 0) =>
    book(giftId, "refund_reinstatement", Math.abs(cents), line);

  async function succeed(
    side: Side,
    actor: Staff,
    giftId: string,
    action: "fund_correction" | "anonymity_correction" | "imported_void",
    change: {
      from?: string;
      to?: string;
      anonymous?: boolean;
      line?: number;
    } = {},
  ) {
    await role(db, null);

    const recorded = await db.query(
      `INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,
         command_digest,action,posted_gift_line_id,previous_fund_id,fund_id,is_anonymous,reason,
         actor_user_id,actor_assignment_id)
       SELECT $1::uuid,$2::uuid,COALESCE(max(s.revision),0)+1,(array_agg(s.id ORDER BY s.revision DESC))[1],
         gen_random_uuid(),decode(repeat('03',32),'hex'),$3::text,
         CASE WHEN $3::text = 'fund_correction' THEN
           (SELECT l.id FROM public.posted_gift_lines AS l
             WHERE l.tenant_id=$1 AND l.posted_gift_id=$2 AND NOT l.is_fee_cover
             ORDER BY l.line_number LIMIT 1 OFFSET $9) END,
         $4::uuid,$5::uuid,$6::boolean,'Staff report fixture',$7::uuid,$8::uuid
         FROM public.posted_gift_successors AS s WHERE s.tenant_id=$1 AND s.posted_gift_id=$2`,
      [
        side.tenant,
        giftId,
        action,
        change.from ?? null,
        change.to ?? null,
        change.anonymous ?? null,
        actor.user,
        actor.assignment,
        change.line ?? 0,
      ],
    );

    if (recorded.rowCount !== 1) {
      throw new Error(`No ${action} was recorded on ${giftId}`);
    }
  }

  const moveFund = (
    side: Side,
    actor: Staff,
    giftId: string,
    from: string,
    to: string,
    line = 0,
  ) => succeed(side, actor, giftId, "fund_correction", { from, to, line });

  async function giftAt(side: Side, end: "newest" | "oldest", offset = 0) {
    await role(db, null);
    const oldest = end === "oldest";

    const found = await db.query(
      `SELECT id::text AS id FROM public.posted_gifts
        WHERE tenant_id = $1
        ORDER BY gift_date ${oldest ? "ASC" : "DESC"}, id ${oldest ? "ASC" : "DESC"}
        LIMIT 1 OFFSET $2`,
      [side.tenant, offset],
    );

    return readText(readRow(found.rows[0]).id);
  }

  async function fund(
    side: Side,
    name: string,
    options: {
      kind?: "organization" | "project";
      worker?: string;
    } = {},
  ) {
    await role(db, null);

    const created = await db.query(
      `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, missionary_id, public_visibility)
       VALUES ($1, $2, $3, $4, $5, 'direct_link_only') RETURNING id`,
      [
        side.tenant,
        side.entity,
        name,
        options.worker ? "missionary" : (options.kind ?? "project"),
        options.worker ?? null,
      ],
    );

    return readRowId(created.rows[0]);
  }

  async function legacyGift(
    side: Side,
    giver: string | null,
    cents: number,
    options: {
      date?: string;
      status?: string;
      refund?: number;
      fund?: string | null;
      missionary?: string | null;
      currency?: string;
      anonymous?: boolean;
    } = {},
  ) {
    await role(db, null);
    const id = randomUUID();
    await db.query(
      `INSERT INTO public.donations (id, tenant_id, donor_id, amount, currency, status, gift_date,
         refund_amount, fund_id, missionary_id, intake_format, is_anonymous)
       VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, 'legacy_header', $11)`,
      [
        id,
        side.tenant,
        giver,
        cents,
        options.currency ?? "usd",
        options.status ?? "completed",
        options.date ?? "2026-02-15",
        options.refund ?? 0,
        options.fund === undefined ? side.fund : options.fund,
        options.missionary ?? null,
        options.anonymous ?? null,
      ],
    );

    return id;
  }

  async function correctLegacy(
    side: Side,
    donationId: string,
    values: unknown,
    status: "applied" | "reversed" = "applied",
  ) {
    await role(db, null);
    clock += 1;
    await db.query(
      `INSERT INTO public.contribution_adjustments (tenant_id, donation_id, adjustment_type, status,
         effective_values, reason, source_surface, created_at)
       VALUES ($1, $2, 'correction', $3, $4::jsonb, 'Staff report fixture', 'api',
         now() + make_interval(secs => $5))`,
      [side.tenant, donationId, status, JSON.stringify(values), clock],
    );
  }

  async function setLegacyRefund(
    side: Side,
    donationId: string,
    cents: number,
  ) {
    await role(db, null);

    const updated = await db.query(
      `UPDATE public.donations
          SET refund_amount = $3, refunded_at = now(), updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [side.tenant, donationId, cents],
    );

    if (updated.rowCount !== 1) {
      throw new Error(`No legacy gift ${donationId}`);
    }
  }

  async function allowOlderGifts() {
    await role(db, null);
    await db.query(
      "ALTER TABLE public.donations DROP CONSTRAINT IF EXISTS donations_identity_inputs_check",
    );
    await db.query(
      "ALTER TABLE public.posted_gifts DROP CONSTRAINT IF EXISTS posted_gifts_donation_fk",
    );
  }

  return {
    allowOlderGifts,
    book,
    correctLegacy,
    donor,
    fund,
    gift,
    giftAt,
    legacyGift,
    moveFund,
    postDonatedGifts,
    postGifts,
    refund,
    reinstate,
    setLegacyRefund,
    succeed,
  };
}
