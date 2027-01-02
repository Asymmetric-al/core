import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import {
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { POLICIES, openAccount } from "../issue-1140/occurrences-harness";
import {
  setDirectly,
  settingArguments,
  source,
} from "../issue-1144/support-sources-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  attempt,
  feeFund,
  outcomeOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { addDonor } from "../issue-3702/native-books-harness";

export const MIGRATION = "20270357366978_al1219_opening_shadow.sql";

export const ZONE = "America/Chicago";

export const FIRST_DAY = "2026-03-01";

export const FIRST_INSTANT = "2026-03-01T06:00:00Z";

const REVIEW = `SELECT public.review_field_account_opening(
  p_tenant_id => $1, p_legal_entity_id => $2, p_currency => 'usd', p_through_date => $3) AS r`;

const SAVE = `SELECT public.save_field_account_opening(
  p_tenant_id => $1, p_legal_entity_id => $2, p_currency => 'usd', p_expected_version => $3,
  p_state => $4, p_through_date => $5, p_reviewed_sha256 => $6, p_stated => $7,
  p_command_id => gen_random_uuid(), p_correlation_id => gen_random_uuid()) AS r`;

export interface Scope {
  readonly tenant: string;
  readonly entity: string;
}

export type OwnScope = Scope & { readonly finance: Staff };

export interface PostedLine {
  readonly amount: number;
  readonly fund?: string;
  readonly missionary?: string;
  readonly fee?: boolean;
}

export interface RecordedAt {
  readonly at: string;
  readonly line?: number;
  readonly key?: string;
}

export interface MovedTo {
  readonly fund: string;
  readonly at: string;
  readonly written?: string;
}

export type ShadowOrg = Awaited<ReturnType<typeof shadowOrg>>;

export interface PostedGift {
  readonly gift: string;
  readonly lines: readonly string[];
}

export type Opening = Awaited<ReturnType<typeof prepared>>;

async function linkTo(
  db: Client,
  org: OwnScope,
  assignment: string | null,
  targets: ReturnType<typeof source>[],
) {
  const { data, error } = await setDirectly(
    db,
    org.finance,
    settingArguments(org, assignment, targets),
  );

  await role(db, null);

  if (error || readRow(data).outcome !== "applied") {
    throw new Error(`Not linked: ${JSON.stringify(error ?? data)}`);
  }
}

export async function link(
  db: Client,
  org: OwnScope,
  account: string,
  ...targets: ReturnType<typeof source>[]
) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT support_assignment_id AS id FROM private.field_accounts WHERE id = $1",
    [account],
  );

  await linkTo(db, org, readText(readRow(rows[0]).id), targets);
}

export const stopLink = (
  db: Client,
  org: OwnScope,
  target: ReturnType<typeof source>,
) => linkTo(db, org, null, [target]);

export async function linkWithoutAccount(
  db: Client,
  org: OwnScope,
  target: ReturnType<typeof source>,
) {
  await role(db, null);

  const { rows } = await db.query(
    `INSERT INTO private.field_support_assignments
       (tenant_id, legal_entity_id, label, created_at, created_by, created_by_assignment_id, command_id)
     VALUES ($1, $2, 'Field abroad', now(), $3, $4, gen_random_uuid()) RETURNING id`,
    [org.tenant, org.entity, org.finance.user, org.finance.assignment],
  );

  await linkTo(db, org, readText(readRow(rows[0]).id), [target]);
}

export async function withAccounts<T extends OwnScope>(db: Client, org: T) {
  const x = await openAccount(db, org, "Ana and Bo, Tirana");
  const y = await openAccount(db, org, "Water project", { first: false });
  await role(db, null);
  await db.query(
    "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE tenant_id = $1",
    [org.tenant, ZONE],
  );
  const worker = await addMissionary(db, org, "Alex Test");
  const water = await addFund(db, org, "Clean water");
  const loose = await addFund(db, org, "Where most needed");
  await link(db, org, x, source("missionary", worker));
  await link(db, org, y, source("fund", water));

  return { ...org, x, y, worker, water, loose, fee: await feeFund(db, org) };
}

export const shadowOrg = async (db: Client) =>
  await withAccounts(db, await oneEntityTenant(db));

