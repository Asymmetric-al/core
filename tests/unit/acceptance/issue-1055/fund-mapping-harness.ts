import { randomUUID } from "node:crypto";

import { toJsonObject } from "@asym/database/types";
import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";

import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import {
  callerOf,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import {
  contentFacts,
  contentOf,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  asCaller,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  confirmNativePolicy,
  prepare,
  rowsOf,
  setTaxTimeZone,
} from "../issue-3702/native-books-harness";

export const VERSIONS = "private.accounting_mapping_versions";

export const ASSIGNMENTS = "private.accounting_mapping_assignments";

export const TABLES = [ASSIGNMENTS, VERSIONS] as const;

const ARGUMENTS = {
  read_accounting_fund_mapping: ["p_tenant_id", "p_legal_entity_id"],
  activate_accounting_fund_mapping: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_expected_version",
    "p_changes",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type MappingCall = keyof typeof ARGUMENTS;

const isMappingCall = (name: string): name is MappingCall => name in ARGUMENTS;

export const mappingSql = (call: MappingCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((name, index) => `${name} => $${index + 1}`)
    .join(", ")}) AS r`;

export const mappingParams = (call: MappingCall, args: JsonObject) =>
  ARGUMENTS[call].map((name) => {
    const value = args[name] ?? null;

    return name === "p_changes" && value !== null
      ? JSON.stringify(value)
      : value;
  });

export async function callMapping(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isMappingCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    mappingSql(name),
    mappingParams(name, args),
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

export function mappingServiceFor(db: Client, who: Staff) {
  return createAccountingOperationsService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        },
        fetch: rpcFetch(
          callerOf(who, "finance"),
          async (name, args) => await callMapping(db, who, name, args),
        ),
      },
    }),
  );
}

export type World = Side & { finance: Staff; admin: Staff };

export type MappedOrg = Pick<World, "tenant" | "entity" | "finance">;

export type Change = { missionary_id: string; fund_id: string | null };

export async function preparedWorld(
  db: Client,
  { confirmed = true }: { confirmed?: boolean } = {},
): Promise<World> {
  const world = await effectsKit(db).books({ confirmed: false });
  await setTaxTimeZone(db, world.entity, "UTC");

  if (readRow((await prepare(db, world)).data).outcome !== "applied") {
    throw new Error("Expected the preparation to be kept");
  }

  if (confirmed) {
    await confirmNativePolicy(db, world);
  }

  await grantAllEntities(db, world.admin);

  return world;
}

export async function addFund(
  db: Client,
  world: Pick<Side, "tenant" | "entity">,
  name = "Field work",
  missionary: string | null = null,
) {
  await role(db, null);

  return readRowId(
    (
      await db.query(
        `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
         VALUES ($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
        [world.tenant, world.entity, name, missionary],
      )
    ).rows[0],
  );
}

export async function addMissionary(
  db: Client,
  world: Pick<Side, "tenant" | "entity">,
  name: string,
  {
    level = "standard",
    alias = null,
  }: { level?: string; alias?: string | null } = {},
) {
  await role(db, null);
  const party = randomUUID();
  await db.query(
    `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source)
     VALUES ($1, $2, $3, $4, $5, 'manual')`,
    [party, world.tenant, name, alias, level],
  );

  return readRowId(
    (
      await db.query(
        `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
         VALUES ($1, $2, $3) RETURNING id`,
        [world.tenant, world.entity, party],
      )
    ).rows[0],
  );
}

export const closeFund = (db: Client, who: Staff, fund: string) =>
  asCaller(db, who, CLOSE, [who.tenant, fund, "We finished this work."]);

export const CLOSE = "SELECT public.close_organization_fund($1, $2, $3) AS r";

export async function setFundOpen(db: Client, fund: string, open: boolean) {
  await role(db, null);
  await db.query("UPDATE public.funds SET is_active = $2 WHERE id = $1", [
    fund,
    open,
  ]);
}

export async function readMapping(
  db: Client,
  world: MappedOrg,
  who = world.finance,
) {
  return await callMapping(db, who, "read_accounting_fund_mapping", {
    p_tenant_id: world.tenant,
    p_legal_entity_id: world.entity,
  });
}

export const mappingOf = async (db: Client, world: MappedOrg) =>
  readRow((await readMapping(db, world)).data);

