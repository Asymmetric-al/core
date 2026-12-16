import { z } from "zod";

import { CONTRIBUTION_ACTION_TYPES } from "./types";
import type { ContributionActionType } from "./types";
import { ApiHttpError } from "../../shared/http-errors";
import { isRecord, isText } from "../../shared/json-coerce";

const receiptId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const currentReceiptSelection = z.object({
  adjustmentId: receiptId,
  choice: z.enum(["email", "pdf"]),
});

export type ContributionCommandExtras = Record<string, unknown>;

interface ContributionCommandBase {
  extras: ContributionCommandExtras;
}

export interface ResendReceiptCommand extends ContributionCommandBase {
  currentReceipt?: z.infer<typeof currentReceiptSelection>;
  resendOf?: string;
  expectedFactsVersion?: number;
  copy?: boolean;
  type: "resend_receipt";
  stagedGiftId?: string;
}

export interface ApproveStagedGiftCommand extends ContributionCommandBase {
  type: "approve_staged_gift";
  stagedGiftId?: string;
}

export interface RefundCommand extends ContributionCommandBase {
  type: "refund";
  amount?: number;
}

export interface DonorRelinkCommand extends ContributionCommandBase {
  type: "donor_relink";
  donorId?: string;
}

export interface AmountCorrectionCommand extends ContributionCommandBase {
  type: "amount_correction";
  amount?: number;
  receiptDelivery?: Record<string, unknown>;
}

export interface FundOrDesignationCorrectionCommand extends ContributionCommandBase {
  type: "designation_correction" | "fund_correction";
  fundId?: string;
}

export interface AllocationCorrectionCommand extends ContributionCommandBase {
  type: "allocation_correction";
  designationLines?: unknown[];
  fundId?: string;
  missionaryId?: string;
}

export interface ReceiptOrStatementCorrectionCommand extends ContributionCommandBase {
  type: "receipt_correction" | "statement_correction";
}

export interface PaymentStateCorrectionCommand extends ContributionCommandBase {
  type: "payment_state_correction";
  status?: string;
}

export type ContributionCommand =
  | ResendReceiptCommand
  | ApproveStagedGiftCommand
  | RefundCommand
  | DonorRelinkCommand
  | AmountCorrectionCommand
  | FundOrDesignationCorrectionCommand
  | AllocationCorrectionCommand
  | ReceiptOrStatementCorrectionCommand
  | PaymentStateCorrectionCommand;

const CONTRIBUTION_ACTION_TYPE_SET = new Set<string>(CONTRIBUTION_ACTION_TYPES);

function isContributionActionType(
  value: string,
): value is ContributionActionType {
  return CONTRIBUTION_ACTION_TYPE_SET.has(value);
}

function unsupportedAction(actionType: string) {
  return new ApiHttpError(
    400,
    `Unsupported contribution action: ${actionType}`,
  );
}

function optionalStringField(payload: ContributionCommandExtras, key: string) {
  const value = payload[key];

  return isText(value) ? value : undefined;
}

function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

function optionalAmount({ amount }: ContributionCommandExtras) {
  return isNumber(amount) ? amount : undefined;
}

function createNullPrototypeBag() {
  const bag: ContributionCommandExtras = {};
  Object.setPrototypeOf(bag, null);

  return bag;
}

function assignOwnProperty(
  target: ContributionCommandExtras,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    writable: true,
    value,
  });
}

function extrasFromPayload(
  payload: ContributionCommandExtras,
  represented: ReadonlySet<string>,
): ContributionCommandExtras {
  const extras = createNullPrototypeBag();

  for (const [key, value] of Object.entries(payload)) {
    if (!represented.has(key)) {
      assignOwnProperty(extras, key, value);
    }
  }

  return extras;
}

function representedKeys(entries: [string, unknown][]): Set<string> {
  const keys = new Set<string>();

  for (const [key, value] of entries) {
    if (value !== undefined) {
      keys.add(key);
    }
  }

  return keys;
}

/**
 * Parse HTTP/JSON bags into a Contribution command.
 * Does not trim or 400 on empty strings — execute still owns that after permissions.
 * Unknown keys and untyped known-key values round-trip through extras.
 */
