"use client";

import { TenantFragmentLink, TenantLink } from "@asym/auth/tenant-navigation";
import { buttonVariants } from "@asym/ui/components/shadcn/button";

import { giftDay } from "./recurring-gift-text";
import type { Detail } from "./recurring-gift-text";

import { monthlyGiftAnchor } from "@/lib/monthly-gifts";

function GiftLink({
  groupId,
  showGift,
  children,
}: {
  groupId: string;
  showGift: ((groupId: string) => void) | null;
  children: string;
}) {
  if (!showGift) {
    return <p className="text-muted-foreground">{children}</p>;
  }

  return (
    <TenantFragmentLink
      href={`#${monthlyGiftAnchor(groupId)}`}
      className="inline-flex min-h-11 items-center self-start underline"
      onClick={(event) => {
        event.preventDefault();
        showGift(groupId);
      }}
    >
      {children}
    </TenantFragmentLink>
  );
}

export function RestartHistory({
  gift,
  showGift,
}: {
  gift: Detail;
  showGift: ((groupId: string) => void) | null;
}) {
  const after = gift.restarted_as ?? [];

  if (!gift.restart_of && after.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col">
      {gift.restart_of ? (
        <GiftLink groupId={gift.restart_of.group_id} showGift={showGift}>
          {`Follows the gift stopped on ${giftDay(gift.restart_of.stopped_on)}`}
        </GiftLink>
      ) : null}
      {after.map((next) =>
        next.state === "unconfirmed" ? (
          <p key={next.group_id} className="text-muted-foreground">
            Started again on {giftDay(next.started_on)}, but its first payment
            isn’t confirmed yet.
          </p>
        ) : (
          <GiftLink
            key={next.group_id}
            groupId={next.group_id}
            showGift={showGift}
          >
            {`Started again on ${giftDay(next.started_on)}`}
          </GiftLink>
        ),
      )}
    </div>
  );
}

export function RestartOffer({ gift }: { gift: Detail }) {
  if (gift.restart !== "ready") {
    return (
      <p>
        The payment provider hasn’t confirmed that this gift, or one linked to
        it by a restart, is fully closed, so you can’t start it again. You can
        still set up a new monthly gift from the giving page.
      </p>
    );
  }

  const several = gift.lines.filter((line) => !line.is_fee_cover).length > 1;

  return (
    <div className="grid justify-items-start gap-2">
      <TenantLink
        href={`/checkout?restart=${encodeURIComponent(gift.group_id)}`}
        aria-describedby={monthlyGiftAnchor(gift.group_id)}
        className={buttonVariants({
          variant: "outline",
          size: "multiline",
          className: "max-w-full",
        })}
      >
        Start this gift again
      </TenantLink>
      {several ? (
        <p className="text-muted-foreground">
          Each destination starts again as its own monthly gift, one at a time.
        </p>
      ) : null}
    </div>
  );
}