export async function activation(
  db: Client,
  world: MappedOrg,
  changes: Change[],
  extra: JsonObject = {},
): Promise<JsonObject> {
  const { version } = await mappingOf(db, world);
  const expected = version === undefined ? 0 : readInteger(version);

  return {
    p_tenant_id: world.tenant,
    p_legal_entity_id: world.entity,
    p_expected_version: expected,
    p_changes: changes,
    p_reason: expected === 0 ? null : "Our accountant asked for this.",
    p_command_id: randomUUID(),
    p_correlation_id: randomUUID(),
    ...extra,
  };
}

export const activateWith = async (db: Client, who: Staff, args: JsonObject) =>
  await callMapping(db, who, "activate_accounting_fund_mapping", args);

export const activate = async (
  db: Client,
  world: MappedOrg,
  changes: Change[],
  extra: JsonObject = {},
  who = world.finance,
) => await activateWith(db, who, await activation(db, world, changes, extra));

export const assign = (missionary: string, fund: string | null): Change => ({
  missionary_id: missionary,
  fund_id: fund,
});

async function entered<Answer>(
  db: Client,
  tenant: string,
  run: () => Promise<Answer>,
) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    tenant,
  ]);
  await role(db, "tenant_guard");
  const answer = await run();
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', '', true)");

  return answer;
}

export const RESOLVE = `SELECT posted_gift_line_id AS line, amount::int AS amount, outcome, fund_id AS fund, basis, reason,
       missionary_id AS missionary
  FROM private.accounting_mapping_resolution($1, $2, 'core_ledger', 'posted_contributions', $3, $4)`;

export const resolve = async (
  db: Client,
  world: Pick<Side, "tenant" | "entity">,
  version: number,
  lines: string[],
) =>
  await entered(db, world.tenant, async () =>
    readRows(
      (await db.query(RESOLVE, [world.tenant, world.entity, version, lines]))
        .rows,
    ),
  );

export const coverage = async (
  db: Client,
  world: Pick<Side, "tenant" | "entity">,
  version: number,
  intents: (string | null)[] | null,
) =>
  await entered(db, world.tenant, async () =>
    readRow(
      (
        await db.query(
          `SELECT outcome, problem, content::jsonb AS content, content AS text, content_sha256 AS digest
             FROM private.accounting_mapping_coverage($1, $2, 'core_ledger', 'posted_contributions', $3, $4)`,
          [world.tenant, world.entity, version, intents],
        )
      ).rows[0],
    ),
  );

export async function mappingEffects(db: Client, tenant: string) {
  const { audits } = readRow(
    (
      await db.query(
        `SELECT count(*)::int AS audits FROM public.audit_logs
          WHERE tenant_id = $1 AND action = 'accounting_fund_mapping_activated'`,
        [tenant],
      )
    ).rows[0],
  );

  return {
    versions: (await rowsOf(db, VERSIONS, [tenant])).length,
    assignments: (await rowsOf(db, ASSIGNMENTS, [tenant])).length,
    audits: readInteger(audits),
  };
}

export const NOTHING = { versions: 0, assignments: 0, audits: 0 };

export async function giftLines(db: Client, gift: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1 ORDER BY line_number",
        [gift],
      )
    ).rows,
  ).map((row) => readRowId(row));
}

const ADMITTED = `
WITH intent AS (
  INSERT INTO private.accounting_posting_intents
    (tenant_id, legal_entity_id, source_family, contract_version, source_event, posted_gift_id,
     source_revision, currency, amount, accounting_date, policy_version, policy_sha256,
     intent_content, intent_sha256, effect_content, effect_sha256, coverage_content,
     coverage_sha256, command_id)
  VALUES ($1, $2, 'posted_contributions', 1, 'gift_posted', $3, 0, 'usd', $4, '2026-03-04', $5, $6,
     $7, encode(sha256(convert_to($7, 'UTF8')), 'hex'), $8, encode(sha256(convert_to($8, 'UTF8')), 'hex'),
     $9, encode(sha256(convert_to($9, 'UTF8')), 'hex'), gen_random_uuid())
  RETURNING id
)
SELECT id FROM intent`;

