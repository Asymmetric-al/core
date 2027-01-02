import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import {
  ACCOUNTING_AUTHORITIES,
  accountingSetupStartedSchema,
  accountingSourceSchema,
  booksAnswersSchema,
  POLICY_CONTRACT_VERSION,
  POLICY_SOURCE,
  policyChoicesSchema,
} from "./answer";
import {
  periodCommandSchema,
  reportGapsScopeSchema,
  reportScopeSchema,
} from "./asked";
import {
  bookCheckEndedRow,
  bookCheckRefusedRow,
  bookCheckRow,
  bookPartCheckedRow,
} from "./book-check-rows";
import {
  accountingBooksRow,
  booksAnswersArgument,
  booksChangedRow,
  booksRefusedRow,
} from "./books-rows";
import { connectionProviderSchema } from "./connection-answer";
import {
  accountingConnectionRow,
  connectionConfirmedRow,
  connectionConsumedRow,
  connectionPlacedRow,
  connectionRefusedRow,
  connectionStepRow,
} from "./connection-rows";
import { loginDigest, sealCredentials } from "./credential-seal";
import {
  ENTRY_ORIGINS,
  askedEntrySchema,
  donorRestrictionSchema,
} from "./entries-answer";
import { expenseFunctionSchema } from "./expense-answers";
import {
  accountingEntriesRow,
  entryArgument,
  entryDetailRow,
  entryPostedRow,
  entryPreviewRow,
  entryRefusedRow,
} from "./entries-rows";
import {
  NOT_FOUND,
  SETUP_NOT_STARTED,
  changeOf,
  commandOf,
  confirmationOf,
  failureOf,
  readFailureOf,
  recordSchema,
  refusalOf,
  scopeSchema,
  semanticConflictRow,
} from "./service-answers";
import type {
  Blocked,
  ChangeResult,
  ConfirmPolicyResult,
  NotFound,
  PolicyBlocked,
  SemanticConflict,
  Unavailable,
  Unconfirmed,
} from "./service-answers";
import { journalAnswerSchema, journalCommand } from "./journal-answer";
import type { JournalAnswer } from "./journal-answer";
import { mappingChangeSchema } from "./mapping-answer";
import {
  fundMappingRow,
  mappingActivatedRow,
  mappingChangesArgument,
  mappingNotNeededRow,
  mappingRefusedRow,
} from "./mapping-rows";
import {
  accountChangedRow,
  accountingChartRow,
  chartRefusedRow,
  designationRecordedRow,
} from "./chart-rows";
import {
  ACCOUNT_ROLES,
  CENTS_LIMIT,
  nativeChoicesSchema,
} from "./native-choices";
import {
  accountingPeriodsRow,
  periodChangedRow,
  periodRefusedRow,
} from "./periods-rows";
import {
  choicesArgument,
  policyRefusedRow,
  postingSetupRow,
  setupNotStartedRow,
} from "./policy-rows";
import {
  gapsResultOf,
  reportRefusalOf,
  reportResultOf,
} from "./reports-results";
import { reportLinesRow } from "./reports-rows";
import {
  endsAsRestricted,
  termsChoicesWithEndSchema,
  termsKeySchema,
} from "./terms-answer";
import { donorTermsRow, termsDecidedRow, termsRefusedRow } from "./terms-rows";

import {
  booksNotStartedRow,
  monthNotFoundRow,
  nothingPostedRow,
  releaseBlockedRow,
  releaseCreatedRow,
  releaseDetailRow,
  releaseListRow,
  releaseRefusedRow,
  releaseReviewRow,
} from "./releases-rows";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  AccountingBooks,
  AccountingSetupStarted,
  BooksChanged,
  BooksRefusal,
  PolicyBlock,
  PolicyRefusal,
  PostingSetup,
  ReadyForAccounting,
} from "./answer";
import type {
  BookCheck,
  BookCheckEnded,
  BookCheckRefusal,
  BookPartChecked,
} from "./book-check-answer";
import type {
  AccountChanged,
  AccountingChart,
  ChartRefusal,
  DesignationRecorded,
} from "./chart-answer";
import type {
  AccountingConnection,
  ConnectionBegun,
  ConnectionConfirmed,
  ConnectionProvider,
  ConnectionRefusal,
} from "./connection-answer";
import type { CredentialKeys } from "./credential-seal";
import type {
  AccountingEntries,
  EntryDetail,
  EntryPosted,
  EntryPreview,
  EntryRefusal,
} from "./entries-answer";
import type {
  FundMapping,
  MappingActivated,
  MappingRefusal,
} from "./mapping-answer";
import type { ReportGaps, ReportLines } from "./reports-answer";
import type { ReportPartResult, ReportResult } from "./reports-results";
import type { DonorTerms, TermsDecided, TermsRefusal } from "./terms-answer";
import type {
  AccountingPeriods,
  PeriodChanged,
  PeriodRefusal,
} from "./periods-answer";
import type {
  ReleaseBlock,
  ReleaseCreated,
  ReleaseDetail,
  ReleaseList,
  ReleaseRefusal,
  ReleaseReview,
} from "./releases-answer";
import type {
  AccountingProvider,
  OrganizationsProvider,
  ProviderCompany,
  ProviderCredentials,
  ProviderLogin,
} from "./provider";

export interface AccountingContext {
  readonly tenantId: string;
  readonly correlationId: string;
}

export interface OutsideBooks {
  readonly providers: readonly AccountingProvider[];
  readonly keys: CredentialKeys;
}

