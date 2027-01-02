import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";
import { z } from "zod";

import { fundTermsOf } from "../../../../packages/api/src/donate/guest/fund-terms";
import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import {
  callerOf,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { effectsKit } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { termsContact } from "../issue-2681/page-sends";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  admitHosts,
  asCaller,
  attempt,
  begin,
  begun,
  giftOf,
  pay,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

export const DECISIONS = "private.accounting_terms_decisions";

export const NO_WORDS = "no_words_saved";

export const PLAIN = {
  donor_restriction: "without_donor_restrictions",
  support_condition: "unconditional",
  held_as: "own",
} as const;

export const RESTRICTED = {
  ...PLAIN,
  donor_restriction: "with_donor_restrictions",
} as const;

const uuidText = z.templateLiteral([
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
]);

const ARGUMENTS = {
  read_accounting_donor_terms: ["p_tenant_id", "p_legal_entity_id"],
  decide_accounting_donor_terms: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_fund_id",
    "p_terms_key",
    "p_expected_version",
    "p_donor_restriction",
    "p_support_condition",
    "p_held_as",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
    "p_ends_by",
    "p_ends_on",
  ],
  read_accounting_placed_gifts: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_fund_id",
    "p_toward_missionaries",
    "p_skip",
  ],
  decide_accounting_placed_gifts: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_fund_id",
    "p_lines",
    "p_donor_restriction",
    "p_support_condition",
    "p_held_as",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
    "p_ends_by",
    "p_ends_on",
  ],
} as const;

type TermsCall = keyof typeof ARGUMENTS;

const isTermsCall = (name: string): name is TermsCall => name in ARGUMENTS;

