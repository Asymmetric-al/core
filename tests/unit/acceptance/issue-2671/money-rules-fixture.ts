import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  ADMIN_URL,
  begin,
  missionary,
  rest2aWorld,
  role,
  secondEntityBinding,
  signedInStep,
  staff,
  verifiedActor,
  type Attempt,
  type GiftRequest,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  type World,
  type GiftCase,
  type Footprint,
  type StoredLine,
  refusalOf,
} from "./money-rules-cases";
const FOOTPRINT = `
  SELECT (SELECT count(*) FROM public.donations WHERE tenant_id = ANY($1::uuid[]))::int AS intakes,
         (SELECT count(*) FROM public.donation_intake_lines WHERE tenant_id = ANY($1::uuid[]))::int AS lines,
         (SELECT count(*) FROM public.donation_intake_contacts WHERE tenant_id = ANY($1::uuid[]))::int AS contacts,
         (SELECT count(*) FROM public.donation_intake_requests WHERE tenant_id = ANY($1::uuid[]))::int AS keys,
         (SELECT count(*) FROM public.donation_saga_outbox WHERE tenant_id = ANY($1::uuid[]))::int AS requests,
         (SELECT count(*) FROM public.audit_logs WHERE tenant_id = ANY($1::uuid[]))::int AS audit,
         (SELECT count(*) FROM public.crm_command_logs WHERE tenant_id = ANY($1::uuid[]))::int AS commands,
         (SELECT count(*) FROM public.donors WHERE tenant_id = ANY($1::uuid[]))::int AS donors,
         (SELECT count(*) FROM public.parties WHERE tenant_id = ANY($1::uuid[]))::int AS parties,
         (SELECT count(*) FROM public.staged_gifts WHERE tenant_id = ANY($1::uuid[]))::int AS staged,
         (SELECT count(*) FROM public.staged_gift_allocations WHERE tenant_id = ANY($1::uuid[]))::int AS allocations,
         (SELECT count(*) FROM public.staged_gift_holds WHERE tenant_id = ANY($1::uuid[]))::int AS holds`;

const LINES = `
  SELECT line_number, fund_id, missionary_id, is_fee_cover, amount::bigint AS amount, legal_entity_id
    FROM public.%TABLE% WHERE %KEY% = $1 ORDER BY line_number`;

export const storedLines = (
  rows: Array<Record<string, unknown>>,
): StoredLine[] =>
  rows.map((r) => ({
    line_number: r.line_number as number,
    fund_id: r.fund_id as string | null,
    missionary_id: r.missionary_id as string | null,
    is_fee_cover: r.is_fee_cover as boolean,
    amount: Number(r.amount),
    legal_entity_id: r.legal_entity_id as string,
  }));

export function moneyFixture() {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  let world: World;
  async function footprint(): Promise<Footprint> {
    await role(db, null);
    return (
      await db.query(FOOTPRINT, [[world.side.tenant, world.other.tenant]])
    ).rows[0] as Footprint;
  }

  async function linesOf(table: string, key: string, id: string) {
    await role(db, null);
    return storedLines(
      (
        await db.query(LINES.replace("%TABLE%", table).replace("%KEY%", key), [
          id,
        ])
      ).rows,
    );
  }

  async function commitChecks(
    scope: "all" | "allocation-delete" = "all",
  ): Promise<string | null> {
    await role(db, null);
    try {
      await db.query(
        scope === "allocation-delete"
          ? "SAVEPOINT money_commit; SET CONSTRAINTS public.staged_gift_allocations_delete_balance IMMEDIATE"
          : "SAVEPOINT money_commit; SET CONSTRAINTS ALL IMMEDIATE",
      );
      return null;
    } catch (error) {
      return refusalOf(error as { code?: string; message?: string });
    } finally {
      await db.query(
        "ROLLBACK TO money_commit; RELEASE SAVEPOINT money_commit",
      );
    }
  }

  function request(c: GiftCase, key = randomUUID()): GiftRequest {
    return {
      host: c.caller === "guest" ? world.host : world.home,
      surface: c.caller === "guest" ? "website" : "donor_account",
      key,
      lines: c.lines.map((l) => ({
        ...(l.target.fund === undefined
          ? { missionary: l.target.missionary }
          : { fund: l.target.fund }),
        amount: l.amount,
      })),
      fee: c.fee,
      actor: c.caller === "guest" ? null : world.giver,
    };
  }

  async function call(c: GiftCase): Promise<Attempt> {
    return c.caller === "guest"
      ? begin(db, request(c))
      : signedInStep(db, request(c), "begin");
  }

  async function setup() {
    await db.connect();
    await db.query("BEGIN");
    const w = await rest2aWorld(db);
    const second = await secondEntityBinding(db, w.A);
    const insertFund = async (
      entity: string,
      name: string,
      visibility: string,
      worker: string | null = null,
      purpose: string | null = null,
    ) => {
      await role(db, null);
      return (
        await db.query(
          `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility, missionary_id, system_purpose)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [w.A.tenant, entity, name, visibility, worker, purpose],
        )
      ).rows[0].id as string;
    };
    const secondFee = await insertFund(
      w.A.otherEntity,
      "Second entity fee cover",
      "hidden",
      null,
      "fee_cover",
    );
    const workerFirst = await missionary(db, w.A);
    const workerSecond = await missionary(db, w.A, w.A.otherEntity);
    const listedFirst = await insertFund(w.A.entity, "Listed fund", "listed");
    const workerFundFirst = await insertFund(
      w.A.entity,
      "Worker fund",
      "listed",
      workerFirst,
    );
    const workerFundSecond = await insertFund(
      w.A.otherEntity,
      "Second entity worker fund",
      "direct_link_only",
      workerSecond,
    );
    const giver = verifiedActor();
    await role(db, null);
    await db.query(
      "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
      [giver.user_id, giver.email],
    );
    await db.query(
      "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true)",
      [giver.user_id, w.A.tenant],
    );
    world = {
      side: w.A,
      other: w.B,
      host: w.hostsA.site,
      home: w.hostsA.home,
      giver,
      reviewer: await staff(db, w.A, "finance"),
      entityId: { first: w.A.entity, second: w.A.otherEntity },
      account: { first: w.A.account, second: second.account },
      feeFund: { first: w.feeA, second: secondFee },
      targets: {
        first: [
          { fund: w.A.fund, entity: "first" },
          { fund: listedFirst, entity: "first" },
          { fund: workerFundFirst, entity: "first" },
          { missionary: workerFirst, entity: "first" },
        ],
        second: [
          { fund: second.fund, entity: "second" },
          { fund: workerFundSecond, entity: "second" },
          { missionary: workerSecond, entity: "second" },
        ],
      },
    };
    return world;
  }
  async function close() {
    try {
      await db.query("ROLLBACK");
    } finally {
      await db.end();
    }
  }
  return { db, setup, close, call, footprint, linesOf, commitChecks };
}
