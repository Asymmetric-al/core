import type { MissionControlAttentionDestination } from "@asym/database/hooks";
import type { Badge } from "@asym/ui/components/shadcn/badge";
import type { ComponentProps } from "react";

/**
 * How Mission Control follow-up urgency reads everywhere it appears (Home,
 * Contributions, Tasks), so one stored urgency never shows two labels or
 * two tones.
 */
export type AttentionUrgency = "critical" | "high" | "normal";

type AttentionBadgeVariant = NonNullable<
  ComponentProps<typeof Badge>["variant"]
>;

export type AttentionPresentation = {
  label: string;
  variant: AttentionBadgeVariant;
};

export const ATTENTION_URGENCY: Record<
  AttentionUrgency,
  AttentionPresentation
> = {
  // Solid: the subtle variant's neutral text read weaker than High's amber.
  critical: { label: "Critical", variant: "destructive" },
  high: { label: "High", variant: "warning" },
  normal: { label: "Normal", variant: "outline" },
};

function isAttentionUrgency(value: string): value is AttentionUrgency {
  return Object.hasOwn(ATTENTION_URGENCY, value);
}

/**
 * An urgency the vocabulary does not know yet shows as itself, so a new
 * stored value is never passed off as "Normal".
 */
export function attentionUrgency(value: string): AttentionPresentation {
  if (isAttentionUrgency(value)) {
    return ATTENTION_URGENCY[value];
  }

  return {
    label: value.charAt(0).toUpperCase() + value.slice(1),
    variant: "outline",
  };
}

export const FOLLOW_UP_NOT_LINKED = "Not linked to a gift or donor yet";

export const MORE_FOLLOW_UPS_OPEN =
  "More follow-ups are open than are listed here. The most urgent and the oldest waiting receipts are listed first; others appear as these are resolved.";

const DESTINATION_LINKS: Record<
  MissionControlAttentionDestination,
  { href: string; label: string }
> = {
  payment_settings: {
    href: "/settings/payments",
    label: "Open payment settings",
  },
  monthly_gifts: {
    href: "/contributions?monthlyGifts=all",
    label: "Open monthly gifts",
  },
  stopping_monthly_gifts: {
    href: "/contributions?monthlyGifts=stopping",
    label: "Open requested stops",
  },
  parked_payments: {
    href: "/contributions?parked=open",
    label: "Review parked payments",
  },
};

export function followUpLink(item: {
  contributionId: string | null;
  donorId: string | null;
  destination?: MissionControlAttentionDestination | null;
}): { href: string; label: string } | null {
  if (item.contributionId) {
    return {
      href: `/contributions/${encodeURIComponent(item.contributionId)}`,
      label: "Open contribution",
    };
  }

  if (item.donorId) {
    return {
      href: `/crm?donor=${encodeURIComponent(item.donorId)}`,
      label: "Open donor",
    };
  }

  return item.destination ? DESTINATION_LINKS[item.destination] : null;
}