export const termsSql = (call: TermsCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((name, index) => `${name} => $${index + 1}`)
    .join(", ")}) AS r`;

const valueOf = (name: string, args: JsonObject) =>
  name === "p_lines" ? JSON.stringify(args[name]) : (args[name] ?? null);

export const termsParams = (call: TermsCall, args: JsonObject) =>
  ARGUMENTS[call].map((name) => valueOf(name, args));

export async function callTerms(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isTermsCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const given = ARGUMENTS[name].filter(
    (argument) =>
      !argument.startsWith("p_ends_") || (args[argument] ?? null) !== null,
  );

  const answer = await asCaller(
    db,
    who,
    `SELECT public.${name}(${given
      .map((argument, index) => `${argument} => $${index + 1}`)
      .join(", ")}) AS r`,
    given.map((argument) => valueOf(argument, args)),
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

export const termsServiceFor = (db: Client, who: Staff) =>
  createAccountingOperationsService(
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
          async (name, args) => await callTerms(db, who, name, args),
        ),
      },
    }),
  );

export type World = Books;

export type Terms = { fund: string; key: string };

type GiftTarget = { fund: string } | { missionary: string };

export const readTerms = async (
  db: Client,
  world: Pick<World, "tenant" | "entity" | "finance">,
  who = world.finance,
) =>
  await callTerms(db, who, "read_accounting_donor_terms", {
    p_tenant_id: world.tenant,
    p_legal_entity_id: world.entity,
  });

const setSchema = z.object({
  fund_id: z.string(),
  fund_name: z.string().nullable(),
  fund_state: z.string(),
  terms_key: z.string(),
  words: z.string().nullable(),
  words_state: z.string(),
  words_kept_back: z.boolean(),
  waiting: z.array(
    z.object({ currency: z.string(), gifts: z.number(), amount: z.number() }),
  ),
  decisions: z.array(z.record(z.string(), z.json())),
});

const listSchema = z.object({
  outcome: z.literal("found"),
  sets: z.array(setSchema),
  other_waiting: z.array(
    z.object({ currency: z.string(), gifts: z.number(), amount: z.number() }),
  ),
});

export const termsOf = async (
  db: Client,
  world: Pick<World, "tenant" | "entity" | "finance">,
) => {
  const { data, error } = await readTerms(db, world);

  if (error) {
    throw new Error(error.message ?? "The terms could not be read");
  }

  return listSchema.parse(data);
};

export const decision = (
  world: Pick<World, "tenant" | "entity">,
  terms: Terms,
  extra: JsonObject = {},
): JsonObject => ({
  p_tenant_id: world.tenant,
  p_legal_entity_id: world.entity,
  p_fund_id: terms.fund,
  p_terms_key: terms.key,
  p_expected_version: 0,
  p_donor_restriction: PLAIN.donor_restriction,
  p_support_condition: PLAIN.support_condition,
  p_held_as: PLAIN.held_as,
  p_reason: "Our accountant read these words.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  p_ends_by: null,
  p_ends_on: null,
  ...extra,
});

export const decideWith = async (db: Client, who: Staff, args: JsonObject) =>
  await callTerms(db, who, "decide_accounting_donor_terms", args);

export const decide = async (
  db: Client,
  world: World,
  terms: Terms,
  extra: JsonObject = {},
  who = world.finance,
) => await decideWith(db, who, decision(world, terms, extra));

export function termsKit(db: Client) {
  const kit = effectsKit(db);

  async function hostOf(world: World) {
    const [known] = await kit.rows(
      "select host from public.site_domains where tenant_id=$1 and site_id is not null",
      [world.tenant],
    );

    return known ? readText(known.host) : (await admitHosts(db, world)).site;
  }

  async function books(options: Parameters<typeof kit.books>[0] = {}) {
    const world = await kit.books(options);
    await grantAllEntities(db, world.admin);

    return world;
  }

  async function fund(
    world: Pick<World, "tenant" | "entity">,
    values: { name?: string; note?: string | null; restriction?: string } = {},
  ) {
    const [row] = await kit.rows(
      `insert into public.funds
         (tenant_id,legal_entity_id,name,fund_kind,restriction_class,public_visibility,public_note)
       values ($1,$2,$3,'organization',$4,'direct_link_only',$5) returning id`,
      [
        world.tenant,
        world.entity,
        values.name ?? "Clean water",
        values.restriction ?? "purpose_restricted",
        values.note === undefined ? "Wells in the north" : values.note,
      ],
    );

    return readRowId(row);
  }

  async function shownOn(world: World, targets: GiftTarget[]) {
    const host = await hostOf(world);
    await role(db, "service_role");

    const answer = await attempt(
      db,
      "select public.checkout_shown_terms($1,$2::jsonb,null) as fund_terms",
      [
        host,
        JSON.stringify(
          targets.map((target) =>
            "fund" in target
              ? { fund_id: target.fund }
              : { missionary_id: target.missionary },
          ),
        ),
      ],
    );

    await role(db, null);

    return fundTermsOf(
      z.object({ fund_terms: z.json() }).parse(answer.rows[0]).fund_terms,
    );
  }

  async function intake(
    world: World,
    lines: (GiftTarget & { amount: number })[],
    { shown = true }: { shown?: boolean } = {},
  ) {
    const giver = await kit.giver(world);

    const digests = shown ? await shownOn(world, lines) : [];

    const started = begun(
      await begin(db, {
        host: await hostOf(world),
        lines,
        contact: {
          email: giver.email,
          first_name: "Ada",
          last_name: giver.last,
          ...termsContact(digests),
        },
      }),
    );

    await pay(db, {
      side: world,
      donationId: uuidText.parse(started.donation_id),
      amount: started.amount,
      lines,
      contact: null,
    });

    const staged = readRow(await giftOf(db, started.donation_id));
    await kit.clearHolds(world.admin, readRowId(staged));

    return {
      side: world,
      who: world.admin,
      giver,
      pi: "",
      donation: started.donation_id,
      stageId: readRowId(staged),
    };
  }

  const gift = async (
    world: World,
    lines: (GiftTarget & { amount: number })[],
    options: { shown?: boolean } = {},
  ) =>
    readText(
      (await kit.approve(await intake(world, lines, options))).posted_gift_id,
    );

  async function shownTerms(world: World, of: string): Promise<Terms> {
    const [words] = await shownOn(world, [{ fund: of }]);

    if (!words) {
      throw new Error("Expected this fund to show words");
    }

    return { fund: of, key: words.digest };
  }

  const lineTerms = async (posted: string, tenant: string) =>
    readRows(
      await kit.rows(
        `select t.donor_restriction restriction, t.support_condition condition, t.held_as held
           from public.posted_gift_lines l
           join private.accounting_gift_line_terms($1, $2) t on t.posted_gift_line_id = l.id
          order by l.line_number`,
        [tenant, posted],
      ),
    );

  async function kindOf(posted: string, tenant: string) {
    await kit.rows("select set_config('app.current_tenant_id', $1, true)", [
      tenant,
    ]);

    const [row] = await kit.rows(
      "select kind from private.accounting_gift_kind($1, $2)",
      [tenant, posted],
    );

    await kit.rows("select set_config('app.current_tenant_id', '', true)");

    return readText(readRow(row).kind);
  }

  async function changeLines(posted: string, value: string) {
    await kit.rows("set constraints all immediate");
    await kit.rows(
      "alter table public.posted_gift_lines disable trigger posted_gift_lines_no_mutate",
    );
    await kit.rows(
      `update public.posted_gift_lines set purpose_snapshot=${value} where posted_gift_id=$1`,
      [posted],
    );
    await kit.rows(
      "alter table public.posted_gift_lines enable always trigger posted_gift_lines_no_mutate",
    );
    await kit.rows("set constraints all deferred");
  }

  const giveToWorker = (fundId: string, missionary: string) =>
    kit.rows(
      "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
      [fundId, missionary],
    );

  const stored = (tenant: string) =>
    kit.rows(
      `select *, version::int, replaces_version::int from ${DECISIONS} where tenant_id=$1 order by decided_at`,
      [tenant],
    );

  const audits = (tenant: string) =>
    kit.rows(
      `select user_id, resource_type, resource_id, details from public.audit_logs
        where tenant_id=$1 and action='accounting_donor_terms_decided' order by created_at, cmin::text::int`,
      [tenant],
    );

  return {
    ...kit,
    books,
    fund,
    shownOn,
    intake,
    gift,
    shownTerms,
    lineTerms,
    kindOf,
    changeLines,
    giveToWorker,
    stored,
    audits,
  };
}
