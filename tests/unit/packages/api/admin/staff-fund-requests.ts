import { z } from "zod";
import { staffGiverRows } from "../../../../../packages/api/tests/fixtures/staff-giver-readers";
import { staffRequests } from "./staff-requests";
import {
  administrator,
  givingTables,
  QueryBuilder,
  TENANT,
} from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";
import type { JsonObject } from "@asym/database/types";

function filterRows(query: QueryBuilder, params: URLSearchParams) {
  const limit = params.get("limit");
  const offset = params.get("offset");

  if (limit !== null) {
    if (offset === null) {
      query.limit(Number(limit));
    } else {
      query.range(Number(offset), Number(offset) + Number(limit) - 1);
    }
  }

  for (const [key, value] of params) {
    if (["select", "limit", "offset"].includes(key)) {
      continue;
    }

    if (key === "order") {
      for (const term of value.split(",")) {
        const [column, direction, nulls] = term.split(".");
        query.order(z.string().parse(column), {
          ascending: direction !== "desc",
          nullsFirst: nulls === "nullsfirst",
        });
      }
    } else if (key === "or") {
      query.or(value.slice(1, -1));
    } else if (value.startsWith("eq.")) {
      const filter = value.slice(3);
      query.eq(
        key,
        filter === "true" || filter === "false" ? filter === "true" : filter,
      );
    } else if (value.startsWith("neq.")) {
      query.neq(key, value.slice(4));
    } else if (value.startsWith("in.(")) {
      query.in(key, value.slice(4, -1).split(","));
    } else if (value === "is.null") {
      query.is(key, null);
    } else {
      throw new Error(`Unexpected fund filter ${key}=${value}`);
    }
  }
}

export function fundRequests() {
  let read: (url: URL, request: Request) => Promise<Response>;

  const staff = staffRequests(
    "funds",
    async (url, request) => await read(url, request),
  );

  return {
    headers: () => staff.headers(),
    select(
      role: Caller["role"],
      tenantId = TENANT,
      tables: Record<string, JsonObject[]> = givingTables(),
      isTenantAdmin = false,
    ) {
      const rpcCalls: string[] = [];
      const fromCalls: string[] = [];
      staff.select({
        ...administrator,
        tenantId,
        role,
        isTenantAdmin,
        staffRole: role === "staff" ? "finance" : null,
      });
      read = async ({ pathname, searchParams }, request) => {
        const ownRows = (rows: JsonObject[]) =>
          rows.filter((row) => row.tenant_id === tenantId);

        if (pathname === "/rest/v1/rpc/staff_contribution_list") {
          rpcCalls.push("staff_contribution_list");

          const givers = staffGiverRows(
            "staff_contribution_list",
            { donations: ownRows(tables.donations ?? []) },
            await request.json(),
          );

          const listed = new QueryBuilder(givers ?? []);
          filterRows(listed, searchParams);

          return Response.json((await listed).data);
        }

        let table: string;

        if (
          pathname === "/rest/v1/rpc/posted_gift_effective_lines_for_staff" &&
          request.method === "POST"
        ) {
          table = "posted_gift_effective_lines";
          rpcCalls.push("posted_gift_effective_lines_for_staff");
        } else if (
          request.method === "GET" &&
          pathname.startsWith("/rest/v1/") &&
          searchParams.has("select")
        ) {
          table = pathname.slice("/rest/v1/".length);
          fromCalls.push(table);
        } else {
          throw new Error(`Unexpected fund request ${pathname}`);
        }

        const rows = tables[table];

        if (!rows) {
          throw new Error(`Unexpected fund table ${table}`);
        }

        const query = new QueryBuilder(ownRows(rows));

        filterRows(query, searchParams);

        return Response.json((await query).data);
      };

      return { rpcCalls, fromCalls };
    },
  };
}
