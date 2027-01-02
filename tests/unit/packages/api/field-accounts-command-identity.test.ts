import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { administrator, rpcFetch } from "./admin/organization-funds-fixture";

type Service = ReturnType<typeof createFieldAccountOperationsService>;

type Command = (
  service: Service,
  commandId: string,
) => Promise<{ readonly outcome: string }>;

const TODAY = "2026-12-29";

const REVIEWED = "0".repeat(64);

const SOURCES = path.resolve(
  import.meta.dirname,
  "../../../../packages/api/src/field-accounts",
);

function commandsSent() {
  const sent: { name: string; commandId: unknown }[] = [];

  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": administrator.tenantId,
        "x-asym-assignment": administrator.assignmentId,
      },
      fetch: rpcFetch(administrator, async (name, args: JsonObject) => {
        sent.push({ name, commandId: args.p_command_id });

        return { data: { outcome: "not_found" }, error: null };
      }),
    },
  });

  return {
    sent,
    service: createFieldAccountOperationsService(
      { tenantId: administrator.tenantId, correlationId: randomUUID() },
      database,
    ),
  };
}

const COMMANDS: [string, string, Command][] = [
  [
    "create a support assignment",
    "create_field_support_assignment",
    (service, commandId) =>
      service.createSupportAssignment({
        legalEntityId: randomUUID(),
        label: "North Field",
        currency: "usd",
        currencyVersion: 0,
        confirmCurrency: true,
        commandId,
      }),
  ],
  [
    "add a person",
    "save_field_support_person",
    (service, commandId) =>
      service.saveSupportPerson({
        action: "add",
        supportAssignmentId: randomUUID(),
        workerId: randomUUID(),
        associate: true,
        giveAccess: true,
        commandId,
      }),
  ],
  [
    "end a person's association",
    "save_field_support_person",
    (service, commandId) =>
      service.saveSupportPerson({
        action: "end_association",
        supportAssignmentId: randomUUID(),
        participantId: randomUUID(),
        reason: "no_longer_takes_part",
        commandId,
      }),
  ],
  [
    "withdraw a person's access",
    "save_field_support_person",
    (service, commandId) =>
      service.saveSupportPerson({
        action: "withdraw_access",
        supportAssignmentId: randomUUID(),
        membershipId: randomUUID(),
        grantVersion: randomUUID(),
        commandId,
      }),
  ],
  [
    "set support sources",
    "set_field_support_source",
    (service, commandId) =>
      service.setSupportSources({
        legalEntityId: randomUUID(),
        supportAssignmentId: randomUUID(),
        sources: [{ kind: "fund", id: randomUUID(), version: 0 }],
        commandId,
      }),
  ],
  [
    "save the publication",
    "save_field_account_publication",
    (service, commandId) =>
      service.savePublication({
        legalEntityId: randomUUID(),
        expectedVersion: 0,
        profile: "activity_only",
        commandId,
      }),
  ],
  [
    "turn the expense program on",
    "save_expense_program",
    (service, commandId) =>
      service.saveExpenseProgram({
        legalEntityId: randomUUID(),
        state: "on",
        expectedVersion: 0,
        startsOn: TODAY,
        expectedTimeZone: "UTC",
        expectedCurrency: "usd",
        reviewerId: randomUUID(),
        commandId,
      }),
  ],
  [
    "turn the expense program off",
    "save_expense_program",
    (service, commandId) =>
      service.saveExpenseProgram({
        legalEntityId: randomUUID(),
        state: "off",
        expectedVersion: 1,
        commandId,
      }),
  ],
  [
    "save an expense",
    "save_expense_claim",
    (service, commandId) =>
      service.saveOwnExpense({
        supportAssignmentId: randomUUID(),
        expectedVersion: 0,
        incurredOn: TODAY,
        merchant: "Corner Hardware",
        businessPurpose: "Tools for the clinic roof",
        currency: "usd",
        amountMinor: 13_742,
        paidByClaimant: true,
        commandId,
      }),
  ],
  [
    "send an expense",
    "submit_expense_claim",
    (service, commandId) =>
      service.sendOwnExpense({
        claimId: randomUUID(),
        expectedVersion: 1,
        commandId,
      }),
  ],
  [
    "put an expense away",
    "close_expense_draft",
    (service, commandId) =>
      service.putAwayOwnExpense({
        claimId: randomUUID(),
        expectedVersion: 1,
        commandId,
      }),
  ],
  [
    "approve an expense",
    "decide_expense_claim",
    (service, commandId) =>
      service.decideExpense({
        submissionId: randomUUID(),
        disposition: "approved",
        commandId,
      }),
  ],
  [
    "reject an expense",
    "decide_expense_claim",
    (service, commandId) =>
      service.decideExpense({
        submissionId: randomUUID(),
        disposition: "rejected",
        note: "This was a personal purchase",
        commandId,
      }),
  ],
  [
    "record what the organization's card paid of an expense",
    "record_expense_card_payment",
    (service, commandId) =>
      service.disputeExpensePayer({
        submissionId: randomUUID(),
        claimId: randomUUID(),
        version: 1,
        paidBy: "organization_card",
        status: "posted",
        currency: "usd",
        amountMinor: 3601,
        commandId,
      }),
  ],
  [
    "prepare a reimbursement package",
    "prepare_reimbursement_package",
    (service, commandId) =>
      service.prepareReimbursementPackage({
        legalEntityId: randomUUID(),
        amountIds: [randomUUID()],
        commandId,
      }),
  ],
  [
    "release a reimbursement package",
    "release_reimbursement_package",
    (service, commandId) =>
      service.releaseReimbursementPackage({
        packageId: randomUUID(),
        handedTo: "Payroll office",
        method: "sent_file",
        handedOn: TODAY,
        reference: null,
        commandId,
      }),
  ],
  [
    "record a payment",
    "record_reimbursement_payment",
    (service, commandId) =>
      service.recordReimbursementPayment({
        kind: "payment",
        amounts: [{ amountId: randomUUID(), amountMinor: 13_742 }],
        overpaidMinor: 0,
        happenedOn: TODAY,
        reference: "Transfer 4471",
        commandId,
      }),
  ],
  [
    "record a returned payment",
    "record_reimbursement_payment",
    (service, commandId) =>
      service.recordReimbursementPayment({
        kind: "return",
        recordId: randomUUID(),
        amounts: [{ amountId: randomUUID(), amountMinor: 13_742 }],
        happenedOn: TODAY,
        reference: "Returned 4471",
        commandId,
      }),
  ],
  [
    "correct a payment record",
    "record_reimbursement_payment",
    (service, commandId) =>
      service.recordReimbursementPayment({
        kind: "correction",
        recordId: randomUUID(),
        commandId,
      }),
  ],
  [
    "choose who gets updates",
    "save_field_support_updates",
    (service, commandId) =>
      service.saveSupportUpdates({
        supportAssignmentId: randomUUID(),
        membershipId: randomUUID(),
        expectedVersion: 0,
        updates: {
          gift: { inApp: true, email: false },
          giftReversal: { inApp: true, email: false },
        },
        commandId,
      }),
  ],
  [
    "choose how often a cycle closes",
    "choose_field_account_cadence",
    (service, commandId) =>
      service.chooseSupportCadence({
        cadence: "biweekly",
        expectedVersion: 0,
        commandId,
      }),
  ],
  [
    "close a cycle",
    "close_field_account_cycle",
    (service, commandId) =>
      service.closeSupportCycle({
        legalEntityId: randomUUID(),
        currency: "usd",
        number: 1,
        reviewedSha256: REVIEWED,
        commandId,
      }),
  ],
  [
    "start the reviewed cohort",
    "start_field_accounts",
    (service, commandId) =>
      service.startFieldAccounts({
        legalEntityId: randomUUID(),
        currency: "usd",
        readinessId: randomUUID(),
        readinessSha256: REVIEWED,
        commandId,
      }),
  ],
  [
    "recover a start receipt",
    "read_field_account_start",
    (service, commandId) =>
      service.readFieldAccountStart({
        legalEntityId: randomUUID(),
        currency: "usd",
        commandId,
      }),
  ],
  [
    "correct an opening",
    "correct_field_account_opening",
    (service, commandId) =>
      service.correctOpening({
        legalEntityId: randomUUID(),
        currency: "usd",
        giftId: randomUUID(),
        reviewedSha256: REVIEWED,
        commandId,
      }),
  ],
  [
    "save the first start review",
    "prepare_field_account_readiness",
    (service, commandId) =>
      service.prepareReadiness({
        legalEntityId: randomUUID(),
        currency: "usd",
        manifestId: randomUUID(),
        shadowId: randomUUID(),
        expectedVersion: 0,
        commandId,
      }),
  ],
  [
    "add a missing gift to its accounts",
    "repair_field_account_integrity_case",
    (service, commandId) =>
      service.repairIntegrityCase({
        caseId: randomUUID(),
        expectedVersion: 1,
        commandId,
      }),
  ],
];

