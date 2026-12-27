import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";

import { logApiError, toErrorResponse } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

import type { FundDirectoryAnswer } from "./fund-directory-answers";

const GUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_SEARCH_LENGTH = 100;

/** `%`, `_` and `\` are LIKE wildcards; a search for them means the text. */
function likeContainsPattern(search: string) {
  return `%${search.replaceAll(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/**
 * Fund directory for admin pickers. `q` searches fund names on the server so
 * funds beyond one page stay findable. Every caller is held to their own
 * tenant, whatever `tenantId` asks for; a malformed one is refused.
 */
export function createFundDirectoryGet(readAuth: typeof getAuthContext) {
  return withOperation(
    async ({ sessionClient, auth: ctx, request }) => {
      const { searchParams } = new URL(request.url);
      const rawLimit = Number.parseInt(searchParams.get("limit") || "50", 10);
      const rawOffset = Number.parseInt(searchParams.get("offset") || "0", 10);

      const limit = Number.isNaN(rawLimit)
        ? 50
        : Math.min(Math.max(rawLimit, 1), 200);

      const offset = Number.isNaN(rawOffset) ? 0 : Math.max(rawOffset, 0);

      const search = (searchParams.get("q") ?? "")
        .trim()
        .slice(0, MAX_SEARCH_LENGTH);

      const requestedTenantId = searchParams.get("tenantId")?.trim() || null;

      if (requestedTenantId && !GUID_PATTERN.test(requestedTenantId)) {
        return NextResponse.json({ error: "Invalid tenant." }, { status: 400 });
      }

      const [fundId, duplicateId] = searchParams.getAll("id");

      if (
        duplicateId !== undefined ||
        (fundId !== undefined && !GUID_PATTERN.test(fundId))
      ) {
        return NextResponse.json({ error: "Invalid fund." }, { status: 400 });
      }

      let query = sessionClient
        .from("funds")
        .select("id, name, description, missionary_id, tenant_id")
        .is("system_purpose", null)
        .order("name", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + limit - 1);

      query = query.eq("tenant_id", ctx.tenantId);

      if (fundId !== undefined) {
        query = query.eq("id", fundId);
      }

      if (search) {
        query = query.ilike("name", likeContainsPattern(search));
      }

      const { data, error } = await query;

      if (error) {
        logApiError("admin.fund_directory.list", error);

        return toErrorResponse(error);
      }

      return NextResponse.json({
        funds: data ?? [],
      } satisfies FundDirectoryAnswer);
    },
    { capability: "admin.dashboard.access" },
    { readAuth },
  );
}

export const GET = createFundDirectoryGet(getAuthContext);
