import { foldForSearch } from "@asym/lib/search-text";

import { ApiHttpError } from "../../shared/http-errors";
import { ACCOUNT_LINK_CHUNK } from "../../shared/queries";
import { loadCrmMemberDirectory } from "../crm/member-labels";

import type { RequestSessionClient } from "../../shared/request-session-client";

export const LINKED_LOGIN_MATCH_CAP = 200;
export const ACCOUNT_LINK_PAGE = 1000;

type LinkRow = { party_id: string; user_id: string };

type Reader = Pick<RequestSessionClient, "from" | "rpc">;

function chunked<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];

  for (let offset = 0; offset < items.length; offset += size) {
    chunks.push(items.slice(offset, offset + size));
  }

  return chunks;
}

async function organizationLinksAfter(
  sessionClient: Reader,
  tenantId: string,
  after: string | null,
): Promise<LinkRow[]> {
  let query = sessionClient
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

  return data ?? [];
}

async function linksOfMatchingLogins(
  sessionClient: Reader,
  tenantId: string,
  links: LinkRow[],
  term: string,
): Promise<LinkRow[]> {
  const directory = await loadCrmMemberDirectory(
    sessionClient,
    tenantId,
    links.map((link) => link.user_id),
  );

  const needle = foldForSearch(term);

  const contains = (value: string | null) =>
    value !== null && foldForSearch(value).includes(needle);

  return links.filter((link) => {
    const entry = directory.get(link.user_id);

    return (
      entry !== undefined && (contains(entry.name) || contains(entry.email))
    );
  });
}

async function donorIdsOnParties(
  sessionClient: Reader,
  tenantId: string,
  partyIds: readonly string[],
  room: number,
): Promise<string[]> {
  const donorIds: string[] = [];

  for (const chunk of chunked(partyIds, ACCOUNT_LINK_CHUNK)) {
    if (donorIds.length >= room) {
      break;
    }

    const { data, error } = await sessionClient
      .from("donors")
      .select("id")
      .eq("tenant_id", tenantId)
      .in("party_id", chunk)
      .limit(room - donorIds.length);

    if (error) {
      throw new ApiHttpError(500, error.message);
    }

    donorIds.push(...(data ?? []).map((row) => row.id));
  }

  return donorIds;
}

export async function donorIdsLinkedToMatchingLogins(
  sessionClient: Reader,
  tenantId: string,
  term: string,
  room = LINKED_LOGIN_MATCH_CAP,
): Promise<string[]> {
  const seenPartyIds = new Set<string>();
  const donorIds: string[] = [];
  let after: string | null = null;

  while (donorIds.length < room) {
    const links = await organizationLinksAfter(sessionClient, tenantId, after);

    if (links.length === 0) {
      break;
    }

    const newPartyIds: string[] = [];

    for (const link of await linksOfMatchingLogins(
      sessionClient,
      tenantId,
      links,
      term,
    )) {
      if (seenPartyIds.has(link.party_id)) {
        continue;
      }

      seenPartyIds.add(link.party_id);
      newPartyIds.push(link.party_id);
    }

    donorIds.push(
      ...(await donorIdsOnParties(
        sessionClient,
        tenantId,
        newPartyIds,
        room - donorIds.length,
      )),
    );
    const lastLink = links.at(-1);

    if (!lastLink) {
      break;
    }

    after = lastLink.user_id;
  }

  return donorIds;
}
