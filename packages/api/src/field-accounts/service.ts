import { z } from "zod";

import { integrityCaseOperations } from "./checks/operations";
import { integrityChecks } from "./checks/worker";
import { supportCycleOperations } from "./cycles/operations";
import { giftRecovery } from "./gift-recovery";
import { openingOperations } from "./opening/operations";
import { openingShadowOperations } from "./opening-shadow/operations";
import { fieldRecordsOperations } from "./records/operations";
import { supportUpdateOperations } from "./support-updates/operations";
import { publicationOperations } from "./publication/operations";
import { provesRollback } from "../shared/command-outcome";
import {
  SUPPORT_ASSIGNMENT_LABEL_LIMIT,
  fieldAccountsBlockSchema,
  doorwayStatusSchema,
  supportAssociationEndReasonSchema,
} from "./answer";
import { expenseClaimOperations } from "./expenses/claim-operations";
import { expenseProgramOperations } from "./expenses/program-operations";
import { openingCorrectionOperations } from "./opening-corrections/operations";
import { startOperations } from "./start/operations";
import { readinessOperations } from "./readiness/operations";
import { reimbursementOperations } from "./reimbursements/operations";
import {
  creationRow,
  missingRow,
  supportAssignmentsRow,
} from "./support-assignment-rows";
import {
  ownSupportAccountsRow,
  supportPeopleRow,
  supportPersonRow,
} from "./support-people-rows";
import { supportSourceOperations } from "./support-source-operations";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../shared/request-session-client";
import type {
  FieldAccountsBlock,
  FieldAccountsDoorway,
  SupportAssignmentsAnswer,
  SupportPeopleAnswer,
} from "./answer";

export interface FieldAccountsContext {
  readonly tenantId: string;
  readonly correlationId: string;
}

type FieldAccountsDatabase = Pick<RequestSessionClient, "rpc">;

type NotFound = { readonly outcome: "not_permitted_or_not_found" };

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

type Unconfirmed = { readonly outcome: "unconfirmed"; readonly cause: unknown };

export type FieldAccountsDoorwayResult =
  | { readonly outcome: "found"; readonly doorway: FieldAccountsDoorway }
  | { readonly outcome: "blocked"; readonly reason: FieldAccountsBlock }
  | NotFound
  | Unavailable;

export type SupportAssignmentsResult =
  | { readonly outcome: "found"; readonly page: SupportAssignmentsAnswer }
  | NotFound
  | Unavailable;

export type CreateSupportAssignmentResult =
  | Readonly<z.infer<typeof creationRow>>
  | Unavailable
  | Unconfirmed;

export type SupportPeopleResult =
  | { readonly outcome: "found"; readonly page: SupportPeopleAnswer }
  | NotFound
  | Unavailable;

export type SaveSupportPersonResult =
  | Readonly<z.infer<typeof supportPersonRow>>
  | Unavailable
  | Unconfirmed;

export type OwnSupportAccountsResult =
  | { readonly outcome: "offered" }
  | {
      readonly outcome: "found";
      readonly answer: z.infer<typeof ownSupportAccountsRow>;
    }
  | NotFound
  | Unavailable;

const NOT_FOUND: NotFound = { outcome: "not_permitted_or_not_found" };

const scopeSchema = z.strictObject({ legalEntityId: z.guid().optional() });

const pageSchema = z.strictObject({ before: z.guid().optional() });

const recordSchema = z.record(z.string(), z.unknown());

const entitySchema = z.strictObject({ legalEntityId: z.guid() });

const creationSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1)
      .max(SUPPORT_ASSIGNMENT_LABEL_LIMIT)
      .regex(/^\P{Cc}+$/u),
    currency: z.string().regex(/^[a-z]{3}$/u),
    currencyVersion: z.number().int().nonnegative(),
    confirmCurrency: z.boolean(),
    commandId: z.guid(),
  })
  .refine(
    (command) => !command.confirmCurrency || command.currencyVersion === 0,
  );

