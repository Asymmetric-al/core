import {
  accountingBooksAnswerSchema,
  accountingDoorwayAnswerSchema,
  accountingSetupStartedSchema,
  booksChangedSchema,
  policyConfirmedSchema,
  postingSetupAnswerSchema,
} from "@asym/api/admin/accounting/answer";
import type {
  BooksAnswers,
  PolicyChoices,
} from "@asym/api/admin/accounting/answer";
import {
  accountChangedSchema,
  accountingChartAnswerSchema,
  designationRecordedSchema,
} from "@asym/api/admin/accounting/chart-answer";
import { accountingCloseAnswerSchema } from "@asym/api/admin/accounting/close-answer";
import { correctionSetupAnswerSchema } from "@asym/api/admin/accounting/corrections-answer";
import type { CorrectionChoices } from "@asym/api/admin/accounting/corrections-answer";
import {
  ENTRY_BLOCKED,
  accountingEntriesAnswerSchema,
  entryDetailAnswerSchema,
  entryPostedSchema,
  entryPreviewAnswerSchema,
} from "@asym/api/admin/accounting/entries-answer";
import type {
  AskedEntry,
  EntryOrigin,
} from "@asym/api/admin/accounting/entries-answer";
import type { ChartEntry } from "@asym/api/admin/accounting/native-choices";
import {
  accountingPeriodsAnswerSchema,
  periodChangedSchema,
} from "@asym/api/admin/accounting/periods-answer";
import type { PeriodAction } from "@asym/api/admin/accounting/periods-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

export const ACCOUNTING_QUERY_KEY = ["admin", "accounting"] as const;

const staleSchema = z.object({ code: z.literal("stale") });

const ROUTE = "/api/admin/accounting";

export function loadAccounting(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(ROUTE, { signal }),
    accountingDoorwayAnswerSchema,
    {
      refused: "Accounting couldn’t be read.",
      unread: "Accounting couldn’t be read.",
    },
  );
}

export interface StartSetup {
  legalEntityId: string;
  expectedRevision: number;
  commandId: string;
}

export function startAccountingSetup(command: StartSetup) {
  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    accountingSetupStartedSchema,
    {
      refused: "Accounting setup couldn’t start.",
      unknown:
        "We couldn’t tell whether setup started. You can try again: it won’t start twice.",
    },
  );
}

export function isStale(error: Error | null) {
  return (
    error instanceof RefusedWriteError &&
    staleSchema.safeParse(error.payload).success
  );
}

export const isAlreadyStarted = isStale;

export { isNoAccess } from "@/features/mission-control/route-answer";

const codedSchema = z.object({ code: z.string() });

export function isNotAllowed(error: Error) {
  return (
    error instanceof RefusedWriteError &&
    error.status === 403 &&
    !codedSchema.safeParse(error.payload).success
  );
}

export function isUsedForSomethingElse(error: Error) {
  return (
    error instanceof RefusedWriteError &&
    codedSchema.safeParse(error.payload).data?.code === "semantic_conflict"
  );
}

const POLICY_ROUTE = `${ROUTE}/policy`;

export const policyQueryKey = (choices: PolicyChoices | null) =>
  [...ACCOUNTING_QUERY_KEY, "policy", choices] as const;

function policyQuery({ nativeBooks, ...choices }: PolicyChoices) {
  const query = new URLSearchParams(choices);

  if (nativeBooks) {
    query.set("nativeBooks", JSON.stringify(nativeBooks));
  }

  return query;
}

export function loadPostingSetup(
  choices: PolicyChoices | null,
  signal?: AbortSignal,
) {
  const query = choices ? `?${policyQuery(choices)}` : "";

  return readRoute(
    () => ownApiFetch(`${POLICY_ROUTE}${query}`, { signal }),
    postingSetupAnswerSchema,
    {
      refused: "The rules for your gifts couldn’t be read.",
      unread: "The rules for your gifts couldn’t be read.",
    },
  );
}

export interface ConfirmPolicy {
  legalEntityId: string;
  choices: PolicyChoices;
  expectedVersion: number;
  contentSha256: string;
  accepted: true;
  reason: string | null;
  commandId: string;
}

