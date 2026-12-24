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
  forgetPayment,
  pageGifts,
  rememberedPayment,
  safeStorage,
} from "./checkout-gift-key";
import { restartPath } from "./checkout-targets";
import type { CheckoutLink, CheckoutTarget } from "./checkout-targets";
import { CHECKOUT_WORDS, checkoutDay, RESTART_WORDS } from "./checkout-words";

import { monthlyGiftAnchor } from "@/lib/monthly-gifts";

type Ready = Extract<MonthlyRestart, { state: "ready" }>;

type Destination = Ready["destinations"][number];

export type RestartedGift = {
  link: CheckoutLink;
  intro: ReactNode;
  renderAfterGift: (gift: { known: boolean; again: () => void }) => ReactNode;
  onRestartRefused: () => void;
};

type RestartCheckoutProps = {
  groupId: string;
  onCore: boolean;
  signedInUserId: string | null;
  sessionUnavailable: boolean;
  accountOrigin: string | null;
  renderGift: (gift: RestartedGift) => ReactNode;
};

const MONTHLY_GIFTS = "/donor-dashboard/pledges";

const LINK = "text-sm underline pointer-coarse:py-3";

const targetOf = (destination: Destination): CheckoutTarget =>
  destination.fundId === undefined
    ? { kind: "missionary", id: destination.missionaryId }
    : { kind: "fund", id: destination.fundId };

function nameOf(destination: Destination) {
  return (
    destination.label ??
    (destination.fundId === undefined
      ? RESTART_WORDS.aMissionary
      : RESTART_WORDS.aFund)
  );
}

