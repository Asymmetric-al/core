"use client";

import {
  quoteGiftProcessingFee,
  USD_GIFT_BOUNDS_CENTS,
} from "@asym/api/donate/fee-policy";
import type { DonorCommitmentRow } from "@asym/api/donate/recurring-contract";
import { formatPledgeDate } from "@asym/api/donor-portal/pledge-view";
import { useDonorRecurring, useMonthlyChange } from "@asym/database/hooks";
import type {
  MonthlyCardSetup as Setup,
  MonthlyGiftSource,
} from "@asym/database/hooks";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { Input } from "@asym/ui/components/shadcn/input";
import { useFocusHandoff } from "@asym/ui/hooks";
import {
  CardElement,
  Elements,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js/pure";
import { CircleStop } from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { monthlyGiftAnchor, parseMonthlyGifts } from "@/lib/monthly-gifts";

const statusText = {
  active: "Active",
  pending: "First payment pending",
  past_due: "Past due",
  stop_pending: "Stop pending",
  cancelled: "Cancelled",
  not_started: "Not started",
};

const amountStatus = {
  requested: "Amount change requested.",
  failed: "The amount change failed. Your monthly amount is unchanged.",
  pending: "Your amount change is pending. The last confirmed amount is shown.",
  uncertain:
    "We couldn’t confirm the amount change. The last confirmed amount is shown. Contact the organization before trying again.",
};

const cardStatus = {
  requested: "Card change requested for future gifts.",
  pending: "Your card change is pending.",
  succeeded: "Card updated for future gifts.",
  failed: "The card change failed. Your previous card is still in use.",
  uncertain:
    "We couldn’t confirm the card change. Contact the organization before trying again.",
};

type Gift = DonorCommitmentRow;

const listFormat = new Intl.ListFormat("en-US");

const skipStatus = {
  requested: (date: string) =>
    `Skip requested for your gift on ${date}. We’ll show here when it is set.`,
  confirmed: (date: string) => `Your gift on ${date} will be skipped.`,
  uncertain: (date: string) =>
    `We couldn’t confirm that your gift on ${date} will be skipped. It may still be charged. Contact the organization before trying again.`,
  failed: (date: string) =>
    `We couldn’t skip your gift on ${date}. It is still planned.`,
};

type Edit =
  | { kind: "amount"; lineId: string }
  | { kind: "cancel" }
  | { kind: "skip" }
  | { kind: "card" };

type Notice = Edit["kind"] | "parked" | null;

function money(gift: Gift, cents: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: gift.currency,
  }).format(cents / 100);
}

function billingTimeZone(timeZone: string, nextDate: string) {
  if (timeZone === "UTC") {
    return "Coordinated Universal Time (UTC)";
  }

  try {
    const name = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longGeneric",
    })
      .formatToParts(new Date(nextDate))
      .find((part) => part.type === "timeZoneName")?.value;

    return name ? `${name} (${timeZone})` : timeZone;
  } catch {
    return timeZone;
  }
}

function renewals(gift: Gift) {
  if (!gift.next_date) {
    return "";
  }

  const next = new Date(gift.next_date);
  const anchor = new Date(gift.anchor_date).getUTCDate();

  return [0, 1, 2]
    .map((offset) => {
      const date = new Date(
        Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + offset + 1, 0),
      );

      date.setUTCDate(Math.min(anchor, date.getUTCDate()));

      return date.toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
        year: "numeric",
      });
    })
    .join(", ");
}

