import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { createBookChangesService } from "../../../../packages/api/src/admin/accounting/book-changes-service";
import { effectsKit } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import type { Org } from "../issue-1041/accounting-policy-harness";
import {
  CONNECTIONS,
  CREDENTIALS,
  DESTINATIONS,
  GRANTS,
  connectionClientFor,
  connectionServiceFor,
  letBooksConnect,
  signIn,
} from "../issue-1047/connection-harness";
import type { SignedIn } from "../issue-1047/connection-harness";
import { createFakeIntuit } from "../issue-1047/fake-intuit";
import { createFakeXero } from "../issue-1047/fake-xero";
import { chargeOn } from "../issue-1099/fees-harness";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import {
  addDonor,
  rowsOf,
  setTaxTimeZone,
} from "../issue-3702/native-books-harness";

export const CHANGE_MIGRATION = "20270357366842_al1051_change_of_books.sql";

export const REASON = "We start clean books with the new fiscal year.";

type Provider = "quickbooks_online" | "xero";

export async function changeWorld<Kept extends Org>(db: Client, org: Kept) {
  const intuit = createFakeIntuit();
  const xero = createFakeXero();
  const login = xero.addLogin();
  await letBooksConnect(db, "yes");

  const serviceOf = (signedIn: SignedIn) => ({
    ...connectionServiceFor(db, signedIn, intuit, xero),
    ...createBookChangesService(
      { tenantId: signedIn.who.tenant, correlationId: randomUUID() },
      connectionClientFor(db, signedIn),
    ),
  });

  const signedIn = await signIn(db, org.finance);

  return {
    ...org,
    intuit,
    xero,
    login,
    signedIn,
    serviceOf,
    service: serviceOf(signedIn),
  };
}

export type ChangeWorld = Awaited<ReturnType<typeof changeWorld<Org>>>;

export const startedWorld = async (db: Client) =>
  await changeWorld(db, await startedOrg(db));

export const givingWorld = async (db: Client) =>
  await changeWorld(db, await effectsKit(db).books());

type Service = ChangeWorld["service"];

export interface Company {
  provider: Provider;
  id: string;
  name: string;
}

export function companyIn(
  world: Pick<ChangeWorld, "intuit" | "xero">,
  provider: Provider,
  name: string,
): Company {
  const id =
    provider === "xero"
      ? world.xero.addOrganization({ name })
      : world.intuit.addCompany({ name });

  return { provider, id, name };
}

type Reached = Pick<ChangeWorld, "intuit" | "xero" | "login">;

export async function signedInAt(
  world: Reached,
  service: Service,
  company: Company,
  extra: { replacesSequence?: number; legalEntityId?: string } = {},
  alsoReached: string[] = [],
) {
  const begun = await service.beginConnection({
    provider: company.provider,
    ...extra,
  });

  if (begun.outcome !== "applied") {
    return begun;
  }

  return await service.finishConnection(
    company.provider === "xero"
      ? world.xero.allow(begun.authorizationUrl, world.login, [
          company.id,
          ...alsoReached,
        ])
      : world.intuit.allow(begun.authorizationUrl, company.id),
    company.provider,
  );
}

export async function reviewOf(
  service: Service,
  company: Company,
  scope: { legalEntityId?: string } = {},
) {
  const read = await service.getConnection(scope);

  if (read.outcome !== "found") {
    throw new Error(`Expected the connection: ${read.outcome}`);
  }

  const { candidate, choice } = read.connection;
  const attemptId = (candidate ?? choice)?.attemptId;

  if (!attemptId) {
    throw new Error("Expected a company to review");
  }

  const chosen = choice?.companies.find(
    ({ companyName }) => companyName === company.name,
  );

  return {
    ...scope,
    provider: company.provider,
    attemptId,
    candidateId: chosen?.candidateId,
    commandId: randomUUID(),
  };
}

export async function connected(
  world: ChangeWorld,
  company: Company,
  scope: { legalEntityId?: string } = {},
  alsoReached: string[] = [],
) {
  const signed = await signedInAt(
    world,
    world.service,
    company,
    scope,
    alsoReached,
  );

  if (signed.outcome !== "review") {
    throw new Error("Expected a review");
  }

  const answer = await world.service.confirmConnection(
    await reviewOf(world.service, company, scope),
  );

  if (answer.outcome !== "applied") {
    throw new Error("Expected a connection");
  }

  return answer;
}

export async function changesOf(
  service: Service,
  scope: { legalEntityId?: string } = {},
) {
  const read = await service.getBookChanges(scope);

  if (read.outcome !== "found") {
    throw new Error("Expected the books");
  }

  return read.found;
}

export const dayAfter = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

export const firstDayIn = async (
  service: Service,
  days: number,
  scope: { legalEntityId?: string } = {},
) => dayAfter((await changesOf(service, scope)).today, days);

export async function reviewedChange(
  world: ChangeWorld,
  company: Company,
  extra: { firstDay?: string; reason?: string } = {},
  service = world.service,
) {
  const { currentSequence } = await changesOf(service);

  const signed = await signedInAt(world, service, company, {
    replacesSequence: currentSequence ?? 0,
  });

  if (signed.outcome !== "review") {
    throw new Error("Expected a review");
  }

  return {
    ...(await reviewOf(service, company)),
    firstDay: await firstDayIn(service, 1),
    reason: REASON,
    ...extra,
  };
}

