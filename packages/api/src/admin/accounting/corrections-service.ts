import { z } from "zod";

import {
  CORRECTIONS_CONTRACT_VERSION,
  CORRECTIONS_SOURCE,
  correctionChoicesSchema,
} from "./corrections-answer";
import {
  correctionChoicesArgument,
  correctionSetupRow,
} from "./corrections-rows";
import { policyRefusedRow, setupNotStartedRow } from "./policy-rows";
import {
  NOT_FOUND,
  SETUP_NOT_STARTED,
  commandOf,
  confirmationOf,
  failureOf,
  readFailureOf,
  refusalOf,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { PolicyRefusal } from "./answer";
import type { CorrectionSetup } from "./corrections-answer";
import type { AccountingContext } from "./service";
import type {
  ConfirmPolicyResult,
  NotFound,
  PolicyBlocked,
  Unavailable,
} from "./service-answers";

export type CorrectionSetupResult =
  | { readonly outcome: "found"; readonly setup: CorrectionSetup }
  | PolicyBlocked
  | NotFound
  | { readonly outcome: "invalid"; readonly reason?: PolicyRefusal }
  | Unavailable;

const CHOICES = ["hardClosedMonth", "beforeOpening"];

const querySchema = z.union([
  z.strictObject({}).transform(() => null),
  correctionChoicesSchema,
]);

const commandSchema = z.object({
  choices: correctionChoicesSchema,
  expectedVersion: z.number().int().nonnegative(),
  contentSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  accepted: z.boolean(),
  reason: z.string().nullable(),
  commandId: z.uuid(),
});

const COMMAND = Object.keys(commandSchema.shape);

export function createCorrectionRulesService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async getRules(input: Json): Promise<CorrectionSetupResult> {
      const asked = commandOf(querySchema, CHOICES, input);

      if (asked.outcome === "invalid") {
        return input === null ? NOT_FOUND : asked;
      }

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("read_accounting_policy", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_source_family: CORRECTIONS_SOURCE,
        p_contract_version: CORRECTIONS_CONTRACT_VERSION,
        p_choices: asked.command
          ? correctionChoicesArgument(asked.command)
          : null,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      if (setupNotStartedRow.safeParse(data).success) {
        return SETUP_NOT_STARTED;
      }

      const refused = policyRefusedRow.safeParse(data);

      if (refused.success) {
        return { outcome: "invalid", reason: refused.data.reason };
      }

      const row = correctionSetupRow.safeParse(data);

      return row.success
        ? { outcome: "found", setup: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async confirmRules(input: Json): Promise<ConfirmPolicyResult> {
      const asked = commandOf(commandSchema, COMMAND, input);

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command, entity } = asked;

      const { data, error } = await database.rpc("confirm_accounting_policy", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: entity,
        p_source_family: CORRECTIONS_SOURCE,
        p_contract_version: CORRECTIONS_CONTRACT_VERSION,
        p_choices: correctionChoicesArgument(command.choices),
        p_expected_version: command.expectedVersion,
        p_content_sha256: command.contentSha256,
        p_accepted: command.accepted,
        p_reason: command.reason,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error ? failureOf(error) : confirmationOf(data);
    },
  };
}
