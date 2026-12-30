import { z } from "zod";

import { defined } from "./defined";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "./fake-supabase-client";
import { NO_MONTHLY_SUPPORT } from "./monthly-support";

export type FakeQueryResult = {
  data: unknown[] | null;
  error: { message: string } | null;
};

type RecordedQueryOperation = {
  method: string;
  column?: string;
  value?: unknown;
  values?: unknown[];
  from?: number;
  to?: number;
};

export type RecordedQuery = {
  readonly table: string;
  readonly operations: RecordedQueryOperation[];
};

const partnersRpcArgsSchema = z.strictObject({
  p_limit: z.number().optional(),
  p_offset: z.number().optional(),
});

const activitiesRpcArgsSchema = z
  .object({
    p_donor_ids: z.array(z.string()),
  })
  .strict();

const monthlySupportRpcArgsSchema = z.strictObject({
  p_donor_ids: z.array(z.string()),
});

const pledgesRpcArgsSchema = z.strictObject({
  p_donor_ids: z.array(z.string()),
  p_after_id: z.string().optional(),
  p_limit: z.number(),
});

type OrderClauseValue = {
  ascending: boolean;
  nullsFirst?: boolean;
};

function parseRange(
  url: URL,
  headers: Headers,
): { from: number; to: number } | null {
  const offsetParam = url.searchParams.get("offset");
  const limitParam = url.searchParams.get("limit");

  if (offsetParam !== null && limitParam !== null) {
    const from = Number(offsetParam);
    const length = Number(limitParam);

    if (Number.isFinite(from) && Number.isFinite(length)) {
      return { from, to: from + length - 1 };
    }
  }

  const rangeHeader = headers.get("range");

  if (!rangeHeader) {
    return null;
  }

  const parts = rangeHeader.split("-");

  if (parts.length !== 2) {
    return null;
  }

  const from = Number(parts[0]);
  const to = Number(parts[1]);

  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    return null;
  }

  return { from, to };
}

function parseOrderClauses(orderParam: string): RecordedQueryOperation[] {
  return orderParam
    .split(",")
    .filter((clause) => clause.length > 0)
    .map((clause) => {
      const [column, direction, nulls] = clause.split(".");

      const value: OrderClauseValue = {
        ascending: direction !== "desc",
      };

      if (nulls === "nullsfirst") {
        value.nullsFirst = true;
      } else if (nulls === "nullslast") {
        value.nullsFirst = false;
      }

      return { method: "order", column, value };
    });
}

function parsePostgrestOperations(
  url: URL,
  headers: Headers,
): RecordedQueryOperation[] {
  const operations: RecordedQueryOperation[] = [];
  const range = parseRange(url, headers);

  if (url.searchParams.has("select")) {
    operations.push({
      method: "select",
      value: url.searchParams.get("select"),
    });
  }

  const orderParam = url.searchParams.get("order");

  if (orderParam) {
    operations.push(...parseOrderClauses(orderParam));
  }

  for (const [key, rawValue] of url.searchParams.entries()) {
    if (key === "select" || key === "order" || key === "offset") {
      continue;
    }

    if (key === "limit") {
      if (!range) {
        operations.push({ method: "limit", value: Number(rawValue) });
      }

      continue;
    }

    if (rawValue.startsWith("eq.")) {
      operations.push({ method: "eq", column: key, value: rawValue.slice(3) });
      continue;
    }

    if (rawValue.startsWith("is.")) {
      operations.push({ method: "is", column: key, value: rawValue.slice(3) });
      continue;
    }

    if (rawValue.startsWith("in.(") && rawValue.endsWith(")")) {
      const inner = rawValue.slice(4, -1);

      const values =
        inner.length === 0
          ? []
          : inner.split(",").map((entry) => entry.replace(/^"(.*)"$/, "$1"));

      operations.push({ method: "in", column: key, values });
    }
  }

  if (range) {
    operations.push({ method: "range", from: range.from, to: range.to });
  }

  return operations;
}

