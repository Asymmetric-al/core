"use client";

import {
  quoteGiftProcessingFee,
  USD_GIFT_BOUNDS_CENTS,
} from "@asym/api/donate/fee-policy";
import { TenantLink } from "@asym/auth/tenant-navigation";
import {
  isDocumentSessionAuthorityWithheld,
  readDocumentScopeForSend,
  useDocumentSessionGuard,
} from "@asym/database/document-scope";
import { readBrowserSessionSignal } from "@asym/database/document-session";
import { ownApiFetch } from "@asym/database/own-api";
import { formatCurrency } from "@asym/lib/utils";
import { useShortcut } from "@asym/ui/components/primitives/shortcut";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card } from "@asym/ui/components/shadcn/card";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import type { Stripe } from "@stripe/stripe-js";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  forgetGiftKey,
  forgetPayment,
  pageGifts,
  rememberedPayment,
  canRestoreHeldPayment,
  rememberPayment,
  safeStorage,
  takeSecretFromAddress,
} from "./checkout-gift-key";
import type { GiftKeyInputs, StoredPayment } from "./checkout-gift-key";
import { CheckoutRepeatPrompt } from "./checkout-repeat-prompt";
import {
  checkoutPath,
  giftHandOffHref,
  handOffReturn,
  parseTypedAmount,
  wayBackHref,
} from "./checkout-targets";
import type { CheckoutLink, CheckoutTarget } from "./checkout-targets";
import { CheckoutTurnstile } from "./checkout-turnstile";
import {
  amountBounds,
  CHECKOUT_WORDS,
  FINAL_STATES,
  intakeRefusalWords,
  claimWords,
  notStoredWords,
  paymentStateNotice,
  readRefusal,
  recipientLine,
  repeatPromptWords,
  repeatRecipient,
} from "./checkout-words";
import type {
  CheckoutNotice,
  HeldPayment,
  RepeatPrompt,
} from "./checkout-words";

export type CheckoutSurface = "website" | "donor_account";

export type CheckoutPageClientProps = {
  link: CheckoutLink;
  surface: CheckoutSurface;
  siteId: string | null;
  accountOrigin: string | null;
  websiteHost: string | null;
  accountLinks: boolean;
  turnstileSiteKey: string;
  signedInEmail?: string | null;
  signedInUserId?: string | null;
  sessionUnavailable?: boolean;
};

type Config =
  | { state: "idle" | "loading" | "unavailable" | "sign_in"; failed?: boolean }
  | { state: "no_account"; guestHost: string | null }
  | {
      state: "ready";
      verifiedHeldKey: string | null;
      actorUserId: string | null;
      publishableKey: string;
      account: string;
      wayBackHost: string | null;
      recipientName: string | null;
      needsLegalName: boolean;
    };

type ReadyConfig = Extract<Config, { state: "ready" }>;

const IDLE: Config = { state: "idle" };
const LOADING: Config = { state: "loading" };
const SIGN_IN: Config = { state: "sign_in" };
const NOT_KNOWN: Config = { state: "unavailable", failed: true };

type ConfigAnswer =
  | { kind: "ready"; config: ReadyConfig }
  | {
      kind: "refused" | "unknown";
      status: number;
      body: Record<string, unknown> | null;
    };

type Outcome = {
  notice: CheckoutNotice;
  final: boolean;
  known?: boolean;
  signIn?: boolean;
  signInOnly?: boolean;
  cancelled?: boolean;
  key?: string;
  wayBack?: boolean;
  guestHost?: string;
  refusal?: GivingRefusal;
};

type WayBack = { host: string; href: string } | null;

type GuestInstead = { href: string } | null;

const DEFAULT_CENTS = 2500;

const COVER_FEE_LABEL =
  "Add the card fee so the full amount reaches the ministry";

const OPEN_STATES = new Set([
  "requires_payment_method",
  "requires_confirmation",
  "requires_action",
]);

const LOST: Outcome = {
  notice: { tone: "error", text: CHECKOUT_WORDS.lostConnection },
  final: false,
};

function CheckoutDetailsSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading gift details"
      className="flex flex-col gap-6"
    >
      <Skeleton className="h-6 w-4/5" />
      <Field>
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-9 w-full" />
      </Field>
      <div aria-hidden="true" className="flex items-center gap-3">
        <Skeleton className="size-4 shrink-0" />
        <span className="invisible text-sm">{COVER_FEE_LABEL}</span>
      </div>
    </div>
  );
}

type RepeatDecision = "confirmed_repeat" | "confirmed_unchecked";

function readRepeat(value: unknown): RepeatPrompt | null {
  if (!isRecord(value)) {
    return null;
  }

  const { state, amountCents, priorAmountCents, minutesAgo } = value;

  if (typeof amountCents !== "number") {
    return null;
  }

  if (state === "unavailable") {
    return { state, amountCents };
  }

  if (
    (state === "paid" || state === "processing") &&
    typeof priorAmountCents === "number" &&
    typeof minutesAgo === "number"
  ) {
    return { state, amountCents, priorAmountCents, minutesAgo };
  }

  return null;
}

const say = (text: string, final = false): Outcome => ({
  notice: { tone: "error", text },
  final,
});

const paymentOver = (status: string) =>
  FINAL_STATES.has(status) || status === "canceled";

function outcomeOf(payment: HeldPayment): Outcome {
  return {
    notice: paymentStateNotice(payment),
    final: FINAL_STATES.has(payment.status),
    known: payment.status === "succeeded",
    cancelled: payment.status === "canceled",
  };
}

const { min: MIN_TOTAL_CENTS, max: MAX_TOTAL_CENTS } = USD_GIFT_BOUNDS_CENTS;

function withinBounds(amountCents: number, coverFees: boolean) {
  const total = amountCents + feeCents(amountCents, coverFees);

  return total >= MIN_TOTAL_CENTS && total <= MAX_TOTAL_CENTS;
}

const boundedTotal = (total: number) =>
  Math.min(MAX_TOTAL_CENTS, Math.max(MIN_TOTAL_CENTS, total));

const subscribeNowhere = () => () => undefined;

const subscribeShared = (onChange: () => void) => {
  window.addEventListener("storage", onChange);

  return () => window.removeEventListener("storage", onChange);
};

function targetLine(target: CheckoutTarget | null, amountCents: number) {
  return target?.kind === "missionary"
    ? { missionaryId: target.id, amountCents }
    : { fundId: target?.id ?? "", amountCents };
}

function feeCents(amountCents: number, coverFees: boolean) {
  if (!coverFees || amountCents <= 0) {
    return 0;
  }

  return quoteGiftProcessingFee({
    giftAmountCents: amountCents,
    coverFees: true,
    paymentMethod: "card",
  }).coverAmountCents;
}

const amountTextOf = (cents: number) => (cents / 100).toFixed(2);

