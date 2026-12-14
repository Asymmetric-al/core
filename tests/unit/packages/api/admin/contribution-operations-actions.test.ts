import { describe, expect, it, vi } from "vitest";

import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { executeContributionActionFromBag as executeContributionAction } from "./contribution-operations-test-helpers";

const APPROVAL_SUPPRESSED_POLICY = resolveCorrectionApprovalPolicy({
  ownership_mode: "no_approval_required",
  suppressed_gates: [],
  stronger_approval_categories: [],
});

function makeCanonicalContribution(stagedGiftId = "staged_1") {
  return {
    id: "donation_1",
    tenantId: "tenant_1",
    stagedGift: { id: stagedGiftId },
  };
}

describe("contribution operations action executor", () => {
  it("rejects high-risk actions without reason and confirmation", async () => {
    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: ["finance:manage_contributions"],
        actorCapabilities: ["contributions.apply_corrections"],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "donor_relink",
        payload: { donorId: "donor_2" },
        approvalPolicy: APPROVAL_SUPPRESSED_POLICY,
        dependencies: {},
      }),
    ).rejects.toThrow("reason");
  });

  it("executes receipt resend through the shared contract and writes audit", async () => {
    const sendReceipt = vi.fn().mockResolvedValue({
      status: "sent",
      sendLogId: "send_1",
    });

    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi
      .fn()
      .mockResolvedValue(makeCanonicalContribution());

    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.manage_receipts"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "resend_receipt",
      payload: { stagedGiftId: " staged_1 " },
      dependencies: {
        sendReceipt,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(sendReceipt).toHaveBeenCalledWith({
      tenantId: "tenant_1",
      contributionId: "donation_1",
      stagedGiftId: "staged_1",
    });
    expect(appendAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        contributionId: "donation_1",
        actionType: "resend_receipt",
        sourceSurface: "donor_crm_record",
      }),
    );
    expect(result.auditEventId).toBe("audit_1");
    expect(result.canonicalContribution.id).toBe("donation_1");
    expect(result.providerOutcome).toEqual({
      provider: "resend",
      status: "sent",
      referenceId: "send_1",
    });
  });

  it("passes contribution identity to staged gift approval adapters", async () => {
    const approveStagedGift = vi.fn().mockResolvedValue(undefined);
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi
      .fn()
      .mockResolvedValue(makeCanonicalContribution());

    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.apply_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "approve_staged_gift",
      reason: "Reviewed staging failure",
      payload: { stagedGiftId: " staged_1 " },
      dependencies: {
        approveStagedGift,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(approveStagedGift).toHaveBeenCalledWith({
      tenantId: "tenant_1",
      contributionId: "donation_1",
      stagedGiftId: "staged_1",
      actorProfileId: "profile_1",
      note: "Reviewed staging failure",
    });
    expect(result.auditEventId).toBe("audit_1");
  });

  it("normalizes top-level staged gift IDs before calling staged adapters", async () => {
    const approveStagedGift = vi.fn().mockResolvedValue(undefined);
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi
      .fn()
      .mockResolvedValue(makeCanonicalContribution());

    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.apply_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      stagedGiftId: " staged_1 ",
      actionType: "approve_staged_gift",
      reason: "Reviewed staging failure",
      payload: {},
      dependencies: {
        approveStagedGift,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(approveStagedGift).toHaveBeenCalledWith(
      expect.objectContaining({
        contributionId: "donation_1",
        stagedGiftId: "staged_1",
      }),
    );
    expect(appendAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        stagedGiftId: "staged_1",
      }),
    );
  });

  it("rejects a stale expectedRevision before resending a receipt", async () => {
    const sendReceipt = vi.fn();
    const appendAuditEvent = vi.fn();

    const loadContributionDetail = vi.fn().mockResolvedValue({
      ...makeCanonicalContribution(),
      revision: "rev-current",
    });

    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.manage_receipts"],
        sourceSurface: "donor_crm_record",
        contributionId: "donation_1",
        actionType: "resend_receipt",
        expectedRevision: "rev-stale",
        payload: { stagedGiftId: "staged_1" },
        dependencies: {
          sendReceipt,
          appendAuditEvent,
          loadContributionDetail,
        },
      }),
    ).rejects.toThrow(/changed since you loaded it/i);
    expect(sendReceipt).not.toHaveBeenCalled();
    expect(appendAuditEvent).not.toHaveBeenCalled();
  });

  it("rejects a stale expectedRevision before approving a staged gift", async () => {
    const approveStagedGift = vi.fn();
    const appendAuditEvent = vi.fn();

    const loadContributionDetail = vi.fn().mockResolvedValue({
      ...makeCanonicalContribution(),
      revision: "rev-current",
    });

    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.apply_corrections"],
        sourceSurface: "donor_crm_record",
        contributionId: "donation_1",
        actionType: "approve_staged_gift",
        reason: "Reviewed staging failure",
        expectedRevision: "rev-stale",
        payload: { stagedGiftId: "staged_1" },
        dependencies: {
          approveStagedGift,
          appendAuditEvent,
          loadContributionDetail,
        },
      }),
    ).rejects.toThrow(/changed since you loaded it/i);
    expect(approveStagedGift).not.toHaveBeenCalled();
    expect(appendAuditEvent).not.toHaveBeenCalled();
  });

  it("executes staged-gift actions when expectedRevision matches the canonical revision", async () => {
    const sendReceipt = vi.fn().mockResolvedValue({
      status: "sent",
      sendLogId: "send_1",
    });

    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      ...makeCanonicalContribution(),
      revision: "rev-current",
    });

    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.manage_receipts"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "resend_receipt",
      expectedRevision: "rev-current",
      payload: { stagedGiftId: "staged_1" },
      dependencies: {
        sendReceipt,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(sendReceipt).toHaveBeenCalledOnce();
    expect(result.auditEventId).toBe("audit_1");
  });

  it("skips the revision gate when the canonical loader exposes no revision", async () => {
    // Fail-open by design: alternate canonical loaders may not compute a
    // revision fingerprint. The production Supabase read model always does.
    const sendReceipt = vi.fn().mockResolvedValue({
      status: "sent",
      sendLogId: "send_1",
    });

    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi
      .fn()
      .mockResolvedValue(makeCanonicalContribution());

    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.manage_receipts"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "resend_receipt",
      expectedRevision: "rev-anything",
      payload: { stagedGiftId: "staged_1" },
      dependencies: {
        sendReceipt,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(sendReceipt).toHaveBeenCalledOnce();
    expect(result.auditEventId).toBe("audit_1");
  });

  it.each([
    {
      status: "unknown",
      message:
        "The earlier send of this receipt ended without an answer from the provider, so whether it reached the donor is not known. This action sent nothing; check the email send log for this gift.",
    },
    {
      status: "in_progress",
      message:
        "This receipt is being sent now, so this action sent nothing. Reload to see whether it went out.",
    },
    {
      status: "bounced",
      message:
        "This receipt bounced or was reported as spam, so this action sent nothing. Check the email send log for this gift.",
    },
  ])(
    "AL-2681 P3 Q1: a receipt answered $status is refused 409 with what happened, and writes no audit",
    async ({ status, message }) => {
      const sendReceipt = vi
        .fn()
        .mockResolvedValue({ status, sendLogId: "send_1" });

      const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

      const loadContributionDetail = vi
        .fn()
        .mockResolvedValue(makeCanonicalContribution());

      await expect(
        executeContributionAction({
          tenantId: "tenant_1",
          actorProfileId: "profile_1",
          actorPermissions: [],
          actorCapabilities: ["contributions.manage_receipts"],
          sourceSurface: "contribution_hub",
          contributionId: "donation_1",
          actionType: "resend_receipt",
          payload: { stagedGiftId: "staged_1" },
          dependencies: {
            sendReceipt,
            appendAuditEvent,
            loadContributionDetail,
          },
        }),
      ).rejects.toMatchObject({ status: 409, message });
      expect(sendReceipt).toHaveBeenCalledOnce();
      expect(appendAuditEvent).not.toHaveBeenCalled();
    },
  );

  it("AL-2681 P3 Q1: a receipt already sent is answered already_sent, audited, and nothing is sent again", async () => {
    const sendReceipt = vi
      .fn()
      .mockResolvedValue({ status: "already_sent", sendLogId: "send_1" });

    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi
      .fn()
      .mockResolvedValue(makeCanonicalContribution());

    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.manage_receipts"],
      sourceSurface: "contribution_hub",
      contributionId: "donation_1",
      actionType: "resend_receipt",
      payload: { stagedGiftId: "staged_1" },
      dependencies: { sendReceipt, appendAuditEvent, loadContributionDetail },
    });

    expect(result.providerOutcome).toEqual({
      provider: "resend",
      status: "already_sent",
      referenceId: "send_1",
    });
    expect(appendAuditEvent).toHaveBeenCalledOnce();
  });

  it.each([
    {
      actionType: "resend_receipt" as const,
      actorCapabilities: ["contributions.manage_receipts"],
      dependencies: {
        sendReceipt: vi.fn(),
        appendAuditEvent: vi.fn(),
      },
    },
    {
      actionType: "approve_staged_gift" as const,
      actorCapabilities: ["contributions.apply_corrections"],
      dependencies: {
        approveStagedGift: vi.fn(),
        appendAuditEvent: vi.fn(),
      },
      reason: "Reviewed staging failure",
    },
  ])(
    "rejects $actionType when the staged gift does not belong to the contribution",
    async ({
      actionType,
      actorCapabilities,
      dependencies,
      payload,
      reason,
    }) => {
      const loadContributionDetail = vi
        .fn()
        .mockResolvedValue(makeCanonicalContribution("staged_expected"));

      const actionDependencies = {
        ...dependencies,
        loadContributionDetail,
      };

      await expect(
        executeContributionAction({
          tenantId: "tenant_1",
          actorProfileId: "profile_1",
          actorPermissions: [],
          actorCapabilities,
          sourceSurface: "donor_crm_record",
          contributionId: "donation_1",
          actionType,
          reason,
          payload: payload ?? { stagedGiftId: "staged_other" },
          dependencies: actionDependencies,
        }),
      ).rejects.toThrow(/staged gift not found for contribution/i);

      expect(loadContributionDetail).toHaveBeenCalledWith({
        tenantId: "tenant_1",
        contributionId: "donation_1",
      });
      expect(actionDependencies.appendAuditEvent).not.toHaveBeenCalled();

      for (const adapterKey of ["sendReceipt", "approveStagedGift"] as const) {
        const adapter = (
          actionDependencies as Record<typeof adapterKey, unknown>
        )[adapterKey];

        if (adapter) {
          expect(adapter).not.toHaveBeenCalled();
        }
      }
    },
  );

  it("requires the receipt management capability for receipt resends", async () => {
    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.view_detail"],
        sourceSurface: "donor_crm_record",
        contributionId: "donation_1",
        actionType: "resend_receipt",
        payload: { stagedGiftId: "staged_1" },
        dependencies: {
          sendReceipt: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/manage_receipts/);
  });

  it("creates correction and audit records for donor relinking", async () => {
    const createCorrectionRecord = vi.fn().mockResolvedValue("correction_1");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const relinkDonor = vi.fn().mockResolvedValue({
      before: { donorId: "donor_old" },
      after: { donorId: "donor_new" },
    });

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
      donor: { id: "donor_new" },
    });

    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: ["finance:manage_contributions"],
      sourceSurface: "contribution_hub",
      contributionId: "donation_1",
      actionType: "donor_relink",
      reason: "Merged duplicate donor",
      confirmationToken: "confirm",
      expectedRevision: "rev_relink",
      payload: { donorId: " donor_new " },
      approvalPolicy: APPROVAL_SUPPRESSED_POLICY,
      dependencies: {
        createCorrectionRecord,
        appendAuditEvent,
        relinkDonor,
        loadContributionDetail,
      },
    });

    expect(relinkDonor).toHaveBeenCalledWith({
      tenantId: "tenant_1",
      contributionId: "donation_1",
      donorId: "donor_new",
      expectedRevision: "rev_relink",
      reason: "Merged duplicate donor",
      idempotencyKey: expect.stringMatching(
        /^contribution-action\/tenant_1\/donation_1\/donor_relink\/confirmation-[0-9a-f]{32}$/,
      ),
    });
    expect(createCorrectionRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        correctionType: "donor_relink",
        afterSummary: { donorId: "donor_new" },
        reason: "Merged duplicate donor",
      }),
    );
    expect(appendAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        afterSummary: { donorId: "donor_new" },
        correctionId: "correction_1",
        reason: "Merged duplicate donor",
      }),
    );
    expect(result.correctionId).toBe("correction_1");
    expect(result.auditEventId).toBe("audit_1");
  });

  it("executes donor relinks directly without filing a correction request under separation_of_duties and stronger-approval policies", async () => {
    for (const approvalPolicy of [
      resolveCorrectionApprovalPolicy(null),
      resolveCorrectionApprovalPolicy({
        ownership_mode: "separation_of_duties",
        suppressed_gates: [],
        stronger_approval_categories: ["donor_relink"],
      }),
    ]) {
      const relinkDonor = vi.fn().mockResolvedValue({
        before: { donorId: "donor_old" },
        after: { donorId: "donor_new" },
      });

      const createCorrectionRequest = vi.fn();
      const createCorrectionRecord = vi.fn().mockResolvedValue("correction_1");
      const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

      const loadContributionDetail = vi.fn().mockResolvedValue({
        id: "donation_1",
        donor: { id: "donor_new" },
      });

      const result = await executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.apply_corrections"],
        sourceSurface: "donor_crm_record",
        contributionId: "donation_1",
        actionType: "donor_relink",
        reason: "Merged duplicate donor",
        confirmationToken: "confirm",
        payload: { donorId: "donor_new" },
        approvalPolicy,
        dependencies: {
          relinkDonor,
          createCorrectionRequest,
          createCorrectionRecord,
          appendAuditEvent,
          loadContributionDetail,
        },
      });

      expect(relinkDonor).toHaveBeenCalledOnce();
      expect(createCorrectionRequest).not.toHaveBeenCalled();
      expect(createCorrectionRecord).toHaveBeenCalledOnce();
      expect(result.correctionId).toBe("correction_1");
      expect(result.correctionRequestId).toBeUndefined();
      expect(result.approvalStatus).not.toBe("pending_approval");
    }
  });

  it("refuses donor relink for request-only staff even under separation_of_duties", async () => {
    const relinkDonor = vi.fn();
    const createCorrectionRequest = vi.fn();

    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.request_corrections"],
        sourceSurface: "donor_crm_record",
        contributionId: "donation_1",
        actionType: "donor_relink",
        reason: "Merged duplicate donor",
        confirmationToken: "confirm",
        payload: { donorId: "donor_new" },
        approvalPolicy: resolveCorrectionApprovalPolicy(null),
        dependencies: {
          relinkDonor,
          createCorrectionRequest,
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/apply_corrections/);

    expect(relinkDonor).not.toHaveBeenCalled();
    expect(createCorrectionRequest).not.toHaveBeenCalled();
  });

  it("refuses legacy direct refund actions cleanly with 410 without filing a correction request under any policy", async () => {
    for (const approvalPolicy of [
      resolveCorrectionApprovalPolicy(null),
      APPROVAL_SUPPRESSED_POLICY,
    ]) {
      const createCorrectionRequest = vi.fn();
      const createCorrectionRecord = vi.fn();
      const appendAuditEvent = vi.fn();

      await expect(
        executeContributionAction({
          tenantId: "tenant_1",
          actorProfileId: "profile_1",
          actorPermissions: [],
          actorCapabilities: [
            "contributions.run_refunds",
            "contributions.request_corrections",
          ],
          sourceSurface: "contribution_hub",
          contributionId: "donation_1",
          actionType: "refund",
          reason: "Donor requested a refund",
          confirmationToken: "confirm",
          payload: { amount: 500 },
          approvalPolicy,
          dependencies: {
            createCorrectionRequest,
            createCorrectionRecord,
            appendAuditEvent,
            loadContributionDetail: vi.fn(),
          },
        }),
      ).rejects.toMatchObject({ status: 410 });

      expect(createCorrectionRequest).not.toHaveBeenCalled();
      expect(createCorrectionRecord).not.toHaveBeenCalled();
      expect(appendAuditEvent).not.toHaveBeenCalled();
    }
  });

  it("uses normalized donor IDs for direct fallback idempotency keys", async () => {
    const relinkDonor = vi.fn().mockResolvedValue({
      before: { donorId: "donor_old" },
      after: { donorId: "donor_new" },
    });

    const createCorrectionRecord = vi.fn().mockResolvedValue("correction_1");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
      donor: { id: "donor_new" },
    });

    const sharedDependencies = {
      relinkDonor,
      createCorrectionRecord,
      appendAuditEvent,
      loadContributionDetail,
    };

    const baseInput = {
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.apply_corrections"],
      sourceSurface: "contribution_hub" as const,
      contributionId: "donation_1",
      actionType: "donor_relink" as const,
      reason: "Merged duplicate donor",
      confirmationToken: "confirm",
      approvalPolicy: APPROVAL_SUPPRESSED_POLICY,
      dependencies: sharedDependencies,
    };

    await executeContributionAction({
      ...baseInput,
      payload: { donorId: " donor_new " },
    });
    await executeContributionAction({
      ...baseInput,
      payload: { donorId: "donor_new" },
    });
    await executeContributionAction({
      ...baseInput,
      payload: { donorId: "donor_other" },
    });

    const idempotencyKeys = relinkDonor.mock.calls.map(
      ([call]) => call.idempotencyKey,
    );

    expect(idempotencyKeys[0]).toMatch(
      /^contribution-action\/tenant_1\/donation_1\/donor_relink\/confirmation-[0-9a-f]{32}$/,
    );
    expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);
    expect(idempotencyKeys[2]).not.toBe(idempotencyKeys[0]);
  });

  it("applies amount corrections before writing correction and audit records", async () => {
    const applyCorrection = vi.fn().mockResolvedValue({
      before: { amount: 1000 },
      after: { amount: 1200 },
    });

    const createCorrectionRecord = vi.fn().mockResolvedValue("correction_1");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
      amount: { value: 1200 },
    });

    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: ["finance:manage_contributions"],
      sourceSurface: "contribution_hub",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Corrected imported check amount",
      confirmationToken: "confirm",
      payload: { amount: 1200 },
      approvalPolicy: APPROVAL_SUPPRESSED_POLICY,
      dependencies: {
        applyCorrection,
        createCorrectionRecord,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(applyCorrection).toHaveBeenCalledWith({
      actionType: "amount_correction",
      contributionId: "donation_1",
      payload: { amount: 1200 },
      tenantId: "tenant_1",
      reason: "Corrected imported check amount",
      actorProfileId: "profile_1",
      sourceSurface: "contribution_hub",
      expectedRevision: null,
      idempotencyKey: expect.stringMatching(
        /^correction\/tenant_1\/donation_1\/amount_correction\/confirmation-[0-9a-f]{32}$/,
      ),
    });
    expect(createCorrectionRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        beforeSummary: { amount: 1000 },
        afterSummary: { amount: 1200 },
        correctionType: "amount_correction",
        status: "applied",
      }),
    );
  });

  it("records correction and audit context when receipt delivery fails after correction", async () => {
    const receiptOutcome = {
      status: "failed" as const,
      reason:
        "The updated receipt email could not be sent. Check email send logs for provider details.",
      snapshotId: "snap-1",
      affectedFields: ["amount"],
      requested: { choice: "email" as const },
      confirmed: { choice: "email" as const },
    };

    const applyCorrection = vi.fn().mockResolvedValue({
      before: { amount: 1000 },
      after: { amount: 1200 },
      status: "applied",
      adjustmentId: "adj-1",
      idempotentReplay: false,
      receiptOutcome,
    });

    const createCorrectionRecord = vi.fn().mockResolvedValue("correction_1");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
      amount: { value: 1200 },
    });

    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: ["finance:manage_contributions"],
      sourceSurface: "contribution_hub",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Corrected imported check amount",
      confirmationToken: "confirm",
      payload: { amount: 1200 },
      approvalPolicy: APPROVAL_SUPPRESSED_POLICY,
      dependencies: {
        applyCorrection,
        createCorrectionRecord,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(createCorrectionRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        beforeSummary: { amount: 1000 },
        afterSummary: { amount: 1200 },
        correctionType: "amount_correction",
        status: "applied",
      }),
    );
    expect(appendAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        correctionId: "correction_1",
        downstreamEffects: expect.objectContaining({
          receiptOutcome: "failed",
          receiptAffectedFields: ["amount"],
          receiptSnapshotId: "snap-1",
          receiptDeliveryRequested: { choice: "email" },
          receiptDeliveryConfirmed: { choice: "email" },
        }),
      }),
    );
    expect(result.correctionId).toBe("correction_1");
    expect(result.auditEventId).toBe("audit_1");
    expect(result.receiptOutcome).toEqual(receiptOutcome);
  });

  it("normalizes and scopes direct correction fallback idempotency keys", async () => {
    const applyCorrection = vi.fn().mockResolvedValue({
      before: { amount: 1000 },
      after: { amount: 1200 },
    });

    const createCorrectionRecord = vi.fn().mockResolvedValue("correction_1");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
    });

    const sharedDependencies = {
      applyCorrection,
      createCorrectionRecord,
      appendAuditEvent,
      loadContributionDetail,
    };

    const baseInput = {
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.apply_corrections"],
      sourceSurface: "contribution_hub" as const,
      contributionId: "donation_1",
      actionType: "amount_correction" as const,
      reason: "Corrected imported check amount",
      approvalPolicy: APPROVAL_SUPPRESSED_POLICY,
      dependencies: sharedDependencies,
    };

    await executeContributionAction({
      ...baseInput,
      confirmationToken: " confirm ",
      payload: { amount: 1200 },
    });
    await executeContributionAction({
      ...baseInput,
      actorProfileId: "profile_2",
      confirmationToken: "confirm",
      expectedRevision: "rev_retry",
      payload: { amount: 1200 },
      reason: "Retry after ambiguous provider response",
      sourceSurface: "api",
    });
    await executeContributionAction({
      ...baseInput,
      confirmationToken: "confirm",
      payload: { amount: 1300 },
    });

    const idempotencyKeys = applyCorrection.mock.calls.map(
      ([call]) => call.idempotencyKey,
    );

    expect(idempotencyKeys[0]).toMatch(
      /^correction\/tenant_1\/donation_1\/amount_correction\/confirmation-[0-9a-f]{32}$/,
    );
    expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);
    expect(idempotencyKeys[2]).not.toBe(idempotencyKeys[0]);
  });

  it("requires an idempotency key before direct generic corrections", async () => {
    const applyCorrection = vi.fn();

    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.apply_corrections"],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "allocation_correction",
        reason: "Split between two funds",
        payload: { allocations: [{ fundId: "fund_2", amount: 500 }] },
        dependencies: {
          applyCorrection,
          createCorrectionRecord: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/idempotency key/);

    expect(applyCorrection).not.toHaveBeenCalled();
  });

  it("validates approved correction requests and applies the persisted payload", async () => {
    const validateApprovedCorrectionRequest = vi.fn().mockResolvedValue({
      payload: { amount: 1200 },
      reason: "Approved correction request",
    });

    const applyCorrection = vi.fn().mockResolvedValue({
      before: { amount: 1000 },
      after: { amount: 1200 },
    });

    const createCorrectionRecord = vi.fn().mockResolvedValue("correction_1");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
      amount: { value: 1200 },
    });

    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "approver_1",
      actorPermissions: [],
      actorCapabilities: [
        "contributions.approve_corrections",
        "contributions.apply_corrections",
      ],
      sourceSurface: "contribution_hub",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Caller supplied override",
      approvedRequestId: "request_1",
      payload: { amount: 9999 },
      dependencies: {
        validateApprovedCorrectionRequest,
        applyCorrection,
        createCorrectionRecord,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(validateApprovedCorrectionRequest).toHaveBeenCalledWith({
      tenantId: "tenant_1",
      contributionId: "donation_1",
      actionType: "amount_correction",
      approvedRequestId: "request_1",
      actorProfileId: "approver_1",
      actorCapabilities: [
        "contributions.approve_corrections",
        "contributions.apply_corrections",
      ],
      expectedRevision: null,
      requestedPayload: { amount: 9999 },
    });
    expect(applyCorrection).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { amount: 1200 },
        reason: "Approved correction request",
        idempotencyKey:
          "approved-correction/tenant_1/donation_1/amount_correction/request_1",
      }),
    );
  });

  it("requires the approval capability before applying an approved request", async () => {
    const validateApprovedCorrectionRequest = vi.fn();

    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "approver_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.apply_corrections"],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "amount_correction",
        confirmationToken: "confirm",
        approvedRequestId: "request_1",
        payload: { amount: 1200 },
        dependencies: {
          validateApprovedCorrectionRequest,
          applyCorrection: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/approve_corrections/);

    expect(validateApprovedCorrectionRequest).not.toHaveBeenCalled();
  });

  it("requires the direct apply capability before applying approved donor relinks", async () => {
    const validateApprovedCorrectionRequest = vi.fn();

    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "approver_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.approve_corrections"],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "donor_relink",
        approvedRequestId: "request_relink",
        payload: { donorId: "donor_new" },
        dependencies: {
          validateApprovedCorrectionRequest,
          relinkDonor: vi.fn(),
          createCorrectionRecord: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/apply_corrections/);

    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "approver_1",
        actorPermissions: [],
        actorCapabilities: [
          "contributions.approve_corrections",
          "contributions.apply_corrections",
        ],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "donor_relink",
        approvedRequestId: "request_relink",
        payload: { donorId: "donor_new" },
        dependencies: {
          validateApprovedCorrectionRequest,
          relinkDonor: vi.fn(),
          createCorrectionRecord: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toMatchObject({ status: 400 });

    expect(validateApprovedCorrectionRequest).not.toHaveBeenCalled();
  });

  it("requires provider capabilities before applying approved provider requests", async () => {
    const validateApprovedCorrectionRequest = vi.fn();

    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "approver_1",
        actorPermissions: [],
        actorCapabilities: [
          "contributions.approve_corrections",
          "contributions.apply_corrections",
        ],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "refund",
        reason: "Approved refund request",
        confirmationToken: "confirm",
        approvedRequestId: "request_refund",
        payload: { amount: 500 },
        dependencies: {
          validateApprovedCorrectionRequest,
          createCorrectionRecord: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/run_refunds/);

    expect(validateApprovedCorrectionRequest).not.toHaveBeenCalled();
  });

  it("requires approved request validation before bypassing request creation", async () => {
    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "approver_1",
        actorPermissions: [],
        actorCapabilities: [
          "contributions.approve_corrections",
          "contributions.apply_corrections",
        ],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "amount_correction",
        confirmationToken: "confirm",
        approvedRequestId: "request_1",
        payload: { amount: 1200 },
        dependencies: {
          applyCorrection: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/validateApprovedCorrectionRequest/);
  });

  it("rejects refund requests from request-only staff", async () => {
    const createCorrectionRequest = vi.fn();

    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.request_corrections"],
        sourceSurface: "donor_crm_record",
        contributionId: "donation_1",
        actionType: "refund",
        reason: "Donor requested a refund",
        confirmationToken: "confirm",
        payload: { amount: 500 },
        approvalPolicy: resolveCorrectionApprovalPolicy(null),
        dependencies: {
          createCorrectionRequest,
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/contributions\.run_refunds/);

    expect(createCorrectionRequest).not.toHaveBeenCalled();
  });

  it("requires the run_refunds capability for direct refunds when approval is suppressed", async () => {
    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.request_corrections"],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "refund",
        reason: "Duplicate payment",
        confirmationToken: "confirm",
        payload: { amount: 500 },
        approvalPolicy: APPROVAL_SUPPRESSED_POLICY,
        dependencies: {
          createCorrectionRecord: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/run_refunds/);
  });

  it("does not let the legacy permission bypass direct provider capabilities", async () => {
    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: ["finance:manage_contributions"],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "refund",
        reason: "Duplicate payment",
        confirmationToken: "confirm",
        payload: { amount: 500 },
        approvalPolicy: APPROVAL_SUPPRESSED_POLICY,
        dependencies: {
          createCorrectionRecord: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/run_refunds/);
  });

  it("creates a correction request instead of applying high-risk corrections under default policy", async () => {
    const applyCorrection = vi.fn();
    const createCorrectionRequest = vi.fn().mockResolvedValue("request_1");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
    });

    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: ["finance:manage_contributions"],
      actorCapabilities: ["contributions.request_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Donor reported the wrong amount",
      confirmationToken: "confirm",
      payload: { amount: 1500 },
      approvalPolicy: resolveCorrectionApprovalPolicy(null),
      dependencies: {
        applyCorrection,
        createCorrectionRequest,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(applyCorrection).not.toHaveBeenCalled();
    expect(createCorrectionRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant_1",
        contributionId: "donation_1",
        actionType: "amount_correction",
        idempotencyKey: expect.stringMatching(
          /^correction-request\/tenant_1\/donation_1\/amount_correction\/confirmation-[0-9a-f]{32}$/,
        ),
        payload: { amount: 1500 },
        reason: "Donor reported the wrong amount",
        requestedByProfileId: "profile_1",
        sourceSurface: "donor_crm_record",
      }),
    );
    expect(result.correctionRequestId).toBe("request_1");
    expect(result.approvalStatus).toBe("pending_approval");
    expect(result.correctionId).toBeFalsy();
  });

  it("does not store an array receiptDelivery as a pending proposal", async () => {
    const createCorrectionRequest = vi.fn().mockResolvedValue("request_array");

    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: ["finance:manage_contributions"],
      actorCapabilities: ["contributions.request_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Donor reported the wrong amount",
      confirmationToken: "confirm",
      payload: { amount: 1500, receiptDelivery: [] },
      approvalPolicy: resolveCorrectionApprovalPolicy(null),
      dependencies: {
        applyCorrection: vi.fn(),
        createCorrectionRequest,
        appendAuditEvent: vi.fn().mockResolvedValue("audit_1"),
        loadContributionDetail: vi.fn().mockResolvedValue({ id: "donation_1" }),
      },
    });

    expect(createCorrectionRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        receiptDeliveryProposal: null,
      }),
    );
  });

  it("drops unvalidated receiptDelivery from new pending correction requests and stores no proposal (N4)", async () => {
    const createCorrectionRequest = vi.fn().mockResolvedValue("request_n4");

    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: ["finance:manage_contributions"],
      actorCapabilities: ["contributions.request_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Donor reported the wrong amount",
      confirmationToken: "confirm",
      payload: {
        amount: 1500,
        receiptDelivery: { choice: "email", unvalidated: "ignored" },
      },
      approvalPolicy: resolveCorrectionApprovalPolicy(null),
      dependencies: {
        applyCorrection: vi.fn(),
        createCorrectionRequest,
        appendAuditEvent: vi.fn().mockResolvedValue("audit_1"),
        loadContributionDetail: vi.fn().mockResolvedValue({ id: "donation_1" }),
      },
    });

    expect(createCorrectionRequest).toHaveBeenCalledOnce();
    expect(createCorrectionRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { amount: 1500 },
        receiptDeliveryProposal: null,
      }),
    );
  });

  it("keeps stronger approval categories gated in the executor even when suppressed (#261)", async () => {
    const applyCorrection = vi.fn();
    const createCorrectionRequest = vi.fn().mockResolvedValue("request_9");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
    });

    // The tenant tried to relax everything: no approval required AND the
    // amount gate suppressed. A stronger approval category still wins and
    // the executor routes to a correction request instead of applying.
    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: ["finance:manage_contributions"],
      actorCapabilities: ["contributions.request_corrections"],
      sourceSurface: "contribution_hub",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Donor reported the wrong amount",
      confirmationToken: "confirm",
      payload: { amount: 1500 },
      approvalPolicy: resolveCorrectionApprovalPolicy({
        ownership_mode: "no_approval_required",
        suppressed_gates: ["amount_correction"],
        stronger_approval_categories: ["amount_correction"],
      }),
      dependencies: {
        applyCorrection,
        createCorrectionRequest,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(applyCorrection).not.toHaveBeenCalled();
    expect(createCorrectionRequest).toHaveBeenCalled();
    expect(result.approvalStatus).toBe("pending_approval");
    expect(result.correctionRequestId).toBe("request_9");
  });

  it("includes request context in confirmation-token correction request idempotency", async () => {
    const applyCorrection = vi.fn();
    const createCorrectionRequest = vi.fn().mockResolvedValue("request_2");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
    });

    const sharedDependencies = {
      applyCorrection,
      createCorrectionRequest,
      appendAuditEvent,
      loadContributionDetail,
    };

    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.request_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Donor reported the wrong amount",
      confirmationToken: "confirm",
      payload: { amount: 1500 },
      approvalPolicy: resolveCorrectionApprovalPolicy(null),
      dependencies: sharedDependencies,
    });
    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_2",
      actorPermissions: [],
      actorCapabilities: ["contributions.request_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Different requester with the same acknowledgement token",
      confirmationToken: "confirm",
      payload: { amount: 1500 },
      approvalPolicy: resolveCorrectionApprovalPolicy(null),
      dependencies: sharedDependencies,
    });

    expect(applyCorrection).not.toHaveBeenCalled();
    expect(createCorrectionRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(
          /^correction-request\/tenant_1\/donation_1\/amount_correction\/confirmation-[0-9a-f]{32}$/,
        ),
      }),
    );
    expect(createCorrectionRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(
          /^correction-request\/tenant_1\/donation_1\/amount_correction\/confirmation-[0-9a-f]{32}$/,
        ),
      }),
    );
    const firstKey = createCorrectionRequest.mock.calls[0]?.[0]?.idempotencyKey;

    const secondKey =
      createCorrectionRequest.mock.calls[1]?.[0]?.idempotencyKey;

    expect(secondKey).not.toBe(firstKey);
  });

  it("derives context-specific idempotency for pending correction requests without confirmation tokens", async () => {
    const applyCorrection = vi.fn();
    const createCorrectionRequest = vi.fn().mockResolvedValue("request_2");
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");

    const loadContributionDetail = vi.fn().mockResolvedValue({
      id: "donation_1",
    });

    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: [],
      actorCapabilities: ["contributions.request_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "allocation_correction",
      reason: "Split between two funds",
      payload: {
        allocations: [
          { fundId: "fund_2", amount: 500 },
          { amount: 250, fundId: "fund_3" },
        ],
      },
      approvalPolicy: resolveCorrectionApprovalPolicy({
        ownership_mode: "separation_of_duties",
        suppressed_gates: [],
        stronger_approval_categories: ["allocation_correction"],
      }),
      dependencies: {
        applyCorrection,
        createCorrectionRequest,
        appendAuditEvent,
        loadContributionDetail,
      },
    });
    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_2",
      actorPermissions: [],
      actorCapabilities: ["contributions.request_corrections"],
      sourceSurface: "donor_crm_record",
      contributionId: "donation_1",
      actionType: "allocation_correction",
      reason: "Same allocation requested by another staff member",
      payload: {
        allocations: [
          { fundId: "fund_2", amount: 500 },
          { amount: 250, fundId: "fund_3" },
        ],
      },
      approvalPolicy: resolveCorrectionApprovalPolicy({
        ownership_mode: "separation_of_duties",
        suppressed_gates: [],
        stronger_approval_categories: ["allocation_correction"],
      }),
      dependencies: {
        applyCorrection,
        createCorrectionRequest,
        appendAuditEvent,
        loadContributionDetail,
      },
    });

    expect(applyCorrection).not.toHaveBeenCalled();
    expect(createCorrectionRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        actionType: "allocation_correction",
        idempotencyKey: expect.stringMatching(
          /^correction-request\/tenant_1\/donation_1\/allocation_correction\/context-[0-9a-f]{32}$/,
        ),
      }),
    );
    expect(createCorrectionRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        actionType: "allocation_correction",
        idempotencyKey: expect.stringMatching(
          /^correction-request\/tenant_1\/donation_1\/allocation_correction\/context-[0-9a-f]{32}$/,
        ),
      }),
    );
    const firstKey = createCorrectionRequest.mock.calls[0]?.[0]?.idempotencyKey;

    const secondKey =
      createCorrectionRequest.mock.calls[1]?.[0]?.idempotencyKey;

    expect(secondKey).not.toBe(firstKey);
  });

  it("requires the request capability to open a correction request", async () => {
    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.view_detail"],
        sourceSurface: "donor_crm_record",
        contributionId: "donation_1",
        actionType: "allocation_correction",
        reason: "Split between two funds",
        payload: { fundId: "fund_2" },
        approvalPolicy: resolveCorrectionApprovalPolicy({
          ownership_mode: "separation_of_duties",
          suppressed_gates: [],
          stronger_approval_categories: ["allocation_correction"],
        }),
        dependencies: {
          createCorrectionRequest: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/request_corrections/);
  });

  it("requires the apply capability for direct high-risk corrections when approval is suppressed", async () => {
    await expect(
      executeContributionAction({
        tenantId: "tenant_1",
        actorProfileId: "profile_1",
        actorPermissions: [],
        actorCapabilities: ["contributions.request_corrections"],
        sourceSurface: "contribution_hub",
        contributionId: "donation_1",
        actionType: "amount_correction",
        reason: "fix",
        confirmationToken: "confirm",
        payload: { amount: 100 },
        approvalPolicy: APPROVAL_SUPPRESSED_POLICY,
        dependencies: {
          applyCorrection: vi.fn(),
          createCorrectionRecord: vi.fn(),
          appendAuditEvent: vi.fn(),
          loadContributionDetail: vi.fn(),
        },
      }),
    ).rejects.toThrow(/apply_corrections|finance:manage_contributions/);
  });
});