export function confirmAccountingPolicy(command: ConfirmPolicy) {
  return writeRoute(
    () =>
      ownApiFetch(POLICY_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    policyConfirmedSchema,
    {
      refused: "The rules weren’t confirmed.",
      unknown:
        "We couldn’t tell whether the rules were confirmed. You can try again: they won’t be confirmed twice.",
    },
  );
}

const CORRECTIONS_ROUTE = `${POLICY_ROUTE}/corrections`;

export const correctionsQueryKey = (choices: CorrectionChoices | null) =>
  [...ACCOUNTING_QUERY_KEY, "corrections", choices] as const;

export function loadCorrectionRules(
  choices: CorrectionChoices | null,
  signal?: AbortSignal,
) {
  const query = choices ? `?${new URLSearchParams(choices)}` : "";

  return readRoute(
    () => ownApiFetch(`${CORRECTIONS_ROUTE}${query}`, { signal }),
    correctionSetupAnswerSchema,
    {
      refused: "The rules for corrections couldn’t be read.",
      unread: "The rules for corrections couldn’t be read.",
    },
  );
}

export type CorrectionRulesAsked = Omit<
  ConfirmPolicy,
  "choices" | "commandId"
> & { choices: CorrectionChoices };

export function confirmCorrectionRules(
  body: CorrectionRulesAsked,
  commandId: string,
) {
  return writeRoute(
    () =>
      ownApiFetch(CORRECTIONS_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, commandId }),
      }),
    policyConfirmedSchema,
    {
      refused: "The rules weren’t confirmed.",
      unknown:
        "We couldn’t tell whether the rules were confirmed. You can try again: they won’t be confirmed twice.",
    },
  );
}

const BOOKS_ROUTE = `${ROUTE}/books`;

export const BOOKS_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "books"] as const;

export function loadBooks(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(BOOKS_ROUTE, { signal }),
    accountingBooksAnswerSchema,
    {
      refused: "Where your books are kept couldn’t be read.",
      unread: "Where your books are kept couldn’t be read.",
    },
  );
}

export type BooksChange =
  | {
      action: "prepare";
      body: {
        legalEntityId: string;
        answers: BooksAnswers;
        expectedPreparation: number;
        attested: boolean;
        attestationSha256: string;
      };
    }
  | {
      action: "abandon";
      body: { legalEntityId: string; preparation: number; reason: string };
    }
  | {
      action: "approve";
      body: {
        legalEntityId: string;
        preparation: number;
        contentSha256: string;
        accepted: true;
        reason: string;
      };
    };

const BOOKS_CHANGES: Record<
  BooksChange["action"],
  { route: string; refused: string; unknown: string }
> = {
  prepare: {
    route: BOOKS_ROUTE,
    refused: "Your preparation wasn’t saved.",
    unknown:
      "We couldn’t tell whether the preparation was saved. You can try again: it won’t be saved twice.",
  },
  abandon: {
    route: `${BOOKS_ROUTE}/abandon`,
    refused: "Your request to abandon it wasn’t used.",
    unknown:
      "We couldn’t tell whether the preparation was abandoned. You can try again: it won’t be abandoned twice.",
  },
  approve: {
    route: `${BOOKS_ROUTE}/approve`,
    refused: "Your approval wasn’t used.",
    unknown:
      "We couldn’t tell whether the books started. You can try again: they won’t start twice.",
  },
};

export function changeBooks({ action, body }: BooksChange, commandId: string) {
  const { route, refused, unknown } = BOOKS_CHANGES[action];

  return writeRoute(
    () =>
      ownApiFetch(route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, commandId }),
      }),
    booksChangedSchema,
    { refused, unknown },
  );
}

const CHART_ROUTE = `${ROUTE}/chart`;

export const CHART_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "chart"] as const;

export function loadChart(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(CHART_ROUTE, { signal }),
    accountingChartAnswerSchema,
    {
      refused: "Your chart of accounts couldn’t be read.",
      unread: "Your chart of accounts couldn’t be read.",
    },
  );
}

interface Reasoned {
  legalEntityId: string;
  reason: string;
}

interface PresentAccount {
  accountId: string;
  expectedRevision: number;
}

export type ChartChange =
  | { kind: "add"; body: { action: "add" } & ChartEntry & Reasoned }
  | {
      kind: "change";
      body: { action: "change" } & PresentAccount & ChartEntry & Reasoned;
    }
  | {
      kind: "retire";
      body: { action: "retire" } & PresentAccount & Reasoned;
    }
  | {
      kind: "designate";
      body: {
        designationId: string | null;
        expectedRevision: number;
        name: string;
        amountCents: number;
        decidedBy: string;
        decidedOn: string;
      } & Reasoned;
    };

const RETRY = "You can try again: it won’t be saved twice.";

