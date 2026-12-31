import type { Database, JsonObject } from "@asym/database/types";
import { z } from "zod";

import {
  DATABASE_CALL_DEADLINE_MS,
  classifyProviderReadFailure,
  withinDeadline,
} from "../../donate/money-schedule";
import { ACCOUNT_READ_DEADLINE_MS } from "../../stripe/payment-event-types";
import { SettlementEvidenceMalformedError } from "./settlement-malformed-error";

const RUN_BUDGET_MS = 45_000;
const ACCOUNTS_PER_RUN = 25;
const PAGES_PER_ROUND = 5;

const PAGE_RESERVE_MS = ACCOUNT_READ_DEADLINE_MS + DATABASE_CALL_DEADLINE_MS;

type SettlementRpcName =
  | "settlement_due_work"
  | "start_settlement_read"
  | "record_settlement_page"
  | "record_settlement_failure";

export type SettlementRpc = <Name extends SettlementRpcName>(
  fn: Name,
  args: Database["public"]["Functions"][Name]["Args"],
  options: { signal: AbortSignal },
) => PromiseLike<{
  data: unknown;
  error: { code: string; message: string } | null;
}>;

export type SettlementWindow = {
  createdGte: number | null;
  createdLt: number;
  startingAfter: string | null;
};

export type SettlementPage = {
  items: JsonObject[];
  hasMore: boolean;
  requestId: string | null;
};

type SettlementObject = { item: JsonObject | null; requestId: string | null };

export type SettlementReader = {
  listBalance: (
    account: string,
    window: SettlementWindow,
  ) => Promise<SettlementPage>;
  retrieveBalanceTransaction: (
    account: string,
    transactionId: string,
  ) => Promise<SettlementObject>;
  listPayouts: (
    account: string,
    window: SettlementWindow,
  ) => Promise<SettlementPage>;
  retrievePayout: (
    account: string,
    payoutId: string,
  ) => Promise<SettlementObject>;
  listPayoutMembers: (
    account: string,
    payoutId: string,
    startingAfter: string | null,
  ) => Promise<SettlementPage>;
};

const dueAccounts = z.array(z.object({ id: z.guid() }));

export const settlementTransactionId = z
  .string()
  .regex(/^txn_[A-Za-z0-9_]{1,250}$/);

const listRead = z
  .object({
    stage: z.enum(["balance", "payouts"]),
    created_gte: z.number().int().nullable(),
    created_lt: z.number().int(),
    starting_after: z.string().nullable(),
    return_id: settlementTransactionId.optional(),
  })
  .refine(
    ({ return_id, stage, starting_after }) =>
      !return_id || (stage === "balance" && starting_after === null),
  );

const nextRead = z
  .discriminatedUnion("stage", [
    listRead,
    z.object({
      stage: z.literal("payout_reads"),
      payouts: z.array(z.string()).min(1).max(10),
      return_id: z.never().optional(),
    }),
    z
      .object({
        stage: z.literal("payout_members"),
        payout: z.string(),
        starting_after: z.string().nullable(),
        debit_id: settlementTransactionId.optional(),
        return_id: z.never().optional(),
      })
      .refine(
        ({ debit_id, starting_after }) => !debit_id || starting_after === null,
      ),
  ])
  .nullable();

type NextRead = NonNullable<z.infer<typeof nextRead>>;

const notRead = z.enum(["busy", "no_binding", "organization_inactive"]);

const startAnswer = z.union([
  z.object({
    outcome: z.literal("read"),
    ticket: z.guid(),
    account: z.string().regex(/^acct_[A-Za-z0-9]+$/),
    next: nextRead,
  }),
  z.object({ outcome: notRead }),
]);

const pageAnswer = z.union([
  z.object({
    outcome: z.literal("kept"),
    next: nextRead.refine((next) => next?.return_id === undefined),
    unread: z
      .enum(["arithmetic", "malformed", "no_answer", "read_failed"])
      .nullable(),
  }),
  z.object({
    outcome: z.enum([
      "arithmetic",
      "lease_lost",
      "no_binding",
      "organization_inactive",
    ]),
  }),
]);