type AccountingDatabase = Pick<RequestSessionClient, "rpc">;

export type ReadyForAccountingResult =
  | { readonly outcome: "found"; readonly doorway: ReadyForAccounting }
  | Blocked
  | NotFound
  | Unavailable;

export type StartSetupResult =
  | AccountingSetupStarted
  | { readonly outcome: "stale"; readonly currentRevision: number }
  | SemanticConflict
  | { readonly outcome: "invalid" }
  | Blocked
  | NotFound
  | Unavailable
  | Unconfirmed;

export type PostingSetupResult =
  | { readonly outcome: "found"; readonly setup: PostingSetup }
  | PolicyBlocked
  | NotFound
  | { readonly outcome: "invalid"; readonly reason?: PolicyRefusal }
  | Unavailable;

export type AccountingBooksResult =
  | { readonly outcome: "found"; readonly books: AccountingBooks }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type ChangeBooksResult = ChangeResult<BooksChanged, BooksRefusal>;

export type AccountingChartResult =
  | { readonly outcome: "found"; readonly chart: AccountingChart }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type ChangeAccountResult = ChangeResult<AccountChanged, ChartRefusal>;

export type RecordDesignationResult = ChangeResult<
  DesignationRecorded,
  ChartRefusal
>;

export type FundMappingResult =
  | { readonly outcome: "found"; readonly mapping: FundMapping }
  | { readonly outcome: "not_needed" }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type ActivateMappingResult = ChangeResult<
  MappingActivated,
  MappingRefusal
>;

export type DonorTermsResult =
  | { readonly outcome: "found"; readonly terms: DonorTerms }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type DecideTermsResult = ChangeResult<TermsDecided, TermsRefusal>;

export type AccountingPeriodsResult =
  | { readonly outcome: "found"; readonly periods: AccountingPeriods }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type ChangePeriodResult = ChangeResult<PeriodChanged, PeriodRefusal>;

export type BookCheckResult =
  | { readonly outcome: "found"; readonly check: BookCheck }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type CheckBooksResult = ChangeResult<BookPartChecked, BookCheckRefusal>;

export type ConfirmBookCheckResult = ChangeResult<
  BookCheckEnded,
  BookCheckRefusal
>;

export type ReleaseReviewResult =
  | { readonly outcome: "found"; readonly review: ReleaseReview }
  | { readonly outcome: "books_not_started" }
  | { readonly outcome: "nothing_posted"; readonly openingDate: string }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type ReleaseListResult =
  | { readonly outcome: "found"; readonly list: ReleaseList }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type ReleaseDetailResult =
  | { readonly outcome: "found"; readonly release: ReleaseDetail }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type CreateReleaseResult = ChangeResult<
  ReleaseCreated,
  ReleaseRefusal,
  ReleaseBlock
>;

export type AccountingEntriesResult =
  | { readonly outcome: "found"; readonly entries: AccountingEntries }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type EntryDetailResult =
  | { readonly outcome: "found"; readonly entry: EntryDetail }
  | { readonly outcome: "entry_unknown" }
  | NotFound
  | Unavailable;

export type EntryPreviewResult =
  | { readonly outcome: "found"; readonly preview: EntryPreview }
  | { readonly outcome: "invalid" }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export type PostEntryResult = ChangeResult<EntryPosted, EntryRefusal>;

export type AccountingConnectionResult =
  | { readonly outcome: "found"; readonly connection: AccountingConnection }
  | PolicyBlocked
  | NotFound
  | Unavailable;

type ConnectionRefused = {
  readonly outcome: "refused";
  readonly reason: ConnectionRefusal;
  readonly legalEntityName?: string;
};

export type StepFailed<Block extends string = PolicyBlock> =
  | SemanticConflict
  | { readonly outcome: "invalid" }
  | { readonly outcome: "blocked"; readonly reason: Block }
  | NotFound
  | Unavailable
  | Unconfirmed;

export type ConnectionStepFailed = ConnectionRefused | StepFailed;

export type BeginConnectionResult = ConnectionBegun | ConnectionStepFailed;

export type FinishConnectionResult =
  | { readonly outcome: "review" }
  | (ConnectionRefused & { readonly cause?: unknown })
  | Exclude<ConnectionStepFailed, ConnectionRefused>;

export type ConfirmConnectionResult =
  | ConnectionConfirmed
  | ConnectionStepFailed;

const NOT_AVAILABLE: ConnectionRefused = {
  outcome: "refused",
  reason: "not_available",
};

const UNKNOWN_SIGN_IN: ConnectionRefused = {
  outcome: "refused",
  reason: "unknown_sign_in",
};

const commandSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  commandId: z.guid(),
});

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u);

const policyCommandSchema = z.object({
  choices: policyChoicesSchema,
  expectedVersion: z.number().int().nonnegative(),
  contentSha256: sha256Schema,
  accepted: z.boolean(),
  reason: z.string().nullable(),
  commandId: z.guid(),
});

const preparationCommandSchema = z.object({
  answers: booksAnswersSchema,
  expectedPreparation: z.number().int().nonnegative(),
  attested: z.boolean(),
  attestationSha256: sha256Schema,
  commandId: z.guid(),
});

const decisionCommandSchema = z.object({
  preparation: z.number().int().positive(),
  reason: z.string(),
  commandId: z.guid(),
});

const approvalCommandSchema = decisionCommandSchema.extend({
  contentSha256: sha256Schema,
  accepted: z.boolean(),
});

const mappingCommandSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  changes: z.array(mappingChangeSchema),
  reason: z.string().nullable(),
  commandId: z.guid(),
});

const termsCommandSchema = termsChoicesWithEndSchema
  .extend({
    fundId: z.guid(),
    termsKey: termsKeySchema,
    expectedVersion: z.number().int().nonnegative(),
    reason: z.string(),
    commandId: z.guid(),
    endsBy: termsChoicesWithEndSchema.shape.endsBy.default(null),
    endsOn: termsChoicesWithEndSchema.shape.endsOn.default(null),
  })
  .refine(endsAsRestricted);

const accountWords = {
  accountRole: z.enum(ACCOUNT_ROLES),
  number: z.string().max(100),
  name: z.string().max(1000),
};

const changedAccount = {
  accountId: z.guid(),
  expectedRevision: z.number().int().positive(),
};

const accountCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("add"),
    ...accountWords,
    reason: z.string(),
    commandId: z.guid(),
  }),
  z.strictObject({
    action: z.literal("change"),
    ...changedAccount,
    ...accountWords,
    reason: z.string(),
    commandId: z.guid(),
  }),
  z.strictObject({
    action: z.literal("retire"),
    ...changedAccount,
    reason: z.string(),
    commandId: z.guid(),
  }),
]);

const ACCOUNT_COMMAND_NAMES = [
  "action",
  ...Object.keys(changedAccount),
  ...Object.keys(accountWords),
  "reason",
  "commandId",
];

const designationCommandSchema = z.object({
  designationId: z.guid().nullable(),
  expectedRevision: z.number().int().nonnegative(),
  name: z.string().max(1000),
  amountCents: z.number().int().nonnegative().max(CENTS_LIMIT),
  decidedBy: z.string().max(1000),
  decidedOn: z.iso.date(),
  reason: z.string(),
  commandId: z.guid(),
});

const bookPartCommandSchema = z.object({
  expectedSequence: z.number().int().nonnegative(),
  afterEntryId: z.guid().nullable(),
  commandId: z.guid(),
});

const bookCheckCommandSchema = z.object({
  expectedSequence: z.number().int().nonnegative(),
  resultSha256: sha256Schema,
  lookedAtMonths: z.boolean(),
  settled: z.boolean(),
  reason: z.string().nullable(),
  commandId: z.guid(),
});

const releaseCommandSchema = z.object({
  postedGiftIds: z
    .array(z.guid())
    .min(1)
    .max(1000)
    .refine((ids) => new Set(ids).size === ids.length),
  reviewSha256: sha256Schema,
  reason: z.string(),
  commandId: z.guid(),
});

const reviewScopeSchema = scopeSchema.extend({
  periodStart: z.iso.date().optional(),
  after: z.guid().optional(),
});

const releasesScopeSchema = scopeSchema.extend({
  before: z.coerce.number().int().positive().optional(),
});

const releaseScopeSchema = scopeSchema.extend({ releaseId: z.guid() });

const entriesScopeSchema = scopeSchema.extend({
  periodStart: z.iso.date().optional(),
  fundId: z.guid().optional(),
  accountId: z.guid().optional(),
  origin: z.enum(ENTRY_ORIGINS).optional(),
  afterEntryId: z.guid().optional(),
});

const entryScopeSchema = scopeSchema.extend({ entryId: z.guid() });

const wholeNumber = z
  .string()
  .regex(/^\d{1,15}$/u)
  .transform(Number);

const reportLinesScopeSchema = scopeSchema.extend({
  lastMonth: z.iso.date(),
  markEntryId: z.guid().optional(),
  markEntries: wholeNumber,
  firstDay: z.iso.date().optional(),
  lastDay: z.iso.date().optional(),
  accountRoles: z
    .string()
    .transform((text) => text.split(","))
    .pipe(z.array(z.enum(ACCOUNT_ROLES)))
    .optional(),
  accountId: z.guid().optional(),
  fundId: z.guid().optional(),
  donorRestriction: donorRestrictionSchema.optional(),
  expenseFunction: expenseFunctionSchema.optional(),
  afterEntryId: z.guid().optional(),
  afterOrdinal: wholeNumber.optional(),
});

const isWholePlace = ({
  afterEntryId,
  afterOrdinal,
}: z.infer<typeof reportLinesScopeSchema>) =>
  (afterEntryId === undefined) === (afterOrdinal === undefined);

const previewCommandSchema = z.object({ entry: askedEntrySchema });

const postingCommandSchema = previewCommandSchema.extend({
  previewSha256: sha256Schema,
  commandId: z.guid(),
});

const nativeChoicesQuery = z
  .string()
  .transform((text, context) => {
    try {
      return z.json().parse(JSON.parse(text));
    } catch {
      context.addIssue({ code: "custom", message: "not JSON" });

      return z.NEVER;
    }
  })
  .pipe(nativeChoicesSchema)
  .optional();

const policyQuerySchema = policyChoicesSchema.extend({
  nativeBooks: nativeChoicesQuery,
});

const providerChoice = connectionProviderSchema.default("quickbooks_online");

const beginConnectionSchema = z.object({
  provider: providerChoice,
  replacesSequence: z.int().positive().optional(),
});

const confirmConnectionSchema = z.object({
  provider: providerChoice,
  attemptId: z.guid(),
  candidateId: z.guid().optional(),
  firstDay: z.iso.date().optional(),
  reason: z.string().optional(),
  commandId: z.guid(),
});

