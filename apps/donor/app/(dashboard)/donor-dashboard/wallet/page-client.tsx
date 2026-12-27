"use client";

import { formatMoney, isSupportedCurrency } from "@asym/api/money";
import {
  useCreateDonorBillingPortalSession,
  useDonorPortalSnapshot,
  useDonorWallet,
} from "@asym/database/hooks";
import type {
  DonorPortalRecurringGift,
  DonorWalletPaymentMethod,
} from "@asym/database/hooks";
import { readLoadFailure } from "@asym/database/load-failure";
import { calendarStart, useCalendarNow } from "@asym/lib/hooks";
import { useWithinViewTransitionRouteLayer } from "@asym/lib/view-transitions";
import { PageHeader } from "@asym/ui/components/page-header";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useLoadRetry } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import {
  CreditCard,
  ExternalLink,
  Landmark,
  Loader2,
  WalletCards,
} from "lucide-react";
import { useRef, useState } from "react";

import { MonthlyGifts } from "../pledges/recurring-controls";

const BILLING_UNAVAILABLE_SENTENCE =
  "Saved payment methods and billing settings aren't available here yet.";

const CANONICAL_HOST =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

function organizationGivingHref(
  host: string | null | undefined,
): string | null {
  const normalized = host?.trim().toLowerCase() ?? "";

  if (
    !normalized ||
    normalized.length > 253 ||
    !CANONICAL_HOST.test(normalized)
  ) {
    return null;
  }

  return `https://${normalized}/#support-our-ministry`;
}

const FREQUENCY_WORDS = new Map<string, string>([
  ["weekly", "a week"],
  ["monthly", "a month"],
  ["quarterly", "a quarter"],
  ["annually", "a year"],
  ["annual", "a year"],
  ["yearly", "a year"],
]);

function giftAmount(gift: DonorPortalRecurringGift) {
  if (
    !Number.isSafeInteger(gift.amountCents) ||
    gift.amountCents < 0 ||
    !gift.currency ||
    !isSupportedCurrency(gift.currency)
  ) {
    return "Amount unavailable";
  }

  const every = FREQUENCY_WORDS.get(gift.frequency.toLowerCase());
  const amount = formatMoney(gift.amountCents, gift.currency, "en-US");

  return every ? `${amount} ${every}` : amount;
}

/** Expired, expiring within two months, or fine. */
function expiryState(
  method: DonorWalletPaymentMethod,
  now: Date,
): "expired" | "soon" | "ok" {
  const expMonth = method.expMonth ?? 0;
  const expYear = method.expYear ?? 0;

  if (expMonth === 0 || expYear === 0) {
    return "ok";
  }

  // Cards work through the last day of their expiry month.
  const lastDay = new Date(expYear, expMonth, 0, 23, 59, 59);

  if (lastDay < now) {
    return "expired";
  }

  const twoMonths = new Date(
    now.getFullYear(),
    now.getMonth() + 2,
    now.getDate(),
  );

  return lastDay <= twoMonths ? "soon" : "ok";
}