export async function prepared(
  db: Client,
  org: OwnScope,
  { day = FIRST_DAY, version = 0 } = {},
) {
  const review = outcomeOf(
    await asCaller(db, org.finance, REVIEW, [org.tenant, org.entity, day]),
  );

  const saved = outcomeOf(
    await asCaller(db, org.finance, SAVE, [
      org.tenant,
      org.entity,
      version,
      "prepared",
      day,
      review.reviewedSha256,
      true,
    ]),
  );

  if (saved.outcome !== "applied") {
    throw new Error(`No opening: ${JSON.stringify([review, saved])}`);
  }

  await role(db, null);

  return {
    manifestId: readText(saved.manifestId),
    manifestSha256: readText(saved.manifestSha256),
  };
}

export async function givingOrg(db: Client) {
  const { rows } = await db.query(
    `SELECT (now() AT TIME ZONE $1)::date::text AS day,
            floor(extract(epoch FROM now()))::int AS seconds`,
    [ZONE],
  );

  const now = readRow(rows[0]);
  const seconds = readInteger(now.seconds);
  const kit = postingKit(db, () => seconds);
  const { A, admin, other } = await kit.world();
  const org = { ...A, finance: admin, other };
  await grantAllEntities(db, admin);
  await grantAllEntities(db, other);
  await role(db, null);
  await db.query(
    "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE tenant_id = $1",
    [org.tenant, ZONE],
  );
  const x = await openAccount(db, org, "Ana and Bo, Tirana");
  const y = await openAccount(db, org, "Water project", { first: false });
  const worker = await addMissionary(db, org, "Alex Test");
  const loose = await addFund(db, org, "Where most needed");
  await link(db, org, x, source("missionary", worker));
  await link(db, org, y, source("fund", org.fund));
  await kit.directCorrections(admin);

  return {
    kit,
    org: { ...org, x, y, worker, loose },
    opening: await prepared(db, org, { day: readText(now.day) }),
  };
}

export async function posted(
  db: Client,
  org: Scope,
  lines: readonly PostedLine[],
  {
    on = "2026-03-09",
    at = "2026-03-09T15:00:00Z",
    feeCover = lines.reduce(
      (sum, line) => sum + (line.fee ? line.amount : 0),
      0,
    ),
  } = {},
) {
  await role(db, null);
  const donor = await addDonor(db, org.tenant);
  const gift = randomUUID();
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
        currency, gift_date, receipt_eligibility, posted_by_mode, posted_at, fee_cover_amount_cents)
     VALUES ($1::uuid, $2, 'manual:' || $1::uuid::text, 'manual', $3, $4, $5, 'usd', $6, 'eligible',
             'human', $7, $8)`,
    [
      gift,
      org.tenant,
      donor,
      org.entity,
      lines.reduce((sum, line) => sum + line.amount, 0),
      on,
      at,
      feeCover,
    ],
  );

  const { rows } = await db.query(
    `INSERT INTO public.posted_gift_lines
       (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, missionary_id,
        is_fee_cover, amount)
     SELECT $1, $2, $3, 'usd', l.place, (l.line ->> 'fund')::uuid, (l.line ->> 'missionary')::uuid,
            COALESCE((l.line ->> 'fee')::boolean, false), (l.line ->> 'amount')::bigint
       FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS l(line, place)
      ORDER BY l.place RETURNING id`,
    [org.tenant, gift, org.entity, JSON.stringify(lines)],
  );

  return { gift, lines: readRows(rows).map(({ id }) => readText(id)) };
}

export async function movedWithoutMoney(
  db: Client,
  org: OwnScope,
  { gift, lines }: PostedGift,
  fund: string,
  at: string | null = null,
) {
  await role(db, null);

  const { rows } = await db.query(
    `INSERT INTO public.posted_gift_successors
       (tenant_id, posted_gift_id, revision, command_id, command_digest, action, posted_gift_line_id,
        previous_fund_id, fund_id, reason, actor_user_id, actor_assignment_id, created_at)
     SELECT l.tenant_id, l.posted_gift_id, 1, gen_random_uuid(), decode(repeat('01', 32), 'hex'),
            'fund_correction', l.id, l.fund_id, $4, 'Meant for the other work', $5, $6,
            COALESCE($7::timestamptz, clock_timestamp())
       FROM public.posted_gift_lines AS l
      WHERE l.tenant_id = $1 AND l.posted_gift_id = $2 AND l.id = $3 RETURNING id`,
    [
      org.tenant,
      gift,
      lines[0],
      fund,
      org.finance.user,
      org.finance.assignment,
      at,
    ],
  );

  return readText(readRow(rows[0]).id);
}

export async function recorded(
  db: Client,
  org: Scope,
  { gift, lines }: PostedGift,
  amount: number,
  { at, line = 0, key = randomUUID() }: RecordedAt,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.posted_gift_entries
       (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
        entry_kind, amount_delta_cents, source_key, created_at)
     VALUES ($1, $2, $3, $4, 'usd', 'correction_delta', $5, $6, $7)`,
    [org.tenant, gift, lines[line], org.entity, amount, key, at],
  );
}