export async function admitGift(db: Client, world: World, gift: string) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL DEFERRED");

  const policy = readRow(
    (
      await db.query(
        `SELECT version::int AS version, content_sha256 AS digest
           FROM private.accounting_policy_versions
          WHERE tenant_id = $1 AND legal_entity_id = $2 ORDER BY version DESC LIMIT 1`,
        [world.tenant, world.entity],
      )
    ).rows[0],
  );

  const lines = readRows(
    (
      await db.query(
        `SELECT id AS posted_gift_line_id, line_number, amount::int AS amount, is_fee_cover, fund_id,
                CASE WHEN is_fee_cover THEN 'not_applicable' ELSE 'without_donor_restrictions' END AS donor_restriction,
                CASE WHEN is_fee_cover THEN 'not_applicable' ELSE 'fully_deductible' END AS deductibility_policy,
                CASE WHEN is_fee_cover THEN 'fee_cover' ELSE 'legal_entity' END AS deductibility_source,
                CASE WHEN NOT is_fee_cover THEN 'unconditional' END AS support_condition,
                CASE WHEN NOT is_fee_cover THEN 'own' END AS held_as,
                CASE WHEN NOT is_fee_cover THEN 'no_words_saved' END AS terms_key,
                CASE WHEN NOT is_fee_cover THEN 1 END AS terms_version
           FROM public.posted_gift_lines WHERE posted_gift_id = $1 ORDER BY line_number`,
        [gift],
      )
    ).rows,
  );

  const total = lines.reduce((sum, { amount }) => sum + readInteger(amount), 0);

  const content = await contentOf(
    db,
    contentFacts(total, {
      tenant_id: world.tenant,
      legal_entity_id: world.entity,
      posted_gift_id: gift,
      policy_version: readInteger(policy.version),
      policy_sha256: readText(policy.digest),
    }),
    lines.map((line) => toJsonObject(line)),
  );

  const intent = readRowId(
    (
      await db.query(ADMITTED, [
        world.tenant,
        world.entity,
        gift,
        total,
        readInteger(policy.version),
        readText(policy.digest),
        content.intent,
        content.effect,
        content.coverage,
      ])
    ).rows[0],
  );

  await db.query(
    `INSERT INTO private.accounting_effect_lines
       (tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, debit_amount,
        credit_amount, activity, purpose, fund_id, donor_restriction, support_condition)
     SELECT $1, $2, l.ordinal, l.line_key, 'usd', l.account_role,
            CASE WHEN l.side = 'debit' THEN l.amount END,
            CASE WHEN l.side = 'credit' THEN l.amount END,
            l.activity, l.purpose, l.fund_id, l.donor_restriction, l.support_condition
       FROM jsonb_to_recordset($3::jsonb -> 'lines') AS l(
         ordinal INTEGER, line_key TEXT, side TEXT, amount BIGINT, account_role TEXT, activity TEXT,
         purpose TEXT, fund_id UUID, donor_restriction TEXT, support_condition TEXT)`,
    [world.tenant, intent, content.effect],
  );
  await db.query(
    `INSERT INTO private.accounting_coverage_units
       (tenant_id, posting_intent_id, posted_gift_id, legal_entity_id, currency,
        posted_gift_line_id, amount, disposition, covered_by_ordinal)
     SELECT $1, $2, $3, $4, 'usd', u.posted_gift_line_id, u.amount, u.disposition, u.covered_by_ordinal
       FROM jsonb_to_recordset($5::jsonb -> 'units') AS u(
         posted_gift_line_id UUID, amount BIGINT, disposition TEXT, covered_by_ordinal INTEGER)`,
    [world.tenant, intent, gift, world.entity, content.coverage],
  );
  await db.query(
    "SET CONSTRAINTS private.accounting_posting_intents_complete IMMEDIATE",
  );
  await db.query("SET CONSTRAINTS ALL DEFERRED");

  return intent;
}

export async function madeInThisTransaction(
  db: Client,
): Promise<CommittedFixtures> {
  const idsOf = async (query: string, values: string[][] = []) =>
    readRows((await db.query(query, values)).rows).map((row) => readRowId(row));

  const tenants = await idsOf(
    "SELECT id FROM public.tenants WHERE created_at = now()",
  );

  const users = await idsOf(
    `SELECT DISTINCT user_id AS id FROM public.profiles
      WHERE tenant_id = ANY($1::uuid[]) AND user_id IS NOT NULL`,
    [tenants],
  );

  return { tenants, users };
}

export async function withTwoSessions(
  db: Client,
  committed: CommittedFixtures,
  run: (sessions: {
    world: World;
    s1: Client;
    s2: Client;
    pid: number;
  }) => Promise<void>,
) {
  const s1 = new Client({ connectionString: ADMIN_URL });
  const s2 = new Client({ connectionString: ADMIN_URL });
  await Promise.all([s1.connect(), s2.connect()]);

  try {
    await db.query("BEGIN");
    const world = await preparedWorld(db);
    await role(db, null);
    const made = await madeInThisTransaction(db);
    await db.query("COMMIT");
    committed.tenants.push(...made.tenants);
    committed.users.push(...made.users);
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({ world, s1, s2, pid: await pidOf(s2) });
  } finally {
    await Promise.all([s1.end(), s2.end()]);
  }
}