function sameTarget(held: StoredPayment, target: CheckoutTarget | null) {
  return Boolean(
    target && held.target?.kind === target.kind && held.target.id === target.id,
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function heldOf(
  intent:
    | {
        status: string;
        last_payment_error?: { code?: string; type?: string } | null;
      }
    | undefined,
): HeldPayment | null {
  if (!intent?.status) {
    return null;
  }

  const failed = intent.last_payment_error;

  return {
    status: intent.status,
    last_payment_error: failed
      ? { code: failed.code, type: failed.type }
      : null,
  };
}

async function retrieve(
  stripe: Stripe | null,
  clientSecret: string,
): Promise<HeldPayment | null> {
  if (!stripe) {
    return null;
  }

  const result = await stripe.retrievePaymentIntent(clientSecret);

  return heldOf(result.paymentIntent);
}

const ownerOf = (accountSurface: boolean, userId: string | null) =>
  accountSurface ? (userId ? `user:${userId}` : null) : "guest";

const OLD_OWNER_FORM = "login:";

const oldOwnerOf = (accountSurface: boolean, email: string | null) =>
  accountSurface && email
    ? `${OLD_OWNER_FORM}${email.trim().toLowerCase()}`
    : null;

const giftScope = (owner: string | null, target: CheckoutTarget | null) =>
  owner && target ? `${owner}|${target.kind}:${target.id}` : null;

function liveCheckoutOwner(): string | null {
  return readBrowserSessionSignal() ?? null;
}

function ownsPayment(
  stored: StoredPayment,
  mode: "guest" | "signed_in",
  checkoutOwner: string | null,
  oldOwner: string | null = null,
) {
  if (!checkoutOwner) {
    return false;
  }

  if (stored.mode === undefined && mode === "signed_in") {
    return (
      stored.owner === checkoutOwner ||
      (oldOwner !== null && stored.owner === oldOwner)
    );
  }

  return (
    (stored.checkoutOwner === undefined ||
      stored.checkoutOwner === checkoutOwner ||
      (oldOwner !== null && stored.checkoutOwner === oldOwner)) &&
    canRestoreHeldPayment(stored, mode, liveCheckoutOwner())
  );
}

const inOldForm = (held: StoredPayment) =>
  (held.checkoutOwner ?? held.owner)?.startsWith(OLD_OWNER_FORM) === true;

function paymentAtLoad(
  target: CheckoutTarget | null,
  owner: string | null,
  oldOwner: string | null,
) {
  if (typeof window === "undefined") {
    return null;
  }

  const stored = rememberedPayment(safeStorage("session"));

  return stored &&
    ownsPayment(
      stored,
      owner === "guest" ? "guest" : "signed_in",
      owner,
      oldOwner,
    ) &&
    sameTarget(stored, target)
    ? { key: stored.key, legacy: inOldForm(stored) }
    : null;
}

function heldKeyFor(
  target: CheckoutTarget,
  surface: CheckoutSurface,
  owner: string | null,
  oldOwner: string | null,
): string | null {
  if (
    surface !== "donor_account" ||
    typeof window === "undefined" ||
    isDocumentSessionAuthorityWithheld()
  ) {
    return null;
  }

  const stored = rememberedPayment(safeStorage("session"));

  return stored &&
    ownsPayment(
      stored,
      owner === "guest" ? "guest" : "signed_in",
      owner,
      oldOwner,
    ) &&
    sameTarget(stored, target)
    ? stored.key
    : (pageGifts.sharedHeldKey(
        safeStorage("local"),
        giftScope(owner, target),
      ) ??
        pageGifts.sharedHeldKey(
          safeStorage("local"),
          giftScope(oldOwner, target),
        ));
}

function returnHostFor(
  surface: CheckoutSurface,
  returnUrl: string | null,
): string | null {
  if (surface !== "donor_account" || !returnUrl || !URL.canParse(returnUrl)) {
    return null;
  }

  return new URL(returnUrl).host || null;
}

type GivingRefusal = ReturnType<typeof readRefusal>;

function askGiving(
  target: CheckoutTarget,
  surface: CheckoutSurface,
  sourceSiteId: string | null,
  heldKey: string | null,
  returnHost: string | null = null,
): Promise<Response> {
  return ownApiFetch("/api/checkout/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      targets: [
        target.kind === "fund"
          ? { fundId: target.id }
          : { missionaryId: target.id },
      ],
      surface,
      ...(sourceSiteId ? { sourceSiteId } : {}),
      ...(heldKey ? { key: heldKey } : {}),
      ...(returnHost ? { returnHost } : {}),
    }),
  });
}

function readyConfigOf(
  body: Record<string, unknown>,
  requestedKey: string | null,
  surface: CheckoutSurface,
): ReadyConfig | null {
  const { publishableKey, connectedAccountId: account } = body;

  if (typeof publishableKey !== "string" || typeof account !== "string") {
    return null;
  }

  const recipientName =
    typeof body.recipientName === "string" ? body.recipientName.trim() : "";

  return {
    state: "ready",
    verifiedHeldKey:
      requestedKey && body.verifiedHeldKey === requestedKey
        ? requestedKey
        : null,
    actorUserId:
      requestedKey && typeof body.actorUserId === "string"
        ? body.actorUserId
        : null,
    publishableKey,
    account,
    wayBackHost: typeof body.wayBackHost === "string" ? body.wayBackHost : null,
    recipientName: recipientName || null,
    needsLegalName: surface === "donor_account" && body.needsLegalName === true,
  };
}

async function readConfigAnswer(
  response: Response,
  surface: CheckoutSurface,
  requestedKey: string | null = null,
): Promise<ConfigAnswer> {
  const raw: unknown = await response.json().catch(() => null);
  const body = isRecord(raw) ? raw : null;

  const ready =
    response.ok && body ? readyConfigOf(body, requestedKey, surface) : null;

  if (ready) {
    return { kind: "ready", config: ready };
  }

  const refused = !response.ok && response.status < 500 && body !== null;

  return {
    kind: refused ? "refused" : "unknown",
    status: response.status,
    body,
  };
}

function configOf(answer: ConfigAnswer, surface: CheckoutSurface): Config {
  if (answer.kind === "ready") {
    return answer.config;
  }

  if (answer.kind === "unknown") {
    return NOT_KNOWN;
  }

  const body = answer.body ?? {};

  if (answer.status === 401 && surface === "donor_account") {
    return SIGN_IN;
  }

  if (answer.status === 403 && body.error === "no_donor_account") {
    return {
      state: "no_account",
      guestHost:
        typeof body.guestGivingHost === "string" && body.guestGivingHost
          ? body.guestGivingHost
          : null,
    };
  }

  return { state: "unavailable", failed: false };
}

type PressRefusal = { refusal: GivingRefusal; forget: boolean };

async function refusalToGive(
  target: CheckoutTarget | null,
  surface: CheckoutSurface,
  sourceSiteId: string | null,
  heldKey: string,
): Promise<PressRefusal | "unreached" | null> {
  if (!target) {
    return {
      refusal: readRefusal(503, { error: "giving_unavailable" }),
      forget: false,
    };
  }

  try {
    const answer = await readConfigAnswer(
      await askGiving(target, surface, sourceSiteId, heldKey),
      surface,
    );

    if (answer.kind === "ready") {
      return null;
    }

    if (answer.kind === "unknown" && typeof answer.body?.error !== "string") {
      return "unreached";
    }

    return {
      refusal: readRefusal(answer.status, answer.body ?? {}),
      forget: answer.kind === "refused",
    };
  } catch {
    return "unreached";
  }
}

const sessionEnded = () =>
  isDocumentSessionAuthorityWithheld() ||
  readDocumentScopeForSend().kind === "retired";

async function providerAllowed(owner: string, stop: () => boolean) {
  if (stop()) {
    return false;
  }

  if (owner === "guest") {
    return true;
  }

  try {
    const response = await ownApiFetch("/api/auth/session", {
      cache: "no-store",
    });

    const body: unknown = response.ok ? await response.json() : null;

    return (
      !stop() &&
      isRecord(body) &&
      isRecord(body.user) &&
      typeof body.user.id === "string" &&
      owner === `user:${body.user.id}`
    );
  } catch {
    return false;
  }
}

