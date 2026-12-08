import { describe, expect, it } from "vitest";

import {
  assertCanDecideCorrectionRequest,
  canDecideCorrectionRequest,
  resolveCorrectionApprovalPolicy,
} from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import {
  assertReceiptSnapshotPdfCapability,
  computeReceiptAffectedFields,
  evaluateReceiptDeliveryOptions,
  holdsReceiptSnapshotPdfCapability,
  resolveConfirmedReceiptDelivery,
  resolveTenantReceiptDeliveryPolicy,
  validateReceiptDeliverySelection,
} from "../../../../../packages/api/src/admin/contribution-operations/receipt-delivery";

const MANAGE_RECEIPTS = "contributions.manage_receipts";

describe("admin/contribution-operations/receipt-delivery", () => {
  it("resolves conservative tenant policy defaults", () => {
    const policy = resolveTenantReceiptDeliveryPolicy(null);

    expect(policy).toEqual({
      defaultChoice: "email",
      allowDefer: true,
      deferReasonRequired: true,
      requireDeliveryAction: false,
      emailCapability: MANAGE_RECEIPTS,
      pdfCapability: MANAGE_RECEIPTS,
    });
  });

  it("computes which receipt fields a correction changes", () => {
    expect(computeReceiptAffectedFields({ amountCents: 20_000 })).toEqual([
      "amount",
    ]);
    expect(
      computeReceiptAffectedFields({ fundId: "fund-2" }).includes(
        "designation",
      ),
    ).toBe(true);
    expect(
      computeReceiptAffectedFields({
        designationLines: [
          {
            id: "l1",
            amountCents: 1,
            fundId: "f",
            missionaryId: null,
            memo: null,
          },
        ],
      }),
    ).toEqual(["designation"]);
    expect(computeReceiptAffectedFields({})).toEqual([]);
  });

  it("offers transactional email to marketing opt-outs, and PDF when the address is missing", () => {
    const policy = resolveTenantReceiptDeliveryPolicy(null);

    const optedOut = evaluateReceiptDeliveryOptions({
      policy,
      donor: {
        email: "donor@example.com",
        doNotEmail: true,
        doNotContact: false,
      },
      actorCapabilities: [MANAGE_RECEIPTS],
    });
    const emailOption = optedOut.options.find(
      (option) => option.choice === "email",
    )!;
    expect(emailOption.available).toBe(true);
    expect(emailOption.blockedReason).toBeNull();
    expect(optedOut.defaultChoice).toBe("email");

    const noEmail = evaluateReceiptDeliveryOptions({
      policy,
      donor: { email: null, doNotEmail: false, doNotContact: false },
      actorCapabilities: [MANAGE_RECEIPTS],
    });
    expect(
      noEmail.options.find((option) => option.choice === "email")!.available,
    ).toBe(false);
    expect(noEmail.defaultChoice).toBe("pdf");

    const allowed = evaluateReceiptDeliveryOptions({
      policy,
      donor: {
        email: "donor@example.com",
        doNotEmail: false,
        doNotContact: false,
      },
      actorCapabilities: [MANAGE_RECEIPTS],
    });
    expect(
      allowed.options.find((option) => option.choice === "email")!.available,
    ).toBe(true);
    expect(allowed.defaultChoice).toBe("email");
  });

  it("enforces selection rules server-side", () => {
    const policy = resolveTenantReceiptDeliveryPolicy(null);
    const donor = {
      email: "donor@example.com",
      doNotEmail: false,
      doNotContact: true,
    };

    expect(() =>
      validateReceiptDeliverySelection({
        policy,
        donor,
        actorCapabilities: [MANAGE_RECEIPTS],
        selection: { choice: "email" },
      }),
    ).toThrowError(/contact/i);

    expect(() =>
      validateReceiptDeliverySelection({
        policy,
        donor,
        actorCapabilities: [MANAGE_RECEIPTS],
        selection: { choice: "defer" },
      }),
    ).toThrowError(/reason/i);

    expect(() =>
      validateReceiptDeliverySelection({
        policy,
        donor,
        actorCapabilities: [MANAGE_RECEIPTS],
        selection: { choice: "defer", deferReason: "Donor asked us to wait" },
      }),
    ).not.toThrow();

    expect(() =>
      validateReceiptDeliverySelection({
        policy: resolveTenantReceiptDeliveryPolicy({ allow_defer: false }),
        donor,
        actorCapabilities: [MANAGE_RECEIPTS],
        selection: { choice: "defer", deferReason: "any" },
      }),
    ).toThrowError(/defer/i);

    expect(() =>
      validateReceiptDeliverySelection({
        policy,
        donor: {
          email: "donor@example.com",
          doNotEmail: false,
          doNotContact: false,
        },
        actorCapabilities: [],
        selection: { choice: "email" },
      }),
    ).toThrowError(/manage_receipts/);
  });

  it("rejects defer when tenant policy requires an email or PDF action", () => {
    const policy = resolveTenantReceiptDeliveryPolicy({
      default_choice: "defer",
      allow_defer: true,
      require_delivery_action: true,
    });
    const donor = {
      email: "donor@example.com",
      doNotEmail: false,
      doNotContact: false,
    };

    const evaluated = evaluateReceiptDeliveryOptions({
      policy,
      donor,
      actorCapabilities: [MANAGE_RECEIPTS],
    });

    expect(
      evaluated.options.find((option) => option.choice === "defer"),
    ).toMatchObject({
      available: false,
      blockedReason: expect.stringMatching(/requires email delivery or pdf/i),
    });
    expect(evaluated.defaultChoice).toBe("pdf");

    expect(() =>
      validateReceiptDeliverySelection({
        policy,
        donor,
        actorCapabilities: [MANAGE_RECEIPTS],
        selection: { choice: "defer", deferReason: "Handle later" },
      }),
    ).toThrowError(/requires email delivery or PDF generation/i);

    expect(() =>
      validateReceiptDeliverySelection({
        policy,
        donor,
        actorCapabilities: [MANAGE_RECEIPTS],
        selection: { choice: "pdf" },
      }),
    ).not.toThrow();
  });

  it("returns no default choice when every delivery option is unavailable", () => {
    const policy = resolveTenantReceiptDeliveryPolicy({
      default_choice: "defer",
      allow_defer: true,
      require_delivery_action: true,
    });

    const evaluated = evaluateReceiptDeliveryOptions({
      policy,
      donor: { email: null, doNotEmail: false, doNotContact: false },
      actorCapabilities: [],
    });

    expect(evaluated.options).toEqual([
      {
        choice: "email",
        available: false,
        blockedReason: "The donor has no email address on file.",
      },
      {
        choice: "pdf",
        available: false,
        blockedReason:
          "Generating updated receipt PDFs requires contributions.manage_receipts.",
      },
      {
        choice: "defer",
        available: false,
        blockedReason: expect.stringMatching(
          /requires email delivery or pdf generation/i,
        ),
      },
    ]);
    expect(evaluated.defaultChoice).toBeNull();
  });

  it("lets the approver confirm or change the requester proposal", () => {
    const proposal = { choice: "email" as const, deferReason: null };

    const confirmed = resolveConfirmedReceiptDelivery({
      proposal,
      approverSelection: null,
    });
    expect(confirmed.confirmed).toEqual(proposal);
    expect(confirmed.changedByApprover).toBe(false);

    const changed = resolveConfirmedReceiptDelivery({
      proposal,
      approverSelection: { choice: "pdf", deferReason: null },
    });
    expect(changed.requested).toEqual(proposal);
    expect(changed.confirmed.choice).toBe("pdf");
    expect(changed.changedByApprover).toBe(true);
  });

  it("gates receipt PDF visibility by the tenant-configured capability", () => {
    const policy = resolveTenantReceiptDeliveryPolicy(null);

    expect(
      holdsReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: [MANAGE_RECEIPTS],
      }),
    ).toBe(true);
    expect(
      holdsReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: ["contributions.view_detail"],
      }),
    ).toBe(false);
    expect(() =>
      assertReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: ["contributions.view_detail"],
      }),
    ).toThrowError(/manage_receipts/);
  });
});