const peoplePageSchema = z.strictObject({
  supportAssignmentId: z.guid(),
  before: z.guid().optional(),
});

const personScopeSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("add"),
    supportAssignmentId: z.guid(),
    workerId: z.guid(),
  }),
  z.strictObject({
    action: z.literal("end_association"),
    supportAssignmentId: z.guid(),
    participantId: z.guid(),
  }),
  z.strictObject({
    action: z.literal("withdraw_access"),
    supportAssignmentId: z.guid(),
    membershipId: z.guid(),
  }),
]);

const personCommandSchema = z.discriminatedUnion("action", [
  z
    .strictObject({
      action: z.literal("add"),
      supportAssignmentId: z.guid(),
      workerId: z.guid(),
      associate: z.boolean(),
      giveAccess: z.boolean(),
      startsAt: z.iso.datetime({ offset: true }).optional(),
      commandId: z.guid(),
    })
    .refine(
      ({ associate, giveAccess, startsAt }) =>
        associate || (giveAccess && startsAt === undefined),
    ),
  z.strictObject({
    action: z.literal("end_association"),
    supportAssignmentId: z.guid(),
    participantId: z.guid(),
    reason: supportAssociationEndReasonSchema,
    endsAt: z.iso.datetime({ offset: true }).optional(),
    commandId: z.guid(),
  }),
  z.strictObject({
    action: z.literal("withdraw_access"),
    supportAssignmentId: z.guid(),
    membershipId: z.guid(),
    grantVersion: z.guid(),
    commandId: z.guid(),
  }),
]);

function personRequest(command: z.infer<typeof personCommandSchema>) {
  const scope = {
    action: command.action,
    support_assignment_id: command.supportAssignmentId,
  };

  if (command.action === "add") {
    return {
      ...scope,
      worker_id: command.workerId,
      associate: command.associate,
      give_access: command.giveAccess,
      starts_at: command.startsAt ?? null,
    };
  }

  return command.action === "end_association"
    ? {
        ...scope,
        participant_id: command.participantId,
        reason: command.reason,
        ends_at: command.endsAt ?? null,
      }
    : {
        ...scope,
        membership_id: command.membershipId,
        grant_version: command.grantVersion,
      };
}

const isRefused = (error: { code: string; hint: string }) =>
  error.code === "42501" && !error.hint;

const doorwayRow = z.union([
  z
    .object({
      outcome: z.literal("found"),
      legal_entity_id: z.string(),
      legal_entity_name: z.string(),
      observed_at: z.string(),
    })
    .and(doorwayStatusSchema),
  z.object({ outcome: fieldAccountsBlockSchema }),
  z.object({ outcome: z.literal("not_found") }),
]);

