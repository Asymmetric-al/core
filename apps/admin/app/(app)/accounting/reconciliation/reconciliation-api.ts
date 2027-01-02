import {
  RECONCILIATION_BLOCKED,
  bankEvidenceAnswerSchema,
  bankLedgerLinkedSchema,
  finishedReconciliationAnswerSchema,
  reconciliationAnswerSchema,
  reconciliationChangedSchema,
  reconciliationListAnswerSchema,
  reconciliationsAnswerSchema,
} from "@asym/api/admin/accounting/reconciliation-answer";
import type {
  ListName,
  MatchInput,
  OpeningItemInput,
  ReconciliationBlock,
} from "@asym/api/admin/accounting/reconciliation-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "../accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";
import type { RouteBody } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/reconciliation";

export const RECONCILIATION_QUERY_KEY = [
  ...ACCOUNTING_QUERY_KEY,
  "reconciliation",
] as const;

export interface ListFilters {
  onlyOpen: boolean;
  amountCents: number | null;
  from: string;
  to: string;
}

const UNREAD = "Check your connection and try again.";

export class BlockedError extends Error {
  override readonly name = "BlockedError";
}

function foundIn<Found>(
  answer:
    | { state: "found"; found: Found }
    | { state: "blocked"; reason: ReconciliationBlock },
) {
  if (answer.state === "blocked") {
    throw new BlockedError(RECONCILIATION_BLOCKED[answer.reason]);
  }

  return answer.found;
}

export const loadReconciliations = async (signal?: AbortSignal) =>
  foundIn(
    await readRoute(
      () => ownApiFetch(ROUTE, { signal }),
      reconciliationsAnswerSchema,
      { refused: "Your reconciliations couldn’t be read.", unread: UNREAD },
    ),
  );

export const loadReconciliation = async (
  reconciliationId: string,
  signal?: AbortSignal,
) =>
  foundIn(
    await readRoute(
      () =>
        ownApiFetch(
          `${ROUTE}/one?${new URLSearchParams({ reconciliationId })}`,
          { signal },
        ),
      reconciliationAnswerSchema,
      { refused: "This reconciliation couldn’t be read.", unread: UNREAD },
    ),
  );

export async function loadList(
  reconciliationId: string,
  list: ListName,
  { onlyOpen, amountCents, from, to }: ListFilters,
  offset: number,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({
    reconciliationId,
    list,
    offset: String(offset),
  });

  if (onlyOpen) {
    query.set("open", "only");
  }

  if (amountCents !== null) {
    query.set("amountCents", String(amountCents));
  }

  if (from) {
    query.set("from", from);
  }

  if (to) {
    query.set("to", to);
  }

  return foundIn(
    await readRoute(
      () => ownApiFetch(`${ROUTE}/list?${query}`, { signal }),
      reconciliationListAnswerSchema,
      { refused: "This list couldn’t be read.", unread: UNREAD },
    ),
  );
}

export async function loadFinished(
  reconciliationId: string,
  sequence: number,
  offset: number,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({
    reconciliationId,
    sequence: String(sequence),
    offset: String(offset),
  });

  return foundIn(
    await readRoute(
      () => ownApiFetch(`${ROUTE}/finished?${query}`, { signal }),
      finishedReconciliationAnswerSchema,
      { refused: "What was finished couldn’t be read.", unread: UNREAD },
    ),
  );
}

export const loadEvidence = async (
  reconciliationId: string,
  signal?: AbortSignal,
) =>
  foundIn(
    await readRoute(
      () =>
        ownApiFetch(
          `${ROUTE}/evidence?${new URLSearchParams({ reconciliationId })}`,
          { signal },
        ),
      bankEvidenceAnswerSchema,
      { refused: "What changed couldn’t be read.", unread: UNREAD },
    ),
  );

interface Entity {
  legalEntityId: string;
}

export type ReconciliationAsked =
  | {
      kind: "link";
      body: Entity & {
        bankAccountId: string;
        accountId: string | null;
        reason: string;
        expectedRevision: number;
      };
    }
  | {
      kind: "statement";
      body: Entity & {
        bankAccountId: string;
        reconciliationId: string | null;
        endDate: string;
        closingCents: number;
        openingCents: number | null;
        openingList: OpeningItemInput[];
        expectedRevision: number;
      };
    }
  | {
      kind: "match" | "undo" | "undoAll";
      body: Entity & {
        reconciliationId: string;
        matches: MatchInput[];
        undo: string[];
        expectedRevision: number;
      };
    }
  | {
      kind: "finish" | "reopen";
      body: Entity & {
        reconciliationId: string;
        action: "finish" | "reopen";
        reason: string;
        expectedRevision: number;
      };
    };

export interface ReconciliationDone {
  kind: ReconciliationAsked["kind"];
  bankAccountId: string | null;
  reconciliationId: string | null;
  revision: number;
  matchesUndone: number;
}

const post = (path: string, body: RouteBody) =>
  ownApiFetch(`${ROUTE}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const PATHS: Record<ReconciliationAsked["kind"], string> = {
  link: "links",
  statement: "statements",
  match: "matches",
  undo: "matches",
  undoAll: "matches",
  finish: "settlements",
  reopen: "settlements",
};

const WORDS = {
  refused: "Your change wasn’t saved.",
  unknown:
    "We couldn’t tell whether your change was saved. You can try again: it won’t be saved twice.",
};

export async function changeReconciliation(
  { kind, body }: ReconciliationAsked,
  commandId: string,
): Promise<ReconciliationDone> {
  const send = () => post(PATHS[kind], { ...body, commandId });

  if (kind === "link") {
    const { bankAccountId, revision } = await writeRoute(
      send,
      bankLedgerLinkedSchema,
      WORDS,
    );

    return {
      kind,
      bankAccountId,
      reconciliationId: null,
      revision,
      matchesUndone: 0,
    };
  }

  const { reconciliationId, revision, matchesUndone } = await writeRoute(
    send,
    reconciliationChangedSchema,
    WORDS,
  );

  return {
    kind,
    bankAccountId: null,
    reconciliationId,
    revision,
    matchesUndone,
  };
}

export interface AcceptanceAsked extends Entity {
  reconciliationId: string;
  expectedRevision: number;
  changesSha256: string;
  reason: string;
}

export async function acceptEvidence(body: AcceptanceAsked, commandId: string) {
  await writeRoute(
    () => post("evidence", { ...body, commandId }),
    reconciliationChangedSchema,
    { ...WORDS, refused: "The change wasn’t accepted." },
  );
}