export async function moved(
  db: Client,
  org: OwnScope,
  gift: PostedGift,
  amount: number,
  { fund, at, written = at }: MovedTo,
) {
  const move = await movedWithoutMoney(db, org, gift, fund, at);
  await recorded(db, org, gift, -amount, { at: written, key: `${move}:from` });
  await recorded(db, org, gift, amount, { at: written, key: `${move}:to` });
}

export async function manyPosted(
  db: Client,
  org: Scope,
  count: number,
  { amount, fund, missionary }: PostedLine,
) {
  await role(db, null);
  const donor = await addDonor(db, org.tenant);
  await db.query(
    `WITH made AS (
       INSERT INTO public.posted_gifts
         (tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
          currency, gift_date, receipt_eligibility, posted_by_mode, posted_at)
       SELECT $1, 'manual:' || gen_random_uuid(), 'manual', $2, $3, $4, 'usd', '2026-03-10',
              'eligible', 'human', '2026-03-10T15:00:00Z'::timestamptz + n * interval '1 second'
         FROM generate_series(1, $7::int) AS n
       RETURNING id)
     INSERT INTO public.posted_gift_lines
       (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, missionary_id, amount)
     SELECT $1, id, $3, 'usd', 1, $5, $6, $4 FROM made`,
    [
      org.tenant,
      donor,
      org.entity,
      amount,
      fund ?? null,
      missionary ?? null,
      count,
    ],
  );
}

export async function withdrawn(db: Client, org: OwnScope, version = 1) {
  const saved = outcomeOf(
    await asCaller(db, org.finance, SAVE, [
      org.tenant,
      org.entity,
      version,
      "withdrawn",
      null,
      null,
      null,
    ]),
  );

  if (saved.outcome !== "applied") {
    throw new Error(`Not withdrawn: ${JSON.stringify(saved)}`);
  }

  await role(db, null);
}

export const scope = (
  org: Pick<Scope, "entity">,
  changes: JsonObject = {},
) => ({
  legalEntityId: org.entity,
  currency: "usd",
  ...changes,
});

export const starting = (
  org: Pick<Scope, "entity">,
  { manifestId }: { manifestId: string },
  changes: JsonObject = {},
) =>
  scope(org, {
    manifestId,
    expectedVersion: 0,
    commandId: randomUUID(),
    ...changes,
  });

export const serviceFor = (db: Client, who: FieldAccountCaller) =>
  fieldAccountsFor(db, who).service;

export async function colleague(db: Client, org: OwnScope) {
  const who = await staff(db, org, "finance");
  await grantAllEntities(db, who);
  await role(db, null);

  return who;
}

export const readShadow = async (
  db: Client,
  org: OwnScope,
  changes: JsonObject = {},
) => await serviceFor(db, org.finance).readOpeningShadow(scope(org, changes));

export const continued = async (
  db: Client,
  org: Scope,
  who: FieldAccountCaller,
  shadowId: string,
) => await serviceFor(db, who).continueOpeningShadow(scope(org, { shadowId }));

export async function begun(
  db: Client,
  org: OwnScope,
  opening: { manifestId: string },
  changes: JsonObject = {},
) {
  const answer = await serviceFor(db, org.finance).startOpeningShadow(
    starting(org, opening, changes),
  );

  if (answer.outcome !== "applied") {
    throw new Error(`Not started: ${JSON.stringify(answer)}`);
  }

  return answer.shadowId;
}

