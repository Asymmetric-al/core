import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";
import { z } from "zod";

import { createAuditorExportService } from "../../../../packages/api/src/admin/accounting/auditor-export-service";
import {
  readRegions,
  wholeOf,
} from "../../packages/api/accounting/auditor-export-reader";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { day, desk, moved } from "./bank-reconciliation-harness";
import type { Org } from "./chart-of-accounts-harness";
import { closedForGood } from "./hard-close-harness";
import { OPENED_WITH, reconciledWith, yearEndsWith } from "./year-end-harness";

export const EXPORT_MIGRATION = "20270358100800_al3702_auditor_export.sql";

const ARGUMENTS = [
  "p_tenant_id",
  "p_legal_entity_id",
  "p_year_start",
  "p_close_sequence",
  "p_part",
  "p_after_id",
  "p_after_ordinal",
] as const;

export const exportSql = `SELECT public.read_accounting_year_export(${ARGUMENTS.map(
  (argument, index) => `${argument} => $${index + 1}`,
).join(", ")}) AS r`;

export const exportParams = (args: JsonObject) =>
  ARGUMENTS.map((argument) => args[argument] ?? null);

export async function callExport(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (
    name !== "read_accounting_year_export" ||
    Object.keys(args).toSorted().join(",") !== ARGUMENTS.toSorted().join(",")
  ) {
    throw new Error(`Unexpected call ${name}`);
  }

  const answer = await asCaller(db, who, exportSql, exportParams(args));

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

interface Watch {
  before?: (args: JsonObject) => Promise<void>;
  onAnswer?: (part: string, rows: number) => void;
}

const pageSchema = z.object({
  part: z.string(),
  found: z.object({ rows: z.array(z.json()) }),
});

export const exportServiceFor = (
  db: Client,
  who: Staff,
  { before, onAnswer }: Watch = {},
) =>
  createAuditorExportService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        },
        fetch: rpcFetch(callerOf(who, "finance"), async (name, args) => {
          await before?.(args);

          const answer = await callExport(db, who, name, args);
          const page = pageSchema.safeParse(answer.data);

          if (page.success) {
            onAnswer?.(page.data.part, page.data.found.rows.length);
          }

          return answer;
        }),
      },
    }),
  );

type Place = Pick<Org, "entity" | "finance">;

export const askExport = async (
  db: Client,
  org: Place,
  yearStart: string,
  { who = org.finance, ...watch }: Watch & { who?: Staff } = {},
) =>
  await exportServiceFor(db, who, watch).makeExport({
    legalEntityId: org.entity,
    yearStart,
  });

export async function made(...asked: Parameters<typeof askExport>) {
  const answer = await askExport(...asked);

  if (answer.outcome !== "made") {
    throw new Error("Expected an auditor export");
  }

  const zip = await wholeOf(answer.bytes());

  return { ...answer, zip };
}

export async function regionsOf(db: Client, org: Place, yearStart: string) {
  const answer = await exportServiceFor(db, org.finance, {}).makeExport({
    legalEntityId: org.entity,
    yearStart,
    file: "regions",
  });

  if (
    answer.outcome !== "made" ||
    answer.fileName !==
      `regions-${yearStart}-to-${answer.yearEnd}-close-${answer.closeSequence}.csv`
  ) {
    throw new Error("Expected the separate totals by region");
  }

  const regions = readRegions(await wholeOf(answer.bytes()));

  for (const row of regions) {
    if (row.year_start !== yearStart || row.year_end !== answer.yearEnd) {
      throw new Error("Regional totals for another fiscal year");
    }
  }

  return regions;
}

export const YEAR = month(-14);

export async function namedAs(db: Client, who: Staff, name: string | null) {
  await role(db, null);

  const changed = await db.query(
    "UPDATE public.profiles SET display_name = $2 WHERE user_id = $1",
    [who.user, name],
  );

  if (changed.rowCount !== 1) {
    throw new Error("Expected one profile");
  }
}

type Books = Awaited<ReturnType<typeof desk>>;

export async function closedYear(
  db: Client,
  beforeClose?: (books: Books, entry: string) => Promise<void>,
) {
  const books = await desk(db);
  await namedAs(db, books.org.finance, "Ruth Bell");
  await yearEndsWith(db, books.org, month(-3));

  const entry = await moved(db, books, books.general, day(-3, 10), 6592);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");

  const statement = await reconciledWith(db, books, -3, OPENED_WITH, {
    entry,
    cents: 6592,
  });

  await beforeClose?.(books, statement.entry);
  await closedForGood(db, books.org, month(-3));

  return { ...books, statement };
}
