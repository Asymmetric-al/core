import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";

import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest1-harness";
import type { Attempt, Staff } from "../issue-2681/wp8a-rest1-harness";
import { changed } from "../issue-3581/assignment-legal-entities-harness";
import { createProviderSession } from "../shared/provider-session";
import { LENDABLE, inSession, nextTransaction } from "./agent-commands-harness";
import {
  CHALLENGE,
  CLIENT,
  CODE,
  REDIRECT,
  call,
  pair,
} from "./agent-exchange-harness";
import { books } from "./agent-proof-harness";
import type { World } from "./agent-proof-harness";
import { one } from "./nhi-harness";

export const STATE = "example state";

export type Person = Staff & { session: string | null };

export async function signIn(db: pg.Client, who: Staff): Promise<Person> {
  await role(db, null);

  return {
    ...who,
    session: await createProviderSession(db, who.user, who.tenant),
  };
}

export async function givenEntities(
  db: pg.Client,
  { anna, ben }: Pick<World, "anna" | "ben">,
) {
  await changed(db, ben, {
    membership: anna.assignment,
    scope: "all_legal_entities",
  });
}

export async function asking(db: pg.Client) {
  const world = await books(db);
  await givenEntities(db, world);

  return { ...world, person: await signIn(db, world.anna) };
}

export type Asking = Awaited<ReturnType<typeof asking>>;

export type Question = {
  id?: string | null;
  client?: string | null;
  redirect?: string | null;
  state?: string | null;
  challenge?: string | null;
  capabilities?: readonly (string | null)[] | null;
  address?: string | null;
  tenant?: string;
};

const START =
  "SELECT public.start_agent_connection(p_tenant_id => $1, p_request_id => $2, p_client_id => $3, p_redirect_uri => $4, p_state => $5, p_challenge => $6, p_capabilities => $7, p_address => $8) AS r";

const CHECK =
  "SELECT public.check_agent_client(p_tenant_id => $1, p_request_id => $2, p_client_name => $3) AS r";

const ALLOW =
  "SELECT public.allow_agent_connection(p_tenant_id => $1, p_request_id => $2, p_agent_id => $3, p_legal_entity_id => $4, p_capabilities => $5, p_code_digest => $6) AS r";

const REFUSE =
  "SELECT public.refuse_agent_connection(p_tenant_id => $1, p_request_id => $2) AS r";

const END =
  "SELECT public.end_agent_connection(p_tenant_id => $1, p_connection_id => $2) AS r";

const END_PROGRAM =
  "SELECT public.end_program_connections(p_tenant_id => $1, p_client_id => $2) AS r";

const STOP_ALL =
  "SELECT public.stop_all_agents(p_tenant_id => $1, p_reason => $2) AS r";

const LIST =
  "SELECT public.list_agent_connections(p_tenant_id => $1, p_agent_id => $2) AS r";

const orElse = <T>(value: T | undefined, usual: T) => {
  const [chosen = usual] = [value];

  return chosen;
};

export const ask = (
  db: pg.Client,
  w: Pick<Asking, "website">,
  who: Person,
  q: Question = {},
) =>
  inSession(db, who, who.session, START, [
    q.tenant ?? who.tenant,
    orElse(q.id, randomUUID()),
    orElse(q.client, CLIENT),
    orElse(q.redirect, REDIRECT),
    orElse(q.state, STATE),
    orElse(q.challenge, CHALLENGE),
    orElse(q.capabilities, null),
    orElse(q.address, w.website.host),
  ]);

export const nameProgram = (
  db: pg.Client,
  who: Person,
  request: string | null,
  name: string | null = "A program",
  tenant = who.tenant,
) => inSession(db, who, who.session, CHECK, [tenant, request, name]);

export type Permission = {
  request: string | null;
  code?: Buffer | null;
  agent?: string | null;
  entity?: string | null;
  capabilities?: readonly string[] | null;
  tenant?: string;
};