export function progressOf(
  answer: Awaited<ReturnType<typeof continued>>,
): JsonObject {
  if (
    answer.outcome !== "working" ||
    answer.giftsDone === 0 ||
    answer.giftsDone >= answer.giftsExpected
  ) {
    throw new Error(`Not halfway: ${JSON.stringify(answer)}`);
  }

  return { giftsDone: answer.giftsDone, giftsExpected: answer.giftsExpected };
}

export async function workedThrough(
  db: Client,
  org: OwnScope,
  shadowId: string,
) {
  let last = await continued(db, org, org.finance, shadowId);

  for (let turn = 0; last.outcome === "working" && turn < 20; turn += 1) {
    last = await continued(db, org, org.finance, shadowId);
  }

  return last;
}

export async function resultFor(
  db: Client,
  org: OwnScope,
  opening: { manifestId: string },
) {
  const ended = await workedThrough(db, org, await begun(db, org, opening));
  const read = await readShadow(db, org);
  const result = read.outcome === "found" ? read.shadow?.result : null;

  if (ended.outcome !== "finished" || !result) {
    throw new Error(`Not compared: ${JSON.stringify([ended, read])}`);
  }

  return result;
}

export async function changedFunction(
  db: Client,
  name: string,
  [from, to]: readonly [string, string],
) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT pg_get_functiondef($1::regproc) AS text",
    [name],
  );

  const text = readText(readRow(rows[0]).text);

  if (text.split(from).length !== 2) {
    throw new Error(`Expected once in ${name}: ${from}`);
  }

  await db.query(text.replace(from, () => to));
}

export async function onWorkedLine(
  db: Client,
  amount: number,
  planted: string,
) {
  await role(db, null);
  await db.query(
    `CREATE FUNCTION private.planted_fault() RETURNS trigger LANGUAGE plpgsql SET search_path = ''
     AS $$ BEGIN ${planted}; END $$`,
  );
  await db.query(
    `CREATE TRIGGER planted_fault BEFORE INSERT ON private.field_account_opening_shadow_lines
     FOR EACH ROW WHEN (NEW.amount_minor = ${amount}) EXECUTE FUNCTION private.planted_fault()`,
  );
}

export async function firstLineOf(db: Client, gift: string) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1 AND line_number = 1",
    [gift],
  );

  return readText(readRow(rows[0]).id);
}

export async function startable(db: Client) {
  await role(db, null);
  await db.query(
    `CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
       p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
       OUT started_at timestamptz, OUT cutover_zone text)
     RETURNS record LANGUAGE sql STABLE SET search_path = '' AS $$
       SELECT m.boundary_at, m.time_zone FROM private.field_account_opening_manifests AS m
        WHERE m.tenant_id = p_tenant_id AND m.legal_entity_id = p_legal_entity_id
          AND m.currency = p_currency AND m.state = 'prepared'
          AND pg_catalog.current_setting('asym.started', TRUE) = 'on'
        ORDER BY m.version DESC LIMIT 1 $$`,
  );

  return async () => {
    await role(db, null);
    await db.query("SELECT set_config('asym.started', 'on', TRUE)");
  };
}

export async function settling(db: Client, org: Scope) {
  const start = await startable(db);
  await start();

  return async (gift: string) =>
    await attempt(
      db,
      `SELECT private.settle_field_account_gift('${org.tenant}', '${gift}')`,
    );
}

export async function postedLive(db: Client, org: Scope) {
  const start = await startable(db);
  await start();
  await db.query(
    `SELECT private.process_field_account_gift(g.tenant_id, g.id, false)
       FROM public.posted_gifts AS g WHERE g.tenant_id = $1 ORDER BY g.posted_at, g.id`,
    [org.tenant],
  );

  const { rows } = await db.query(
    `SELECT a.id, b.amount_minor::text AS minor
       FROM private.field_accounts AS a
       CROSS JOIN LATERAL private.field_account_live_balance(a.tenant_id, a.id) AS b
      WHERE a.tenant_id = $1`,
    [org.tenant],
  );

  return Object.fromEntries(
    readRows(rows).map(({ id, minor }) => [readText(id), minor]),
  );
}

export const oneGiftAtATime = async (db: Client) => {
  await changedFunction(db, "private.field_account_opening_shadow_batch", [
    "pg_catalog.cardinality(v_done) = 200",
    "pg_catalog.cardinality(v_done) = 1",
  ]);
};