const chosenConnectionSchema = confirmConnectionSchema.refine(
  ({ provider, candidateId }) =>
    (provider === "xero") === (candidateId !== undefined),
);

const providerReturnSchema = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  code: z.string().min(1).max(2048).optional(),
  realmId: z
    .string()
    .regex(/^[1-9][0-9]{0,19}$/u)
    .optional(),
  error: z.string().optional(),
});

const digestOf = (state: string) =>
  createHash("sha256").update(state).digest("hex");

const foundRow = z.object({
  outcome: z.literal("found"),
  legal_entity_id: z.string(),
  legal_entity_name: z.string(),
  revision: z.number(),
  started_at: z.string().nullable(),
  observed_at: z.string(),
  source_families: z.array(
    z
      .object({ source_family: z.string(), status: z.string() })
      .transform((row) => ({ source: row.source_family, status: row.status }))
      .pipe(accountingSourceSchema),
  ),
});

const startedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    revision: z.number(),
    started_at: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    revision: row.revision,
    startedAt: row.started_at,
  }))
  .pipe(accountingSetupStartedSchema);

const staleRow = z.object({
  outcome: z.literal("stale"),
  revision: z.number(),
});

const setupRefusalOf = (data: Json) =>
  refusalOf(data) ??
  (setupNotStartedRow.safeParse(data).success ? SETUP_NOT_STARTED : null);

const booksChangeOf = (data: Json) =>
  changeOf(data, booksRefusedRow, booksChangedRow);

function connectionStepOf<Row>(
  schema: z.ZodType<Row>,
  data: Json,
):
  | { readonly outcome: "read"; readonly row: Row }
  | Exclude<ConnectionStepFailed, { outcome: "invalid" | "unavailable" }> {
  const refusal = setupRefusalOf(data);

  if (refusal) {
    return refusal;
  }

  if (semanticConflictRow.safeParse(data).success) {
    return { outcome: "semantic_conflict" };
  }

  const refused = connectionRefusedRow.safeParse(data);

  if (refused.success) {
    return { outcome: "refused", ...refused.data };
  }

  const row = schema.safeParse(data);

  return row.success
    ? { outcome: "read", row: row.data }
    : { outcome: "unconfirmed", cause: row.error };
}

interface ReadCompanies {
  readonly companies: {
    external_id: string;
    name: string;
    country: string | null;
    currency: string | null;
    connection_id?: string;
  }[];
  readonly reachableIds: readonly string[];
  readonly sealedFor: string | null;
}

const companyRow = ({ id, name, country, currency }: ProviderCompany) => ({
  external_id: id,
  name,
  country,
  currency,
});

function readerOf(
  provider: AccountingProvider,
  realmId: string | undefined,
):
  | ((credentials: ProviderCredentials) => Promise<ReadCompanies | "too_many">)
  | null {
  if (provider.provider === "xero") {
    return async (credentials) => {
      const read = await provider.readOrganizations(
        credentials,
        provider.readLogin(credentials),
      );

      if (read === "too_many") {
        return read;
      }

      const { organizations, reachableIds } = read;

      return {
        companies: organizations.map((organization) => ({
          ...companyRow(organization),
          connection_id: organization.connectionId,
        })),
        reachableIds,
        sealedFor: null,
      };
    };
  }

  return realmId === undefined
    ? null
    : async (credentials) => {
        const company = await provider.readCompany(credentials, realmId);

        return {
          companies: [companyRow(company)],
          reachableIds: [],
          sealedFor: company.id,
        };
      };
}

