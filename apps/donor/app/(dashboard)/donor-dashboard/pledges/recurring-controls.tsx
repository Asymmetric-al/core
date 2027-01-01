"use client";

import {
  quoteGiftProcessingFee,
  USD_GIFT_BOUNDS_CENTS,
} from "@asym/api/donate/fee-policy";
import { pauseStanding } from "@asym/api/donate/recurring-contract";
import type { DonorCommitmentRow } from "@asym/api/donate/recurring-contract";
import { formatPledgeDate } from "@asym/api/donor-portal/pledge-view";
import {
  useDonorRecurring,
  useMonthlyChange,
  useMonthlyGiftProof,
} from "@asym/database/hooks";
import type {
  MonthlyCardSetup as Setup,
  MonthlyChange,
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
import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";

import { lineEnding, LinePanel, NextDatePanel } from "./recurring-change";
import { dayOfMonth, giftDay, listFormat, money } from "./recurring-gift-text";
import type { Detail } from "./recurring-gift-text";
import {
  PAUSE_REQUESTED,
  PausePanel,
  pauseText,
  ResumePanel,
} from "./recurring-pause";

import { RestartHistory, RestartOffer } from "./recurring-restart";

import { PaymentList } from "../../../../features/donor/components/payment-list";
import { monthlyGiftAnchor, parseMonthlyGifts } from "@/lib/monthly-gifts";

const statusText = {
  active: "Active",
  pending: "First payment pending",
  past_due: "Past due",
  stop_pending: "Stop pending",
  cancelled: "Cancelled",
  not_started: "Not started",
};

const standingText = { paused: "Paused", unconfirmed: "Unconfirmed" };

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

const FEE_CHANGED = "fee_changed";

const skipStatus = {
  requested: (date: string) =>
    `Skip requested for your gift on ${date}. We’ll show here when it is set.`,
  confirmed: (date: string) => `Your gift on ${date} will be skipped.`,
  uncertain: (date: string) =>
    `We couldn’t confirm that your gift on ${date} will be skipped. It may still be charged. Contact the organization before trying again.`,
  failed: (date: string) =>
    `We couldn’t skip your gift on ${date}. It may still be charged.`,
};

const dateStatus = {
  requested: (date: string) =>
    `New date requested: ${date}. We’ll show it here when it is set.`,
  uncertain: (date: string) =>
    `We couldn’t confirm that your next gift moved to ${date}. It may be charged on the old or the new date. Contact the organization before trying again.`,
  failed: (date: string) =>
    `We couldn’t move your gift to ${date}. It keeps the date shown above.`,
};

const lineNotices = new Map<Notice, string>([
  ["destination", "New destination saved for your future gifts."],
  ["last-date", "Your last day was saved."],
  [
    "end-line",
    "That part of your gift is ending. We’ll take it off your monthly total once the payment provider confirms.",
  ],
]);

type Edit =
  | { kind: "amount"; lineId: string }
  | { kind: "cancel" }
  | { kind: "skip"; date: string; following: string }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "line"; lineId: string }
  | { kind: "next-date" }
  | { kind: "card" };

type Notice =
  | Exclude<Edit["kind"], "line">
  | "destination"
  | "last-date"
  | "end-line"
  | "parked"
  | null;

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

function renewals(gift: Detail) {
  if (!gift.next_date) {
    return "";
  }

  const next = new Date(gift.next_date);
  const anchor = dayOfMonth(gift);

  return [0, 1, 2]
    .flatMap((offset) => {
      const date = new Date(
        Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + offset + 1, 0),
      );

      date.setUTCDate(Math.min(anchor, date.getUTCDate()));
      const day = date.toISOString().slice(0, 10);

      return gift.final_date && day > gift.final_date ? [] : [giftDay(day)];
    })
    .join(", ");
}

const CHANGEABLE_PAUSES = new Set(["requested", "paused", "resume_blocked"]);

function openPause({ pause }: Detail) {
  return pause?.starts_on && CHANGEABLE_PAUSES.has(pause.state) ? pause : null;
}