async function readHeld(
  held: StoredPayment,
  owner: string,
  stop: () => boolean,
): Promise<HeldPayment | null> {
  const stripe = await loadStripe(held.publishableKey, {
    stripeAccount: held.account,
  });

  if (!(await providerAllowed(owner, stop)) || stop()) {
    return null;
  }

  return await retrieve(stripe, held.clientSecret);
}

function WayBackLink(props: { wayBack: NonNullable<WayBack> }) {
  return (
    <a className="text-sm underline" href={props.wayBack.href} rel="noreferrer">
      Back to {props.wayBack.host}
    </a>
  );
}

function GuestGivingLink(props: { host: string; href: string }) {
  return (
    <a className="text-sm underline" href={props.href}>
      Give as a guest on {props.host}
    </a>
  );
}

function FinalView(props: {
  outcome: Outcome;
  wayBack: WayBack;
  onAgain: () => void;
  anotherPayment: boolean;
  client: CheckoutPageClientProps;
}) {
  const { surface, siteId, accountOrigin } = props.client;

  const claimHref =
    surface === "donor_account" && siteId
      ? "/auth/claim"
      : siteId && accountOrigin
        ? `${accountOrigin}/auth/hand-off?${new URLSearchParams({ site: siteId, to: "claim" })}`
        : null;

  const announced = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = announced.current;

    if (!node) {
      return;
    }

    node.focus({ preventScroll: true });

    if (typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "start" });
    }
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <div ref={announced} role="status" tabIndex={-1} className="scroll-mt-28">
        <Alert role="none">
          <AlertDescription>{props.outcome.notice.text}</AlertDescription>
        </Alert>
      </div>
      {props.outcome.known && claimHref ? (
        <Alert role="note">
          <AlertDescription>
            <a
              href={claimHref}
              className={buttonVariants({
                variant: "link",
                className: "h-auto whitespace-normal p-0",
              })}
            >
              {CHECKOUT_WORDS.claimOffer}
            </a>
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {props.outcome.known && !props.anotherPayment ? (
          <Button type="button" variant="outline" onClick={props.onAgain}>
            Give again
          </Button>
        ) : null}
        {props.wayBack && props.outcome.known && !props.anotherPayment ? (
          <WayBackLink wayBack={props.wayBack} />
        ) : null}
      </div>
    </div>
  );
}