function CardForm({
  setup,
  save,
  close,
}: {
  setup: Setup;
  save: () => Promise<void>;
  close: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    const card = elements?.getElement(CardElement);

    if (!stripe || !card || busy) {
      return;
    }

    setBusy(true);
    setError("");

    try {
      if (!verified) {
        const result = await stripe.confirmCardSetup(setup.clientSecret, {
          payment_method: { card },
        });

        if (result.error || result.setupIntent?.status !== "succeeded") {
          setError(
            "We couldn’t verify this card. Check the details and try again.",
          );

          return;
        }

        setVerified(true);
      }

      await save();
    } catch {
      setError(
        "We couldn’t confirm this change. Check your gift before trying again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3">
      <div className="rounded-md border bg-background p-3">
        <CardElement options={{ disabled: busy || verified }} />
      </div>
      {error ? <p role="alert">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy || !stripe || !elements}
          onClick={() => {
            submit().catch(() => setError("Try again."));
          }}
        >
          {busy ? "Saving…" : "Save card for future gifts"}
        </Button>
        <Button variant="outline" disabled={busy} onClick={close}>
          Back
        </Button>
      </div>
    </div>
  );
}

function CardSetup({
  setup,
  save,
  close,
}: {
  setup: Setup;
  save: () => Promise<void>;
  close: () => void;
}) {
  const [stripe] = useState(() =>
    loadStripe(setup.publishableKey, { stripeAccount: setup.account }),
  );

  return (
    <Elements stripe={stripe}>
      <CardForm setup={setup} save={save} close={close} />
    </Elements>
  );
}

function Controls({
  donorId,
  source,
  gift,
  wallet,
  notify,
}: {
  donorId: string;
  source: MonthlyGiftSource;
  gift: Gift;
  wallet: boolean;
  notify: (kind: Notice) => void;
}) {
  const mutation = useMonthlyChange(donorId, gift.group_id, source);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [amount, setAmount] = useState("");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const stopId = useId();

  const handOffStopFocus = useFocusHandoff(() => {
    document.querySelector<HTMLElement>(`[id="${stopId}"]`)?.focus();

    return true;
  });

  const skipId = useId();

  const handOffSkipFocus = useFocusHandoff(() => {
    document.querySelector<HTMLElement>(`[id="${skipId}"]`)?.focus();

    return true;
  });

  function choose(next: Edit | null) {
    setKey(crypto.randomUUID());
    setEdit(next);
    setSetup(null);
    setAmount("");
    setError("");
    notify(null);
  }

  const recordOnly =
    !wallet &&
    gift.ctrl_state === "control_lost" &&
    gift.can_request_stop === true &&
    (gift.status === "active" || gift.status === "past_due");

  if (gift.ctrl_state !== "managed" && !recordOnly) {
    return (
      <p>
        Changes are unavailable. Contact the organization about future payments.
      </p>
    );
  }

  if (gift.status === "stop_pending" && edit?.kind !== "cancel") {
    if (!gift.stop_failed) {
      return (
        <p>
          We’ve requested a stop. Payments may continue until the payment
          provider confirms.
        </p>
      );
    }

    return (
      <Button
        id={stopId}
        ref={handOffStopFocus}
        className="justify-self-start"
        variant="outline"
        onClick={() => choose({ kind: "cancel" })}
      >
        Retry stop
      </Button>
    );
  }

  if (
    gift.status !== "active" &&
    gift.status !== "past_due" &&
    gift.status !== "stop_pending"
  ) {
    return null;
  }

  if (!edit) {
    const restricted = recordOnly || gift.can_edit === false;

    const uncertain =
      gift.amount_change === "uncertain" || gift.card_change === "uncertain";

    return (
      <div className="flex flex-wrap gap-2">
        {restricted ? (
          <p className="w-full text-muted-foreground">
            {recordOnly
              ? "We can record a stop request here. Payments may continue. Contact the organization to stop them."
              : "Amount and card changes are unavailable."}
          </p>
        ) : null}
        {wallet || restricted || gift.amount_change === "pending" || uncertain
          ? null
          : gift.lines.map((line) =>
              line.is_fee_cover ? null : (
                <Button
                  key={line.line_id}
                  variant="outline"
                  className="h-auto min-h-9 max-w-full whitespace-normal"
                  onClick={() =>
                    choose({ kind: "amount", lineId: line.line_id })
                  }
                >
                  Change amount for {line.label}
                </Button>
              ),
            )}
        {restricted || uncertain || gift.card_change === "pending" ? null : (
          <Button variant="outline" onClick={() => choose({ kind: "card" })}>
            {gift.card_change === "failed"
              ? "Retry card change"
              : "Change card"}
          </Button>
        )}
        {!wallet &&
        !restricted &&
        gift.can_skip === true &&
        gift.next_date &&
        gift.following_date ? (
          <Button
            id={skipId}
            ref={handOffSkipFocus}
            variant="outline"
            onClick={() => choose({ kind: "skip" })}
          >
            Skip next gift
          </Button>
        ) : null}
        {wallet ? null : (
          <Button
            id={stopId}
            ref={handOffStopFocus}
            variant="ghost"
            onClick={() => choose({ kind: "cancel" })}
          >
            <CircleStop aria-hidden="true" />
            Stop monthly gift
          </Button>
        )}
      </div>
    );
  }

  const line =
    edit.kind === "amount"
      ? gift.lines.find((item) => item.line_id === edit.lineId)
      : null;

  const cents = /^\d{1,6}(\.\d{1,2})?$/.test(amount)
    ? Math.round(Number(amount) * 100)
    : 0;

  const subtotal = gift.lines
    .filter((item) => !item.is_fee_cover)
    .reduce(
      (sum, item) =>
        sum + (item.line_id === line?.line_id ? cents : item.amount_cents),
      0,
    );

  const fee =
    gift.cover_fees && subtotal > 0
      ? quoteGiftProcessingFee({
          giftAmountCents: subtotal,
          paymentMethod: "card",
          coverFees: true,
        }).coverAmountCents
      : 0;

  const valid =
    cents > 0 &&
    subtotal + fee >= USD_GIFT_BOUNDS_CENTS.min &&
    subtotal + fee <= USD_GIFT_BOUNDS_CENTS.max &&
    cents !== line?.amount_cents;

  const base = { key, revision: gift.revision };

  const labels = {
    amount: "Confirm amount",
    cancel: recordOnly ? "Record stop request" : "Confirm stop",
    card: "Enter new card",
    skip: "Confirm skip",
  };

  let preview =
    "The new card will apply to all destinations listed above, starting with the next renewal.";

  if (edit.kind === "cancel") {
    preview = recordOnly
      ? "Record a stop request for all destinations listed above. Payments may continue. Contact the organization to stop them."
      : "Request a stop for all destinations listed above. Payments may continue until the provider confirms.";
  } else if (edit.kind === "skip") {
    const destinations = listFormat.format(
      gift.lines.filter((item) => !item.is_fee_cover).map((item) => item.label),
    );

    preview = `Skip your ${money(gift, gift.amount_cents)} gift on ${formatPledgeDate(gift.next_date, "en-US")} to ${destinations}. You won’t owe it later. Your next gift would then be on ${formatPledgeDate(gift.following_date ?? null, "en-US")}.`;
  } else if (line) {
    const fees = fee ? `, including ${money(gift, fee)} for processing` : "";

    preview = valid
      ? `Request ${money(gift, cents)} for ${line.label} from ${formatPledgeDate(gift.next_date, "en-US")}. If confirmed, your monthly total would be ${money(gift, subtotal + fee)}${fees}. Other destinations stay the same. A change on a gift date applies next month.`
      : "Enter a different positive amount with up to two decimal places.";
  }

  const close = () => choose(null);

  async function confirm() {
    setError("");

    try {
      if (edit?.kind === "card") {
        const result = await mutation.mutateAsync({
          action: "payment-method/setup",
          body: { revision: gift.revision },
        });

        if (!("setupId" in result)) {
          throw new Error("Card setup was not confirmed.");
        }

        setSetup(result);

        return;
      }

      if (line && valid) {
        await mutation.mutateAsync({
          action: "amount",
          body: { ...base, lineId: line.line_id, cents, fee },
        });
      } else if (edit?.kind === "cancel") {
        const result = await mutation.mutateAsync({
          action: "cancel",
          body: base,
        });

        if ("outcome" in result && result.outcome === "parked") {
          close();
          notify("parked");

          return;
        }
      } else if (edit?.kind === "skip" && gift.next_date) {
        await mutation.mutateAsync({
          action: "skip",
          body: { ...base, date: gift.next_date },
        });
      } else {
        return;
      }

      close();
      notify(line ? "amount" : (edit?.kind ?? null));
    } catch (error_) {
      const refused =
        edit?.kind === "skip" &&
        error_ instanceof Error &&
        "status" in error_ &&
        error_.status === 409;

      setError(
        refused
          ? error_.message
          : "We couldn’t confirm this change. Reload your gift before trying again.",
      );
    }
  }

  async function save() {
    if (!setup) {
      return;
    }

    await mutation.mutateAsync({
      action: "payment-method/confirm",
      body: {
        ...base,
        setupId: setup.setupId,
        setupIntentId: setup.setupIntentId,
      },
    });
    close();
    notify("card");
  }

  const stopping = edit.kind === "cancel";

  const summaryId = {
    cancel: stopId,
    skip: skipId,
    amount: undefined,
    card: undefined,
  }[edit.kind];

  let backRef;

  if (edit.kind === "cancel") {
    backRef = handOffStopFocus;
  } else if (edit.kind === "skip") {
    backRef = handOffSkipFocus;
  }

  const stopNotice = recordOnly
    ? "Recording this request won’t charge your card."
    : "This request won’t charge your card. A payment already in progress may still go through.";

  return (
    <div className="grid gap-3 border-t pt-4">
      {line ? (
        <label className="grid gap-2">
          New monthly amount for {line.label} ({gift.currency.toUpperCase()})
          <Input
            value={amount}
            inputMode="decimal"
            disabled={mutation.isPending}
            onChange={(event) => {
              setAmount(event.target.value);
              setKey(crypto.randomUUID());
            }}
          />
        </label>
      ) : null}
      <div
        id={summaryId}
        tabIndex={summaryId ? -1 : undefined}
        className="grid gap-3"
      >
        <p aria-live="polite">{preview}</p>
        <p className="text-muted-foreground">
          {stopping
            ? stopNotice
            : "No charge today. Missed payments won’t be collected by this change."}
        </p>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      {setup ? (
        <CardSetup setup={setup} save={save} close={close} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            variant={stopping ? "destructive" : "default"}
            aria-describedby={summaryId}
            disabled={mutation.isPending || Boolean(line && !valid)}
            onClick={() => {
              confirm().catch(() => setError("Try again."));
            }}
          >
            {mutation.isPending ? "Working…" : labels[edit.kind]}
          </Button>
          <Button
            ref={backRef}
            variant="outline"
            disabled={mutation.isPending}
            onClick={close}
          >
            Back
          </Button>
        </div>
      )}
    </div>
  );
}

function focusHeading(heading: HTMLHeadingElement | null) {
  heading?.focus();
}

function focusLinkedHeading(heading: HTMLHeadingElement | null) {
  if (heading && window.location.hash === `#${heading.id}`) {
    heading.focus();
  }
}

function MonthlyGift({
  gift,
  donorId,
  source,
  wallet,
  focus,
}: {
  gift: Gift;
  donorId: string;
  source: MonthlyGiftSource;
  wallet: boolean;
  focus: boolean;
}) {
  const [notice, setNotice] = useState<Notice>(null);
  const [skipAskedAt, setSkipAskedAt] = useState<number | null>(null);
  const active = gift.status === "active" || gift.status === "past_due";
  const stopping = gift.status === "stop_pending";

  const parkedStop =
    (stopping && !gift.stop_failed && gift.ctrl_state !== "managed") ||
    (notice === "parked" && active);

  const stopFailed = stopping && gift.stop_failed && !parkedStop;
  const status = parkedStop ? "stop_pending" : gift.status;

  const amountUpdate =
    gift.amount_change ?? (notice === "amount" ? "requested" : null);

  const cardUpdate =
    gift.card_change ?? (notice === "card" ? "requested" : null);

  const skipUpdate =
    gift.skip ??
    (skipAskedAt === gift.revision && gift.next_date
      ? ({ date: gift.next_date, state: "requested" } as const)
      : null);

  function notify(kind: Notice) {
    setNotice(kind);
    setSkipAskedAt(kind === "skip" ? gift.revision : null);

    if (kind === "skip") {
      document
        .querySelector<HTMLElement>(`#${monthlyGiftAnchor(gift.group_id)}`)
        ?.focus();
    }
  }

  return (
    <Card>
      <CardContent>
        <div className="grid gap-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id={monthlyGiftAnchor(gift.group_id)}
              ref={focus ? focusHeading : focusLinkedHeading}
              tabIndex={-1}
              className="scroll-mt-24 text-lg font-semibold tabular-nums"
            >
              {money(gift, gift.amount_cents)} a month
            </h2>
            <Badge variant={stopFailed ? "destructive" : "secondary"}>
              {stopFailed ? "Stop failed" : statusText[status]}
            </Badge>
          </div>
          <ul className="grid gap-2">
            {gift.lines.map((line) => (
              <li key={line.line_id} className="flex justify-between gap-3">
                <span className="wrap-anywhere">{line.label}</span>
                <span className="tabular-nums">
                  {money(gift, line.amount_cents)}
                </span>
              </li>
            ))}
          </ul>
          {gift.invoice_status === "payment_failed" ? (
            <p className="text-destructive">
              A monthly payment failed. That gift remains unpaid.
            </p>
          ) : null}
          <div className="grid gap-1 text-muted-foreground">
            <p>Started {formatPledgeDate(gift.anchor_date, "en-US")}</p>
            {gift.next_date && !parkedStop ? (
              <p className="wrap-anywhere">
                Next gifts in {billingTimeZone(gift.giving_tz, gift.next_date)}{" "}
                · {renewals(gift)}
              </p>
            ) : null}
            {gift.skipped_dates && gift.skipped_dates.length > 0 ? (
              <p className="wrap-anywhere">
                Skipped gifts ·{" "}
                {gift.skipped_dates
                  .map((date) => formatPledgeDate(date, "en-US"))
                  .join(", ")}
              </p>
            ) : null}
            {gift.pm_last4 ? (
              <p>
                {gift.pm_brand || "Card"} ending in {gift.pm_last4}
                {gift.pm_exp_month !== null && gift.pm_exp_year !== null
                  ? ` · Expires ${gift.pm_exp_month}/${gift.pm_exp_year}`
                  : ""}
              </p>
            ) : null}
          </div>
          {parkedStop ? (
            <p role="status">
              Your stop request was recorded and is pending. Payments may
              continue. Contact the organization to stop them.
            </p>
          ) : (
            <Controls
              key={`${gift.revision}-${gift.status}-${gift.ctrl_state}-${gift.can_edit}-${gift.can_request_stop}-${gift.amount_change}-${gift.card_change}-${gift.stop_failed}`}
              gift={gift}
              donorId={donorId}
              source={source}
              wallet={wallet}
              notify={notify}
            />
          )}
          {stopFailed ? (
            <p role="status">
              We couldn’t confirm the stop. Payments may continue.
            </p>
          ) : null}
          {active && !parkedStop ? (
            <div role="status" className="grid gap-2 empty:sr-only">
              {amountUpdate ? <p>{amountStatus[amountUpdate]}</p> : null}
              {cardUpdate ? <p>{cardStatus[cardUpdate]}</p> : null}
              {skipUpdate ? (
                <p>
                  {skipStatus[skipUpdate.state](
                    formatPledgeDate(skipUpdate.date, "en-US"),
                  )}
                </p>
              ) : null}
              {notice === "cancel" ? (
                <p>Stop requested. Allow time for the provider to confirm.</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

export function MonthlyGifts({
  donorId,
  source = "portal",
  wallet = false,
  hasLegacy,
  children,
}: {
  donorId: string;
  source?: MonthlyGiftSource;
  wallet?: boolean;
  hasLegacy: boolean;
  children: ReactNode;
}) {
  const query = useDonorRecurring(donorId, parseMonthlyGifts, source);

  const [focusGift, setFocusGift] = useState<string>();

  async function loadMore(button: HTMLButtonElement) {
    const start = query.data?.length ?? 0;
    const focused = document.activeElement === button;
    const result = await query.fetchNextPage();
    const first = result.data?.[start];

    if (
      first &&
      focused &&
      (document.activeElement === button ||
        (!button.isConnected && document.activeElement === document.body))
    ) {
      setFocusGift(first.group_id);
    }
  }

  const showEarlier = hasLegacy || wallet;
  const earlier = showEarlier ? children : null;

  if (query.isPending) {
    return (
      <>
        {earlier}
        <p
          role="status"
          aria-label="Loading monthly gifts"
          aria-busy="true"
          className="text-sm text-muted-foreground"
        >
          Loading monthly gifts…
        </p>
      </>
    );
  }

  const status =
    query.error && "status" in query.error ? query.error.status : null;

  const accessLost = status === 401 || status === 403 || status === 404;
  const gifts = accessLost ? [] : (query.data ?? []);

  const loadError =
    query.isError && (!query.isFetchNextPageError || accessLost) ? (
      <>
        <p role="alert" className="text-sm text-destructive">
          {gifts.length > 0
            ? "We couldn’t refresh monthly gifts. Showing the last details we loaded."
            : "We couldn’t load monthly gifts."}
        </p>
        <Button
          variant="outline"
          className="self-start"
          disabled={query.isFetching}
          onClick={() => {
            query.refetch().catch(() => undefined);
          }}
        >
          Try again
        </Button>
      </>
    ) : null;

  if (gifts.length === 0) {
    return loadError ? (
      <>
        {earlier}
        {loadError}
      </>
    ) : (
      children
    );
  }

  const nextLabel = query.isFetchNextPageError
    ? "Try again"
    : "Show more monthly gifts";

  return (
    <>
      {loadError}
      {gifts.map((gift) => (
        <MonthlyGift
          key={gift.group_id}
          gift={gift}
          donorId={donorId}
          source={source}
          wallet={wallet}
          focus={focusGift === gift.group_id}
        />
      ))}
      {query.isFetchNextPageError ? (
        <p role="alert" className="text-sm text-destructive">
          We couldn’t load more monthly gifts.
        </p>
      ) : null}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={query.isFetching}
          focusableWhenDisabled
          onClick={(event) => {
            loadMore(event.currentTarget).catch(() => undefined);
          }}
        >
          {query.isFetchingNextPage ? "Loading more…" : nextLabel}
        </Button>
      ) : null}
      {showEarlier ? (
        <>
          <h2 className="text-lg font-semibold">
            {wallet ? "Other payment methods" : "Earlier recurring gifts"}
          </h2>
          {earlier}
        </>
      ) : null}
    </>
  );
}