export const allow = (
  db: pg.Client,
  w: Pick<Asking, "agent" | "north">,
  who: Person,
  p: Permission,
) =>
  inSession(db, who, who.session, ALLOW, [
    p.tenant ?? who.tenant,
    p.request,
    orElse(p.agent, w.agent.id),
    orElse(p.entity, w.north),
    orElse(p.capabilities, [LENDABLE]),
    orElse(p.code, randomBytes(32)),
  ]);

export const refuse = (
  db: pg.Client,
  who: Person,
  request: string | null,
  tenant = who.tenant,
) => inSession(db, who, who.session, REFUSE, [tenant, request]);

export const disconnect = (
  db: pg.Client,
  who: Staff,
  connection: string | null,
  tenant = who.tenant,
) => asCaller(db, who, END, [tenant, connection]);

export const endProgram = (
  db: pg.Client,
  who: Staff,
  client: string | null = CLIENT,
  tenant = who.tenant,
) => asCaller(db, who, END_PROGRAM, [tenant, client]);

export const stopAll = (
  db: pg.Client,
  who: Staff,
  reason: string | null = null,
  tenant = who.tenant,
) => asCaller(db, who, STOP_ALL, [tenant, reason]);

export const listConnections = (
  db: pg.Client,
  who: Staff,
  agent: string | null,
  tenant = who.tenant,
) => asCaller(db, who, LIST, [tenant, agent]);

export function answerOf(answer: Attempt) {
  if (!answer.ok) {
    throw new Error(`refused: ${answer.code} ${answer.message}`);
  }

  return readRow(readRow(answer.rows[0]).r);
}

export async function named(
  db: pg.Client,
  w: Asking,
  q: Question = {},
  who: Person = w.person,
) {
  const request = readText(answerOf(await ask(db, w, who, q)).request_id);
  answerOf(await nameProgram(db, who, request));

  return request;
}

export async function permitted(
  db: pg.Client,
  w: Asking,
  q: Question = {},
  p: Partial<Permission> = {},
) {
  const request = await named(db, w, q);
  const code = randomBytes(32);
  answerOf(await allow(db, w, w.person, { request, code, ...p }));

  return { request, code, client: q.client ?? CLIENT, tokens: pair() };
}

export type Permitted = Awaited<ReturnType<typeof permitted>>;

export const redeem = (
  db: pg.Client,
  w: Pick<Asking, "website">,
  { code, client, tokens }: Permitted,
) =>
  call(db, CODE, [
    code,
    client,
    REDIRECT,
    CHALLENGE,
    w.website.host,
    tokens.access,
    tokens.refresh,
  ]);

export async function connected(
  db: pg.Client,
  w: Asking,
  q: Question = {},
  p: Partial<Permission> = {},
) {
  const given = await permitted(db, w, q, p);
  const answer = await redeem(db, w, given);

  if (answer.outcome !== "issued") {
    throw new Error(`no connection: ${JSON.stringify(answer)}`);
  }

  await nextTransaction(db);

  return given;
}

export async function endOf(db: pg.Client, connection: string) {
  await role(db, null);

  return await one(
    db,
    "SELECT end_cause, ended_at IS NOT NULL AS has_ended FROM authz.agent_connections WHERE id = $1",
    [connection],
  );
}

export const LIVE_CONNECTION = { end_cause: null, has_ended: false };

export const endedBy = (cause: "person" | "address_lost") => ({
  end_cause: cause,
  has_ended: true,
});

export async function auditsOf(db: pg.Client, tenant: string, action: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT user_id, resource_type, resource_id, details, acted_by_agent, token_id, human_owner_id
           FROM public.audit_logs WHERE tenant_id = $1 AND action = $2 ORDER BY created_at, cmin::text::int`,
        [tenant, action],
      )
    ).rows,
  );
}

export const hint = (code: string, words: string) => ({
  ok: false,
  code,
  hint: words,
});

export const NO_REQUEST = {
  ok: false,
  code: "P0002",
  message: "No request with that id",
};
