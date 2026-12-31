"use client";

import { TenantLink } from "@asym/auth/tenant-navigation";
import { useMonthlyRestart } from "@asym/database/hooks";
import type { MonthlyRestart } from "@asym/database/hooks";
import { formatCurrency } from "@asym/lib/utils";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { CheckoutFrame } from "./checkout-frame";
import {
  forgetGiftKey,
  forgetPayment,
  keepAnonymousInAddress,
  pageGifts,
  rememberedPayment,
  safeStorage,
} from "./checkout-gift-key";
import { giftScope, restartPath } from "./checkout-targets";
import type { CheckoutLink, CheckoutTarget } from "./checkout-targets";
import { CHECKOUT_WORDS, checkoutDay, RESTART_WORDS } from "./checkout-words";

import { monthlyGiftAnchor } from "@/lib/monthly-gifts";

type Ready = Extract<MonthlyRestart, { state: "ready" }>;

type Destination = Ready["destinations"][number];

type OpenDestination = Extract<Destination, { open: true }>;

export type RestartedGift = {
  link: CheckoutLink;
  renderIntro: (gift: { unfinished: boolean }) => ReactNode;
  renderAfterGift: (gift: { known: boolean; again: () => void }) => ReactNode;
  onRestartRefused: () => void;
  anonymousChoice: boolean | null;
  onAnonymousChoice: (choice: boolean) => void;
};

type RestartCheckoutProps = {
  groupId: string;
  anonymous: boolean;
  onCore: boolean;
  signedInUserId: string | null;
  sessionUnavailable: boolean;
  accountOrigin: string | null;
  renderGift: (gift: RestartedGift) => ReactNode;
};

const MONTHLY_GIFTS = "/donor-dashboard/pledges";

const LINK = "text-sm underline pointer-coarse:py-3";

const targetOf = (destination: OpenDestination): CheckoutTarget =>
  destination.fundId === undefined
    ? { kind: "missionary", id: destination.missionaryId }
    : { kind: "fund", id: destination.fundId };

function nameOf(destination: OpenDestination) {
  return (
    destination.label ??
    (destination.fundId === undefined
      ? RESTART_WORDS.aMissionary
      : RESTART_WORDS.aFund)
  );
}

export const chargeKnown = (text: string, nothingCharged: boolean) =>
  nothingCharged ? `${text} ${RESTART_WORDS.nothingCharged}` : text;

export function MonthlyGiftsLink() {
  return (
    <TenantLink className={LINK} href={MONTHLY_GIFTS}>
      {RESTART_WORDS.seeGifts}
    </TenantLink>
  );
}

function useStepFocus(focus: boolean) {
  const step = useRef<HTMLDivElement>(null);

  const focusStep = useEffectEvent(() => {
    if (focus) {
      step.current?.focus();
    }
  });

  useEffect(() => {
    focusStep();
  }, []);

  return step;
}

function StepFrame({
  focus = false,
  children,
}: {
  focus?: boolean;
  children: ReactNode;
}) {
  const step = useStepFocus(focus);

  return (
    <CheckoutFrame title={RESTART_WORDS.title}>
      <div
        ref={step}
        tabIndex={-1}
        className="flex flex-col gap-6 outline-none"
      >
        {children}
      </div>
    </CheckoutFrame>
  );
}

function Notice({
  text,
  focus,
  children,
}: {
  text: string;
  focus?: boolean;
  children?: ReactNode;
}) {
  return (
    <StepFrame focus={focus}>
      <Alert role="status">
        <AlertDescription>
          <p>{text}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3 empty:hidden">
            {children}
          </div>
        </AlertDescription>
      </Alert>
    </StepFrame>
  );
}

function SignInNotice({ next }: { next: string }) {
  return (
    <Notice text={RESTART_WORDS.signIn}>
      <TenantLink
        className={LINK}
        href={`/login?next=${encodeURIComponent(next)}`}
      >
        Sign in
      </TenantLink>
    </Notice>
  );
}