function PaymentMethodItem({
  method,
  gifts,
  today,
}: {
  method: DonorWalletPaymentMethod;
  gifts: DonorPortalRecurringGift[];
  today: Date | null;
}) {
  const expiry = today === null ? null : expiryState(method, today);
  const giftCount = method.recurringGiftIds.length;
  const Icon = method.kind === "bank" ? Landmark : CreditCard;
  const name = `${method.brand} ending in ${method.last4}`;

  let expiryBadge: React.ReactNode = null;

  if (expiry === "expired") {
    expiryBadge = <Badge variant="destructive">Expired</Badge>;
  } else if (expiry === "soon") {
    expiryBadge = <Badge variant="warning">Expires soon</Badge>;
  }

  let recurringSection: React.ReactNode;

  if (gifts.length > 0 && gifts.length === giftCount) {
    recurringSection = (
      <>
        <p className="text-xs font-medium text-muted-foreground">
          Recorded recurring gifts
        </p>
        <ul className="mt-1 space-y-1">
          {gifts.map((gift) => (
            <li key={gift.id} className="text-sm">
              <span className="font-medium text-foreground">
                {gift.designation.name}
              </span>
              <span className="block text-muted-foreground">
                {giftAmount(gift)}
              </span>
            </li>
          ))}
        </ul>
      </>
    );
  } else if (giftCount > 0) {
    // Keep recorded links distinct from current Stripe billing use.
    recurringSection = (
      <p className="text-sm text-muted-foreground">
        {giftCount === 1
          ? "Recorded for 1 recurring gift"
          : `Recorded for ${giftCount} recurring gifts`}
      </p>
    );
  } else {
    recurringSection = (
      <p className="text-sm text-muted-foreground">
        Recurring use not confirmed
      </p>
    );
  }

  return (
    <li aria-label={name}>
      <Card className="gap-0 py-0">
        <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
              <Icon className="size-5" aria-hidden />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium text-foreground">{name}</p>
                {method.isDefault ? (
                  <Badge variant="secondary">Default</Badge>
                ) : null}
                {expiryBadge}
              </div>
              <p className="text-sm text-muted-foreground">
                {method.kind === "bank"
                  ? "Bank account"
                  : `Expires ${String(method.expMonth).padStart(2, "0")}/${method.expYear}`}
              </p>
            </div>
          </div>

          <div className="min-w-0 sm:max-w-xs sm:text-right">
            {recurringSection}
          </div>
        </CardContent>
      </Card>
    </li>
  );
}

