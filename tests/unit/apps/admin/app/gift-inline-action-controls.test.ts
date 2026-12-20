// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  normalizeCrmPinnedActionId,
  resolveCrmRowAction,
} from "../../../../../packages/api/src/admin/crm/table-preferences/row-action";

import type { CrmGiftInlineActionEntry } from "@asym/database/types";

const entry = (
  actionType: CrmGiftInlineActionEntry["actionType"],
): CrmGiftInlineActionEntry => ({
  actionType,
  available: true,
  blockedReason: null,
  nextStep: null,
  riskLevel: "low",
});

const ENTRIES = [entry("resend_receipt"), entry("amount_correction")];

describe("AL-2681 part C-2b fix round F4: Replay Stripe event is never offered as a pinned row action", () => {
  it("saving a pin to Replay Stripe event is refused", () => {
    expect(() => normalizeCrmPinnedActionId("stripe_replay")).toThrow(
      'Unknown operation id "stripe_replay".',
    );
    expect(normalizeCrmPinnedActionId("resend_receipt")).toBe("resend_receipt");
  });

  it("a pin to Replay Stripe event saved before is still skipped, never shown as the row action", () => {
    const resolved = resolveCrmRowAction({
      userPin: { actionId: "stripe_replay" },
      tenantDefault: null,
      entries: ENTRIES,
    });

    expect(resolved.actionType).not.toBe("stripe_replay");
    expect(resolved.source).toBe("system");
  });
});
