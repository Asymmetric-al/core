import { isAboveSecondApproverAmount } from "@asym/api/admin/contribution-operations/approval-policy";
import type {
  PostedChangeAction,
  PostedChangesView,
} from "@asym/api/admin/contribution-operations/types";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";

import { giftRuleSentence } from "../../../features/approval-policy/approval-policy-text";

export function asksSecondApprover(
  gift: PostedChangesView,
  action: PostedChangeAction,
  amountCents: number | null,
): boolean {
  if (!gift.approval || amountCents === null) {
    return false;
  }

  return isAboveSecondApproverAmount({
    actionType: action,
    policy: {
      secondApproverAmountCents: gift.approval.secondApproverAmountCents,
      suppressedGates: gift.approval.suppressed,
    },
    money: {
      giftCents: gift.approval.giftCents,
      refundedCents: gift.approval.refundedCents ?? 0,
      proposedCents: amountCents,
      currency: gift.currency,
    },
  });
}

export function GiftApprovalRule({
  action,
  blocked,
  gift,
}: {
  gift: PostedChangesView;
  action: PostedChangeAction;
  blocked: boolean;
}) {
  if (!gift.approval) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      <p aria-live="polite">
        {giftRuleSentence(gift.approval, action, gift.currency)}
        {blocked
          ? " You can’t send a request for approval. Ask a colleague who can."
          : null}
      </p>
      <p>
        {gift.approval.canChange ? (
          <Link
            href="/settings/approval-policy"
            className="underline underline-offset-4 hover:text-foreground"
          >
            See or change the approval policy
          </Link>
        ) : (
          "An administrator can change this under Administration, Refund & Correction Approval Policy."
        )}
      </p>
    </div>
  );
}