function AfterGift({
  onShown,
  next,
  onNext,
}: {
  onShown: () => void;
  next: string;
  onNext: (() => void) | null;
}) {
  const shown = useEffectEvent(onShown);

  useEffect(() => {
    shown();
  }, []);

  return (
    <>
      {onNext ? (
        <Button
          type="button"
          variant="outline"
          size="multiline"
          className="max-w-full"
          onClick={onNext}
        >
          {next}
        </Button>
      ) : null}
      <MonthlyGiftsLink />
    </>
  );
}

function startedLine(gift: Ready["restartedAs"][number]) {
  const day = checkoutDay(gift.startedOn);

  return gift.state === "unconfirmed"
    ? RESTART_WORDS.startedUnconfirmed(day)
    : RESTART_WORDS.startedAgain(day);
}

function DestinationRow({
  destination,
  startedAs,
  choose,
}: {
  destination: Destination;
  startedAs: Ready["restartedAs"];
  choose: () => void;
}) {
  const amount = (
    <p>
      {destination.amountCents === null
        ? RESTART_WORDS.amountUnknown
        : `${formatCurrency(destination.amountCents / 100)} a month`}
    </p>
  );

  if (!destination.open) {
    return (
      <>
        {amount}
        <p className="text-sm text-muted-foreground">
          {RESTART_WORDS.unavailable}
        </p>
      </>
    );
  }

  const { id } = targetOf(destination);
  const name = nameOf(destination);

  return (
    <>
      <p className="font-medium wrap-anywhere">{name}</p>
      {amount}
      {startedAs
        .filter((gift) => gift.targets.includes(id))
        .map((gift) => (
          <p key={gift.groupId} className="text-sm text-muted-foreground">
            {startedLine(gift)}
          </p>
        ))}
      <Button
        type="button"
        variant="outline"
        size="multiline"
        className="max-w-full self-start"
        onClick={choose}
      >
        {RESTART_WORDS.start(name)}
      </Button>
    </>
  );
}

function Destinations({
  terms,
  focus,
  choose,
}: {
  terms: Ready;
  focus: boolean;
  choose: (index: number) => void;
}) {
  return (
    <StepFrame focus={focus}>
      {terms.destinations.length > 1 ? (
        <p>{RESTART_WORDS.oneAtATime(terms.destinations.length)}</p>
      ) : null}
      <ul className="flex flex-col divide-y divide-border">
        {terms.destinations.map((destination, index) => (
          <li
            key={destination.open ? targetOf(destination).id : index}
            className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0"
          >
            <DestinationRow
              destination={destination}
              startedAs={terms.restartedAs}
              choose={() => choose(index)}
            />
          </li>
        ))}
      </ul>
      <MonthlyGiftsLink />
    </StepFrame>
  );
}

function OtherDestination({ onChoose }: { onChoose: () => void }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="multiline"
      className="max-w-full self-start"
      onClick={onChoose}
    >
      {RESTART_WORDS.chooseOther}
    </Button>
  );
}

function StartedBefore({
  gifts,
  focus,
  onAnother,
  onOther,
}: {
  gifts: Ready["restartedAs"];
  focus: boolean;
  onAnother: () => void;
  onOther: (() => void) | null;
}) {
  return (
    <StepFrame focus={focus}>
      <ul className="flex flex-col gap-3">
        {gifts.map((gift) => {
          const running = gift.state === "running";
          const day = checkoutDay(gift.startedOn);
          const sentenceId = `restarted-gift-${gift.groupId}`;

          return (
            <li key={gift.groupId} className="flex flex-col items-start gap-1">
              <p id={sentenceId}>
                {running
                  ? RESTART_WORDS.runningAlready(day)
                  : RESTART_WORDS.begunBefore(day)}
              </p>
              <TenantLink
                className={LINK}
                aria-describedby={sentenceId}
                href={`${MONTHLY_GIFTS}#${monthlyGiftAnchor(running ? gift.groupId : gift.startedFrom)}`}
              >
                {running ? RESTART_WORDS.seeRunning : RESTART_WORDS.seeBegun}
              </TenantLink>
            </li>
          );
        })}
      </ul>
      <p>{RESTART_WORDS.anotherQuestion}</p>
      <Button
        type="button"
        variant="outline"
        size="multiline"
        className="max-w-full self-start"
        onClick={onAnother}
      >
        {RESTART_WORDS.another}
      </Button>
      {onOther ? <OtherDestination onChoose={onOther} /> : null}
    </StepFrame>
  );
}

