import type {
  ContributionSourceSurface,
  PostedChangeEffect,
} from "@asym/api/admin/contribution-operations/types";
import { PROCESSING_FEE_NAME } from "@asym/api/donate/fee-policy";
import { formatCents } from "@asym/missionary/components/money-units";

export interface DonorConsequence {
  history: string[];
  receipt: string;
  later: string | null;
}

const LIST = new Intl.ListFormat("en-US");

const RECEIPT_WORDS: Record<PostedChangeEffect["receipt"], string> = {
  none: "This gift has no receipt in Asym, so no receipt changes.",
  unchanged: "The donor’s receipt stays as it is.",
  replaced: "A new receipt replaces the donor’s current one.",
  withdrawn: "The donor’s receipt is taken back.",
};

const REFUND_RECEIPT_WORDS: Record<PostedChangeEffect["receipt"], string> = {
  ...RECEIPT_WORDS,
  replaced:
    "A new receipt for the amount that is left then replaces the donor’s current one.",
  withdrawn:
    "Nothing is left of this gift then, so the donor’s receipt is taken back.",
};

const LATER_RECEIPT_WORDS: Record<PostedChangeEffect["receipt"], string> = {
  none: "",
  unchanged: "",
  replaced: ", and a new receipt for the amount that is left follows",
  withdrawn: ", nothing is left of it, and the donor’s receipt is taken back",
};

const ENTRY_POINTS: Partial<Record<ContributionSourceSurface, string>> = {
  contribution_hub: "You opened this gift from Contributions.",
  donor_crm_record: "You opened this gift from the donor’s record.",
};

export function entryPointSentence(
  sourceSurface: ContributionSourceSurface | undefined,
): string | null {
  return (sourceSurface && ENTRY_POINTS[sourceSurface]) ?? null;
}

type ShownPurposes = Extract<
  PostedChangeEffect,
  { action: "fund_correction" }
>["shown"]["from"];

function purposeSentences(
  from: ShownPurposes,
  to: ShownPurposes,
  money: (cents: number) => string,
): string[] {
  const label =
    from.label === to.label
      ? []
      : [`This gift shows “${to.label}” instead of “${from.label}”.`];

  if (to.purposes.length === 0) {
    return label;
  }

  if (from.purposes.length !== to.purposes.length) {
    const listed = to.purposes.map(({ name, amountCents }) =>
      amountCents === null ? name : `${name} (${money(amountCents)})`,
    );

    if (to.feeCoverCents > 0) {
      listed.push(`${PROCESSING_FEE_NAME} (${money(to.feeCoverCents)})`);
    }

    return [...label, `It lists ${LIST.format(listed)}.`];
  }

  return [
    ...label,
    ...to.purposes.flatMap(({ name, amountCents }, index) => {
      const before = from.purposes[index];

      if (!before) {
        return [];
      }

      const renamed = before.name !== name;

      if (amountCents === null || amountCents === before.amountCents) {
        const shown = amountCents === null ? "" : ` for ${money(amountCents)}`;

        return renamed
          ? [`It lists “${name}” instead of “${before.name}”${shown}.`]
          : [];
      }

      if (before.amountCents === null) {
        return [`${name}: ${money(amountCents)}.`];
      }

      return [
        renamed
          ? `It lists ${name} (${money(amountCents)}) instead of ${before.name} (${money(before.amountCents)}).`
          : `${name}: ${money(amountCents)} instead of ${money(before.amountCents)}.`,
      ];
    }),
  ];
}

function historySentences(effect: PostedChangeEffect): string[] {
  const money = (cents: number) => formatCents(cents, effect.currency);

  switch (effect.action) {
    case "amount_correction":
    case "fund_correction":
    case "designation_correction": {
      const { amount, shown } = effect;

      return [
        ...(amount.from === amount.to
          ? []
          : [
              `This gift shows ${money(amount.to)} instead of ${money(amount.from)}.`,
            ]),
        ...purposeSentences(shown.from, shown.to, money),
      ];
    }

    case "refund": {
      const { from, to } = effect.refunded;
      const before = from > 0 ? ` instead of ${money(from)}` : "";

      return [
        `Once Stripe confirms the refund, this gift shows ${money(to)} refunded${before}.`,
      ];
    }

    case "anonymity_correction": {
      const { from, to } = effect.anonymous;

      if (from === to) {
        return [];
      }

      return [
        to
          ? "This gift is marked “Given anonymously”."
          : "This gift is no longer marked “Given anonymously”.",
      ];
    }

    case "imported_void": {
      return ["This gift is shown as voided."];
    }

    default: {
      return effect satisfies never;
    }
  }
}

function laterSentence(effect: PostedChangeEffect): string | null {
  if (effect.action !== "refund" || !effect.later) {
    return null;
  }

  const { waitingCents, refundedCents, receipt } = effect.later;
  const money = (cents: number) => formatCents(cents, effect.currency);

  return `Another ${money(waitingCents)} waits for Stripe. If that goes through too, this gift shows ${money(refundedCents)} refunded${LATER_RECEIPT_WORDS[receipt]}.`;
}

export function donorConsequence(effect: PostedChangeEffect): DonorConsequence {
  const history = historySentences(effect);

  return {
    history:
      history.length > 0
        ? history
        : ["The donor does not see this change in their giving history."],
    receipt: (effect.action === "refund"
      ? REFUND_RECEIPT_WORDS
      : RECEIPT_WORDS
    )[effect.receipt],
    later: laterSentence(effect),
  };
}
