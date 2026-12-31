import { POSTED_CHANGE_ACTIONS } from "../../../../../packages/api/src/admin/contribution-operations/types";
import type { PostedChangeEffect } from "../../../../../packages/api/src/admin/contribution-operations/types";
import { z } from "zod";

const askedEffectSchema = z.object({
  giftId: z.string(),
  revision: z.number(),
  requestId: z.string().optional(),
  action: z.enum(POSTED_CHANGE_ACTIONS).default("amount_correction"),
  proposal: z.unknown().optional(),
});

export type AskedEffect = z.infer<typeof askedEffectSchema>;

export function askedEffect(
  url: RequestInfo | URL,
  init?: RequestInit,
): AskedEffect | null {
  const address = url instanceof Request ? url.url : String(url);

  return address.endsWith("/posted-changes/preview")
    ? askedEffectSchema.parse(JSON.parse(z.string().parse(init?.body)))
    : null;
}

export const onePurpose = (label: string) => ({
  label,
  purposes: [],
  feeCoverCents: 0,
});

export function donorEffect(asked: AskedEffect): PostedChangeEffect {
  const shared = {
    giftId: asked.giftId,
    currency: "usd",
    revision: asked.revision,
    version: `v${asked.revision}`,
    receipt: "unchanged" as const,
  };

  switch (asked.action) {
    case "amount_correction": {
      return {
        ...shared,
        action: asked.action,
        amount: { from: 10_000, to: 2500 },
        shown: {
          from: onePurpose("General Fund"),
          to: onePurpose("General Fund"),
        },
      };
    }

    case "refund": {
      return {
        ...shared,
        action: asked.action,
        refunded: { from: 0, to: 2500 },
        later: null,
      };
    }

    case "fund_correction":
    case "designation_correction": {
      return {
        ...shared,
        action: asked.action,
        amount: { from: 10_000, to: 10_000 },
        shown: {
          from: onePurpose("General Fund"),
          to: onePurpose("Clean Water"),
        },
      };
    }

    case "anonymity_correction": {
      return {
        ...shared,
        action: asked.action,
        anonymous: { from: true, to: false },
      };
    }

    case "imported_void": {
      return { ...shared, action: asked.action, voided: true };
    }

    default: {
      return asked.action satisfies never;
    }
  }
}