function Intro({
  terms,
  unconfirmed,
  checkAgain,
  focus,
  onOther,
}: {
  terms: Ready;
  unconfirmed: Ready["restartedAs"];
  checkAgain: boolean;
  focus: boolean;
  onOther: (() => void) | null;
}) {
  const step = useStepFocus(focus);

  return (
    <div
      ref={step}
      tabIndex={-1}
      className="flex flex-col gap-2 text-sm outline-none"
    >
      <p>{RESTART_WORDS.newGift(checkoutDay(terms.stoppedOn))}</p>
      <p className="text-muted-foreground">{RESTART_WORDS.notCarriedOver}</p>
      {unconfirmed.map((gift) => (
        <Alert key={gift.groupId} role="note">
          <AlertDescription>
            {RESTART_WORDS.begunBefore(checkoutDay(gift.startedOn))}
          </AlertDescription>
        </Alert>
      ))}
      {checkAgain ? (
        <Alert role="status">
          <AlertDescription>{RESTART_WORDS.checkAgain}</AlertDescription>
        </Alert>
      ) : null}
      {onOther ? <OtherDestination onChoose={onOther} /> : null}
    </div>
  );
}

type Step = {
  count: number;
  chosen: number | null;
  refused: boolean;
};

const FIRST_STEP: Step = { count: 0, chosen: null, refused: false };

const indexOfTarget = (terms: Ready, target: CheckoutTarget) =>
  terms.destinations.findIndex((destination) => {
    const own = destination.open ? targetOf(destination) : null;

    return own?.kind === target.kind && own.id === target.id;
  });

function heldTarget(terms: Ready, userId: string) {
  const tab = safeStorage("session");
  const held = rememberedPayment(tab);

  if (held?.mode !== "signed_in" || held.checkoutOwner !== `user:${userId}`) {
    return null;
  }

  const ofThisGift = held.restartOf === terms.groupId;

  if (
    !ofThisGift &&
    !pageGifts.mayHavePayment(safeStorage("local"), held.key)
  ) {
    forgetPayment(tab);

    return null;
  }

  return held.target && (ofThisGift || indexOfTarget(terms, held.target) !== -1)
    ? held.target
    : null;
}

function forgetFinished(groupId: string) {
  const tab = safeStorage("session");
  const shared = safeStorage("local");
  const paid = rememberedPayment(tab);

  if (
    paid?.restartOf === groupId &&
    !pageGifts.mayHavePayment(shared, paid.key)
  ) {
    forgetPayment(tab);
    forgetGiftKey(shared, paid.key).catch(() => undefined);
  }
}

function sentNothing(groupId: string) {
  return (
    rememberedPayment(safeStorage("session"))?.restartOf !== groupId &&
    !pageGifts.sentRestart(safeStorage("local"), groupId)
  );
}

