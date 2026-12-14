import { z } from "zod";

import { hasRpcCallable } from "../../../lib/value-guards";

import type { PublishReadClient } from "@asym/api/cms/publish/reads";
import type { ServerSupabaseClient } from "@asym/database/supabase/server";

type PublishReadTable =
  | "publication_reach_defaults"
  | "site_release_heads"
  | "site_releases";

type QueryChain = ReturnType<PublishReadClient["from"]>;

const siteLiveHostParamsSchema = z.object({
  p_tenant_id: z.string(),
  p_site_id: z.string(),
});

const publishHoldParamsSchema = z.object({
  p_tenant_id: z.string(),
  p_doc_kind: z.string(),
  p_doc_id: z.string(),
});

function isPublishReadTable(table: string): table is PublishReadTable {
  return (
    table === "site_release_heads" ||
    table === "publication_reach_defaults" ||
    table === "site_releases"
  );
}

type PostgrestFilter = {
  eq: (column: string, value: string) => PostgrestFilter;
  limit: (count: number) => PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
  maybeSingle: () => PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

function wrapFilterBuilder(query: PostgrestFilter): QueryChain {
  const chain: QueryChain = {
    select: () => chain,
    eq: (column, value) => wrapFilterBuilder(query.eq(column, value)),
    limit: async (count) => {
      const result = await query.limit(count);

      return {
        data: result?.data ?? null,
        error: result?.error ?? null,
      };
    },
    maybeSingle: async () => {
      const result = await query.maybeSingle();

      return {
        data: result?.data ?? null,
        error: result?.error ?? null,
      };
    },
  };

  return chain;
}

export type PublishReadClientSource = Pick<ServerSupabaseClient, "from"> &
  Partial<Pick<ServerSupabaseClient, "rpc">>;

function selectPublishReadTable(
  client: PublishReadClientSource,
  table: PublishReadTable,
  columns: string,
): PostgrestFilter {
  if (table === "site_release_heads") {
    return client.from("site_release_heads").select(columns);
  }

  if (table === "publication_reach_defaults") {
    return client.from("publication_reach_defaults").select(columns);
  }

  return client.from("site_releases").select(columns);
}

export function toPublishReadClient(
  client: PublishReadClientSource,
): PublishReadClient {
  const adapted: PublishReadClient = {
    from: (table) => {
      if (!isPublishReadTable(table)) {
        const failed = Promise.resolve({
          data: null,
          error: { message: `Unsupported publish read table: ${table}` },
        });

        const unsupported: QueryChain = {
          select: () => unsupported,
          eq: () => unsupported,
          limit: () => failed,
          maybeSingle: () => failed,
        };

        return unsupported;
      }

      const initial: QueryChain = {
        select: (columns) =>
          wrapFilterBuilder(selectPublishReadTable(client, table, columns)),
        eq: () => initial,
        limit: () =>
          Promise.resolve({
            data: null,
            error: { message: "Select columns before reading rows." },
          }),
        maybeSingle: () =>
          Promise.resolve({
            data: null,
            error: { message: "Select columns before reading rows." },
          }),
      };

      return initial;
    },
  };

  if (hasRpcCallable(client)) {
    adapted.rpc = async (name, params) => {
      if (name === "web_studio_site_live_host") {
        const parsed = siteLiveHostParamsSchema.safeParse(params);

        if (!parsed.success) {
          return { data: null, error: { message: "Invalid RPC parameters." } };
        }

        const result = await client.rpc(
          "web_studio_site_live_host",
          parsed.data,
        );

        return {
          data: result?.data ?? null,
          error: result?.error ?? null,
        };
      }

      if (name === "web_studio_publish_hold") {
        const parsed = publishHoldParamsSchema.safeParse(params);

        if (!parsed.success) {
          return { data: null, error: { message: "Invalid RPC parameters." } };
        }

        const result = await client.rpc("web_studio_publish_hold", parsed.data);

        return {
          data: result?.data ?? null,
          error: result?.error ?? null,
        };
      }

      return {
        data: null,
        error: { message: `Unsupported publish read RPC: ${name}` },
      };
    };
  }

  return adapted;
}