export const otherLinkRule = async (db: Client) => {
  await changedFunction(db, "private.field_support_target_link", [
    "ORDER BY s.version DESC",
    "ORDER BY s.version ASC",
  ]);
};

export const otherDayRule = async (db: Client) => {
  const refund =
    "WHEN p_entry.entry_kind IN ('refund_reversal', 'refund_reinstatement') THEN";

  await changedFunction(db, "private.gift_change_happened_at", [
    `${refund} LEAST(p_entry.effective_at, (`,
    `${refund} LEAST(p_entry.created_at, (`,
  ]);
};

export async function anotherCheckOfPosting(db: Client) {
  await role(db, null);
  await db.query(
    `CREATE TRIGGER planted_check BEFORE INSERT ON private.field_account_entries
     FOR EACH ROW EXECUTE FUNCTION private.field_account_occurrence_closed()`,
  );
}

export async function otherLineView(db: Client) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT pg_get_viewdef('private.posted_gift_current_lines'::regclass) AS text",
  );

  await db.query(
    `CREATE OR REPLACE VIEW private.posted_gift_current_lines AS
       SELECT v.* FROM (${readText(readRow(rows[0]).text).replace(/;\s*$/u, "")}) AS v`,
  );
}

export async function otherPolicy(
  db: Client,
  org: Scope,
  method = "no_assessment",
) {
  await role(db, null);
  await db.query(
    `ALTER TABLE ${POLICIES} DROP CONSTRAINT field_account_assessment_policies_method_check`,
  );
  await db.query(
    `INSERT INTO ${POLICIES}
       (tenant_id, legal_entity_id, version, method, effective_from, command_id)
     VALUES ($1, $2, 2, $3, now(), gen_random_uuid())`,
    [org.tenant, org.entity, method],
  );
}

export async function withoutPolicy(db: Client, org: Scope) {
  await role(db, null);
  await db.query(
    `ALTER TABLE ${POLICIES} DISABLE TRIGGER field_account_assessment_policies_no_mutate`,
  );
  await db.query(`DELETE FROM ${POLICIES} WHERE tenant_id = $1`, [org.tenant]);
}

export async function environment(db: Client, kind: string) {
  await role(db, null);
  await db.query("UPDATE platform.environment SET kind = $1", [kind]);
}

export async function withoutEnvironment(db: Client) {
  await role(db, null);
  await db.query("ALTER TABLE platform.environment DISABLE TRIGGER USER");
  await db.query("DELETE FROM platform.environment");
}

export async function locksOf(db: Client) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT ((l.classid::bigint << 32) | l.objid::bigint)::text AS key
       FROM pg_locks AS l WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() ORDER BY 1`,
  );

  return readRows(rows).map(({ key }) => readText(key));
}

export async function ownLock(db: Client, org: Scope) {
  const { rows } = await db.query(
    "SELECT hashtextextended($1, 0)::text AS key",
    [`field_account_opening_shadow:${org.tenant}:${org.entity}:usd`],
  );

  return readText(readRow(rows[0]).key);
}

export async function workingRows(db: Client, org: Scope) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT (SELECT count(*)::int FROM private.field_account_opening_shadow_gifts
              WHERE tenant_id = $1) AS gifts,
            (SELECT count(*)::int FROM private.field_account_opening_shadow_lines
              WHERE tenant_id = $1) AS lines`,
    [org.tenant],
  );

  return readRow(rows[0]);
}

export async function faultsOf(
  db: Client,
  org: Scope,
  { id, resultSha256 }: { id: string; resultSha256: string },
) {
  await role(db, "tenant_guard");
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    org.tenant,
  ]);

  const { rows } = await db.query(
    `SELECT private.field_account_opening_shadow_faults($1, $2, 'usd', $3, $4) AS faults`,
    [org.tenant, org.entity, id, resultSha256],
  );

  await role(db, null);

  return readRow(rows[0]).faults;
}

export async function referenceTo(db: Client, org: OwnScope) {
  const read = await readShadow(db, org);

  if (read.outcome !== "found" || !read.shadow?.result) {
    throw new Error(`No result: ${JSON.stringify(read)}`);
  }

  return {
    id: read.shadow.id,
    resultSha256: read.shadow.result.resultSha256,
  };
}