describe("AL-1142 a Field Accounts command ID is any ID Core's database can store", () => {
  it.each(COMMANDS)(
    "sends an ID without RFC 4122 version bits unchanged to %s",
    async (_label, name, run) => {
      const { sent, service } = commandsSent();
      const commandId = "00000000-0000-0000-0000-000000000001";

      await expect(run(service, commandId)).resolves.toEqual({
        outcome: "not_permitted_or_not_found",
      });
      expect(sent).toEqual([{ name, commandId }]);
    },
  );

  it.each(COMMANDS)(
    "refuses an ID the database cannot store before any call to %s",
    async (_label, _name, run) => {
      const { sent, service } = commandsSent();

      for (const commandId of [
        "",
        "command-1",
        "00000000-0000-0000-0000-00000000000",
        "00000000-0000-0000-0000-0000000000011",
        "g0000000-0000-0000-0000-000000000001",
      ]) {
        await expect(
          run(service, commandId),
          JSON.stringify(commandId),
        ).resolves.toEqual({ outcome: "invalid" });
      }

      expect(sent).toEqual([]);
    },
  );

  it("has no ID check that refuses what the database can store", () => {
    const files = readdirSync(SOURCES, { recursive: true, encoding: "utf-8" });

    expect(
      files.filter(
        (file) =>
          file.endsWith(".ts") &&
          readFileSync(path.join(SOURCES, file), "utf-8").includes("z.uuid("),
      ),
    ).toEqual([]);
  });
});
