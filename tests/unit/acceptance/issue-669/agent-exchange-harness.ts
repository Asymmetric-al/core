import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";

import { readRow } from "../issue-2681/postgres-result";
import { enterAs, role } from "../issue-2681/wp8a-rest1-harness";
import { changed } from "../issue-3581/assignment-legal-entities-harness";
import { addRow, books, connectionRow, inMinutes } from "./agent-proof-harness";
import { one } from "./nhi-harness";

export const CHALLENGE = "A".repeat(43);
export const REDIRECT = "https://client.example/callback";
export const CLIENT = "https://client.example/metadata";

export const pair = () => ({
  access: randomBytes(32),
  refresh: randomBytes(32),
});

export const credential = { outcome: "agent_refused", reason: "credential" };
export const right = { outcome: "agent_refused", reason: "right" };
export const issued = { outcome: "issued", scope: ["accounting.view"] };

export const paused = {
  outcome: "wait",
  because: "paused",
  retry_after_seconds: 3600,
};

export async function allowed(db: pg.Client) {
  const world = await books(db);
  await changed(db, world.ben, {
    membership: world.anna.assignment,
    scope: "all_legal_entities",
  });
  await role(db, null);
  const id = randomUUID();
  const code = randomBytes(32);
  const { allowed_by_assignment_id, ...connection } = connectionRow(world);

  const row = {
    ...connection,
    id,
    assignment_id: allowed_by_assignment_id,
    session_id: randomUUID(),
    redirect_uri: REDIRECT,
    client_read_at: new Date(),
    client_state: "example state",
    code_challenge: CHALLENGE,
    expires_at: inMinutes(15),
    decision: "allowed",
    decided_at: new Date(),
    code_digest: code,
    code_expires_at: inMinutes(1),
  };

  await addRow(db, "authz.agent_authorization_requests", row);

  return { ...world, id, code, row, first: pair(), next: pair() };
}

export type Allowed = Awaited<ReturnType<typeof allowed>>;

export const CODE =
  "SELECT public.exchange_agent_code($1,$2,$3,$4,$5,$6,$7) AS result";

export const REFRESH =
  "SELECT public.exchange_agent_refresh($1,$2,$3,$4,$5) AS result";

export const REVOKE_TOKEN =
  "SELECT public.end_agent_connection_by_token($1,$2) AS result";

export async function call(db: pg.Client, sql: string, values: unknown[]) {
  await enterAs(db, "service_role", "");
  const answer = readRow((await one(db, sql, values)).result);
  await role(db, null);

  return answer;
}

type Asked = {
  digest?: Buffer;
  client?: string;
  address?: string;
  redirect?: string;
  challenge?: string;
  judge?: boolean;
};

export const exchange = (db: pg.Client, w: Allowed, ask: Asked = {}) =>
  call(db, CODE, [
    ask.digest ?? w.code,
    ask.client ?? CLIENT,
    ask.redirect ?? REDIRECT,
    ask.challenge ?? CHALLENGE,
    ask.address ?? w.website.host,
    ask.judge ? null : w.first.access,
    ask.judge ? null : w.first.refresh,
  ]);

export const rotate = (db: pg.Client, w: Allowed, ask: Asked = {}) =>
  call(db, REFRESH, [
    ask.digest ?? w.first.refresh,
    ask.client ?? CLIENT,
    ask.address ?? w.website.host,
    ask.judge ? null : w.next.access,
    ask.judge ? null : w.next.refresh,
  ]);

export const end = (db: pg.Client, digest: Buffer, client = CLIENT) =>
  call(db, REVOKE_TOKEN, [digest, client]);