export async function changeChart(
  { kind, body }: ChartChange,
  commandId: string,
) {
  const designation = kind === "designate";

  const send = () =>
    ownApiFetch(`${CHART_ROUTE}/${designation ? "designations" : "accounts"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, commandId }),
    });

  await (designation
    ? writeRoute(send, designationRecordedSchema, {
        refused: "Your designation wasn’t saved.",
        unknown: `We couldn’t tell whether the designation was saved. ${RETRY}`,
      })
    : writeRoute(send, accountChangedSchema, {
        refused: "Your change to the account wasn’t saved.",
        unknown: `We couldn’t tell whether the account was saved. ${RETRY}`,
      }));
}

const PERIODS_ROUTE = `${ROUTE}/periods`;

export const PERIODS_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "periods"] as const;

export function loadPeriods(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(PERIODS_ROUTE, { signal }),
    accountingPeriodsAnswerSchema,
    {
      refused: "Your months couldn’t be read.",
      unread: "Your months couldn’t be read.",
    },
  );
}

export interface PeriodAsked extends Reasoned {
  action: PeriodAction;
  periodStart: string;
  expectedRevision: number;
}

export async function changePeriod(body: PeriodAsked, commandId: string) {
  await writeRoute(
    () =>
      ownApiFetch(PERIODS_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, commandId }),
      }),
    periodChangedSchema,
    {
      refused: "Your change to the month wasn’t saved.",
      unknown: `We couldn’t tell whether the month was changed. ${RETRY}`,
    },
  );
}

const CLOSE_ROUTE = `${ROUTE}/close`;

export const closeQueryKey = (legalEntityId: string, periodStart: string) =>
  [...ACCOUNTING_QUERY_KEY, "close", legalEntityId, periodStart] as const;

export function loadClose(
  asked: { legalEntityId: string; periodStart: string },
  signal?: AbortSignal,
) {
  return readRoute(
    () =>
      ownApiFetch(`${CLOSE_ROUTE}?${new URLSearchParams(asked)}`, { signal }),
    accountingCloseAnswerSchema,
    {
      refused: "What this month still needs couldn’t be read.",
      unread: "What this month still needs couldn’t be read.",
    },
  );
}

export interface CloseAsked extends Reasoned {
  periodStart: string;
  expectedRevision: number;
  viewSha256: string;
  confirmed: string[];
  cards: string[];
  cardsText: string;
  exceptions: { accountId: string; reason: string }[];
}

export async function closeForGood(body: CloseAsked, commandId: string) {
  await writeRoute(
    () =>
      ownApiFetch(CLOSE_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, commandId }),
      }),
    periodChangedSchema,
    {
      refused: "The month wasn’t closed.",
      unknown: `We couldn’t tell whether the month was closed. ${RETRY}`,
    },
  );
}

const ENTRIES_ROUTE = `${ROUTE}/entries`;

export const ENTRIES_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "entries"] as const;

export interface EntriesScope {
  legalEntityId: string;
}

export interface EntryFilters {
  periodStart?: string;
  fundId?: string;
  accountId?: string;
  origin?: EntryOrigin;
}

export async function loadEntries(
  scope: EntriesScope,
  filters: EntryFilters,
  afterEntryId: string | null,
  signal?: AbortSignal,
) {
  const words = {
    refused: "Your entries couldn’t be read.",
    unread: "Your entries couldn’t be read.",
  };

  const query = new URLSearchParams({ ...scope, ...filters });

  if (afterEntryId !== null) {
    query.set("afterEntryId", afterEntryId);
  }

  const answer = await readRoute(
    () => ownApiFetch(`${ENTRIES_ROUTE}?${query}`, { signal }),
    accountingEntriesAnswerSchema,
    words,
  );

  if (answer.state === "blocked") {
    throw new Error(words.refused);
  }

  return answer.entries;
}

export async function loadEntry(
  scope: EntriesScope,
  entryId: string,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ ...scope });

  const { entry } = await readRoute(
    () => ownApiFetch(`${ENTRIES_ROUTE}/${entryId}?${query}`, { signal }),
    entryDetailAnswerSchema,
    {
      refused: "This entry couldn’t be read.",
      unread: "This entry couldn’t be read.",
    },
  );

  return entry;
}

export interface EntryToCheck extends EntriesScope {
  entry: AskedEntry;
}

export interface EntryToPost extends EntryToCheck {
  previewSha256: string;
}

export async function checkEntry(body: EntryToCheck) {
  const failed = "This entry couldn’t be checked. Try again.";

  const answer = await writeRoute(
    () =>
      ownApiFetch(`${ENTRIES_ROUTE}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    entryPreviewAnswerSchema,
    { refused: failed, unknown: failed },
  );

  if (answer.state === "blocked") {
    throw new Error(ENTRY_BLOCKED[answer.reason]);
  }

  return answer.preview;
}

export function postEntry(body: EntryToPost, commandId: string) {
  return writeRoute(
    () =>
      ownApiFetch(ENTRIES_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, commandId }),
      }),
    entryPostedSchema,
    {
      refused: "Your entry wasn’t posted.",
      unknown:
        "We couldn’t tell whether the entry was posted. Post it again as it is: it won’t be posted twice. Before you change it, look for it in the list.",
    },
  );
}