function RestartSteps({
  terms,
  userId,
  step,
  anonymous,
  anonymousChoice,
  onAnonymousChoice,
  readAgain,
  onGiftEnded,
  renderGift,
}: {
  terms: Ready;
  userId: string;
  step: Step;
  anonymous: boolean;
  anonymousChoice: RestartedGift["anonymousChoice"];
  onAnonymousChoice: RestartedGift["onAnonymousChoice"];
  readAgain: (chosen: number | null, refused: boolean) => void;
  onGiftEnded: () => void;
  renderGift: RestartCheckoutProps["renderGift"];
}) {
  const several = terms.destinations.length > 1;

  const [held, setHeld] = useState(() =>
    step.count === 0 ? heldTarget(terms, userId) : null,
  );

  const [chosen, setChosen] = useState(() =>
    held ? indexOfTarget(terms, held) : (step.chosen ?? (several ? -1 : 0)),
  );

  const ownUnfinished = useMemo(
    () =>
      step.refused
        ? []
        : terms.destinations
            .filter((destination) => destination.open)
            .map(targetOf)
            .filter((own) =>
              pageGifts.unknownPaymentFor(
                safeStorage("local"),
                giftScope(`user:${userId}`, own),
              ),
            )
            .map((own) => own.id),
    [terms, step.refused, userId],
  );

  const [known, setKnown] = useState<string[]>([]);
  const [moved, setMoved] = useState(step.count > 0);
  const destination = terms.destinations[chosen];

  const target = useMemo(
    () => held ?? (destination?.open ? targetOf(destination) : null),
    [destination, held],
  );

  const forgetSettled = useEffectEvent(() => {
    for (const open of terms.destinations) {
      const own = open.open ? targetOf(open) : null;
      const scope = giftScope(`user:${userId}`, own);

      if (
        own &&
        scope &&
        !terms.restartedAs.some(
          (gift) =>
            gift.state === "unconfirmed" && gift.targets.includes(own.id),
        )
      ) {
        pageGifts
          .forgetSettledRestarts(safeStorage("local"), scope, terms.groupId)
          .catch(() => undefined);
      }
    }
  });

  useEffect(() => {
    if (held === null) {
      forgetSettled();
    }
  }, [held]);

  const chooseOther = () => {
    setMoved(true);
    setHeld(null);
    setKnown([]);
    setChosen(-1);
  };

  if (!target) {
    return (
      <Destinations
        terms={terms}
        focus={moved}
        choose={(index) => {
          setMoved(true);
          setChosen(index);
        }}
      />
    );
  }

  const earlier = terms.restartedAs.filter((gift) =>
    gift.targets.includes(target.id),
  );

  const toAskAbout = ownUnfinished.includes(target.id)
    ? earlier.filter((gift) => gift.state === "running")
    : earlier;

  if (
    held === null &&
    toAskAbout.some((gift) => !known.includes(gift.groupId))
  ) {
    return (
      <StartedBefore
        gifts={earlier}
        focus={moved}
        onOther={several ? chooseOther : null}
        onAnother={() => {
          forgetFinished(terms.groupId);
          setMoved(true);
          setKnown(earlier.map((gift) => gift.groupId));
        }}
      />
    );
  }

  return renderGift({
    link: {
      target,
      amountCents: destination?.amountCents ?? null,
      monthly: true,
      coverFees: terms.coverFees,
      anonymous,
      sourceSiteId: null,
      returnUrl: null,
      restart: {
        groupId: terms.groupId,
        known,
        amountUnknown: destination?.amountCents === null,
        hadFinalDate: terms.hadFinalDate,
        wasAnonymous: terms.wasAnonymous,
      },
    },
    renderIntro: ({ unfinished }) => (
      <Intro
        terms={terms}
        unconfirmed={
          held === null
            ? earlier.filter(
                (gift) =>
                  gift.state === "unconfirmed" && !known.includes(gift.groupId),
              )
            : []
        }
        checkAgain={step.refused && known.length === 0}
        focus={moved}
        onOther={several && !unfinished ? chooseOther : null}
      />
    ),
    renderAfterGift: ({ known: received, again }) => (
      <AfterGift
        onShown={onGiftEnded}
        next={several ? RESTART_WORDS.next : RESTART_WORDS.another}
        onNext={
          several || received
            ? () => {
                if (received) {
                  again();
                } else {
                  forgetPayment(safeStorage("session"));
                }

                readAgain(null, false);
              }
            : null
        }
      />
    ),
    anonymousChoice,
    onAnonymousChoice,
    onRestartRefused: () => readAgain(chosen === -1 ? null : chosen, true),
  });
}

