import { z } from "zod";

import {
  NOT_FOUND,
  isRefused,
  recordSchema,
  text,
  writtenOf,
} from "../expenses/claim-operations";
import { staleRow } from "../expenses/claim-rows";
import { missingRow } from "../support-assignment-rows";
import {
  PACKAGE_AMOUNTS_LIMIT,
  REIMBURSEMENT_TEXT_LIMIT,
  handoffMethodSchema,
  reimbursementSectionSchema,
} from "./answer";
import {
  packageSaveRow,
  paymentSaveRow,
  reimbursementPackagesRow,
  reimbursementsRow,
} from "./rows";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  NotFound,
  NotWritten,
  Unavailable,
} from "../expenses/claim-operations";
import type {
  ReimbursementPackagesAnswer,
  ReimbursementsAnswer,
} from "./answer";

export type ReimbursementsResult =
  | { readonly outcome: "found"; readonly answer: ReimbursementsAnswer }
  | NotFound
  | Unavailable;

export type ReimbursementPackagesResult =
  | { readonly outcome: "found"; readonly answer: ReimbursementPackagesAnswer }
  | { readonly outcome: "stale" }
  | NotFound
  | Unavailable;

export type PackageSaveResult =
  | Readonly<z.infer<typeof packageSaveRow>>
  | NotWritten;

export type PaymentSaveResult =
  | Readonly<z.infer<typeof paymentSaveRow>>
  | NotWritten;

const amountsPageSchema = z.union([
  z.strictObject({
    section: reimbursementSectionSchema,
    before: z.guid().optional(),
  }),
  z.strictObject({ with: z.guid() }),
]);

const packagesPageSchema = z.union([
  z.strictObject({ before: z.guid().optional() }),
  z.strictObject({ packageId: z.guid() }),
]);

const identitiesSchema = z.array(z.guid()).min(1);

const line = text(REIMBURSEMENT_TEXT_LIMIT);

const packageSchema = z.strictObject({ commandId: z.guid() });

const releaseSchema = z.strictObject({
  handedTo: line,
  method: handoffMethodSchema,
  handedOn: z.iso.date(),
  reference: line.nullable(),
  commandId: z.guid(),
});

const paymentScopeSchema = z.object({
  recordId: z.guid().optional(),
  amounts: z.array(z.object({ amountId: z.guid() })).optional(),
});

const paidAmountsSchema = z
  .array(
    z.strictObject({ amountId: z.guid(), amountMinor: z.int().positive() }),
  )
  .min(1)
  .max(PACKAGE_AMOUNTS_LIMIT)
  .refine(
    (amounts) =>
      new Set(amounts.map(({ amountId }) => amountId.toLowerCase())).size ===
      amounts.length,
  );

const paymentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("payment"),
    amounts: paidAmountsSchema,
    overpaidMinor: z.int().nonnegative(),
    happenedOn: z.iso.date(),
    reference: line,
    commandId: z.guid(),
  }),
  z.strictObject({
    kind: z.literal("return"),
    recordId: z.guid(),
    amounts: paidAmountsSchema,
    happenedOn: z.iso.date(),
    reference: line,
    commandId: z.guid(),
  }),
  z.strictObject({
    kind: z.literal("correction"),
    recordId: z.guid(),
    commandId: z.guid(),
  }),
]);

const paidAmounts = (amounts: z.infer<typeof paidAmountsSchema>) =>
  amounts.map(({ amountId, amountMinor }) => ({
    amount_id: amountId,
    amount_minor: amountMinor,
  }));

export function reimbursementOperations(
  context: { readonly tenantId: string; readonly correlationId: string },
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async listReimbursements(input: Json): Promise<ReimbursementsResult> {
      const page = amountsPageSchema.safeParse(input);

      if (!page.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_reimbursements", {
        p_tenant_id: context.tenantId,
        p_section: "section" in page.data ? page.data.section : null,
        p_before: "section" in page.data ? (page.data.before ?? null) : null,
        p_with_amount_id: "with" in page.data ? page.data.with : null,
      });

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const row = reimbursementsRow.safeParse(data);

      return row.success
        ? { outcome: "found", answer: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async listReimbursementPackages(
      input: Json,
    ): Promise<ReimbursementPackagesResult> {
      const page = packagesPageSchema.safeParse(input);

      if (!page.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc(
        "read_reimbursement_packages",
        {
          p_tenant_id: context.tenantId,
          p_package_id: "packageId" in page.data ? page.data.packageId : null,
          p_before: "before" in page.data ? (page.data.before ?? null) : null,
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

      if (staleRow.safeParse(data).success) {
        return { outcome: "stale" };
      }

      const row = reimbursementPackagesRow.safeParse(data);

      return row.success
        ? { outcome: "found", answer: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async prepareReimbursementPackage(input: Json): Promise<PackageSaveResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { legalEntityId, amountIds, ...rest } = body.data;
      const entity = z.guid().safeParse(legalEntityId);
      const amounts = identitiesSchema.safeParse(amountIds);

      if (!entity.success || !amounts.success) {
        return NOT_FOUND;
      }

      const command = packageSchema.safeParse(rest);

      if (
        !command.success ||
        amounts.data.length > PACKAGE_AMOUNTS_LIMIT ||
        new Set(amounts.data.map((id) => id.toLowerCase())).size !==
          amounts.data.length
      ) {
        return { outcome: "invalid" };
      }

      return writtenOf(
        await database.rpc("prepare_reimbursement_package", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: entity.data,
          p_obligation_ids: amounts.data,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        }),
        packageSaveRow,
      );
    },

    async releaseReimbursementPackage(input: Json): Promise<PackageSaveResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { packageId, ...rest } = body.data;
      const prepared = z.guid().safeParse(packageId);

      if (!prepared.success) {
        return NOT_FOUND;
      }

      const command = releaseSchema.safeParse(rest);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      return writtenOf(
        await database.rpc("release_reimbursement_package", {
          p_tenant_id: context.tenantId,
          p_package_id: prepared.data,
          p_handed_to: command.data.handedTo,
          p_method: command.data.method,
          p_handed_on: command.data.handedOn,
          p_reference: command.data.reference,
          p_command_id: command.data.commandId,
          p_correlation_id: context.correlationId,
        }),
        packageSaveRow,
      );
    },

    async recordReimbursementPayment(input: Json): Promise<PaymentSaveResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      if (!paymentScopeSchema.safeParse(body.data).success) {
        return NOT_FOUND;
      }

      const command = paymentSchema.safeParse(body.data);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { data } = command;

      return writtenOf(
        await database.rpc("record_reimbursement_payment", {
          p_tenant_id: context.tenantId,
          p_kind: data.kind,
          p_record_id: data.kind === "payment" ? null : data.recordId,
          p_amounts:
            data.kind === "correction" ? null : paidAmounts(data.amounts),
          p_overpaid_minor: data.kind === "payment" ? data.overpaidMinor : null,
          p_happened_on: data.kind === "correction" ? null : data.happenedOn,
          p_reference: data.kind === "correction" ? null : data.reference,
          p_command_id: data.commandId,
          p_correlation_id: context.correlationId,
        }),
        paymentSaveRow,
      );
    },
  };
}