function GiveForm(props: {
  client: CheckoutPageClientProps;
  config: Extract<Config, { state: "ready" }>;
  amountCents: number;
  amountValid: boolean;
  amountInBounds: boolean;
  onAmountRefused: () => void;
  coverFees: boolean;
  mode: "guest" | "signed_in";
  sourceSiteId: string | null;
  signInHref: string | null;
  guestInstead: GuestInstead;
  guestHref: (host: string) => string;
  wayBack: WayBack;
  owner: string;
  scope: string | null;
  oldScope: string | null;
  heldOutcome: Outcome | null;
  paymentUnknown: boolean;
  onFinal: (final: boolean) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [nameChecked, setNameChecked] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [busy, setBusy] = useState(false);
  const giving = useRef(false);
  const [touched, setTouched] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const [repeat, setRepeat] = useState<(RepeatPrompt & { key: string }) | null>(
    null,
  );

  const openRepeatKey = useRef<string | null>(null);
  const giveRef = useRef<HTMLButtonElement>(null);
  const focusGive = useRef(false);

  const total =
    props.amountCents + feeCents(props.amountCents, props.coverFees);

  const signedIn = props.mode === "signed_in";
  const needsLegalName = signedIn && props.config.needsLegalName;
  const shown = touched ? outcome : (outcome ?? props.heldOutcome);
  const { onFinal, onBusy } = props;
  const isFinal = Boolean(shown?.final);
  useEffect(() => {
    onFinal(isFinal);
  }, [onFinal, isFinal]);
  useEffect(() => {
    onBusy?.(busy);
  }, [onBusy, busy]);
  useEffect(() => () => onBusy?.(false), [onBusy]);

  const freshChallenge = () => {
    setToken(null);
    setResetSignal((n) => n + 1);
  };

  const contactEmail = signedIn ? (props.client.signedInEmail ?? "") : email;
  const trimmedFirstName = firstName.trim();
  const trimmedLastName = lastName.trim();

  const firstNameError =
    nameChecked && needsLegalName && trimmedFirstName === ""
      ? "Enter your first name."
      : null;

  const lastNameError =
    nameChecked && needsLegalName && trimmedLastName === ""
      ? "Enter your last name."
      : null;

  const collectName = !signedIn || needsLegalName;

  const name = collectName
    ? `${trimmedFirstName} ${trimmedLastName}`.trim()
    : "";

  const giftInputs = (): GiftKeyInputs => ({
    lines: [targetLine(props.client.link.target, props.amountCents)],
    coverFees: props.coverFees,
    isAnonymous: anonymous,
    surface: props.client.surface,
    mode: props.mode,
    contact: collectName
      ? {
          email: contactEmail,
          firstName: needsLegalName ? trimmedFirstName : firstName,
          lastName: needsLegalName ? trimmedLastName : lastName,
        }
      : { email: contactEmail },
    sourceSiteId: props.sourceSiteId,
  });

  const mounted = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    mounted.current = controller;

    return () => controller.abort();
  }, []);
  const ownerNow = useRef(props.owner);
  useEffect(() => {
    ownerNow.current = props.owner;
  }, [props.owner]);

  const refusePayment = (
    shared: ReturnType<typeof safeStorage>,
    tab: ReturnType<typeof safeStorage>,
    key: string,
  ) => {
    const mayExist = pageGifts.mayHavePayment(shared, key);
    forgetPayment(tab);
    pageGifts.release(key);
    setOutcome(say(notStoredWords(mayExist)));
  };

  const settle = (payment: HeldPayment, key: string, replayed = false) => {
    const result = outcomeOf(payment);

    if (payment.status === "succeeded") {
      void pageGifts.markKnown(safeStorage("local"), key);
    }

    if (payment.status === "canceled") {
      void forgetGiftKey(safeStorage("local"), key);
      forgetPayment(safeStorage("session"));
    }

    setOutcome(
      replayed && payment.status === "succeeded"
        ? {
            ...result,
            key,
            notice: { tone: "success", text: CHECKOUT_WORDS.alreadyReceived },
          }
        : { ...result, key },
    );
  };

  const confirmWith = async (
    clientSecret: string,
    key: string,
    replayed = false,
    gone: () => boolean = () => false,
  ) => {
    if (!stripe || !elements) {
      return setOutcome(LOST);
    }

    if (!pageGifts.holds(key)) {
      return setOutcome(
        say(replayed ? CHECKOUT_WORDS.unconfirmed : CHECKOUT_WORDS.notStarted),
      );
    }

    if (gone()) {
      return;
    }

    const canConfirm = await providerAllowed(props.owner, gone);

    if (gone()) {
      return;
    }

    if (!canConfirm || !pageGifts.holds(key)) {
      return setOutcome(LOST);
    }

    const confirmed = await stripe.confirmPayment({
      elements,
      clientSecret,
      confirmParams: {
        return_url: window.location.href,
        payment_method_data: {
          billing_details: name
            ? { email: contactEmail, name }
            : { email: contactEmail },
        },
      },
      redirect: "if_required",
    });

    if (gone()) {
      return;
    }

    if (!confirmed.error) {
      return settle(
        heldOf(confirmed.paymentIntent) ?? { status: "processing" },
        key,
      );
    }

    const { code, type, message } = confirmed.error;

    if (code === "payment_intent_authentication_failure") {
      return setOutcome(say(CHECKOUT_WORDS.cancelled));
    }

    if (type === "card_error") {
      if (signedIn && code === "card_declined") {
        await pageGifts.markKnown(safeStorage("local"), key);
      }

      if (gone()) {
        return;
      }

      return setOutcome(say(CHECKOUT_WORDS.declined));
    }

    if (type === "validation_error") {
      return setOutcome(say(message ?? CHECKOUT_WORDS.unconfirmed));
    }

    const canRead = await providerAllowed(props.owner, gone);

    if (gone()) {
      return;
    }

    if (!canRead) {
      return setOutcome(LOST);
    }

    const current = await retrieve(stripe, clientSecret).catch(() => null);

    if (gone()) {
      return;
    }

    if (current && paymentOver(current.status)) {
      return settle(current, key, replayed);
    }

    setOutcome(LOST);
  };

  const repeatWords = repeat
    ? repeatPromptWords(
        repeat,
        repeatRecipient(
          props.client.link.target?.kind === "missionary"
            ? "missionary"
            : "fund",
          props.config.recipientName,
        ),
        (cents) => formatCurrency(cents / 100),
      )
    : null;

  useEffect(() => {
    openRepeatKey.current = repeat?.key ?? null;

    if (repeat || !focusGive.current) {
      return;
    }

    focusGive.current = false;
    giveRef.current?.focus();
  }, [repeat]);

  const termsKey = JSON.stringify([
    props.amountValid,
    props.amountInBounds,
    giftInputs(),
  ]);

  const termsNow = useRef(termsKey);
  useEffect(() => {
    termsNow.current = termsKey;
  }, [termsKey]);

  useEffect(() => {
    const key = openRepeatKey.current;

    if (!key) {
      return;
    }

    openRepeatKey.current = null;
    void forgetGiftKey(safeStorage("local"), key, safeStorage("session"));
    setRepeat(null);
  }, [termsKey]);

  const stopRepeat = () => {
    if (!repeat || giving.current) {
      return;
    }

    openRepeatKey.current = null;
    focusGive.current = true;
    setRepeat(null);
    void forgetGiftKey(
      safeStorage("local"),
      repeat.key,
      safeStorage("session"),
    );
    setTouched(true);
    setOutcome({
      notice: { tone: "info", text: CHECKOUT_WORDS.repeatStopped },
      final: false,
      wayBack: true,
    });
  };

  useShortcut(repeat ? "escape" : null, () => stopRepeat(), {
    description: "Stop the earlier-gift prompt and take no payment",
    allowInInput: true,
    within: () => document.querySelector("[data-checkout-gift]"),
  });

  const give = async (decision?: RepeatDecision) => {
    if (giving.current || !stripe || !elements || !props.amountValid) {
      return;
    }

    if (!props.amountInBounds) {
      props.onAmountRefused();

      return;
    }

    if (needsLegalName && (trimmedFirstName === "" || trimmedLastName === "")) {
      setNameChecked(true);
      document
        .getElementById(
          trimmedFirstName === ""
            ? "checkout-first-name"
            : "checkout-last-name",
        )
        ?.focus();

      return;
    }

    const signal = mounted.current?.signal;
    const owner = props.owner;
    const sessionOwner = signedIn ? liveCheckoutOwner() : null;

    const gone = () =>
      signal?.aborted === true ||
      ownerNow.current !== owner ||
      sessionEnded() ||
      (signedIn && sessionOwner !== liveCheckoutOwner());

    if (gone()) {
      return;
    }

    let claimedKey: string | null = null;
    giving.current = true;
    setBusy(true);
    setTouched(true);
    setOutcome(null);

    try {
      const submitted = await elements.submit();

      if (gone()) {
        return;
      }

      if (submitted.error) {
        const mayExist =
          pageGifts.unknownPaymentFor(safeStorage("local"), [
            props.scope,
            props.oldScope,
          ]) ||
          (await pageGifts.paymentMayExistFor(
            giftInputs(),
            safeStorage("local"),
          ));

        if (gone()) {
          return;
        }

        setOutcome(
          say(
            submitted.error.message ??
              (mayExist
                ? CHECKOUT_WORDS.unconfirmed
                : CHECKOUT_WORDS.notStarted),
          ),
        );

        return;
      }

      openRepeatKey.current = null;
      setRepeat(null);
      const tab = safeStorage("session");
      const shared = safeStorage("local");

      const differentGift =
        signedIn &&
        props.scope &&
        (await pageGifts.holdsDifferentGift(
          shared,
          tab,
          props.scope,
          giftInputs(),
        ));

      if (gone()) {
        return;
      }

      if (differentGift) {
        setOutcome(say(CHECKOUT_WORDS.earlierUnconfirmed));

        return;
      }

      const claimed = await pageGifts
        .claim(giftInputs(), shared, {
          tab,
          target: props.scope,
          owner: sessionOwner,
          signal,
        })
        .then((answer) => {
          if (answer.state === "held") {
            claimedKey = answer.key;
          }

          return answer;
        });

      if (gone()) {
        return;
      }

      if (claimed.state !== "held") {
        setOutcome(say(claimWords(claimed)));

        return;
      }

      const { key, reused, digest } = claimed;
      const held = rememberedPayment(tab);

      if (held?.key === key) {
        if (!ownsPayment(held, props.mode, owner)) {
          pageGifts.release(key);
          setOutcome(LOST);

          return;
        }

        if (signedIn) {
          const refusal = await refusalToGive(
            props.client.link.target,
            props.client.surface,
            props.sourceSiteId,
            key,
          );

          if (gone()) {
            return;
          }

          if (refusal === "unreached") {
            pageGifts.release(key);
            setOutcome(LOST);

            return;
          }

          if (refusal) {
            if (refusal.forget) {
              forgetPayment(tab);
            }

            pageGifts.release(key);
            setOutcome({
              key,
              notice: {
                tone: "error",
                text: intakeRefusalWords(
                  refusal.refusal,
                  true,
                  props.guestInstead !== null,
                ),
              },
              final: false,
              signIn: refusal.refusal.status === 401,
              signInOnly: true,
            });

            return;
          }
        }

        const current = await readHeld(held, props.owner, gone).catch(
          () => null,
        );

        if (gone()) {
          return;
        }

        if (!current) {
          setOutcome(LOST);

          return;
        }

        if (paymentOver(current.status)) {
          settle(current, key);

          return;
        }

        if (held.account !== props.config.account) {
          forgetPayment(tab);
          pageGifts.release(key);
          setOutcome(say(CHECKOUT_WORDS.accountChanged));

          return;
        }

        if (OPEN_STATES.has(current.status)) {
          const reservation = await pageGifts.beginSending(
            shared,
            key,
            props.scope,
            props.config.verifiedHeldKey,
          );

          if (gone()) {
            return;
          }

          if (reservation !== "sent") {
            pageGifts.release(key);
            setOutcome(
              say(
                reservation === "unresolved"
                  ? CHECKOUT_WORDS.earlierUnconfirmed
                  : notStoredWords(true),
              ),
            );

            return;
          }

          const handedOut = await pageGifts.markHandedOut(shared, key);

          if (gone()) {
            return;
          }

          if (!handedOut) {
            refusePayment(shared, tab, key);

            return;
          }

          await confirmWith(held.clientSecret, key, false, gone);

          return;
        }

        settle(current, key);

        return;
      }

      if (!token) {
        const mayExist =
          props.paymentUnknown || pageGifts.mayHavePayment(shared, key);

        pageGifts.release(key);
        setOutcome(
          say(mayExist ? CHECKOUT_WORDS.unconfirmed : CHECKOUT_WORDS.challenge),
        );

        return;
      }

      const sentTerms = termsKey;
      const previouslyUnresolved = pageGifts.mayHavePayment(shared, key);

      const sending = await pageGifts.beginSending(
        shared,
        key,
        props.scope,
        props.config.verifiedHeldKey,
      );

      if (gone()) {
        return;
      }

      if (sending !== "sent") {
        pageGifts.release(key);
        setOutcome(
          say(
            sending === "unresolved"
              ? CHECKOUT_WORDS.earlierUnconfirmed
              : notStoredWords(props.paymentUnknown),
          ),
        );

        return;
      }

      const response = await ownApiFetch("/api/donate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          key,
          mode: props.mode,
          surface: props.client.surface,
          lines: [targetLine(props.client.link.target, props.amountCents)],
          coverFees: props.coverFees,
          paymentMethod: "card",
          isAnonymous: anonymous,
          contact: collectName
            ? {
                email: contactEmail,
                firstName: needsLegalName ? trimmedFirstName : firstName,
                lastName: needsLegalName ? trimmedLastName : lastName,
              }
            : { email: contactEmail },
          challengeToken: token,
          ...(props.sourceSiteId ? { sourceSiteId: props.sourceSiteId } : {}),
          ...(decision && signedIn ? { repeatDecision: decision } : {}),
        }),
      }).finally(freshChallenge);

      if (gone()) {
        return;
      }

      const raw: unknown = await response.json().catch(() => null);

      if (gone()) {
        return;
      }

      if (termsNow.current !== sentTerms) {
        pageGifts.release(key);

        return;
      }

      const answer: Record<string, unknown> = isRecord(raw) ? raw : {};

      if (!response.ok) {
        if (
          !previouslyUnresolved &&
          response.status < 500 &&
          typeof answer.error === "string"
        ) {
          await pageGifts.markAnswered(shared, key);
        }

        if (gone()) {
          return;
        }

        const refusal = readRefusal(response.status, answer);

        if (refusal.error === "idempotency_key_reused") {
          void forgetGiftKey(shared, key, tab);
          setOutcome(say(CHECKOUT_WORDS.keyReused));

          return;
        }

        const completed = refusal.error === "gift_already_completed";

        const mayHavePayment =
          pageGifts.mayHavePayment(shared, key) ||
          pageGifts.unknownPaymentFor(
            shared,
            [props.scope, props.oldScope],
            key,
          );

        if (completed) {
          void pageGifts.markKnown(shared, key);
        } else if (refusal.error === "gift_closed") {
          void forgetGiftKey(shared, key, tab);
        } else {
          pageGifts.release(key);
        }

        const guestHost =
          refusal.error === "no_donor_account" && !mayHavePayment
            ? refusal.guestGivingHost
            : undefined;

        setOutcome({
          key,
          notice: {
            tone: completed ? "success" : "error",
            text: intakeRefusalWords(
              refusal,
              mayHavePayment,
              props.guestInstead !== null,
            ),
          },
          final: completed,
          known: completed,
          signIn: response.status === 401,
          signInOnly: mayHavePayment,
          refusal,
          ...(guestHost ? { guestHost } : {}),
        });

        return;
      }

      const asked = signedIn ? readRepeat(answer.repeatCheck) : null;

      if (asked) {
        await pageGifts.markAnswered(shared, key);

        if (gone()) {
          return;
        }

        setRepeat({ ...asked, key });

        return;
      }

      const clientSecret = answer.clientSecret;

      if (typeof clientSecret !== "string" || clientSecret === "") {
        pageGifts.release(key);
        setOutcome(LOST);

        return;
      }

      const account =
        typeof answer.connectedAccountId === "string"
          ? answer.connectedAccountId
          : props.config.account;

      if (account !== props.config.account && !reused) {
        pageGifts.release(key);
        setOutcome(say(CHECKOUT_WORDS.accountChanged));

        return;
      }

      const marked = await pageGifts.markHandedOut(shared, key);

      if (gone()) {
        return;
      }

      if (!marked) {
        refusePayment(shared, tab, key);

        return;
      }

      rememberPayment(tab, {
        key,
        digest,
        clientSecret,
        account,
        publishableKey: props.config.publishableKey,
        target: props.client.link.target,
        mode: props.mode,
        ...(sessionOwner ? { owner: sessionOwner } : {}),
        ...(signedIn ? { checkoutOwner: props.owner } : {}),
      });

      if (account !== props.config.account) {
        const replayed = await readHeld(
          {
            key,
            clientSecret,
            account,
            publishableKey: props.config.publishableKey,
            target: props.client.link.target,
          },
          props.owner,
          gone,
        ).catch(() => null);

        if (gone()) {
          return;
        }

        if (!replayed) {
          setOutcome(LOST);
        } else if (paymentOver(replayed.status)) {
          settle(replayed, key, true);
        } else {
          forgetPayment(tab);
          pageGifts.release(key);
          setOutcome(say(CHECKOUT_WORDS.accountChanged));
        }

        return;
      }

      await confirmWith(clientSecret, key, reused, gone);
    } catch {
      setOutcome(LOST);
    } finally {
      if (claimedKey && gone() && !signal?.aborted) {
        pageGifts.release(claimedKey);
      }

      giving.current = false;
      setBusy(false);
    }
  };

  if (shown?.final) {
    return (
      <FinalView
        client={props.client}
        outcome={shown}
        anotherPayment={props.paymentUnknown}
        wayBack={props.wayBack}
        onAgain={() => {
          forgetPayment(safeStorage("session"));

          if (shown.key) {
            void forgetGiftKey(safeStorage("local"), shown.key);
          }

          setTouched(true);
          setOutcome(null);
        }}
      />
    );
  }

  const refusedThen =
    shown?.refusal && !shown.signInOnly && props.paymentUnknown
      ? shown.refusal
      : null;

  const noticeText = refusedThen
    ? intakeRefusalWords(refusedThen, true, props.guestInstead !== null)
    : shown?.notice.text;

  const guestOffer =
    shown?.signInOnly || refusedThen ? null : props.guestInstead;

  const guestButton = guestOffer ? (
    <a
      className="text-sm underline"
      href={guestOffer.href}
      aria-disabled={busy || undefined}
      onClick={(event) => {
        if (busy) {
          event.preventDefault();
        }
      }}
    >
      Give as a guest instead
    </a>
  ) : null;

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void give();
      }}
    >
      {signedIn ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm">Giving as {props.client.signedInEmail}</p>
            {guestButton}
          </div>
          {needsLegalName ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <p className="text-sm text-muted-foreground sm:col-span-2">
                Enter your legal name for your tax receipt.
              </p>
              <Field>
                <FieldLabel htmlFor="checkout-first-name">
                  First name
                </FieldLabel>
                <Input
                  id="checkout-first-name"
                  autoComplete="given-name"
                  required
                  disabled={busy}
                  value={firstName}
                  aria-invalid={firstNameError !== null}
                  aria-describedby={
                    firstNameError === null
                      ? undefined
                      : "checkout-first-name-error"
                  }
                  onChange={(event) => setFirstName(event.target.value)}
                />
                {firstNameError === null ? null : (
                  <p
                    id="checkout-first-name-error"
                    className="text-sm text-destructive"
                  >
                    {firstNameError}
                  </p>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="checkout-last-name">Last name</FieldLabel>
                <Input
                  id="checkout-last-name"
                  autoComplete="family-name"
                  required
                  disabled={busy}
                  value={lastName}
                  aria-invalid={lastNameError !== null}
                  aria-describedby={
                    lastNameError === null
                      ? undefined
                      : "checkout-last-name-error"
                  }
                  onChange={(event) => setLastName(event.target.value)}
                />
                {lastNameError === null ? null : (
                  <p
                    id="checkout-last-name-error"
                    className="text-sm text-destructive"
                  >
                    {lastNameError}
                  </p>
                )}
              </Field>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="checkout-email">Email</FieldLabel>
            <Input
              id="checkout-email"
              type="email"
              autoComplete="email"
              required
              disabled={busy}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="checkout-first-name">First name</FieldLabel>
            <Input
              id="checkout-first-name"
              autoComplete="given-name"
              disabled={busy}
              value={firstName}
              onChange={(event) => setFirstName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="checkout-last-name">Last name</FieldLabel>
            <Input
              id="checkout-last-name"
              autoComplete="family-name"
              disabled={busy}
              value={lastName}
              onChange={(event) => setLastName(event.target.value)}
            />
          </Field>
        </div>
      )}
      <PaymentElement
        className="min-h-40"
        options={{
          layout: { type: "tabs", defaultCollapsed: false },
          wallets: { applePay: "never", googlePay: "never", link: "never" },
          fields: { billingDetails: { email: "never" } },
        }}
      />
      <div className="flex items-center gap-3">
        <Checkbox
          id="checkout-anonymous"
          aria-labelledby="checkout-anonymous-label"
          disabled={busy}
          checked={anonymous}
          onCheckedChange={(checked) => setAnonymous(checked === true)}
        />
        <label
          id="checkout-anonymous-label"
          htmlFor="checkout-anonymous"
          className="text-sm"
        >
          Give anonymously to the missionary and the public
        </label>
      </div>
      <CheckoutTurnstile
        siteKey={props.client.turnstileSiteKey}
        onToken={setToken}
        resetSignal={resetSignal}
      />
      <Button
        ref={giveRef}
        type="submit"
        disabled={!stripe || !elements || !props.amountValid || repeat !== null}
        aria-disabled={busy || undefined}
        aria-busy={busy}
      >
        {props.amountValid && props.amountInBounds
          ? `Give ${formatCurrency(total / 100)}`
          : "Give"}
      </Button>
      <div role="alert" aria-atomic="true" className="min-h-24">
        {shown ? (
          <Alert
            variant={shown.notice.tone === "error" ? "destructive" : "default"}
            role="none"
          >
            <AlertDescription>{noticeText}</AlertDescription>
            {shown.wayBack &&
            props.wayBack &&
            !props.paymentUnknown &&
            !busy ? (
              <div className="mt-3">
                <WayBackLink wayBack={props.wayBack} />
              </div>
            ) : null}
            {shown.guestHost && !refusedThen ? (
              <div className="mt-3">
                <GuestGivingLink
                  host={shown.guestHost}
                  href={props.guestHref(shown.guestHost)}
                />
              </div>
            ) : null}
            {shown.signIn ? (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                {props.signInHref ? (
                  <TenantLink
                    className="text-sm underline"
                    href={props.signInHref}
                  >
                    Sign in again
                  </TenantLink>
                ) : null}
                {guestButton}
              </div>
            ) : null}
          </Alert>
        ) : null}
      </div>
      <div role="status" aria-live="polite" className="sr-only">
        {repeatWords?.text ?? ""}
      </div>
      {repeat && repeatWords ? (
        <CheckoutRepeatPrompt
          title={CHECKOUT_WORDS.repeatTitle}
          text={repeatWords.text}
          confirm={repeatWords.confirm}
          stop={repeatWords.stop}
          confirmReady={token !== null}
          busy={busy}
          onConfirm={() =>
            void give(
              repeat.state === "unavailable"
                ? "confirmed_unchecked"
                : "confirmed_repeat",
            )
          }
          onStop={stopRepeat}
        />
      ) : null}
    </form>
  );
}

function CheckoutGift(props: CheckoutPageClientProps) {
  const { link } = props;
  const accountSurface = props.surface === "donor_account";
  const sourceSiteId = accountSurface ? link.sourceSiteId : null;
  const [onceChosen, setOnceChosen] = useState(!link.monthly);

  const [amountText, setAmountText] = useState(
    amountTextOf(link.amountCents ?? DEFAULT_CENTS),
  );

  const [coverFees, setCoverFees] = useState(link.coverFees);
  const [giving, setGiving] = useState(false);

  const [lastCents, setLastCents] = useState(() =>
    link.amountCents !== null && withinBounds(link.amountCents, link.coverFees)
      ? link.amountCents
      : DEFAULT_CENTS,
  );

  const typedCents = parseTypedAmount(amountText);

  const boundedCents =
    typedCents !== null && withinBounds(typedCents, coverFees)
      ? typedCents
      : null;

  const sessionUnread = accountSurface && props.sessionUnavailable === true;
  const userId = sessionUnread ? null : (props.signedInUserId ?? null);
  const email = userId ? (props.signedInEmail ?? null) : null;
  const signedOutOnCore = accountSurface && !email && !sessionUnread;
  const owner = ownerOf(accountSurface, userId);
  const oldOwner = oldOwnerOf(accountSurface, email);
  const scope = giftScope(owner, link.target);
  const oldScope = giftScope(oldOwner, link.target);

  const [answered, setAnswered] = useState<{
    owner: string | null;
    config: Config;
  } | null>(null);

  const config: Config = link.target
    ? signedOutOnCore
      ? SIGN_IN
      : sessionUnread
        ? NOT_KNOWN
        : answered && answered.owner === owner
          ? answered.config
          : LOADING
    : IDLE;

  const [held, setHeld] = useState<Outcome | null>(null);
  const [formFinal, setFormFinal] = useState(false);

  const mode: "guest" | "signed_in" =
    email && accountSurface ? "signed_in" : "guest";

  const isWithheld = useDocumentSessionGuard();

  const [heldAtStart] = useState(() =>
    sessionUnread || isWithheld()
      ? null
      : paymentAtLoad(link.target, owner, oldOwner),
  );

  const holdsPayment = useSyncExternalStore(
    subscribeNowhere,
    () => heldAtStart,
    () => null,
  );

  const [heldRead, setHeldRead] = useState(false);

  const heldGate: "wait" | "read" | "keep" | "refused" =
    !accountSurface || config.state === "ready"
      ? "read"
      : config.state === "loading"
        ? "wait"
        : config.state === "unavailable" && config.failed
          ? "keep"
          : "refused";

  const verifiedKey =
    config.state === "ready" && config.actorUserId === userId
      ? config.verifiedHeldKey
      : null;

  const heldReading =
    holdsPayment &&
    (heldGate === "wait" ||
      (heldGate === "read" &&
        (!holdsPayment.legacy || verifiedKey === holdsPayment.key))) &&
    !heldRead &&
    !held;

  const targetKind = link.target?.kind ?? null;
  const targetValue = link.target?.id ?? null;
  useEffect(() => {
    takeSecretFromAddress();
  }, []);

  useEffect(() => {
    if (sessionEnded()) {
      return;
    }

    const sessionOwner = mode === "signed_in" ? liveCheckoutOwner() : null;

    const retired = () =>
      sessionEnded() ||
      (mode === "signed_in" && sessionOwner !== liveCheckoutOwner());

    const tab = safeStorage("session");
    const stored = rememberedPayment(tab);

    if (stored?.mode === "signed_in" && owner === null) {
      if (stored.owner !== liveCheckoutOwner()) {
        forgetPayment(tab);
      }

      return;
    }

    if (sessionUnread) {
      return;
    }

    if (!stored || !ownsPayment(stored, mode, owner, oldOwner)) {
      if (
        verifiedKey &&
        scope &&
        oldScope &&
        pageGifts.sharedHeldKey(safeStorage("local"), oldScope) === verifiedKey
      ) {
        void pageGifts.verifyOwner(
          safeStorage("local"),
          verifiedKey,
          scope,
          oldScope,
          sessionOwner,
          retired,
        );
      }

      if (stored && (stored.mode === "signed_in" || !inOldForm(stored))) {
        forgetPayment(tab);
      }

      return;
    }

    const target: CheckoutTarget | null =
      targetKind && targetValue ? { kind: targetKind, id: targetValue } : null;

    if (!sameTarget(stored, target)) {
      return;
    }

    if (inOldForm(stored)) {
      if (heldGate === "wait" || heldGate === "keep") {
        return;
      }

      if (!owner || verifiedKey !== stored.key) {
        return;
      }

      rememberPayment(
        tab,
        stored.mode === "signed_in"
          ? { ...stored, checkoutOwner: owner }
          : { ...stored, owner },
      );
    }

    if (heldGate === "refused") {
      forgetPayment(tab);

      return;
    }

    if (heldGate === "wait" || heldGate === "keep") {
      return;
    }

    let active = true;

    const prepare =
      verifiedKey === stored.key && scope
        ? pageGifts.verifyOwner(
            safeStorage("local"),
            stored.key,
            scope,
            oldScope,
            sessionOwner,
            retired,
            stored.digest,
          )
        : Promise.resolve();

    void prepare
      .then(() =>
        active && !retired()
          ? readHeld(stored, owner ?? "", () => !active || retired())
          : null,
      )
      .then((payment) => {
        if (!active || retired()) {
          return;
        }

        setHeldRead(true);

        if (!payment) {
          return setHeld({ ...LOST, key: stored.key });
        }

        if (payment.status === "canceled") {
          void forgetGiftKey(safeStorage("local"), stored.key);
          forgetPayment(safeStorage("session"));
        }

        if (payment.status === "succeeded") {
          void pageGifts.markKnown(safeStorage("local"), stored.key);
        }

        setHeld({ ...outcomeOf(payment), key: stored.key });
      })
      .catch(() => {
        if (!active || retired()) {
          return;
        }

        setHeldRead(true);
        setHeld({ ...LOST, key: stored.key });
      });

    return () => {
      active = false;
    };
  }, [
    targetKind,
    targetValue,
    owner,
    mode,
    oldOwner,
    heldGate,
    sessionUnread,
    verifiedKey,
    scope,
    oldScope,
  ]);

  useEffect(() => {
    if (!link.target || signedOutOnCore || sessionUnread) {
      return;
    }

    let active = true;
    const asked = owner;

    const requestedKey = heldKeyFor(
      link.target,
      props.surface,
      owner,
      oldOwner,
    );

    void askGiving(
      link.target,
      props.surface,
      accountSurface ? sourceSiteId : props.siteId,
      requestedKey,
      accountSurface
        ? returnHostFor(props.surface, link.returnUrl)
        : props.websiteHost,
    )
      .then((response) =>
        readConfigAnswer(response, props.surface, requestedKey),
      )
      .then((answer) => {
        if (!active) {
          return;
        }

        setAnswered({ owner: asked, config: configOf(answer, props.surface) });
      })
      .catch(() => {
        if (!active) {
          return;
        }

        setAnswered({ owner: asked, config: NOT_KNOWN });
      });

    return () => {
      active = false;
    };
  }, [
    link.target,
    link.returnUrl,
    oldOwner,
    accountSurface,
    props.websiteHost,
    props.siteId,
    sourceSiteId,
    props.surface,
    signedOutOnCore,
    sessionUnread,
    owner,
  ]);

  const stripePromise = useMemo<Promise<Stripe | null> | null>(
    () =>
      config.state === "ready"
        ? loadStripe(config.publishableKey, {
            stripeAccount: config.account,
          }).catch(() => null)
        : null,
    [config],
  );

  const [stripeFailed, setStripeFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void stripePromise?.then((stripe) => {
      if (!active || stripe) {
        return;
      }

      setStripeFailed(true);
    });

    return () => {
      active = false;
    };
  }, [stripePromise]);

  const unavailableNow = config.state === "unavailable" || stripeFailed;
  const noAccountNow = config.state === "no_account";
  const heldKey = held?.key ?? null;

  const unknownPayment = (except: string | null = null) =>
    isWithheld() ||
    pageGifts.unknownPaymentFor(
      safeStorage("local"),
      [scope, oldScope],
      except,
    );

  const otherPaymentUnknown = useSyncExternalStore(
    subscribeShared,
    () =>
      (unavailableNow || noAccountNow) && !heldReading
        ? unknownPayment(heldKey)
        : false,
    () => false,
  );

  const cents = boundedCents ?? lastCents;
  const total = cents + feeCents(cents, coverFees);

  const details = {
    target: link.target,
    amountCents: cents,
    coverFees,
  };

  const monthly = !onceChosen;

  const signInHref = `/login?next=${encodeURIComponent(
    checkoutPath({
      ...details,
      monthly,
      sourceSiteId: link.sourceSiteId,
      returnUrl: link.returnUrl,
    }),
  )}`;

  const guestHref = (host: string) =>
    `https://${host}${checkoutPath({ ...details, monthly, sourceSiteId: null })}`;

  const wayBackHost = config.state === "ready" ? config.wayBackHost : null;

  const wayBack: WayBack = wayBackHost
    ? {
        host: wayBackHost,
        href: wayBackHref(wayBackHost, link.returnUrl) ?? "",
      }
    : null;

  const paymentUnknown = useSyncExternalStore(
    subscribeShared,
    () => unknownPayment(),
    () => false,
  );

  const guestInstead: GuestInstead =
    accountSurface && wayBackHost && link.target && !paymentUnknown
      ? { href: guestHref(wayBackHost) }
      : null;

  const handOffOffered = Boolean(
    props.surface === "website" &&
    props.accountOrigin &&
    props.siteId &&
    props.websiteHost &&
    link.target,
  );

  const giveSignedInHref =
    !giving &&
    !paymentUnknown &&
    boundedCents !== null &&
    props.surface === "website" &&
    props.accountOrigin &&
    props.siteId &&
    props.websiteHost &&
    link.target
      ? giftHandOffHref({
          accountOrigin: props.accountOrigin,
          siteId: props.siteId,
          target: link.target,
          amountCents: cents,
          monthly,
          coverFees,
          returnUrl: handOffReturn(
            props.websiteHost,
            link.returnUrl,
            checkoutPath({ ...details, monthly, sourceSiteId: null }),
          ),
        })
      : null;

  const giveSignedInLink = giveSignedInHref ? (
    <a className="self-start text-sm underline" href={giveSignedInHref}>
      Give signed in
    </a>
  ) : handOffOffered ? (
    <span aria-hidden="true" className="invisible self-start text-sm">
      Give signed in
    </span>
  ) : null;

  const unavailableWords =
    sessionUnread ||
    otherPaymentUnknown ||
    (holdsPayment && heldGate === "keep")
      ? CHECKOUT_WORDS.unavailableUnconfirmed
      : held
        ? held.cancelled
          ? CHECKOUT_WORDS.paymentCancelledUnavailable
          : held.notice.text
        : CHECKOUT_WORDS.unavailable;

  const startAgain = () => {
    forgetPayment(safeStorage("session"));

    if (held?.key) {
      void forgetGiftKey(safeStorage("local"), held.key);
    }

    setHeld(null);
  };

  const signInFirst =
    accountSurface && (mode !== "signed_in" || config.state === "sign_in");

  const signInLink =
    props.accountLinks &&
    signInFirst &&
    (config.state === "ready" || config.state === "sign_in") ? (
      <TenantLink className="self-start text-sm underline" href={signInHref}>
        Sign in to give from your account
      </TenantLink>
    ) : null;

  const configPending = config.state === "loading";
  const showDetails = !formFinal && !heldReading;

  const pageNotice = heldReading
    ? null
    : config.state === "unavailable"
      ? unavailableWords
      : stripeFailed && !signInFirst
        ? held
          ? CHECKOUT_WORDS.lostConnection
          : unavailableWords
        : null;

  const formShown =
    !heldReading &&
    !signInFirst &&
    !stripeFailed &&
    config.state === "ready" &&
    stripePromise !== null;

  const amountError =
    typedCents === null
      ? CHECKOUT_WORDS.amountInvalid
      : boundedCents === null
        ? amountBounds(MIN_TOTAL_CENTS, MAX_TOTAL_CENTS, "usd")
        : null;

  const noAccountNotice =
    config.state === "no_account" && !heldReading ? (
      <Alert role="none" variant="destructive">
        <AlertDescription>
          <p>
            {otherPaymentUnknown
              ? CHECKOUT_WORDS.noDonorAccountUnconfirmed
              : CHECKOUT_WORDS.noDonorAccount}
          </p>
          {config.guestHost && !otherPaymentUnknown ? (
            <p className="mt-3">
              <GuestGivingLink
                host={config.guestHost}
                href={guestHref(config.guestHost)}
              />
            </p>
          ) : null}
        </AlertDescription>
      </Alert>
    ) : null;

  return (
    <div
      data-checkout-gift=""
      aria-busy={giving || undefined}
      className="min-h-dvh bg-background pb-24 pt-24 font-sans tabular-nums"
    >
      <div className="container mx-auto max-w-2xl px-4">
        <Card className="flex flex-col gap-6 p-6">
          <h1 className="text-2xl font-semibold tracking-tight">Give</h1>
          {link.target ? (
            onceChosen ? (
              held?.final ? (
                <FinalView
                  client={props}
                  outcome={held}
                  anotherPayment={paymentUnknown}
                  wayBack={wayBack}
                  onAgain={startAgain}
                />
              ) : (
                <>
                  {showDetails ? (
                    <p className="text-sm text-muted-foreground">
                      {CHECKOUT_WORDS.oneEntityNotice}
                    </p>
                  ) : null}
                  {showDetails ? (
                    configPending ? (
                      <CheckoutDetailsSkeleton />
                    ) : (
                      <>
                        {config.state === "ready" ? (
                          <p className="text-base font-medium">
                            {recipientLine(
                              link.target.kind,
                              config.recipientName,
                            )}
                          </p>
                        ) : null}
                        <Field>
                          <FieldLabel htmlFor="checkout-amount">
                            Amount (USD)
                          </FieldLabel>
                          <Input
                            id="checkout-amount"
                            inputMode="decimal"
                            disabled={giving}
                            value={amountText}
                            aria-invalid={amountError !== null}
                            aria-describedby={
                              amountError === null
                                ? undefined
                                : "checkout-amount-error"
                            }
                            onChange={(event) => {
                              setAmountText(event.target.value);
                              const next = parseTypedAmount(event.target.value);

                              if (
                                next !== null &&
                                withinBounds(next, coverFees)
                              ) {
                                setLastCents(next);
                              }
                            }}
                            onBlur={() => {
                              if (typedCents !== null) {
                                setAmountText(amountTextOf(typedCents));
                              }
                            }}
                          />
                          {amountError === null ? null : (
                            <p
                              id="checkout-amount-error"
                              className="text-sm text-destructive"
                            >
                              {amountError}
                            </p>
                          )}
                        </Field>
                        <div className="flex items-center gap-3">
                          <Checkbox
                            id="checkout-cover"
                            aria-labelledby="checkout-cover-label"
                            disabled={giving}
                            checked={coverFees}
                            onCheckedChange={(checked) =>
                              setCoverFees(checked === true)
                            }
                          />
                          <label
                            id="checkout-cover-label"
                            htmlFor="checkout-cover"
                            className="text-sm"
                          >
                            {COVER_FEE_LABEL}
                          </label>
                        </div>
                        {giveSignedInLink}
                      </>
                    )
                  ) : null}
                  {heldReading ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      {CHECKOUT_WORDS.checkingPayment}
                    </p>
                  ) : null}
                  {heldReading ? null : signInLink}
                  {formShown ? (
                    <Elements
                      stripe={stripePromise}
                      options={{
                        mode: "payment",
                        amount: boundedTotal(total),
                        currency: "usd",
                        allowedPaymentMethodTypes: ["card"],
                      }}
                    >
                      <GiveForm
                        client={{ ...props, signedInEmail: email }}
                        config={config}
                        amountCents={cents}
                        amountValid={typedCents !== null}
                        amountInBounds={boundedCents !== null}
                        onAmountRefused={() =>
                          document.getElementById("checkout-amount")?.focus()
                        }
                        coverFees={coverFees}
                        mode={mode}
                        sourceSiteId={sourceSiteId}
                        signInHref={props.accountLinks ? signInHref : null}
                        guestInstead={guestInstead}
                        guestHref={guestHref}
                        wayBack={wayBack}
                        owner={owner ?? ""}
                        scope={scope}
                        oldScope={oldScope}
                        heldOutcome={held}
                        paymentUnknown={paymentUnknown}
                        onFinal={setFormFinal}
                        onBusy={setGiving}
                      />
                    </Elements>
                  ) : (
                    <div
                      role="alert"
                      aria-atomic="true"
                      className="empty:absolute"
                    >
                      {noAccountNotice ? (
                        noAccountNotice
                      ) : pageNotice ? (
                        <Alert role="none" variant="destructive">
                          <AlertDescription>{pageNotice}</AlertDescription>
                        </Alert>
                      ) : null}
                    </div>
                  )}
                </>
              )
            ) : noAccountNotice ? (
              <div role="alert" aria-atomic="true">
                {noAccountNotice}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <Alert role="status">
                  <AlertDescription>{CHECKOUT_WORDS.monthly}</AlertDescription>
                </Alert>
                <Button
                  type="button"
                  className="self-start"
                  onClick={() => setOnceChosen(true)}
                >
                  Give once instead
                </Button>
                {giveSignedInLink}
                {signInLink}
              </div>
            )
          ) : (
            <Alert role="status">
              <AlertDescription>
                {CHECKOUT_WORDS.chooseDesignation}
              </AlertDescription>
            </Alert>
          )}
        </Card>
      </div>
    </div>
  );
}

export function CheckoutPageClient(props: CheckoutPageClientProps) {
  const target = props.link.target;

  return (
    <CheckoutGift
      key={
        target
          ? `${target.kind}:${target.id}:${props.signedInUserId ?? props.surface}`
          : "none"
      }
      {...props}
    />
  );
}