type ProviderFailure =
  | "access_lost"
  | "access_refused"
  | "key_refused"
  | "malformed"
  | "no_answer"
  | "rate_limited"
  | "read_failed";

type AccountState =
  | ProviderFailure
  | z.infer<typeof notRead>
  | "arithmetic"
  | "complete"
  | "database_failed"
  | "lease_lost"
  | "page_refused"
  | "reading";

const NO_FAILURE: ReadonlySet<AccountState> = new Set<AccountState>([
  "access_lost",
  "busy",
  "complete",
  "lease_lost",
  "no_binding",
  "organization_inactive",
  "reading",
]);

export type SettlementRun = {
  enabled: true;
  accounts: { id: string; pages: number; state: AccountState }[];
  failed: AccountState[];
};

class DatabaseCallError extends Error {
  readonly refused: boolean;

  constructor(fn: SettlementRpcName, code: string) {
    super(`settlement_call_failed ${fn} ${code}`);
    this.name = "DatabaseCallError";
    this.refused = code === "22023";
  }
}

const answeredStatus = z
  .object({ statusCode: z.number().int() })
  .transform(({ statusCode }) => statusCode)
  .nullable()
  .catch(null);

function providerFailure(cause: unknown): ProviderFailure {
  if (cause instanceof SettlementEvidenceMalformedError) {
    return "malformed";
  }

  if (classifyProviderReadFailure(cause) === "access_lost") {
    return "access_lost";
  }

  const status = answeredStatus.parse(cause);

  if (status === null) {
    return "no_answer";
  }

  if (status === 401) {
    return "key_refused";
  }

  if (status === 403) {
    return "access_refused";
  }

  return status === 429 ? "rate_limited" : "read_failed";
}

async function inTime<T>(read: () => Promise<T>): Promise<T> {
  const answer = await withinDeadline(read, ACCOUNT_READ_DEADLINE_MS);

  if (answer.timedOut) {
    throw new Error("settlement_read_no_answer");
  }

  return answer.value;
}

const OF_ONE_PAYOUT: ReadonlySet<ProviderFailure> = new Set<ProviderFailure>([
  "malformed",
  "no_answer",
  "read_failed",
]);

async function readPayout(
  provider: SettlementReader,
  account: string,
  id: string,
) {
  try {
    const { item, requestId } = await inTime(
      async () => await provider.retrievePayout(account, id),
    );

    if (item && item.id !== id) {
      throw new SettlementEvidenceMalformedError(id);
    }

    return { id, item, requestId };
  } catch (error) {
    const failure = providerFailure(error);

    if (!OF_ONE_PAYOUT.has(failure)) {
      throw error;
    }

    return {
      id,
      item: { id, created: null, unread: failure },
      requestId: null,
    };
  }
}

type MembersRead = Extract<NextRead, { stage: "payout_members" }>;

type LookupFailure = "no_answer" | "read_failed";

const memberList = ({ stage, payout, starting_after }: MembersRead) => ({
  stage,
  payout,
  starting_after,
});

const membersNotRead = (
  account: string,
  next: MembersRead,
  unread: ProviderFailure,
) => ({
  account,
  request_id: null,
  items: [],
  has_more: false,
  unread,
  ...memberList(next),
});

async function readBalanceTransaction(
  provider: SettlementReader,
  account: string,
  id: string | undefined,
) {
  if (!id) {
    return null;
  }

  let answer;

  try {
    answer = await inTime(
      async () => await provider.retrieveBalanceTransaction(account, id),
    );
  } catch (error) {
    const failure = providerFailure(error);

    if (failure === "no_answer" || failure === "read_failed") {
      return { failure } as const;
    }

    throw error;
  }

  const { item, requestId } = answer;

  if (!item) {
    return null;
  }

  if (item.id !== id || item.source_livemode === true) {
    throw new SettlementEvidenceMalformedError(id);
  }

  return { item, request_id: requestId };
}

async function allOrWorstRefusal<
  const Reads extends readonly Promise<unknown>[],