function respondWithResult(
  result: FakeQueryResult,
  range: { from: number; to: number } | null,
): Response {
  if (result.error) {
    return Response.json(result.error, { status: 400 });
  }

  const data =
    result.data && range
      ? result.data.slice(range.from, range.to + 1)
      : result.data;

  return Response.json(data);
}

export function createDonorListClient(
  results: Record<string, FakeQueryResult>,
  missionaryProfileId: string,
  policyRows: readonly object[],
  monthlyDonorIds: readonly string[] = [],
) {
  const queries: Record<string, RecordedQuery> = {};
  let activityPage: string[] | undefined;
  let partnersRpcArgs: z.infer<typeof partnersRpcArgsSchema> | undefined;
  const pledgesRpcArgs: z.infer<typeof pledgesRpcArgsSchema>[] = [];

  const monthlySupportRpcArgs: z.infer<typeof monthlySupportRpcArgsSchema>[] =
    [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);

    const headers = new Headers(
      input instanceof Request ? input.headers : init?.headers,
    );

    const range = parseRange(url, headers);

    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const name = url.pathname.slice("/rest/v1/rpc/".length);

      if (name === "missionary_own_workspace_record") {
        return Response.json({ id: missionaryProfileId });
      }

      if (name === "missionary_partner_kinds") {
        return respondWithResult(
          results.kinds ?? { data: [], error: null },
          range,
        );
      }

      if (name === "missionary_supporters") {
        const parsedArgs = await parsePostgrestJsonBody(
          init,
          partnersRpcArgsSchema,
        );

        partnersRpcArgs = parsedArgs;
        const base = defined(results.donors);
        const pLimit = parsedArgs.p_limit;
        const pOffset = parsedArgs.p_offset ?? 0;

        const sliced =
          base.data && pLimit !== undefined
            ? base.data.slice(pOffset, pOffset + pLimit)
            : base.data;

        queries.donors = {
          table: "donors",
          operations: parsePostgrestOperations(url, headers),
        };

        return respondWithResult({ ...base, data: sliced }, range);
      }

      if (
        name === "missionary_partners_with_gifts" ||
        name === "missionary_removed_update_readers" ||
        name === "missionary_own_legacy_gifts"
      ) {
        return Response.json([]);
      }

      if (name === "missionary_own_pledge_rows") {
        const parsedArgs = await parsePostgrestJsonBody(
          init,
          pledgesRpcArgsSchema,
        );

        pledgesRpcArgs.push(parsedArgs);

        const { data, error } = defined(results.donor_pledges);

        const rows = z
          .array(z.looseObject({ id: z.string() }))
          .parse(data ?? [])
          .filter((row) => row.id > (parsedArgs.p_after_id ?? ""))
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .slice(0, parsedArgs.p_limit);

        return respondWithResult({ data: rows, error }, null);
      }

      if (name === "missionary_supporter_monthly") {
        monthlySupportRpcArgs.push(
          await parsePostgrestJsonBody(init, monthlySupportRpcArgsSchema),
        );

        return Response.json({
          ...NO_MONTHLY_SUPPORT,
          named_donor_ids: monthlyDonorIds,
        });
      }

      if (name !== "missionary_own_donor_activities") {
        throw new Error(`Unexpected RPC ${name}`);
      }

      const parsedArgs = await parsePostgrestJsonBody(
        init,
        activitiesRpcArgsSchema,
      );

      activityPage = parsedArgs.p_donor_ids;

      queries.donor_activities = {
        table: "donor_activities",
        operations: parsePostgrestOperations(url, headers),
      };

      return respondWithResult(defined(results.donor_activities), range);
    }

    const table = url.pathname.slice("/rest/v1/".length);

    const result =
      results[table] ??
      (table === "field_policies"
        ? { data: [...policyRows], error: null }
        : undefined);

    queries[table] = {
      table,
      operations: parsePostgrestOperations(url, headers),
    };

    return respondWithResult(defined(result), range);
  });

  return {
    queries,
    monthlySupportRpcArgs,
    get activityPage() {
      return activityPage;
    },
    get partnersRpcArgs() {
      return partnersRpcArgs;
    },
    pledgesRpcArgs,
    client,
  };
}
