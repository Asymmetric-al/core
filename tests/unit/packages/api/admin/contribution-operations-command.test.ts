import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import { describe, expect, it } from "vitest";

import {
  parseContributionCommand,
  serializeContributionCommand,
  withCommandPayload,
} from "../../../../../packages/api/src/admin/contribution-operations/command";

describe("parseContributionCommand", () => {
  it("keeps the reviewed receipt version and exact copy parent together when a request is rebuilt", () => {
    const payload = {
      stagedGiftId: "staged_1",
      expectedFactsVersion: 2,
      copy: true,
      resendOf: "a62ba53a-ccb4-4342-8cfe-ac3d5579054c",
    };

    const command = parseContributionCommand("resend_receipt", payload);

    expect(serializeContributionCommand(command)).toEqual(payload);
    expect(command).toMatchObject({ copy: true, extras: {} });

    for (const copy of [1, "true", "false", null]) {
      expect(() =>
        parseContributionCommand("resend_receipt", { ...payload, copy }),
      ).toThrow("Invalid receipt copy choice.");
    }

    for (const review of [
      { resendOf: undefined },
      { expectedFactsVersion: undefined },
    ]) {
      expect(() =>
        parseContributionCommand("resend_receipt", { ...payload, ...review }),
      ).toThrow("Invalid receipt copy choice.");
    }

    for (const expectedFactsVersion of [0, -1, 1.25, "2", null]) {
      expect(() =>
        parseContributionCommand("resend_receipt", {
          ...payload,
          expectedFactsVersion,
        }),
      ).toThrow("Invalid receipt version.");
    }
  });

  it("rejects unsupported action types with a 400 message", () => {
    expect(() => parseContributionCommand("not_an_action", {})).toThrow(
      "Unsupported contribution action: not_an_action",
    );
  });

  it("does not trim or 400 on empty strings", () => {
    const command = parseContributionCommand("resend_receipt", {
      stagedGiftId: "",
    });

    expect(command).toEqual({
      type: "resend_receipt",
      stagedGiftId: "",
      extras: {},
    });
  });

  it("keeps surrounding whitespace on typed string fields", () => {
    const command = parseContributionCommand("donor_relink", {
      donorId: "  donor_1  ",
    });

    expect(command).toEqual({
      type: "donor_relink",
      donorId: "  donor_1  ",
      extras: {},
    });
  });

  it("keeps unknown keys in extras so fingerprints round-trip", () => {
    const payload = {
      stagedGiftId: "staged_1",
      fingerprintNote: "keep-me",
    };

    const command = parseContributionCommand("approve_staged_gift", payload);

    expect(command).toEqual({
      type: "approve_staged_gift",
      stagedGiftId: "staged_1",
      extras: { fingerprintNote: "keep-me" },
    });
    expect(serializeContributionCommand(command)).toEqual(payload);
  });

  it("leaves a string refund amount in extras instead of coercing it", () => {
    const payload = { amount: "1000", reason: "typo-shape" };
    const command = parseContributionCommand("refund", payload);

    expect(command.type).toBe("refund");

    if (command.type !== "refund") {
      throw new Error("expected refund command");
    }

    expect(command.amount).toBeUndefined();
    expect(command.extras).toEqual({ amount: "1000", reason: "typo-shape" });
    expect(serializeContributionCommand(command)).toEqual(payload);
  });

  it("parks a non-string fund id in extras instead of typing it as a fund id", () => {
    const payload = { fundId: 12, extraLine: true };
    const command = parseContributionCommand("fund_correction", payload);

    expect(command).toEqual({
      type: "fund_correction",
      extras: { fundId: 12, extraLine: true },
    });

    if (command.type !== "fund_correction") {
      throw new Error("expected fund_correction command");
    }

    expect(command.fundId).toBeUndefined();
    expect(serializeContributionCommand(command)).toEqual(payload);
  });

  it("round-trips a JSON __proto__ extras key as an own property", () => {
    const payload: unknown = JSON.parse(
      '{"__proto__":{"marker":"keep"},"note":"ok"}',
    );

    if (!isRecord(payload)) {
      throw new TypeError("Expected the receipt extras JSON object");
    }

    const command = parseContributionCommand("receipt_correction", payload);

    expect(Object.getPrototypeOf(command.extras)).toBeNull();
    expect(Object.hasOwn(command.extras, "__proto__")).toBe(true);
    expect(command.extras).toHaveProperty(["__proto__"], { marker: "keep" });

    const serialized = serializeContributionCommand(command);
    expect(Object.hasOwn(serialized, "__proto__")).toBe(true);
    const wire = JSON.stringify(serialized);
    const originalWire = JSON.stringify(payload);
    expect(JSON.parse(wire)).toEqual(JSON.parse(originalWire));
  });
});

describe("serializeContributionCommand", () => {
  it("overlays typed fields over extras without dropping either", () => {
    const command = parseContributionCommand("donor_relink", {
      donorId: "donor_1",
      priorDonorId: "donor_0",
    });

    expect(serializeContributionCommand(command)).toEqual({
      donorId: "donor_1",
      priorDonorId: "donor_0",
    });
  });

  it("round-trips an empty payload as an empty bag", () => {
    const command = parseContributionCommand("receipt_correction");
    expect(serializeContributionCommand(command)).toEqual({});
  });

  it("round-trips amount_correction receipt delivery and extras", () => {
    const payload = {
      amount: 2500,
      receiptDelivery: { mode: "email" },
      requestedReceiptDelivery: { mode: "none" },
    };

    const command = parseContributionCommand("amount_correction", payload);

    expect(serializeContributionCommand(command)).toEqual(payload);
  });

  it("round-trips allocation_correction designation lines", () => {
    const payload = {
      designationLines: [{ fundId: "fund_1", amount: 1000 }],
      fundId: "fund_1",
      missionaryId: "missionary_1",
      note: "split",
    };

    const command = parseContributionCommand("allocation_correction", payload);

    expect(serializeContributionCommand(command)).toEqual(payload);
  });
});

describe("withCommandPayload", () => {
  it("re-parses the same action type against a new bag", () => {
    const original = parseContributionCommand("refund", { amount: 500 });
    const next = withCommandPayload(original, { amount: 750, note: "bump" });

    expect(next).toEqual({
      type: "refund",
      amount: 750,
      extras: { note: "bump" },
    });
  });
});