export default function WalletPage() {
  const wallet = useDonorWallet();
  const snapshot = useDonorPortalSnapshot();
  const portal = useCreateDonorBillingPortalSession();
  const [portalError, setPortalError] = useState(false);
  const withinRouteVt = useWithinViewTransitionRouteLayer();
  const dayKey = useCalendarNow("day");
  const today = dayKey === null ? null : calendarStart(dayKey);

  const gifts = new Map(
    (snapshot.data?.recurringGifts ?? []).map((gift) => [gift.id, gift]),
  );

  const data = wallet.data;
  const linked = data?.status === "linked";
  const unavailable = data?.status === "unavailable";

  const pageRef = useRef<HTMLDivElement>(null);
  // Offline, a first load waits for the connection without fetching; it is
  // still loading, not failed.
  const loading = wallet.isLoading || (wallet.isPending && wallet.isPaused);

  const walletFailure = readLoadFailure(wallet.error, {
    hasRows: data !== undefined,
  });

  const walletBlocked = walletFailure.blocking !== null || !data;

  // Methods that never arrived count as a failure too. However the methods
  // recover, focus on the error view moves to the heading.
  const { failureView, ...walletRetry } = useLoadRetry({
    error: walletBlocked,
    loading,
    onRetry: wallet.refetch,
    landing: () => pageRef.current?.querySelector("h1"),
  });

  const showLoading = loading && !walletRetry.retrying;

  const showError = !showLoading && (walletBlocked || walletRetry.retrying);

  const showUnavailable = !showLoading && !showError && unavailable;
  const showLinked = !showLoading && !showError && linked;

  const openPortal = async () => {
    setPortalError(false);

    try {
      const session = await portal.mutateAsync();

      if ("url" in session) {
        window.location.assign(session.url);
      } else {
        wallet.refetch({ cancelRefetch: false }).catch(() => undefined);
      }
    } catch {
      setPortalError(true);
    }
  };

  const givingHref = organizationGivingHref(
    snapshot.data?.organizationWebsiteHost,
  );

  let emptyAction: React.ReactNode = null;

  if (showLinked) {
    emptyAction = (
      <EmptyContent>
        <Button
          variant="outline"
          onClick={() => {
            openPortal().catch(() => undefined);
          }}
          disabled={portal.isPending}
          focusableWhenDisabled={portal.isPending}
        >
          {portal.isPending ? (
            <Loader2 className="animate-spin" data-icon="inline-start" />
          ) : null}
          View payment methods in Stripe
        </Button>
      </EmptyContent>
    );
  } else if (givingHref) {
    emptyAction = (
      <EmptyContent>
        <a href={givingHref} className={buttonVariants({ variant: "outline" })}>
          Support our ministry
        </a>
      </EmptyContent>
    );
  }

  let walletBody: React.ReactNode = null;

  if (showLoading) {
    walletBody = (
      <div
        className="space-y-3"
        role="status"
        aria-busy="true"
        aria-label="Loading payment methods"
      >
        {[0, 1].map((key) => (
          <Skeleton key={key} className="h-24 w-full rounded-xl" />
        ))}
      </div>
    );
  } else if (showError || !data) {
    walletBody = (
      <Card ref={failureView}>
        <CardContent className="space-y-3 p-6">
          <p
            key={walletRetry.failedRetries}
            role="alert"
            className="text-sm font-medium text-destructive"
          >
            We couldn’t load your payment methods.
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={walletRetry.retrying}
            focusableWhenDisabled
            onClick={walletRetry.retry}
          >
            {walletRetry.retrying ? "Trying again…" : "Try again"}
          </Button>
        </CardContent>
      </Card>
    );
  } else if (showUnavailable) {
    walletBody = null;
  } else if (data.methods.length === 0) {
    walletBody = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <WalletCards aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            <h2>No payment methods to show here</h2>
          </EmptyTitle>
          <EmptyDescription>
            {showLinked
              ? "Stripe may have other or older payment details. Open Stripe to view and manage your saved methods."
              : "Monthly gifts show card details when available."}
          </EmptyDescription>
        </EmptyHeader>
        {emptyAction}
      </Empty>
    );
  } else {
    walletBody = (
      <ul className="space-y-3" aria-label="Saved payment methods">
        {data.methods.map((method) => (
          <PaymentMethodItem
            key={method.id}
            method={method}
            today={today}
            gifts={method.recurringGiftIds
              .map((id) => gifts.get(id))
              .filter((gift): gift is DonorPortalRecurringGift =>
                Boolean(gift),
              )}
          />
        ))}
      </ul>
    );
  }

  const previous = (
    <>
      <p
        role="status"
        aria-atomic="true"
        className={
          showUnavailable ? "text-sm text-muted-foreground" : "sr-only"
        }
      >
        {showUnavailable ? BILLING_UNAVAILABLE_SENTENCE : null}
      </p>

      {portalError ? (
        <p role="alert" className="text-sm text-destructive">
          We couldn’t open Stripe just now. Try again.
        </p>
      ) : null}

      {walletFailure.retained && !showError && !showLoading ? (
        <div
          ref={failureView}
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-md border border-dashed p-3 text-sm text-muted-foreground"
        >
          <p className="flex-1">
            These are your last loaded payment methods. They may be out of date.
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={wallet.isFetching}
            focusableWhenDisabled
            onClick={() => {
              wallet.refetch({ cancelRefetch: false }).catch(() => undefined);
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}

      {/* With nothing cached, a retry loads afresh; the error view stays so
          Try again keeps focus. */}
      {walletBody}

      {showLinked && data !== undefined && data.methods.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          Gift links reflect our records. Confirm or change which method will be
          charged with Manage payment methods.
        </p>
      ) : null}
    </>
  );

  const donorId = snapshot.data?.donor?.id;

  return (
    <div
      ref={pageRef}
      className={cn(
        "mx-auto flex w-full max-w-6xl flex-col gap-6 pb-20",
        !withinRouteVt && "animate-in fade-in duration-300",
      )}
    >
      <PageHeader
        title="Payment methods"
        description={
          showLinked
            ? "View cards and US bank accounts, or manage all saved methods in Stripe."
            : undefined
        }
      >
        {showLinked ? (
          <div className="flex flex-col items-start gap-1.5 sm:items-end">
            <Button
              onClick={() => {
                openPortal().catch(() => undefined);
              }}
              disabled={portal.isPending}
              focusableWhenDisabled={portal.isPending}
            >
              {portal.isPending ? (
                <Loader2 className="animate-spin" data-icon="inline-start" />
              ) : null}
              Manage payment methods
              <ExternalLink aria-hidden data-icon="inline-end" />
            </Button>
            <p className="text-sm text-muted-foreground">
              Opens Stripe, our secure payment partner.
            </p>
          </div>
        ) : null}
      </PageHeader>

      {donorId ? (
        <MonthlyGifts
          donorId={donorId}
          wallet
          hasLegacy={Boolean(data?.methods.length)}
        >
          {previous}
        </MonthlyGifts>
      ) : (
        previous
      )}
    </div>
  );
}