export async function changed(
  world: ChangeWorld,
  company: Company,
  extra: { firstDay?: string; reason?: string } = {},
) {
  const command = await reviewedChange(world, company, extra);
  const answer = await world.service.confirmConnection(command);

  if (answer.outcome !== "applied") {
    throw new Error("Expected a change of books");
  }

  return { command, answer };
}

const KEPT = [DESTINATIONS, CONNECTIONS, GRANTS, CREDENTIALS] as const;

export async function keptBooks(db: Client, { tenant }: Pick<Org, "tenant">) {
  const kept = [];

  for (const table of KEPT) {
    kept.push(await rowsOf(db, table, [tenant]));
  }

  return kept;
}

export async function daysPass(
  db: Client,
  { tenant }: Pick<Org, "tenant">,
  days: number,
) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query(
    `ALTER TABLE ${DESTINATIONS} DISABLE TRIGGER accounting_destinations_no_mutate`,
  );
  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(
    `WITH shifted AS (
       SELECT legal_entity_id, sequence, first_day - $2::int AS first_day,
              (first_day - $2::int)::timestamp AT TIME ZONE time_zone AS midnight,
              effective_from AT TIME ZONE 'UTC' AS original
         FROM ${DESTINATIONS} WHERE tenant_id = $1
     ), moved AS (
       SELECT legal_entity_id, sequence, first_day,
              COALESCE(midnight,
                       (lead(midnight) OVER books AT TIME ZONE 'UTC'
                         - (lead(original) OVER books - original)) AT TIME ZONE 'UTC',
                       (original - make_interval(days => $2::int)) AT TIME ZONE 'UTC') AS starts
         FROM shifted
       WINDOW books AS (PARTITION BY legal_entity_id ORDER BY sequence)
     )
     UPDATE ${DESTINATIONS} AS d
        SET first_day = m.first_day, effective_from = m.starts, replaces_effective_from = p.starts
       FROM moved AS m
       LEFT JOIN moved AS p
         ON p.legal_entity_id = m.legal_entity_id AND p.sequence = m.sequence - 1
      WHERE d.tenant_id = $1 AND d.legal_entity_id = m.legal_entity_id AND d.sequence = m.sequence`,
    [tenant, days],
  );
  await db.query("SET LOCAL session_replication_role = origin");
  await db.query(
    `ALTER TABLE ${DESTINATIONS} ENABLE ALWAYS TRIGGER accounting_destinations_no_mutate`,
  );
  await db.query("SET CONSTRAINTS ALL DEFERRED");
}

const SOURCES = [
  ["public.posted_gifts", "posted_gifts_no_mutate"],
  ["public.posted_gift_entries", "posted_gift_entries_no_mutate"],
  ["private.settlement_components", "settlement_components_no_mutate"],
] as const;

export async function recordedOnItsDay(
  db: Client,
  { tenant }: Pick<Org, "tenant">,
) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");

  for (const [table, trigger] of SOURCES) {
    await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  }

  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(
    `UPDATE public.posted_gifts
        SET created_at = gift_date::timestamp AT TIME ZONE 'UTC' + interval '13 hours'
      WHERE tenant_id = $1`,
    [tenant],
  );
  await db.query(
    `UPDATE public.posted_gift_entries AS e
        SET created_at = private.gift_change_happened_at(e) + interval '1 hour'
      WHERE tenant_id = $1`,
    [tenant],
  );
  await db.query(
    `UPDATE private.settlement_components
        SET recorded_at = provider_created_at + interval '1 hour'
      WHERE tenant_id = $1`,
    [tenant],
  );
  await db.query("SET LOCAL session_replication_role = origin");

  for (const [table, trigger] of SOURCES) {
    await db.query(`ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${trigger}`);
  }

  await db.query("SET CONSTRAINTS ALL DEFERRED");
}

export const payoutOn = (date: string, cents: number) =>
  chargeOn(date, -cents, 0, {
    type: "payout",
    reporting_category: "payout",
    source_kind: "payout",
    payment_intent: null,
  });

export async function giftRecordedElsewhere(
  db: Client,
  org: Pick<Books, "tenant" | "entity" | "fund">,
  date: string,
) {
  const donor = await addDonor(db, org.tenant);
  const gift = randomUUID();
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
        amount, fee_cover_amount_cents, currency, gift_date, recorded_outside_asym,
        import_batch_id, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
     VALUES ($1::uuid, $2, $1::text, 'import', $3, $4, 5000, 0, 'usd', $5, true,
             gen_random_uuid(), 'recorded_outside_asym', 'recorded_outside_asym', 'import')`,
    [gift, org.tenant, donor, org.entity, date],
  );
  await db.query(
    `INSERT INTO public.posted_gift_lines
       (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
     VALUES ($1, $2, $3, 'usd', 1, $4, 5000)`,
    [org.tenant, gift, org.entity, org.fund],
  );

  return gift;
}

export async function movedBooks(db: Client, zone = "UTC") {
  const world = await givingWorld(db);
  await setTaxTimeZone(db, world.entity, zone);
  await connected(world, companyIn(world, "quickbooks_online", "Hope Mission"));
  await changed(world, companyIn(world, "xero", "Hope Mission 2027"));
  await daysPass(db, world, 7);
  const { today, books } = await changesOf(world.service);
  const firstDay = books[1]?.firstDay;

  if (!firstDay) {
    throw new Error("Expected the first day of the new books");
  }

  return { world, today, on: (days: number) => dayAfter(firstDay, days) };
}

export const held = (
  family: string,
  count: number,
  amount: number,
  lateCount = 0,
  lateAmount = 0,
) => ({ family, currency: "usd", count, amount, lateCount, lateAmount });
