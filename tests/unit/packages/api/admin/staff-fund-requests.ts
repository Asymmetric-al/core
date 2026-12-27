import { z } from "zod";
import { staffReportAnswer } from "./staff-report-document";
import { staffRequests } from "./staff-requests";
import {
  administrator,
  givingTables,
  ownRows,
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

const AWAITING_REVIEW = "staff_organization_funds_awaiting_review";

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
      awaitingReview?: () => Response,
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
        if (
          pathname === "/rest/v1/rpc/organization_fund_fixed_codes" &&
          request.method === "POST"
        ) {
          rpcCalls.push("organization_fund_fixed_codes");

          return Response.json([]);
        }

        if (
          pathname === "/rest/v1/rpc/staff_giving_report_snapshot" &&
          request.method === "POST"
        ) {
          rpcCalls.push("staff_giving_report_snapshot");

          return staffReportAnswer(
            ownRows(tables, tenantId),
            await request.json(),
          );
        }

        const awaitsReview =
          pathname === `/rest/v1/rpc/${AWAITING_REVIEW}` &&
          request.method === "POST";

        if (awaitsReview) {
          rpcCalls.push(AWAITING_REVIEW);

          if (awaitingReview) {
            return awaitingReview();
          }
        } else if (
          request.method !== "GET" ||
          !pathname.startsWith("/rest/v1/") ||
          !searchParams.has("select")
        ) {
          throw new Error(`Unexpected fund request ${pathname}`);
        }

        const table = awaitsReview
          ? AWAITING_REVIEW
          : pathname.slice("/rest/v1/".length);

        fromCalls.push(table);
        const rows = tables[table];

        if (!rows) {
          throw new Error(`Unexpected fund table ${table}`);
        }

        const query = new QueryBuilder(
          rows.filter((row) => row.tenant_id === tenantId),
        );

        filterRows(query, searchParams);

        return Response.json((await query).data);
      };

      return { rpcCalls, fromCalls };
    },
  };
}