>(reads: Reads): Promise<{ [Index in keyof Reads]: Awaited<Reads[Index]> }> {
  try {
    return await Promise.all(reads);
  } catch (error) {
    const settled = await Promise.allSettled(reads);
    const refused = settled.filter((read) => read.status === "rejected");

    const worst =
      refused.find(({ reason }) => providerFailure(reason) === "key_refused") ??
      refused.find(({ reason }) => !OF_ONE_PAYOUT.has(providerFailure(reason)));

    throw worst?.reason ?? error;
  }
}

async function readListWithLookup(
  provider: SettlementReader,
  account: string,
  list: () => Promise<SettlementPage>,
  transactionId: string | undefined,
  lookupFailures: Set<LookupFailure>,
) {
  const [page, lookup] = await allOrWorstRefusal([
    inTime(list),
    readBalanceTransaction(provider, account, transactionId),
  ]);

  const listed = {
    account,
    request_id: page.requestId,
    items: page.items,
    has_more: page.hasMore,
  };

  if (lookup?.failure !== undefined) {
    lookupFailures.add(lookup.failure);

    return { listed, lookup: null };
  }

  return { listed, lookup };
}

async function readMembers(
  provider: SettlementReader,
  account: string,
  next: MembersRead,
  lookupFailures: Set<LookupFailure>,
) {
  try {
    const { listed, lookup: debit } = await readListWithLookup(
      provider,
      account,
      () =>
        provider.listPayoutMembers(account, next.payout, next.starting_after),
      next.debit_id,
      lookupFailures,
    );

    const members = { ...listed, ...memberList(next) };

    return debit ? { ...members, debit } : members;
  } catch (error) {
    const failure = providerFailure(error);

    if (!OF_ONE_PAYOUT.has(failure)) {
      throw error;
    }

    return membersNotRead(account, next, failure);
  }
}

async function readNext(
  provider: SettlementReader,
  account: string,
  next: NextRead,
  lookupFailures: Set<LookupFailure>,
) {
  if (next.stage === "payout_reads") {
    const answers = await allOrWorstRefusal(
      next.payouts.map(async (id) => await readPayout(provider, account, id)),
    );

    return {
      account,
      stage: next.stage,
      request_ids: Object.fromEntries(
        answers.flatMap((a) => (a.item ? [[a.id, a.requestId]] : [])),
      ),
      items: answers.flatMap((a) => (a.item ? [a.item] : [])),
      missing: answers.flatMap((a) => (a.item ? [] : [a.id])),
    };
  }

  if (next.stage === "payout_members") {
    return await readMembers(provider, account, next, lookupFailures);
  }

  const window = {
    createdGte: next.created_gte,
    createdLt: next.created_lt,
    startingAfter: next.starting_after,
  };

  const { return_id, ...list } = next;

  const { listed, lookup } = await readListWithLookup(
    provider,
    account,
    () =>
      next.stage === "balance"
        ? provider.listBalance(account, window)
        : provider.listPayouts(account, window),
    return_id,
    lookupFailures,
  );

  const answer = { ...listed, ...list };

  return lookup ? { ...answer, return_check: lookup } : answer;
}

type Reading = { ticket: string; account: string; next: NextRead };

type AccountRead = {
  id: string;
  pages: number;
  state: AccountState;
  lookupFailures: Set<LookupFailure>;
  recorded: boolean;
  reading: Reading | null;
};