function usePanelFocus() {
  const id = useId();

  const ref = useFocusHandoff(() => {
    document.querySelector<HTMLElement>(`[id="${id}"]`)?.focus();

    return true;
  });

  return { id, ref };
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
  refuse,
  reload,
}: {
  donorId: string;
  source: MonthlyGiftSource;
  gift: Gift;
  wallet: boolean;
  notify: (kind: Notice) => void;
  refuse: (message: string) => void;
  reload: () => void;
}) {
  const mutation = useMonthlyChange(donorId, gift.group_id, source);
  const detail = gift.unverified ? null : gift;
  const lines = detail?.lines ?? [];
  const [edit, setEdit] = useState<Edit | null>(null);
  const [amount, setAmount] = useState("");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const stopFocus = usePanelFocus();
  const skipFocus = usePanelFocus();
  const pauseFocus = usePanelFocus();
  const resumeFocus = usePanelFocus();
  const lineFocus = usePanelFocus();
  const dateFocus = usePanelFocus();
  const [lastLine, setLastLine] = useState("");

  function choose(next: Edit | null) {
    setKey(crypto.randomUUID());
    setEdit(next);
    setSetup(null);
    setAmount("");
    setError("");
    notify(null);
  }

  const close = () => choose(null);

  function settleRefusal(refused: Error | null) {
    if (refused && "status" in refused && refused.status === 409) {
      close();
      refuse(refused.message);

      return;
    }

    setError(
      "We couldn’t confirm this change. Reload your gift before trying again.",
    );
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
        id={stopFocus.id}
        ref={stopFocus.ref}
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
    const stoppable =
      detail !== null ||
      (gift.can_request_stop === true && gift.status !== "stop_pending");

    const restricted =
      recordOnly || detail === null || detail.can_edit === false;

    const uncertain =
      detail?.amount_change === "uncertain" ||
      detail?.card_change === "uncertain" ||
      detail?.skip?.state === "uncertain" ||
      detail?.pause?.state === "uncertain" ||
      detail?.pause?.state === "resume_uncertain" ||
      detail?.date_change?.state === "uncertain";

    const moving = detail?.date_change?.state === "requested";

    const ending =
      detail !== null && lines.some((line) => lineEnding(line, detail));

    const skippable =
      !wallet &&
      !restricted &&
      !uncertain &&
      !moving &&
      detail.can_skip === true &&
      detail.next_date &&
      detail.following_date
        ? { date: detail.next_date, following: detail.following_date }
        : null;

    const pausable = !wallet && !restricted && !uncertain && !moving;

    return (
      <div className="flex flex-wrap gap-2">
        {recordOnly || (restricted && detail) ? (
          <p className="w-full text-muted-foreground">
            {recordOnly
              ? "We can record a stop request here. Payments may continue. Contact the organization to stop them."
              : "Amount and card changes are unavailable."}
          </p>
        ) : null}
        {wallet ||
        restricted ||
        detail?.amount_change === "pending" ||
        moving ||
        ending ||
        uncertain
          ? null
          : lines.map((line) =>
              line.is_fee_cover ? null : (
                <Button
                  key={line.line_id}
                  variant="outline"
                  size="multiline"
                  className="max-w-full"
                  onClick={() =>
                    choose({ kind: "amount", lineId: line.line_id })
                  }
                >
                  Change amount for {line.label}
                </Button>
              ),
            )}
        {wallet ||
        restricted ||
        uncertain ||
        detail.can_change_lines !== true ||
        detail.amount_change === "pending"
          ? null
          : lines.map((line) =>
              line.is_fee_cover ? null : (
                <Button
                  key={line.line_id}
                  id={line.line_id === lastLine ? lineFocus.id : undefined}
                  ref={line.line_id === lastLine ? lineFocus.ref : undefined}
                  variant="outline"
                  size="multiline"
                  className="max-w-full"
                  onClick={() => {
                    setLastLine(line.line_id);
                    choose({ kind: "line", lineId: line.line_id });
                  }}
                >
                  Destination and last day for {line.label}
                </Button>
              ),
            )}
        {pausable &&
        detail.can_change_date === true &&
        detail.amount_change !== "pending" ? (
          <Button
            id={dateFocus.id}
            ref={dateFocus.ref}
            variant="outline"
            size="multiline"
            className="max-w-full"
            onClick={() => choose({ kind: "next-date" })}
          >
            Change next gift date
          </Button>
        ) : null}
        {restricted || uncertain || detail?.card_change === "pending" ? null : (
          <Button
            variant="outline"
            size="multiline"
            className="max-w-full"
            onClick={() => choose({ kind: "card" })}
          >
            {detail?.card_change === "failed"
              ? "Retry card change"
              : "Change card"}
          </Button>
        )}
        {skippable ? (
          <Button
            id={skipFocus.id}
            ref={skipFocus.ref}
            variant="outline"
            size="multiline"
            className="max-w-full"
            onClick={() => choose({ kind: "skip", ...skippable })}
          >
            Skip next gift
          </Button>
        ) : null}
        {pausable && detail.can_resume === true ? (
          <Button
            id={resumeFocus.id}
            ref={resumeFocus.ref}
            variant="outline"
            size="multiline"
            className="max-w-full"
            onClick={() => choose({ kind: "resume" })}
          >
            Resume monthly gift
          </Button>
        ) : null}
        {pausable && detail.can_pause === true ? (
          <Button
            id={pauseFocus.id}
            ref={pauseFocus.ref}
            variant="outline"
            size="multiline"
            className="max-w-full"
            onClick={() => choose({ kind: "pause" })}
          >
            {openPause(detail) ? "Change pause" : "Pause monthly gift"}
          </Button>
        ) : null}
        {wallet || !stoppable ? null : (
          <Button
            id={stopFocus.id}
            ref={stopFocus.ref}
            variant="ghost"
            size="multiline"
            className="max-w-full"
            onClick={() => choose({ kind: "cancel" })}
          >
            <CircleStop aria-hidden="true" />
            Stop monthly gift
          </Button>
        )}
      </div>
    );
  }

  async function submitPanel(kind: Notice, change: MonthlyChange) {
    setError("");

    try {
      await mutation.mutateAsync(change);
      close();
      notify(kind);
    } catch (error_) {
      settleRefusal(error_ instanceof Error ? error_ : null);
    }
  }

  if (
    edit.kind === "pause" ||
    edit.kind === "resume" ||
    edit.kind === "line" ||
    edit.kind === "next-date"
  ) {
    if (!detail) {
      return null;
    }

    const focus = {
      pause: pauseFocus,
      resume: resumeFocus,
      line: lineFocus,
      "next-date": dateFocus,
    }[edit.kind];

    const panel = {
      panelId: focus.id,
      backRef: focus.ref,
      donorId,
      gift: detail,
      busy: mutation.isPending,
      error,
      submit: (change: MonthlyChange) => {
        submitPanel(
          change.action === "payment-method/setup" ||
            change.action === "payment-method/confirm"
            ? null
            : change.action,
          change,
        ).catch(() => setError("Try again."));
      },
      reload: () => {
        close();
        reload();
      },
      close,
    };

    if (edit.kind === "line") {
      const edited = lines.find((item) => item.line_id === edit.lineId);

      return edited ? <LinePanel {...panel} line={edited} /> : null;
    }

    if (edit.kind === "next-date") {
      return <NextDatePanel {...panel} />;
    }

    return edit.kind === "pause" ? (
      <PausePanel {...panel} present={openPause(detail)} />
    ) : (
      <ResumePanel {...panel} />
    );
  }

  const line =
    edit.kind === "amount"
      ? lines.find((item) => item.line_id === edit.lineId)
      : null;

  const cents = /^\d{1,6}(\.\d{1,2})?$/.test(amount)
    ? Math.round(Number(amount) * 100)
    : 0;

  const subtotal = lines
    .filter((item) => !item.is_fee_cover)
    .reduce(
      (sum, item) =>
        sum + (item.line_id === line?.line_id ? cents : item.amount_cents),
      0,
    );

  const feeNow =
    detail?.cover_fees && detail.card_fee_offered === false
      ? lines.find((item) => item.is_fee_cover)?.amount_cents
      : undefined;

  const feeAtRate =
    detail?.cover_fees && subtotal > 0
      ? quoteGiftProcessingFee({
          giftAmountCents: subtotal,
          paymentMethod: "card",
          coverFees: true,
          cardRateBps: detail.card_rate_bps,
        }).coverAmountCents
      : 0;

  const fee = Math.min(feeAtRate, feeNow ?? feeAtRate);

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

  const stopped = detail ? "all destinations listed above" : "this gift";

  if (edit.kind === "cancel") {
    preview = recordOnly
      ? `Record a stop request for ${stopped}. Payments may continue. Contact the organization to stop them.`
      : `Request a stop for ${stopped}. Payments may continue until the provider confirms.`;
  } else if (edit.kind === "skip" && detail) {
    const destinations = listFormat.format(
      lines.filter((item) => !item.is_fee_cover).map((item) => item.label),
    );

    preview = `Skip your ${money(detail, detail.amount_cents)} gift on ${formatPledgeDate(edit.date, "en-US")} to ${destinations}. You won’t owe it later. Your next gift would then be on ${formatPledgeDate(edit.following, "en-US")}.`;
  } else if (line && detail) {
    preview = valid
      ? `Request ${money(detail, cents)} for ${line.label} from ${detail.next_date ? formatPledgeDate(detail.next_date, "en-US") : "the next gift after your pause"}. If confirmed, your monthly total would be ${money(detail, subtotal + fee)}. Other destinations stay the same. A change on a gift date applies next month.`
      : "Enter a different positive amount with up to two decimal places.";
  }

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
      } else if (edit?.kind === "skip") {
        await mutation.mutateAsync({
          action: "skip",
          body: { ...base, date: edit.date },
        });
      } else {
        return;
      }

      close();
      const stoppedOrSkipped = edit?.kind === "skip" ? "skip" : "cancel";
      notify(line ? "amount" : stoppedOrSkipped);
    } catch (error_) {
      const refused = error_ instanceof Error ? error_ : null;

      if (
        line &&
        refused &&
        "code" in refused &&
        refused.code === FEE_CHANGED
      ) {
        setError(refused.message);

        return;
      }

      if (line || edit?.kind === "skip") {
        settleRefusal(refused);

        return;
      }

      setError(
        "We couldn’t confirm this change. Reload your gift before trying again.",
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
    cancel: stopFocus.id,
    skip: skipFocus.id,
    amount: undefined,
    card: undefined,
  }[edit.kind];

  let backRef;

  if (edit.kind === "cancel") {
    backRef = stopFocus.ref;
  } else if (edit.kind === "skip") {
    backRef = skipFocus.ref;
  }

  const stopNotice = recordOnly
    ? "Recording this request won’t charge your card."
    : "This request won’t charge your card. A payment already in progress may still go through.";

  return (
    <div className="grid gap-3 border-t pt-4">
      {line && detail ? (
        <label className="grid gap-2">
          New monthly amount for {line.label} ({detail.currency.toUpperCase()})
          <Input
            value={amount}
            inputMode="decimal"
            aria-required="true"
            disabled={mutation.isPending}
            onChange={(event) => {
              setAmount(event.target.value);
              setKey(crypto.randomUUID());
              setError("");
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
        {line && detail && valid ? (
          <PaymentList
            gifts={lines
              .filter((item) => !item.is_fee_cover)
              .map((item) => ({
                id: item.line_id,
                label: `Gift to ${item.label}`,
                cents:
                  item.line_id === line.line_id ? cents : item.amount_cents,
              }))}
            feeCents={fee}
            totalCents={subtotal + fee}
            monthly
            money={(amountCents) => money(detail, amountCents)}
          />
        ) : null}
        {line && feeNow !== undefined ? (
          <p>
            The organization no longer asks donors to pay the card processing
            fee, so the fee in this gift doesn’t go up. To give without it, stop
            this gift and start a new one.
          </p>
        ) : null}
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

function GiftDetail({
  gift,
  parkedStop,
}: {
  gift: Detail;
  parkedStop: boolean;
}) {
  return (
    <>
      <ul className="grid gap-2">
        {gift.lines.map((line) => (
          <li key={line.line_id} className="flex justify-between gap-3">
            <span className="grid wrap-anywhere">
              {line.label}
              {line.last_date ? (
                <span className="text-muted-foreground">
                  {lineEnding(line, gift)
                    ? `Ending. No gifts after ${giftDay(line.last_date)}.`
                    : `Last day ${giftDay(line.last_date)}`}
                </span>
              ) : null}
            </span>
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
            Next gifts in {billingTimeZone(gift.giving_tz, gift.next_date)} ·{" "}
            {renewals(gift)}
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
        {gift.paused_dates && gift.paused_dates.length > 0 ? (
          <p className="wrap-anywhere">
            Not taken while paused · {gift.paused_dates.map(giftDay).join(", ")}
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
    </>
  );
}

function focusGiftHeading(groupId: string) {
  const heading = document.querySelector<HTMLElement>(
    `#${monthlyGiftAnchor(groupId)}`,
  );

  heading?.focus();

  return heading !== null;
}

function focusLinkedHeading(heading: HTMLHeadingElement | null) {
  if (heading && window.location.hash === `#${heading.id}`) {
    heading.focus();
  }
}

const PROOF_RETRY_MS = 60_000;

function ConfirmGift({ groupId }: { groupId: string }) {
  const { mutate, isPending, isSuccess, isError, data, reset } =
    useMonthlyGiftProof(groupId);

  const [locked, setLocked] = useState(false);

  useEffect(() => {
    let retry: number | undefined;

    if (isSuccess) {
      retry = window.setTimeout(() => {
        reset();
        setLocked(false);
      }, PROOF_RETRY_MS);
    }

    return () => window.clearTimeout(retry);
  }, [isSuccess, reset]);

  return (
    <div className="grid gap-2">
      <div>
        <Button
          type="button"
          variant="outline"
          disabled={locked}
          onClick={() => {
            setLocked(true);
            mutate(undefined, { onError: () => setLocked(false) });
          }}
        >
          {isPending ? "Sending…" : "Confirm this gift"}
        </Button>
      </div>
      <div role="status" className="grid gap-1 empty:sr-only">
        {isSuccess ? (
          <>
            <p>{data.message}</p>
            <p>If no email arrives, contact the organization.</p>
          </>
        ) : null}
        {isError
          ? "We couldn’t send a link right now. Try again in a few minutes."
          : null}
      </div>
    </div>
  );
}

function MonthlyGift({
  gift,
  donorId,
  source,
  wallet,
  focus,
  reload,
  showGift,
}: {
  gift: Gift;
  donorId: string;
  source: MonthlyGiftSource;
  wallet: boolean;
  focus: boolean;
  reload: () => void;
  showGift: (groupId: string) => void;
}) {
  const [notice, setNotice] = useState<Notice>(null);
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const [refusal, setRefusal] = useState("");
  const active = gift.status === "active" || gift.status === "past_due";
  const stopping = gift.status === "stop_pending";

  const parkedStop =
    (stopping && !gift.stop_failed && gift.ctrl_state !== "managed") ||
    (notice === "parked" && active);

  const stopFailed = stopping && gift.stop_failed && !parkedStop;
  const status = parkedStop ? "stop_pending" : gift.status;

  const detail = gift.unverified ? null : gift;

  const restartable =
    !wallet &&
    detail?.status === "cancelled" &&
    (detail.restart === "ready" || detail.restart === "unresolved")
      ? detail
      : null;

  const amountUpdate =
    detail?.amount_change ?? (notice === "amount" ? "requested" : null);

  const cardUpdate =
    detail?.card_change ?? (notice === "card" ? "requested" : null);

  const skipUpdate =
    detail?.skip ??
    (notice === "skip" && askedAt === gift.revision && detail?.next_date
      ? ({ date: detail.next_date, state: "requested" } as const)
      : null);

  const dateUpdate =
    detail?.date_change ??
    (notice === "next-date" && askedAt === gift.revision
      ? ({ date: null, state: "requested" } as const)
      : null);

  let pauseUpdate = detail?.pause ? pauseText(detail.pause, detail) : null;

  if (askedAt === gift.revision && notice === "pause") {
    pauseUpdate = PAUSE_REQUESTED;
  } else if (askedAt === gift.revision && notice === "resume") {
    pauseUpdate = "Resume requested, being confirmed.";
  }

  const standing =
    gift.status === "active" && !parkedStop
      ? pauseStanding(detail?.pause)
      : null;

  const focusGift = () => focusGiftHeading(gift.group_id);

  let badge = standing ? standingText[standing] : statusText[status];

  if (stopFailed) {
    badge = "Stop failed";
  }

  function notify(kind: Notice) {
    setNotice(kind);
    setAskedAt(gift.revision);
    setRefusal("");

    if (kind && !["amount", "card", "cancel", "parked"].includes(kind)) {
      focusGift();
    }
  }

  function refuseChange(message: string) {
    setRefusal(message);
    focusGift();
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
              {detail
                ? `${money(detail, detail.amount_cents)} a month`
                : "Unverified monthly gift"}
            </h2>
            <Badge variant={stopFailed ? "destructive" : "secondary"}>
              {badge}
            </Badge>
          </div>
          {detail ? (
            <GiftDetail gift={detail} parkedStop={parkedStop} />
          ) : (
            <>
              <p className="text-muted-foreground">
                A monthly gift was given with your email address. Its details
                stay hidden until it is verified.
                {active && gift.can_request_stop === true && !parkedStop
                  ? " You can stop it."
                  : ""}
              </p>
              {source === "portal" && !wallet ? (
                <ConfirmGift groupId={gift.group_id} />
              ) : null}
            </>
          )}
          {detail && !wallet ? (
            <RestartHistory
              gift={detail}
              showGift={source === "suspended" ? null : showGift}
            />
          ) : null}
          {restartable ? <RestartOffer gift={restartable} /> : null}
          {parkedStop ? (
            <p role="status">
              Your stop request was recorded and is pending. Payments may
              continue. Contact the organization to stop them.
            </p>
          ) : null}
          {parkedStop || restartable ? null : (
            <Controls
              key={`${gift.revision}-${gift.status}-${gift.ctrl_state}-${detail?.can_edit}-${gift.can_request_stop}-${detail?.amount_change}-${detail?.card_change}-${detail?.skip?.state === "uncertain"}-${detail?.pause?.state.endsWith("uncertain")}-${detail?.date_change?.state}-${gift.stop_failed}`}
              gift={gift}
              donorId={donorId}
              source={source}
              wallet={wallet}
              notify={notify}
              refuse={refuseChange}
              reload={() => {
                focusGift();
                reload();
              }}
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
              {pauseUpdate ? <p>{pauseUpdate}</p> : null}
              {dateUpdate ? (
                <p>
                  {dateUpdate.date
                    ? dateStatus[dateUpdate.state](giftDay(dateUpdate.date))
                    : "New date requested. We’ll show it here when it is set."}
                </p>
              ) : null}
              {lineNotices.has(notice) ? (
                <p>{lineNotices.get(notice)}</p>
              ) : null}
              {refusal ? <p>{refusal}</p> : null}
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

  function visible(gift: Gift) {
    return !(wallet && gift.unverified);
  }

  async function loadMore(button: HTMLButtonElement) {
    const start = query.data?.length ?? 0;
    const focused = document.activeElement === button;
    const result = await query.fetchNextPage();
    const first = result.data?.slice(start).find(visible);

    if (
      first &&
      focused &&
      (document.activeElement === button ||
        (!button.isConnected && document.activeElement === document.body))
    ) {
      setFocusGift(first.group_id);
    }
  }

  async function showGift(groupId: string): Promise<void> {
    if (focusGiftHeading(groupId)) {
      return;
    }

    setFocusGift(groupId);
    const seen = query.data?.length ?? 0;

    async function readOlder(count: number): Promise<void> {
      const { data, hasNextPage } = await query.fetchNextPage();

      if (
        hasNextPage &&
        (data?.length ?? 0) > count &&
        !data?.some((gift) => gift.group_id === groupId)
      ) {
        await readOlder(data?.length ?? 0);
      }
    }

    if (query.hasNextPage) {
      await readOlder(seen);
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

  const gifts = accessLost ? [] : (query.data ?? []).filter(visible);

  const morePages =
    !accessLost && (query.hasNextPage || query.isFetchNextPageError);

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

  if (gifts.length === 0 && !morePages) {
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
          showGift={(groupId) => {
            showGift(groupId).catch(() => undefined);
          }}
          reload={() => {
            query.refetch().catch(() => undefined);
          }}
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
