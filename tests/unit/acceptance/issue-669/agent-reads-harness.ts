import type pg from "pg";

import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  asCaller,
  attempt,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Attempt, Staff } from "../issue-2681/wp8a-rest1-harness";
import { sampleBook } from "../issue-3702/accounting-reports-book";
import { made } from "./agent-commands-harness";
import { connect, websiteOf } from "./agent-proof-harness";

export const TAKE = "SELECT public.take_agent_request($1, $2) AS r";

export const CAN = "SELECT public.agent_can_view_accounting($1, $2) AS r";

export const REPORT =
  "SELECT public.agent_read_accounting_report($1, $2, $3, $4) AS r";

export const GAPS =
  "SELECT public.agent_read_accounting_report_gaps($1, $2, $3) AS r";

const ANNAS_REPORT =
  "SELECT public.read_accounting_report($1, $2, $3, $4) AS r";

const ANNAS_GAPS = "SELECT public.read_accounting_report_gaps($1, $2, $3) AS r";

export const ADMITTED = { outcome: "admitted" };

export const ALLOWED = { outcome: "allowed" };

export const refusedFor = (reason: "credential" | "right" | "busy") => ({
  outcome: "agent_refused",
  reason,
});

export async function giveEntity(
  db: pg.Client,
  { tenant, assignment }: Staff,
  entity: string,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
     VALUES ($1, $2, 'legal_entity', $3)`,
    [tenant, assignment, entity],
  );
}

export async function agentWithBooks(db: pg.Client, host = "a.example") {
  const book = await sampleBook(db);
  const { tenant, entity: north } = book.org;
  const anna = await staff(db, { tenant }, "admin");
  const ben = await staff(db, { tenant }, "admin");
  const agent = await made(db, anna, { name: "Books" });
  const website = await websiteOf(db, tenant, host);
  const world = { tenant, anna, ben, agent, north, website };

  return { ...world, book, connected: await connect(db, world) };
}

export type AgentWithBooks = Awaited<ReturnType<typeof agentWithBooks>>;

export async function asServer(
  db: pg.Client,
  sql: string,
  values: readonly unknown[],
) {
  await db.query(
    `SELECT set_config(name, '', true)
       FROM unnest(ARRAY['request.jwt.claims', 'request.headers', 'app.current_tenant_id']) AS name`,
  );
  await role(db, "service_role");
  const answer = await attempt(db, sql, [...values]);
  await role(db, null);

  return answer;
}

export const answerOf = (answer: Attempt) => {
  if (!answer.ok) {
    throw new Error(`failed: ${answer.code} ${answer.message}`);
  }

  return readRow(answer.rows[0]).r;
};

export function inOrder(answer: unknown) {
  const { figures, ...rest } = readRow(answer);

  return Array.isArray(figures)
    ? { ...rest, figures: figures.map((one) => JSON.stringify(one)).toSorted() }
    : rest;
}

export const annasReport = async (
  db: pg.Client,
  { anna, tenant, north }: Pick<AgentWithBooks, "anna" | "tenant" | "north">,
  [first, last]: readonly (string | null)[],
) =>
  answerOf(
    await asCaller(db, anna, ANNAS_REPORT, [tenant, north, first, last]),
  );

export const annasGaps = async (
  db: pg.Client,
  { anna, tenant, north }: Pick<AgentWithBooks, "anna" | "tenant" | "north">,
  last: string | null,
) => answerOf(await asCaller(db, anna, ANNAS_GAPS, [tenant, north, last]));

export async function auditOf(db: pg.Client, tenant: string, action: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT user_id, resource_type, resource_id, details, acted_by_agent, token_id, human_owner_id
       FROM public.audit_logs WHERE tenant_id = $1 AND action = $2`,
    [tenant, action],
  );

  return readRows(rows);
}

export async function countsOf(db: pg.Client, agent: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT bucket, requests FROM private.agent_request_counts
      WHERE service_account_id = $1 ORDER BY bucket`,
    [agent],
  );

  return readRows(rows);
}

export async function fill(
  db: pg.Client,
  { tenant, agent }: { tenant: string; agent: { id: string } },
  bucket: "live" | "refused",
  { requests = 60, secondsAgo = 0 } = {},
) {
  await role(db, null);
  await db.query(
    `INSERT INTO private.agent_request_counts
       (tenant_id, service_account_id, bucket, window_started_at, requests, last_request_at)
     VALUES ($1, $2, $3, clock_timestamp() - make_interval(secs => $5), $4, clock_timestamp())
     ON CONFLICT ON CONSTRAINT agent_request_counts_pkey DO UPDATE
       SET window_started_at = EXCLUDED.window_started_at, requests = EXCLUDED.requests`,
    [tenant, agent.id, bucket, requests, secondsAgo],
  );
}