export async function runSettlementSchedule(deps: {
  rpc: SettlementRpc;
  reader: () => SettlementReader;
  budgetMs?: number;
}): Promise<SettlementRun> {
  const deadline = performance.now() + (deps.budgetMs ?? RUN_BUDGET_MS);
  const hasTime = () => deadline - performance.now() > PAGE_RESERVE_MS;

  async function call<Name extends SettlementRpcName>(
    fn: Name,
    args: Database["public"]["Functions"][Name]["Args"],
  ) {
    const answer = await withinDeadline(
      async (signal) => await deps.rpc(fn, args, { signal }),
      DATABASE_CALL_DEADLINE_MS,
    );

    if (answer.timedOut) {
      throw new DatabaseCallError(fn, "no_answer");
    }

    if (answer.value.error) {
      throw new DatabaseCallError(fn, answer.value.error.code);
    }

    return answer.value.data;
  }

  async function stopRead(
    read: AccountRead,
    ticket: string,
    failure: ProviderFailure | "page_refused",
    objectId: string | null = null,
  ) {
    read.state = failure;

    try {
      await call("record_settlement_failure", {
        p_account_id: read.id,
        p_ticket: ticket,
        p_class: failure,
        p_object_id: objectId,
      });
    } catch {
      read.recorded = false;
    }
  }

  async function begin(read: AccountRead): Promise<Reading | null> {
    const started = startAnswer.parse(
      await call("start_settlement_read", { p_account_id: read.id }),
    );

    if (started.outcome !== "read") {
      read.state = started.outcome;

      return null;
    }

    return started.next ? { ...started, next: started.next } : null;
  }

  async function keepPage(
    read: AccountRead,
    { ticket, account, next }: Reading,
    page: Awaited<ReturnType<typeof readNext>>,
  ): Promise<Reading | null> {
    let data;

    try {
      data = await call("record_settlement_page", {
        p_account_id: read.id,
        p_ticket: ticket,
        p_page: page,
      });
    } catch (error) {
      if (!(error instanceof DatabaseCallError && error.refused)) {
        throw error;
      }

      if (next.stage === "payout_members" && !("unread" in page)) {
        return await keepPage(
          read,
          { ticket, account, next },
          membersNotRead(account, next, "malformed"),
        );
      }

      await stopRead(read, ticket, "page_refused");

      return null;
    }

    const kept = pageAnswer.parse(data);

    if (kept.outcome !== "kept") {
      read.state = kept.outcome;

      return null;
    }

    const [lookupFailure] = read.lookupFailures;
    read.pages += 1;
    read.state =
      kept.unread ?? lookupFailure ?? (kept.next ? "reading" : "complete");

    return kept.next ? { ticket, account, next: kept.next } : null;
  }

  async function readPage(
    read: AccountRead,
    provider: SettlementReader,
    reading: Reading,
  ): Promise<Reading | null> {
    let page;

    try {
      page = await readNext(
        provider,
        reading.account,
        reading.next,
        read.lookupFailures,
      );
    } catch (error) {
      await stopRead(
        read,
        reading.ticket,
        providerFailure(error),
        error instanceof SettlementEvidenceMalformedError
          ? error.objectId
          : null,
      );

      return null;
    }

    return await keepPage(read, reading, page);
  }

  async function readRound(read: AccountRead, provider: SettlementReader) {
    try {
      read.reading ??= await begin(read);

      for (
        let page = 0;
        read.reading && page < PAGES_PER_ROUND && hasTime();
        page += 1
      ) {
        read.reading = await readPage(read, provider, read.reading);
      }
    } catch {
      read.state = "database_failed";
      read.reading = null;
    }
  }

  const due = dueAccounts.parse(
    await call("settlement_due_work", { p_limit: ACCOUNTS_PER_RUN }),
  );

  const accounts: AccountRead[] = [];

  let open = due.map(({ id }): AccountRead => ({
    id,
    pages: 0,
    state: "reading",
    lookupFailures: new Set(),
    recorded: true,
    reading: null,
  }));

  const provider = open.length > 0 && hasTime() ? deps.reader() : null;

  const keyIsRefused = () =>
    accounts.some(({ state }) => state === "key_refused") ||
    accounts.filter(({ state }) => state === "access_refused").length > 1;

  async function runRound(reader: SettlementReader) {
    const unfinished: AccountRead[] = [];

    for (const read of open) {
      if (!hasTime()) {
        return [];
      }

      if (!accounts.includes(read)) {
        accounts.push(read);
      }

      await readRound(read, reader);

      if (keyIsRefused()) {
        return [];
      }

      if (read.reading) {
        unfinished.push(read);
      }
    }

    return unfinished;
  }

  if (provider) {
    do {
      open = await runRound(provider);
    } while (open.length > 0);
  }

  return {
    enabled: true,
    accounts: accounts.map(({ id, pages, state }) => ({ id, pages, state })),
    failed: [
      ...new Set(
        accounts.flatMap(
          ({ state, recorded, lookupFailures }): AccountState[] => [
            ...(NO_FAILURE.has(state) ? [] : [state]),
            ...lookupFailures,
            ...(recorded ? [] : ["database_failed" as const]),
          ],
        ),
      ),
    ],
  };
}
