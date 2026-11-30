// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { pinnableGiftRowActionEntries } from "../../../../../apps/admin/app/(app)/crm/gift-inline-action-controls";
import {
  normalizeCrmPinnedActionId,
  resolveCrmRowAction,
} from "../../../../../packages/api/src/admin/crm/table-preferences/row-action";
import { STRIPE_REPLAY_RETIRED_REASON } from "../../../../../packages/api/src/admin/contribution-operations/viewer-action-availability";

import type { CrmGiftInlineActionEntry } from "@asym/database/types";

const entry = (
  actionType: CrmGiftInlineActionEntry["actionType"],
  available = true,
): CrmGiftInlineActionEntry => ({
  actionType,
  available,
  blockedReason: available ? null : STRIPE_REPLAY_RETIRED_REASON,
  nextStep: null,
  riskLevel: "low",
});

const ENTRIES = [
  entry("resend_receipt"),
  entry("amount_correction"),
  entry("stripe_replay", false),
];

describe("AL-2681 part C-2b fix round F4: Replay Stripe event is never offered as a pinned row action", () => {
  it("the Pin row action choices leave out the retired Replay Stripe event", () => {
    expect(
      pinnableGiftRowActionEntries(ENTRIES, true).map(
        (choice) => choice.actionType,
      ),
    ).toEqual(["resend_receipt", "amount_correction"]);
  });

  it("saving a pin to Replay Stripe event is refused", () => {
    expect(() => normalizeCrmPinnedActionId("stripe_replay")).toThrow();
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