export function parseContributionCommand(
  actionType: string,
  payload?: ContributionCommandExtras,
): ContributionCommand {
  if (!isContributionActionType(actionType)) {
    throw unsupportedAction(actionType);
  }

  const bag = payload ?? {};

  switch (actionType) {
    case "resend_receipt": {
      const rawResendOf = bag.resendOf;
      const expectedFactsVersion = bag.expectedFactsVersion;
      const copy = bag.copy;

      if (
        expectedFactsVersion !== undefined &&
        (typeof expectedFactsVersion !== "number" ||
          !Number.isSafeInteger(expectedFactsVersion) ||
          expectedFactsVersion < 1 ||
          expectedFactsVersion > 999_999_999)
      ) {
        throw new ApiHttpError(400, "Invalid receipt version.");
      }

      let resendOf: string | undefined;

      if (rawResendOf !== undefined) {
        const parsed = receiptId.safeParse(rawResendOf);

        if (!parsed.success) {
          throw new ApiHttpError(400, "Invalid receipt delivery id.");
        }

        resendOf = parsed.data.toLowerCase();
      }

      if (
        copy !== undefined &&
        (typeof copy !== "boolean" ||
          !resendOf ||
          expectedFactsVersion === undefined)
      ) {
        throw new ApiHttpError(400, "Invalid receipt copy choice.");
      }

      let currentReceipt: ResendReceiptCommand["currentReceipt"];

      if (bag.currentReceipt !== undefined) {
        const parsed = currentReceiptSelection.safeParse(bag.currentReceipt);

        if (!parsed.success) {
          throw new ApiHttpError(400, "Invalid current receipt selection.");
        }

        currentReceipt = parsed.data;
      }

      const stagedGiftId = optionalStringField(bag, "stagedGiftId");

      return {
        type: actionType,
        ...(resendOf && { resendOf }),
        ...(expectedFactsVersion !== undefined && { expectedFactsVersion }),
        ...(copy !== undefined && { copy }),
        ...(currentReceipt && { currentReceipt }),
        stagedGiftId,
        extras: extrasFromPayload(
          bag,
          representedKeys([
            ["stagedGiftId", stagedGiftId],
            ["resendOf", resendOf],
            ["expectedFactsVersion", expectedFactsVersion],
            ["copy", copy],
            ["currentReceipt", currentReceipt],
          ]),
        ),
      };
    }

    case "approve_staged_gift": {
      const stagedGiftId = optionalStringField(bag, "stagedGiftId");

      return {
        type: actionType,
        stagedGiftId,
        extras: extrasFromPayload(
          bag,
          representedKeys([["stagedGiftId", stagedGiftId]]),
        ),
      };
    }

    case "refund": {
      const amount = optionalAmount(bag);

      return {
        type: actionType,
        amount,
        extras: extrasFromPayload(bag, representedKeys([["amount", amount]])),
      };
    }

    case "donor_relink": {
      const donorId = optionalStringField(bag, "donorId");

      return {
        type: actionType,
        donorId,
        extras: extrasFromPayload(bag, representedKeys([["donorId", donorId]])),
      };
    }

    case "amount_correction": {
      const amount = optionalAmount(bag);
      const rawDelivery = bag.receiptDelivery;
      const receiptDelivery = isRecord(rawDelivery) ? rawDelivery : undefined;

      return {
        type: actionType,
        amount,
        receiptDelivery,
        extras: extrasFromPayload(
          bag,
          representedKeys([
            ["amount", amount],
            ["receiptDelivery", receiptDelivery],
          ]),
        ),
      };
    }

    case "designation_correction":
    case "fund_correction": {
      const fundId = optionalStringField(bag, "fundId");

      return {
        type: actionType,
        fundId,
        extras: extrasFromPayload(bag, representedKeys([["fundId", fundId]])),
      };
    }

    case "allocation_correction": {
      const rawLines = bag.designationLines;

      const designationLines: unknown[] | undefined = Array.isArray(rawLines)
        ? rawLines
        : undefined;

      const fundId = optionalStringField(bag, "fundId");
      const missionaryId = optionalStringField(bag, "missionaryId");

      return {
        type: actionType,
        designationLines,
        fundId,
        missionaryId,
        extras: extrasFromPayload(
          bag,
          representedKeys([
            ["designationLines", designationLines],
            ["fundId", fundId],
            ["missionaryId", missionaryId],
          ]),
        ),
      };
    }

    case "receipt_correction":
    case "statement_correction": {
      return {
        type: actionType,
        extras: extrasFromPayload(bag, new Set()),
      };
    }

    case "payment_state_correction": {
      const status = optionalStringField(bag, "status");

      return {
        type: actionType,
        status,
        extras: extrasFromPayload(bag, representedKeys([["status", status]])),
      };
    }

    default: {
      throw unsupportedAction(actionType satisfies never);
    }
  }
}

function overlayDefined(
  extras: ContributionCommandExtras,
  fields: ContributionCommandExtras,
) {
  const payload = createNullPrototypeBag();

  for (const [key, value] of Object.entries(extras)) {
    assignOwnProperty(payload, key, value);
  }

  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      assignOwnProperty(payload, key, value);
    }
  }

  return payload;
}

/**
 * Serialize a Contribution command back to the JSON bag used by fingerprints,
 * correction-request storage, and operations adapters.
 */
export function serializeContributionCommand(command: ContributionCommand) {
  switch (command.type) {
    case "resend_receipt": {
      return overlayDefined(command.extras, {
        stagedGiftId: command.stagedGiftId,
        resendOf: command.resendOf,
        expectedFactsVersion: command.expectedFactsVersion,
        copy: command.copy,
        currentReceipt: command.currentReceipt,
      });
    }

    case "approve_staged_gift": {
      return overlayDefined(command.extras, {
        stagedGiftId: command.stagedGiftId,
      });
    }

    case "receipt_correction":
    case "statement_correction": {
      return overlayDefined(command.extras, {});
    }

    case "refund": {
      return overlayDefined(command.extras, { amount: command.amount });
    }

    case "donor_relink": {
      return overlayDefined(command.extras, { donorId: command.donorId });
    }

    case "amount_correction": {
      return overlayDefined(command.extras, {
        amount: command.amount,
        receiptDelivery: command.receiptDelivery,
      });
    }

    case "designation_correction":
    case "fund_correction": {
      return overlayDefined(command.extras, { fundId: command.fundId });
    }

    case "allocation_correction": {
      return overlayDefined(command.extras, {
        designationLines: command.designationLines,
        fundId: command.fundId,
        missionaryId: command.missionaryId,
      });
    }

    case "payment_state_correction": {
      return overlayDefined(command.extras, { status: command.status });
    }

    default: {
      const exhaustive: never = command;

      return exhaustive;
    }
  }
}

export function withCommandPayload(
  command: ContributionCommand,
  payload: ContributionCommandExtras,
): ContributionCommand {
  return parseContributionCommand(command.type, payload);
}