export function createAccountingOperationsService(
  context: AccountingContext,
  database: AccountingDatabase,
  outside: OutsideBooks | null = null,
) {
  const providerNamed = (name: ConnectionProvider) =>
    outside?.providers.find(({ provider }) => provider === name);

  const rejectConnection = async (
    attemptId: string,
    reason: "declined" | "provider_error" | "no_company" | "too_many_companies",
    cause?: unknown,
  ): Promise<FinishConnectionResult> => {
    const { data, error } = await database.rpc("reject_accounting_connection", {
      p_tenant_id: context.tenantId,
      p_attempt_id: attemptId,
      p_reason: reason,
      p_correlation_id: context.correlationId,
    });

    if (error) {
      return failureOf(error);
    }

    const step = connectionStepOf(connectionStepRow, data);

    return step.outcome === "read"
      ? { outcome: "refused", reason, cause }
      : step;
  };

  const placeLogin = async (
    attemptId: string,
    provider: OrganizationsProvider,
    login: ProviderLogin,
  ) => {
    const { data, error } = await database.rpc("place_accounting_login", {
      p_tenant_id: context.tenantId,
      p_attempt_id: attemptId,
      p_login_sha256: loginDigest(provider, login.id),
      p_login_issued_at: login.issuedAt.toISOString(),
      p_correlation_id: context.correlationId,
    });

    return error
      ? failureOf(error)
      : connectionStepOf(connectionPlacedRow, data);
  };

  return {
    async getReadyForAccounting(
      input: Json,
    ): Promise<ReadyForAccountingResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_doorway", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = foundRow.safeParse(data);

      if (!row.success) {
        return { outcome: "unavailable", cause: row.error };
      }

      return {
        outcome: "found",
        doorway: {
          view: "ready_for_accounting",
          legalEntity: {
            id: row.data.legal_entity_id,
            name: row.data.legal_entity_name,
          },
          setup: {
            status: row.data.revision === 0 ? "not_started" : "started",
            revision: row.data.revision,
            startedAt: row.data.started_at,
          },
          freshness: {
            observedAt: row.data.observed_at,
            basis: "projection",
          },
          authorities: ACCOUNTING_AUTHORITIES.map((entry) => ({ ...entry })),
          sources: row.data.source_families,
        },
      };
    },

    async startSetup(input: Json): Promise<StartSetupResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { expectedRevision, commandId, ...rest } = body.data;
      const scope = scopeSchema.safeParse(rest);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const command = commandSchema.safeParse({ expectedRevision, commandId });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc("start_accounting_setup", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_expected_revision: command.data.expectedRevision,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        return failureOf(error);
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      const stale = staleRow.safeParse(data);

      if (stale.success) {
        return { outcome: "stale", currentRevision: stale.data.revision };
      }

      if (semanticConflictRow.safeParse(data).success) {
        return { outcome: "semantic_conflict" };
      }

      const started = startedRow.safeParse(data);

      return started.success
        ? started.data
        : { outcome: "unconfirmed", cause: started.error };
    },

    async getPostingSetup(input: Json): Promise<PostingSetupResult> {
      const query = recordSchema.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { refunds, lostDisputes, nativeBooks, ...rest } = query.data;
      const scope = scopeSchema.safeParse(rest);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const asked = [refunds, lostDisputes, nativeBooks].some(
        (choice) => choice !== undefined,
      );

      const choices = policyQuerySchema.safeParse({
        refunds,
        lostDisputes,
        nativeBooks,
      });

      if (asked && !choices.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc("read_accounting_policy", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_source_family: POLICY_SOURCE,
        p_contract_version: POLICY_CONTRACT_VERSION,
        p_choices: choices.success ? choicesArgument(choices.data) : null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const refused = policyRefusedRow.safeParse(data);

      if (refused.success) {
        return { outcome: "invalid", reason: refused.data.reason };
      }

      const row = postingSetupRow.safeParse(data);

      return row.success
        ? { outcome: "found", setup: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async confirmPolicy(input: Json): Promise<ConfirmPolicyResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const {
        choices,
        expectedVersion,
        contentSha256,
        accepted,
        reason,
        commandId,
        ...rest
      } = body.data;

      const scope = scopeSchema.safeParse(rest);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const command = policyCommandSchema.safeParse({
        choices,
        expectedVersion,
        contentSha256,
        accepted,
        reason,
        commandId,
      });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc("confirm_accounting_policy", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_source_family: POLICY_SOURCE,
        p_contract_version: POLICY_CONTRACT_VERSION,
        p_choices: choicesArgument(command.data.choices),
        p_expected_version: command.data.expectedVersion,
        p_content_sha256: command.data.contentSha256,
        p_accepted: command.data.accepted,
        p_reason: command.data.reason,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        return failureOf(error);
      }

      return confirmationOf(data);
    },

    async getBooks(input: Json): Promise<AccountingBooksResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_books", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = accountingBooksRow.safeParse(data);

      return row.success
        ? { outcome: "found", books: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async prepareBooks(input: Json): Promise<ChangeBooksResult> {
      const asked = commandOf(
        preparationCommandSchema,
        Object.keys(preparationCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("prepare_native_books", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_expected_preparation: asked.command.expectedPreparation,
        p_answers: booksAnswersArgument(asked.command.answers),
        p_attested: asked.command.attested,
        p_attestation_sha256: asked.command.attestationSha256,
        p_command_id: asked.command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error ? failureOf(error) : booksChangeOf(data);
    },

    async abandonBooks(input: Json): Promise<ChangeBooksResult> {
      const asked = commandOf(
        decisionCommandSchema,
        Object.keys(decisionCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("abandon_native_books", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_preparation: asked.command.preparation,
        p_reason: asked.command.reason,
        p_command_id: asked.command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error ? failureOf(error) : booksChangeOf(data);
    },

    async approveBooks(input: Json): Promise<ChangeBooksResult> {
      const asked = commandOf(
        approvalCommandSchema,
        Object.keys(approvalCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("approve_native_books", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_preparation: asked.command.preparation,
        p_content_sha256: asked.command.contentSha256,
        p_accepted: asked.command.accepted,
        p_reason: asked.command.reason,
        p_command_id: asked.command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error ? failureOf(error) : booksChangeOf(data);
    },

    async getChart(input: Json): Promise<AccountingChartResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_chart", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = accountingChartRow.safeParse(data);

      return row.success
        ? { outcome: "found", chart: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async changeAccount(input: Json): Promise<ChangeAccountResult> {
      const asked = commandOf(
        accountCommandSchema,
        ACCOUNT_COMMAND_NAMES,
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;
      const words = command.action === "retire" ? null : command;
      const present = command.action === "add" ? null : command;

      const { data, error } = await database.rpc("change_accounting_account", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_action: command.action,
        p_chart_entry_id: present?.accountId ?? null,
        p_expected_revision: present?.expectedRevision ?? 0,
        p_chart_role: words?.accountRole ?? null,
        p_number: words?.number ?? null,
        p_name: words?.name ?? null,
        p_reason: command.reason,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, chartRefusedRow, accountChangedRow);
    },

    async recordDesignation(input: Json): Promise<RecordDesignationResult> {
      const asked = commandOf(
        designationCommandSchema,
        Object.keys(designationCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      if (
        (command.designationId === null) !==
        (command.expectedRevision === 0)
      ) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc("record_board_designation", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_designation_id: command.designationId,
        p_expected_revision: command.expectedRevision,
        p_name: command.name,
        p_amount_cents: command.amountCents,
        p_decided_by: command.decidedBy,
        p_decided_on: command.decidedOn,
        p_reason: command.reason,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, chartRefusedRow, designationRecordedRow);
    },

    async getFundMapping(input: Json): Promise<FundMappingResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_accounting_fund_mapping",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
        },
      );

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      if (mappingNotNeededRow.safeParse(data).success) {
        return { outcome: "not_needed" };
      }

      const row = fundMappingRow.safeParse(data);

      return row.success
        ? { outcome: "found", mapping: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async activateFundMapping(input: Json): Promise<ActivateMappingResult> {
      const asked = commandOf(
        mappingCommandSchema,
        Object.keys(mappingCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc(
        "activate_accounting_fund_mapping",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_expected_version: asked.command.expectedVersion,
          p_changes: mappingChangesArgument(asked.command.changes),
          p_reason: asked.command.reason,
          p_command_id: asked.command.commandId,
          p_correlation_id: context.correlationId,
        },
      );

      return error
        ? failureOf(error)
        : changeOf(data, mappingRefusedRow, mappingActivatedRow);
    },

    async getPeriods(input: Json): Promise<AccountingPeriodsResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_periods", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = accountingPeriodsRow.safeParse(data);

      return row.success
        ? { outcome: "found", periods: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async changePeriod(input: Json): Promise<ChangePeriodResult> {
      const asked = commandOf(
        periodCommandSchema,
        Object.keys(periodCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("change_accounting_period", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_action: command.action,
        p_period_start: command.periodStart,
        p_expected_revision: command.expectedRevision,
        p_reason: command.reason,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, periodRefusedRow, periodChangedRow);
    },

    async getBookCheck(input: Json): Promise<BookCheckResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_book_check", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = bookCheckRow.safeParse(data);

      return row.success
        ? { outcome: "found", check: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async checkBooks(input: Json): Promise<CheckBooksResult> {
      const asked = commandOf(
        bookPartCommandSchema,
        Object.keys(bookPartCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("check_accounting_books", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_expected_sequence: command.expectedSequence,
        p_after_entry_id: command.afterEntryId,
        p_command_id: command.commandId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, bookCheckRefusedRow, bookPartCheckedRow);
    },

    async confirmBookCheck(input: Json): Promise<ConfirmBookCheckResult> {
      const asked = commandOf(
        bookCheckCommandSchema,
        Object.keys(bookCheckCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc(
        "confirm_accounting_book_check",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_expected_sequence: command.expectedSequence,
          p_result_sha256: command.resultSha256,
          p_looked_at_months: command.lookedAtMonths,
          p_settled: command.settled,
          p_reason: command.reason,
          p_command_id: command.commandId,
          p_correlation_id: context.correlationId,
        },
      );

      return error
        ? failureOf(error)
        : changeOf(data, bookCheckRefusedRow, bookCheckEndedRow);
    },

    async getReleaseReview(input: Json): Promise<ReleaseReviewResult> {
      const scope = reviewScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_accounting_release_review",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
          p_period_start: scope.data.periodStart ?? null,
          p_after_posted_gift_id: scope.data.after ?? null,
        },
      );

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      if (monthNotFoundRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      if (booksNotStartedRow.safeParse(data).success) {
        return { outcome: "books_not_started" };
      }

      const empty = nothingPostedRow.safeParse(data);

      if (empty.success) {
        return {
          outcome: "nothing_posted",
          openingDate: empty.data.opening_date,
        };
      }

      const row = releaseReviewRow.safeParse(data);

      return row.success
        ? { outcome: "found", review: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async getReleases(input: Json): Promise<ReleaseListResult> {
      const scope = releasesScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_releases", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_before_sequence: scope.data.before ?? null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = releaseListRow.safeParse(data);

      return row.success
        ? { outcome: "found", list: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async getRelease(input: Json): Promise<ReleaseDetailResult> {
      const scope = releaseScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_release", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_release_id: scope.data.releaseId,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = releaseDetailRow.safeParse(data);

      return row.success
        ? { outcome: "found", release: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async createRelease(input: Json): Promise<CreateReleaseResult> {
      const asked = commandOf(
        releaseCommandSchema,
        Object.keys(releaseCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("create_accounting_release", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_posted_gift_ids: command.postedGiftIds,
        p_review_sha256: command.reviewSha256,
        p_reason: command.reason,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        return failureOf(error);
      }

      const held = releaseBlockedRow.safeParse(data);

      return held.success
        ? held.data
        : changeOf(data, releaseRefusedRow, releaseCreatedRow);
    },

    async getEntries(input: Json): Promise<AccountingEntriesResult> {
      const scope = entriesScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_entries", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_period_start: scope.data.periodStart ?? null,
        p_fund_id: scope.data.fundId ?? null,
        p_chart_entry_id: scope.data.accountId ?? null,
        p_after_entry_id: scope.data.afterEntryId ?? null,
        p_origin: scope.data.origin ?? null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      if (entryRefusedRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const row = accountingEntriesRow.safeParse(data);

      return row.success
        ? { outcome: "found", entries: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async getReport(input: Json): Promise<ReportResult> {
      const scope = reportScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_report", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_first_month: scope.data.firstMonth ?? null,
        p_last_month: scope.data.lastMonth ?? null,
      });

      return reportResultOf({ data, error });
    },

    async getReportLines(
      input: Json,
    ): Promise<ReportPartResult<{ page: ReportLines }>> {
      const scope = reportLinesScopeSchema.safeParse(input);

      if (!scope.success || !isWholePlace(scope.data)) {
        return NOT_FOUND;
      }

      const asked = scope.data;

      const { data, error } = await database.rpc(
        "read_accounting_report_lines",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.legalEntityId ?? null,
          p_last_month: asked.lastMonth,
          p_mark_entry_id: asked.markEntryId ?? null,
          p_mark_entries: asked.markEntries,
          p_first_day: asked.firstDay ?? null,
          p_last_day: asked.lastDay ?? null,
          p_chart_roles: asked.accountRoles ?? null,
          p_chart_entry_id: asked.accountId ?? null,
          p_fund_id: asked.fundId ?? null,
          p_donor_restriction: asked.donorRestriction ?? null,
          p_expense_function: asked.expenseFunction ?? null,
          p_after_entry_id: asked.afterEntryId ?? null,
          p_after_ordinal: asked.afterOrdinal ?? null,
        },
      );

      if (error) {
        return readFailureOf(error);
      }

      const refusal = reportRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = reportLinesRow.safeParse(data);

      return row.success
        ? { outcome: "found", page: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async getReportGaps(
      input: Json,
    ): Promise<ReportPartResult<{ gaps: ReportGaps }>> {
      const scope = reportGapsScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_accounting_report_gaps",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
          p_last_month: scope.data.lastMonth,
        },
      );

      return gapsResultOf({ data, error });
    },

    async getEntry(input: Json): Promise<EntryDetailResult> {
      const scope = entryScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_entry", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_entry_id: scope.data.entryId,
      });

      if (error) {
        return readFailureOf(error);
      }

      if (refusalOf(data)) {
        return NOT_FOUND;
      }

      if (entryRefusedRow.safeParse(data).success) {
        return { outcome: "entry_unknown" };
      }

      const row = entryDetailRow.safeParse(data);

      return row.success
        ? { outcome: "found", entry: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async previewEntry(input: Json): Promise<EntryPreviewResult> {
      const asked = commandOf(
        previewCommandSchema,
        Object.keys(previewCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("preview_accounting_entry", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_entry: entryArgument(asked.command.entry),
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = entryPreviewRow.safeParse(data);

      return row.success
        ? { outcome: "found", preview: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async postEntry(input: Json): Promise<PostEntryResult> {
      const asked = commandOf(
        postingCommandSchema,
        Object.keys(postingCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("post_accounting_entry", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_entry: entryArgument(command.entry),
        p_preview_sha256: command.previewSha256,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, entryRefusedRow, entryPostedRow);
    },

    async importJournals(
      input: Json,
    ): Promise<{ outcome: "answered"; answer: JournalAnswer } | StepFailed> {
      const asked = commandOf(
        journalCommand,
        Object.keys(journalCommand.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("import_accounting_journals", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_request: asked.command.request,
        p_command_id: asked.command.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        return failureOf(error);
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      if (setupNotStartedRow.safeParse(data).success) {
        return SETUP_NOT_STARTED;
      }

      if (semanticConflictRow.safeParse(data).success) {
        return { outcome: "semantic_conflict" };
      }

      const answer = journalAnswerSchema.safeParse(data);

      if (!answer.success) {
        return { outcome: "unconfirmed", cause: answer.error };
      }

      const action = asked.command.request.action;
      const outcome = answer.data.outcome;

      if (
        (action === "sources") !== (outcome === "sources") ||
        (action === "payments") !==
          (outcome === "payments" || outcome === "payments_hidden") ||
        (action === "mapping") !== (outcome === "mapping") ||
        (outcome === "ready" && action !== "preview") ||
        (outcome === "applied" && action !== "post")
      ) {
        return {
          outcome: "unconfirmed",
          cause: new Error("Unexpected journal answer"),
        };
      }

      return { outcome: "answered", answer: answer.data };
    },

    async getConnection(input: Json): Promise<AccountingConnectionResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_accounting_connection", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = accountingConnectionRow.safeParse(data);

      return row.success
        ? {
            outcome: "found",
            connection: {
              ...row.data,
              canConnect: row.data.canConnect && outside !== null,
              providers: row.data.canConnect
                ? (outside?.providers.map(({ provider }) => provider) ?? [])
                : [],
            },
          }
        : { outcome: "unavailable", cause: row.error };
    },

    async beginConnection(input: Json): Promise<BeginConnectionResult> {
      const asked = commandOf(
        beginConnectionSchema,
        Object.keys(beginConnectionSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const provider = providerNamed(asked.command.provider);

      if (!provider) {
        return NOT_AVAILABLE;
      }

      const state = randomBytes(32).toString("base64url");

      const { data, error } = await database.rpc(
        "begin_accounting_connection",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_provider: provider.provider,
          p_environment: provider.environment,
          p_scopes: [...provider.scopes],
          p_state_sha256: digestOf(state),
          p_correlation_id: context.correlationId,
          p_replaces_sequence: asked.command.replacesSequence ?? null,
        },
      );

      if (error) {
        return failureOf(error);
      }

      const step = connectionStepOf(connectionStepRow, data);

      return step.outcome === "read"
        ? {
            outcome: "applied",
            authorizationUrl: provider.authorizationUrl(state),
          }
        : step;
    },

    async finishConnection(
      input: Json,
      from: ConnectionProvider = "quickbooks_online",
    ): Promise<FinishConnectionResult> {
      const answer = providerReturnSchema.safeParse(input);

      if (!answer.success) {
        return { outcome: "invalid" };
      }

      const provider = providerNamed(from);

      if (!outside || !provider) {
        return NOT_AVAILABLE;
      }

      const { state, code, realmId, error: refusedBy } = answer.data;

      const consumed = await database.rpc("consume_accounting_connection", {
        p_tenant_id: context.tenantId,
        p_provider: provider.provider,
        p_environment: provider.environment,
        p_state_sha256: digestOf(state),
        p_correlation_id: context.correlationId,
      });

      if (consumed.error) {
        return failureOf(consumed.error);
      }

      const step = connectionStepOf(connectionConsumedRow, consumed.data);

      if (step.outcome === "not_permitted_or_not_found") {
        return UNKNOWN_SIGN_IN;
      }

      if (step.outcome !== "read") {
        return step;
      }

      const { attempt_id: attemptId } = step.row;
      const read = readerOf(provider, realmId);

      if (refusedBy !== undefined || !code || !read) {
        return await rejectConnection(
          attemptId,
          refusedBy === "access_denied" ? "declined" : "provider_error",
        );
      }

      let credentials: ProviderCredentials;
      let found: ReadCompanies | "too_many";
      let grant = { grant_id: step.row.grant_id, generation: 1 };

      try {
        credentials = await provider.exchange(code);

        if (provider.provider === "xero") {
          const placed = await placeLogin(
            attemptId,
            provider,
            provider.readLogin(credentials),
          );

          if (placed.outcome !== "read") {
            return placed;
          }

          grant = placed.row;
        }

        found = await read(credentials);
      } catch (error) {
        return await rejectConnection(attemptId, "provider_error", error);
      }

      if (found === "too_many") {
        return await rejectConnection(attemptId, "too_many_companies");
      }

      if (found.companies.length === 0) {
        return await rejectConnection(attemptId, "no_company");
      }

      const { sealed, keyId } = sealCredentials(
        credentials,
        {
          provider: provider.provider,
          clientId: provider.clientId,
          environment: provider.environment,
          tenantId: context.tenantId,
          grantId: grant.grant_id,
          generation: grant.generation,
          companyId: found.sealedFor,
        },
        outside.keys,
      );

      const { data, error } = await database.rpc(
        "stage_accounting_connection",
        {
          p_tenant_id: context.tenantId,
          p_attempt_id: attemptId,
          p_companies: found.companies,
          p_reachable_ids: [...found.reachableIds],
          p_sealed_credentials: sealed,
          p_credential_key_id: keyId,
          p_access_expires_at: credentials.accessExpiresAt.toISOString(),
          p_refresh_expires_at: credentials.refreshExpiresAt.toISOString(),
          p_refresh_hard_expires_at:
            credentials.refreshHardExpiresAt?.toISOString() ?? null,
          p_correlation_id: context.correlationId,
        },
      );

      if (error) {
        return failureOf(error);
      }

      const staged = connectionStepOf(connectionStepRow, data);

      return staged.outcome === "read" ? { outcome: "review" } : staged;
    },

    async confirmConnection(input: Json): Promise<ConfirmConnectionResult> {
      const asked = commandOf(
        chosenConnectionSchema,
        Object.keys(confirmConnectionSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const provider = providerNamed(asked.command.provider);

      if (!provider) {
        return NOT_AVAILABLE;
      }

      const { data, error } = await database.rpc(
        "confirm_accounting_connection",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_attempt_id: asked.command.attemptId,
          p_candidate_id: asked.command.candidateId ?? null,
          p_provider: provider.provider,
          p_environment: provider.environment,
          p_command_id: asked.command.commandId,
          p_correlation_id: context.correlationId,
          p_first_day: asked.command.firstDay ?? null,
          p_reason: asked.command.reason ?? null,
        },
      );

      if (error) {
        return failureOf(error);
      }

      const step = connectionStepOf(connectionConfirmedRow, data);

      return step.outcome === "read" ? step.row : step;
    },

    async getDonorTerms(input: Json): Promise<DonorTermsResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_accounting_donor_terms",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
        },
      );

      if (error) {
        return readFailureOf(error);
      }

      const refusal = setupRefusalOf(data);

      if (refusal) {
        return refusal;
      }

      const row = donorTermsRow.safeParse(data);

      return row.success
        ? { outcome: "found", terms: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async decideDonorTerms(input: Json): Promise<DecideTermsResult> {
      const asked = commandOf(
        termsCommandSchema,
        Object.keys(termsCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc(
        "decide_accounting_donor_terms",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_fund_id: command.fundId,
          p_terms_key: command.termsKey,
          p_expected_version: command.expectedVersion,
          p_donor_restriction: command.donorRestriction,
          p_support_condition: command.supportCondition,
          p_held_as: command.heldAs,
          p_reason: command.reason,
          p_command_id: command.commandId,
          p_correlation_id: context.correlationId,
          p_ends_by: command.endsBy,
          p_ends_on: command.endsOn,
        },
      );

      return error
        ? failureOf(error)
        : changeOf(data, termsRefusedRow, termsDecidedRow);
    },
  };
}

export type AccountingOperationsService = ReturnType<
  typeof createAccountingOperationsService
>;
