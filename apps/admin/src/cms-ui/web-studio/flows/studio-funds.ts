"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

/**
 * The funds the Project Page flow offers, from Mission Control's own fund
 * list. The Web Studio cookie never reaches Mission Control's API, so the
 * call goes through the own-API wrapper, which sends the tenant and
 * assignment of the document's scope (plan 5.2; WP2b, AL-2675).
 */
export type StudioFundRow = {
  id: string;
  name?: string | null;
};

const PAGE_SIZE = 200;
const LOAD_ERROR = "Funds didn't load. Try again.";

const fundIdSchema = z.guid();

const studioFundsPageSchema = z.object({
  funds: z.array(
    z.object({
      id: z.string(),
      name: z.string().nullish(),
    }),
  ),
});

type FundFetcher = (path: string, init?: RequestInit) => Promise<Response>;

async function fetchFundPage(
  query: string,
  signal: AbortSignal | undefined,
  fetcher: FundFetcher,
): Promise<StudioFundRow[]> {
  const response = await fetcher(`/api/admin/funds?${query}`, {
    credentials: "include",
    signal,
  });

  if (!response.ok) {
    throw new Error(LOAD_ERROR);
  }

  const parsed = studioFundsPageSchema.safeParse(await response.json());

  if (!parsed.success) {
    throw new Error(LOAD_ERROR);
  }

  return parsed.data.funds;
}

export async function fetchStudioFundName(id: string, signal: AbortSignal) {
  const rows = fundIdSchema.safeParse(id).success
    ? await fetchFundPage(`id=${id}`, signal, ownApiFetch)
    : [];

  return rows.find((row) => row.id === id)?.name?.trim();
}

export async function fetchStudioFunds(
  signal?: AbortSignal,
  fetcher: FundFetcher = ownApiFetch,
): Promise<StudioFundRow[]> {
  const funds: StudioFundRow[] = [];

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await fetchFundPage(
      `limit=${PAGE_SIZE}&offset=${offset}`,
      signal,
      fetcher,
    );

    funds.push(...page);

    if (page.length < PAGE_SIZE) {
      return funds;
    }
  }
}