function OwnRestart({
  groupId,
  anonymous,
  userId,
  renderGift,
}: {
  groupId: string;
  anonymous: boolean;
  userId: string;
  renderGift: RestartCheckoutProps["renderGift"];
}) {
  const { terms, refreshGifts } = useMonthlyRestart(groupId, userId);
  const [step, setStep] = useState(FIRST_STEP);
  const [reading, setReading] = useState(false);

  const [anonymousChoice, setAnonymousChoice] =
    useState<RestartedGift["anonymousChoice"]>(null);

  const staysAnonymous = anonymousChoice ?? anonymous;
  useEffect(() => {
    keepAnonymousInAddress(staysAnonymous);
  }, [staysAnonymous]);

  const retry = () => {
    terms.refetch().catch(() => undefined);
  };

  const readAgain = (chosen: number | null, refused: boolean) => {
    setReading(true);
    terms
      .refetch()
      .then(() => {
        setStep(({ count }) => ({ count: count + 1, chosen, refused }));
        setReading(false);

        return null;
      })
      .catch(() => setReading(false));
  };

  const readOnReturn = useEffectEvent((event: PageTransitionEvent) => {
    if (
      event.persisted &&
      !document.querySelector("[data-checkout-gift] form")
    ) {
      retry();
    }
  });

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => readOnReturn(event);
    window.addEventListener("pageshow", onPageShow);

    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  if (terms.isPending || reading) {
    return (
      <CheckoutFrame title={RESTART_WORDS.title} busy>
        <div
          role="status"
          aria-label="Loading your earlier gift"
          className="flex flex-col gap-4"
        >
          <Skeleton className="h-6 w-4/5" />
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </div>
      </CheckoutFrame>
    );
  }

  const charged = (text: string) => chargeKnown(text, sentNothing(groupId));

  if (terms.isError) {
    const status = "status" in terms.error ? terms.error.status : null;

    if (status === 401) {
      return <SignInNotice next={restartPath(groupId, staysAnonymous)} />;
    }

    if (status === 404) {
      return (
        <Notice text={charged(RESTART_WORDS.refused)} focus={step.count > 0}>
          <MonthlyGiftsLink />
        </Notice>
      );
    }

    return (
      <Notice
        text={charged(
          terms.error.message === "giving_unavailable"
            ? RESTART_WORDS.unavailable
            : RESTART_WORDS.unread,
        )}
        focus={step.count > 0}
      >
        <Button
          type="button"
          variant="outline"
          disabled={terms.isFetching}
          focusableWhenDisabled
          onClick={retry}
        >
          Try again
        </Button>
        <MonthlyGiftsLink />
      </Notice>
    );
  }

  if (terms.data.state !== "ready") {
    return (
      <Notice
        text={charged(RESTART_WORDS.notReady[terms.data.state])}
        focus={step.count > 0}
      >
        <MonthlyGiftsLink />
      </Notice>
    );
  }

  return (
    <RestartSteps
      key={step.count}
      terms={terms.data}
      userId={userId}
      step={step}
      anonymous={anonymous}
      anonymousChoice={anonymousChoice}
      onAnonymousChoice={setAnonymousChoice}
      readAgain={readAgain}
      onGiftEnded={() => {
        setAnonymousChoice((choice) => choice || null);
        refreshGifts();
      }}
      renderGift={renderGift}
    />
  );
}

export function RestartCheckout(props: RestartCheckoutProps) {
  const next = restartPath(props.groupId, props.anonymous);

  if (!props.onCore) {
    return (
      <Notice text={RESTART_WORDS.onCoreOnly}>
        {props.accountOrigin ? (
          <a className={LINK} href={`${props.accountOrigin}${next}`}>
            Go to your Donor Portal
          </a>
        ) : null}
      </Notice>
    );
  }

  if (props.sessionUnavailable) {
    return <Notice text={CHECKOUT_WORDS.unavailable} />;
  }

  if (!props.signedInUserId) {
    return <SignInNotice next={next} />;
  }

  return (
    <OwnRestart
      key={props.signedInUserId}
      groupId={props.groupId}
      anonymous={props.anonymous}
      userId={props.signedInUserId}
      renderGift={props.renderGift}
    />
  );
}
