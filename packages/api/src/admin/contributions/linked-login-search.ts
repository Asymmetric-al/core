import { ApiHttpError } from "../../shared/http-errors";
import { ACCOUNT_LINK_CHUNK } from "../../shared/queries";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export const LINKED_LOGIN_MATCH_CAP = 200;
export const ACCOUNT_LINK_PAGE = 1000;

type LinkRow = { party_id: string; user_id: string };

type Reader = Pick<AdminSupabaseClient, "from">;

function chunked<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];

  for (let offset = 0; offset < items.length; offset += size) {
    chunks.push(items.slice(offset, offset + size));
  }

  return chunks;
}

async function organizationLinksAfter(
  supabaseAdmin: Reader,
  tenantId: string,
  after: string | null,
): Promise<LinkRow[]> {
  let query = supabaseAdmin
    .from("account_links")
    .select("party_id, user_id")
    .eq("tenant_id", tenantId);

  if (after !== null) {
    query = query.gt("user_id", after);
  }

  const { data, error } = await query
    .order("user_id", { ascending: true })
    .limit(ACCOUNT_LINK_PAGE);

  if (error) {
    throw new ApiHttpError(500, error.message);
  }

  return (data ?? []) as LinkRow[];
}

async function linksOfMatchingLogins(
  supabaseAdmin: Reader,
  links: LinkRow[],
  filter: string,
): Promise<LinkRow[]> {
  const matched = await Promise.all(
    chunked(links, ACCOUNT_LINK_CHUNK).map(async (chunk) => {
      const { data, error } = await supabaseAdmin
        .from("profiles")
        .select("id")
        .in(
          "id",
          chunk.map((link) => link.user_id),
        )
        .or(filter);

      if (error) {
        throw new ApiHttpError(500, error.message);
      }

      const ids = new Set(
        ((data ?? []) as { id: string }[]).map((row) => row.id),
      );

      return chunk.filter((link) => ids.has(link.user_id));
    }),
  );

  return matched.flat();
}

async function donorIdsOnParties(
  supabaseAdmin: Reader,
  tenantId: string,
  partyIds: readonly string[],
  room: number,
): Promise<string[]> {
  const donorIds: string[] = [];

  for (const chunk of chunked(partyIds, ACCOUNT_LINK_CHUNK)) {
    if (donorIds.length >= room) {
      break;
    }

    const { data, error } = await supabaseAdmin
      .from("donors")
      .select("id")
      .eq("tenant_id", tenantId)
      .in("party_id", chunk)
      .limit(room - donorIds.length);

    if (error) {
      throw new ApiHttpError(500, error.message);
    }

    donorIds.push(...((data ?? []) as { id: string }[]).map((row) => row.id));
  }

  return donorIds;
}

export async function donorIdsLinkedToMatchingLogins(
  supabaseAdmin: Reader,
  tenantId: string,
  term: string,
): Promise<string[]> {
  const filter = `display_name.ilike.%${term}%,first_name.ilike.%${term}%,last_name.ilike.%${term}%,full_name.ilike.%${term}%,email.ilike.%${term}%`;
  const seenPartyIds = new Set<string>();
  const donorIds: string[] = [];
  let after: string | null = null;

  while (donorIds.length < LINKED_LOGIN_MATCH_CAP) {
    const links = await organizationLinksAfter(supabaseAdmin, tenantId, after);

    if (links.length === 0) {
      break;
    }

    const newPartyIds: string[] = [];

    for (const link of await linksOfMatchingLogins(
      supabaseAdmin,
      links,
      filter,
    )) {
      if (seenPartyIds.has(link.party_id)) {
        continue;
      }

      seenPartyIds.add(link.party_id);
      newPartyIds.push(link.party_id);
    }

    donorIds.push(
      ...(await donorIdsOnParties(
        supabaseAdmin,
        tenantId,
        newPartyIds,
        LINKED_LOGIN_MATCH_CAP - donorIds.length,
      )),
    );
    after = links[links.length - 1]!.user_id;
  }

  return donorIds;
}
