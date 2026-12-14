import type {
  Currency,
  EvidenceCategory,
  HistoryKind,
  LedgerQuery,
} from "../lib/ledger";

export const ALL = "all";

type Page = { offset: number; limit: number };

export function historyQuery(
  { offset, limit }: Page,
  q: string,
  kind: HistoryKind | typeof ALL,
): LedgerQuery {
  const query: Extract<LedgerQuery, { view: "history" }> = {
    view: "history",
    offset,
    limit,
  };

  if (q) {
    query.q = q;
  }

  if (kind !== ALL) {
    query.kind = kind;
  }

  return query;
}

export function evidenceQuery(
  { offset, limit }: Page,
  currency: Currency,
  q: string,
  category: EvidenceCategory | typeof ALL,
): LedgerQuery {
  const query: Extract<LedgerQuery, { view: "evidence" }> = {
    view: "evidence",
    offset,
    limit,
    currency,
  };

  if (q) {
    query.q = q;
  }

  if (category !== ALL) {
    query.category = category;
  }

  return query;
}