function MonthlyGiftsLink() {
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

function SignInNotice({ groupId }: { groupId: string }) {
  return (
    <Notice text={RESTART_WORDS.signIn}>
      <TenantLink
        className={LINK}
        href={`/login?next=${encodeURIComponent(restartPath(groupId))}`}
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
      <p>{RESTART_WORDS.oneAtATime(terms.destinations.length)}</p>
      <ul className="flex flex-col divide-y divide-border">
        {terms.destinations.map((destination, index) => {
          const { id } = targetOf(destination);
          const name = nameOf(destination);

          return (
            <li
              key={id}
              className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0"
            >
              {destination.open ? (
                <p className="font-medium wrap-anywhere">{name}</p>
              ) : null}
              <p>{formatCurrency(destination.amountCents / 100)} a month</p>
              {terms.restartedAs
                .filter((gift) => gift.targets.includes(id))
                .map((gift) => (
                  <p
                    key={gift.groupId}
                    className="text-sm text-muted-foreground"
                  >
                    {startedLine(gift)}
                  </p>
                ))}
              {destination.open ? (
                <Button
                  type="button"
                  variant="outline"
                  size="multiline"
                  className="max-w-full self-start"
                  onClick={() => choose(index)}
                >
                  {RESTART_WORDS.start(name)}
                </Button>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {CHECKOUT_WORDS.unavailable}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <MonthlyGiftsLink />
    </StepFrame>
  );
}

function RunningAlready({
  gifts,
  focus,
  onAnother,
}: {
  gifts: Ready["restartedAs"];
  focus: boolean;
  onAnother: () => void;
}) {
  return (
    <StepFrame focus={focus}>
      <ul className="flex flex-col gap-3">
        {gifts.map((gift) => (
          <li key={gift.groupId} className="flex flex-col items-start gap-1">
            <p>{RESTART_WORDS.runningAlready(checkoutDay(gift.startedOn))}</p>
            <TenantLink
              className={LINK}
              href={`${MONTHLY_GIFTS}#${monthlyGiftAnchor(gift.groupId)}`}
            >
              {RESTART_WORDS.seeRunning}
            </TenantLink>
          </li>
        ))}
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
    </StepFrame>
  );
}

function Intro({
  terms,
  unconfirmed,
  checkAgain,
  focus,
}: {
  terms: Ready;
  unconfirmed: Ready["restartedAs"];
  checkAgain: boolean;
  focus: boolean;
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
    </div>
  );
}

type Step = {
  count: number;
  chosen: number | null;
  refused: boolean;
};

const FIRST_STEP: Step = { count: 0, chosen: null, refused: false };

function heldDestination(terms: Ready, userId: string) {
  const tab = safeStorage("session");
  const held = rememberedPayment(tab);

  if (held?.mode !== "signed_in" || held.checkoutOwner !== `user:${userId}`) {
    return null;
  }

  if (
    held.restartOf !== terms.groupId &&
    !pageGifts.mayHavePayment(safeStorage("local"), held.key)
  ) {
    forgetPayment(tab);

    return null;
  }

  const index = terms.destinations.findIndex((destination) => {
    const target = targetOf(destination);

    return held.target?.kind === target.kind && held.target.id === target.id;
  });

  return index === -1 ? null : index;
}

function RestartSteps({
  terms,
  userId,
  step,
  readAgain,
  refreshGifts,
  renderGift,
}: {
  terms: Ready;
  userId: string;
  step: Step;
  readAgain: (chosen: number | null, refused: boolean) => void;
  refreshGifts: () => void;
  renderGift: RestartCheckoutProps["renderGift"];
}) {
  const several = terms.destinations.length > 1;

  const [held] = useState(() =>
    step.count === 0 ? heldDestination(terms, userId) : null,
  );

  const [chosen, setChosen] = useState(
    held ?? step.chosen ?? (several ? null : 0),
  );

  const [known, setKnown] = useState<string[]>([]);
  const [moved, setMoved] = useState(step.count > 0);
  const destination = chosen === null ? undefined : terms.destinations[chosen];

  const target = useMemo(
    () => (destination ? targetOf(destination) : null),
    [destination],
  );

  if (!destination || !target) {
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

  const running = earlier.filter((gift) => gift.state === "running");

  if (
    destination.open &&
    held === null &&
    running.some((gift) => !known.includes(gift.groupId))
  ) {
    return (
      <RunningAlready
        gifts={running}
        focus={moved}
        onAnother={() => {
          setMoved(true);
          setKnown(running.map((gift) => gift.groupId));
        }}
      />
    );
  }

  return renderGift({
    link: {
      target,
      amountCents: destination.amountCents,
      monthly: true,
      coverFees: terms.coverFees,
      sourceSiteId: null,
      returnUrl: null,
      restart: {
        groupId: terms.groupId,
        known,
        hadFinalDate: terms.hadFinalDate,
        wasAnonymous: terms.wasAnonymous,
      },
    },
    intro: (
      <Intro
        terms={terms}
        unconfirmed={
          held === null
            ? earlier.filter((gift) => gift.state === "unconfirmed")
            : []
        }
        checkAgain={step.refused && known.length === 0}
        focus={moved}
      />
    ),
    renderAfterGift: ({ known: received, again }) => (
      <AfterGift
        onShown={refreshGifts}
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
    onRestartRefused: () => readAgain(chosen, true),
  });
}

function OwnRestart({
  groupId,
  userId,
  renderGift,
}: {
  groupId: string;
  userId: string;
  renderGift: RestartCheckoutProps["renderGift"];
}) {
  const { terms, refreshGifts } = useMonthlyRestart(groupId, userId);
  const [step, setStep] = useState(FIRST_STEP);
  const [reading, setReading] = useState(false);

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

  if (terms.isError) {
    const status = "status" in terms.error ? terms.error.status : null;

    if (status === 401) {
      return <SignInNotice groupId={groupId} />;
    }

    if (status === 404) {
      return (
        <Notice text={RESTART_WORDS.refused} focus={step.count > 0}>
          <MonthlyGiftsLink />
        </Notice>
      );
    }

    return (
      <Notice
        text={
          terms.error.message === "giving_unavailable"
            ? CHECKOUT_WORDS.unavailable
            : RESTART_WORDS.unread
        }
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
        text={RESTART_WORDS.notReady[terms.data.state]}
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
      readAgain={readAgain}
      refreshGifts={refreshGifts}
      renderGift={renderGift}
    />
  );
}

export function RestartCheckout(props: RestartCheckoutProps) {
  if (!props.onCore) {
    return (
      <Notice text={RESTART_WORDS.onCoreOnly}>
        {props.accountOrigin ? (
          <a
            className={LINK}
            href={`${props.accountOrigin}${restartPath(props.groupId)}`}
          >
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
    return <SignInNotice groupId={props.groupId} />;
  }

  return (
    <OwnRestart
      key={props.signedInUserId}
      groupId={props.groupId}
      userId={props.signedInUserId}
      renderGift={props.renderGift}
    />
  );
}