describe("canDecideCorrectionRequest", () => {
  const APPROVE = "contributions.approve_corrections";

  it("stays in parity with assertCanDecideCorrectionRequest", () => {
    const separationPolicy = resolveCorrectionApprovalPolicy(null);
    const oneApproverPolicy = resolveCorrectionApprovalPolicy({
      ownership_mode: "one_approver",
    });

    const cases = [
      {
        policy: separationPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: "profile-2",
        deciderCapabilities: [APPROVE],
      },
      {
        policy: separationPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: "profile-1",
        deciderCapabilities: [APPROVE],
      },
      {
        policy: separationPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: "profile-2",
        deciderCapabilities: [],
      },
      {
        policy: separationPolicy,
        request: { requestedByProfileId: null },
        deciderProfileId: "profile-1",
        deciderCapabilities: [APPROVE],
      },
      {
        policy: separationPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: null,
        deciderCapabilities: [APPROVE],
      },
      {
        policy: oneApproverPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: "profile-1",
        deciderCapabilities: [APPROVE],
      },
    ];

    for (const input of cases) {
      let assertionAllows = true;
      try {
        assertCanDecideCorrectionRequest(input);
      } catch {
        assertionAllows = false;
      }

      expect(canDecideCorrectionRequest(input)).toBe(assertionAllows);
    }
  });

  it("blocks self-approval only under separation of duties", () => {
    const selfDecision = {
      request: { requestedByProfileId: "profile-1" },
      deciderProfileId: "profile-1",
      deciderCapabilities: [APPROVE],
    };

    expect(
      canDecideCorrectionRequest({
        ...selfDecision,
        policy: resolveCorrectionApprovalPolicy(null),
      }),
    ).toBe(false);
    expect(
      canDecideCorrectionRequest({
        ...selfDecision,
        policy: resolveCorrectionApprovalPolicy({
          ownership_mode: "one_approver",
        }),
      }),
    ).toBe(true);
  });
});