export function createFieldAccountOperationsService(
  context: FieldAccountsContext,
  database: FieldAccountsDatabase,
) {
  return {
    ...supportSourceOperations(context, database),
    ...publicationOperations(context, database),
    ...openingOperations(context, database),
    ...openingCorrectionOperations(context, database),
    ...openingShadowOperations(context, database),
    ...fieldRecordsOperations(context, database),
    ...startOperations(context, database),
    ...readinessOperations(context, database),
    ...supportUpdateOperations(context, database),
    ...expenseProgramOperations(context, database),
    ...expenseClaimOperations(context, database),
    ...reimbursementOperations(context, database),
    ...supportCycleOperations(context, database),
    ...integrityCaseOperations(context, database),

    async getDoorway(input: Json): Promise<FieldAccountsDoorwayResult> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_field_accounts_doorway",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
        },
      );

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      const row = doorwayRow.safeParse(data);

      if (!row.success) {
        return { outcome: "unavailable", cause: row.error };
      }

      if (row.data.outcome === "not_found") {
        return NOT_FOUND;
      }

      if (row.data.outcome !== "found") {
        return { outcome: "blocked", reason: row.data.outcome };
      }

      return {
        outcome: "found",
        doorway: {
          ...doorwayStatusSchema.parse(row.data),
          legalEntity: {
            id: row.data.legal_entity_id,
            name: row.data.legal_entity_name,
          },
          observedAt: row.data.observed_at,
        },
      };
    },

    async listSupportAssignments(
      input: Json,
    ): Promise<SupportAssignmentsResult> {
      const scope = pageSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_field_support_assignments",
        {
          p_tenant_id: context.tenantId,
          p_before: scope.data.before ?? null,
        },
      );

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const page = supportAssignmentsRow.safeParse(data);

      return page.success
        ? { outcome: "found", page: page.data }
        : { outcome: "unavailable", cause: page.error };
    },

    async createSupportAssignment(
      input: Json,
    ): Promise<CreateSupportAssignmentResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const {
        label,
        currency,
        currencyVersion,
        confirmCurrency,
        commandId,
        ...rest
      } = body.data;

      const scope = entitySchema.safeParse(rest);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const command = creationSchema.safeParse({
        label,
        currency,
        currencyVersion,
        confirmCurrency,
        commandId,
      });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc(
        "create_field_support_assignment",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId,
          p_label: command.data.label,
          p_currency: command.data.currency,
          p_currency_version: command.data.currencyVersion,
          p_confirm_currency: command.data.confirmCurrency,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        },
      );

      if (error) {
        if (isRefused(error)) {
          return NOT_FOUND;
        }

        return {
          outcome: provesRollback(error.code) ? "unavailable" : "unconfirmed",
          cause: error,
        };
      }

      const answer = creationRow.safeParse(data);

      return answer.success
        ? answer.data
        : { outcome: "unconfirmed", cause: answer.error };
    },

    async listSupportPeople(input: Json): Promise<SupportPeopleResult> {
      const scope = peoplePageSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_field_support_people", {
        p_tenant_id: context.tenantId,
        p_support_id: scope.data.supportAssignmentId,
        p_before: scope.data.before ?? null,
      });

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const page = supportPeopleRow.safeParse(data);

      return page.success
        ? { outcome: "found", page: page.data }
        : { outcome: "unavailable", cause: page.error };
    },

    async saveSupportPerson(input: Json): Promise<SaveSupportPersonResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const {
        commandId: _commandId,
        grantVersion: _grantVersion,
        associate: _associate,
        giveAccess: _giveAccess,
        startsAt: _startsAt,
        reason: _reason,
        endsAt: _endsAt,
        ...rest
      } = body.data;

      if (!personScopeSchema.safeParse(rest).success) {
        return NOT_FOUND;
      }

      const command = personCommandSchema.safeParse(body.data);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc("save_field_support_person", {
        p_tenant_id: context.tenantId,
        p_request: personRequest(command.data),
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        if (isRefused(error)) {
          return NOT_FOUND;
        }

        return {
          outcome: provesRollback(error.code) ? "unavailable" : "unconfirmed",
          cause: error,
        };
      }

      const answer = supportPersonRow.safeParse(data);

      return answer.success
        ? answer.data
        : { outcome: "unconfirmed", cause: answer.error };
    },

    async listOwnSupportAccounts(
      entryOnly = false,
    ): Promise<OwnSupportAccountsResult> {
      const query = database.rpc("read_own_support_accounts", {
        p_tenant_id: context.tenantId,
      });

      const { data, error } = await (entryOnly
        ? query.setHeader("x-asym-support-view", "entry")
        : query);

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      if (
        entryOnly &&
        z.strictObject({ outcome: z.literal("offered") }).safeParse(data)
          .success
      ) {
        return { outcome: "offered" };
      }

      const own = ownSupportAccountsRow.safeParse(data);

      return own.success
        ? { outcome: "found", answer: own.data }
        : { outcome: "unavailable", cause: own.error };
    },
  };
}

createFieldAccountOperationsService.forWorker = (
  call: Parameters<typeof giftRecovery>[0] &
    Parameters<typeof integrityChecks>[0],
  hasTime?: () => boolean,
) => ({ ...giftRecovery(call, hasTime), ...integrityChecks(call) });

export type FieldAccountOperationsService = ReturnType<
  typeof createFieldAccountOperationsService
>;
