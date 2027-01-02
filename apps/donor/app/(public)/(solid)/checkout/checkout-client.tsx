"use client";

import { USD_GIFT_BOUNDS_CENTS } from "@asym/api/donate/fee-policy";
import { previewMonthlySchedule } from "@asym/api/donate/recurring-schedule";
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
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { cn } from "@asym/ui/lib/utils";
import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import type { Stripe } from "@stripe/stripe-js";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  clearUnmatchedReturn,
  hasUnmatchedReturn,
  hasUnreadablePayment,
  isMatchedPayment,
  markUnmatchedReturn,
  forgetGiftKey,
  forgetPayment,
  isMonthlyDate,
  keepAnonymousInAddress,
  pageGifts,
  rememberedPayment,
  canRestoreHeldPayment,
  rememberPayment,
  safeStorage,
  takeSecretFromAddress,
} from "./checkout-gift-key";
import type {
  GiftKeyInputs,
  MatchedPayment,
  StoredPayment,
} from "./checkout-gift-key";
import { SpokenTotal } from "./checkout-spoken-total";
import {
  cardRateOf,
  feeCents,
  feeChangeWords,
  feeSettingFrom,
  offeredFeeFrom,
  withinBounds,
} from "./checkout-card-fee";
import type { FeeSetting, OfferedFee } from "./checkout-card-fee";
import {
  FundTermsList,
  fundTermsFrom,
  shownTerms,
  withoutWords,
} from "./checkout-fund-terms";
import type { FundTerms, ShownTerms } from "./checkout-fund-terms";
import { paymentCheck, watchPayment } from "./checkout-payment";
import { CheckoutFrame } from "./checkout-frame";
import { RecipientNotice, useRecipient } from "./checkout-recipient";
import type { RecipientReading } from "./checkout-recipient";
import { CheckoutRepeatPrompt } from "./checkout-repeat-prompt";
import {
  chargeKnown,
  MonthlyGiftsLink,
  RestartCheckout,
} from "./checkout-restart";
import type { RestartedGift } from "./checkout-restart";
import {
  checkoutPath,
  giftHandOffHref,
  giftScope,
  handOffReturn,
  parseTypedAmount,
  wayBackHref,
} from "./checkout-targets";
import type { CheckoutLink, CheckoutTarget } from "./checkout-targets";
import { CheckoutTurnstile } from "./checkout-turnstile";
import { useCardFee } from "./use-card-fee";
import {
  ACCOUNT_REFUSALS,
  amountBounds,
  CHECKOUT_WORDS,
  confirmationWords,
  GUEST_GIFT_REFUSALS,
  giftLabel,
  intakeRefusalWords,
  isCheckoutJsonRecord,
  isCheckoutNumber,
  isCheckoutRecordValue,
  isCheckoutString,
  claimWords,
  monthlyTerms,
  notStoredWords,
  paymentPhase,
  paymentStateNotice,
  paymentStatusOf,
  readRefusal,
  recipientLine,
  repeatPromptWords,
  repeatRecipient,
  RESTART_REFUSALS,
  RESTART_WORDS,
  unpaidAndUnavailable,
} from "./checkout-words";
import type {
  CheckoutJsonRecord,
  CheckoutJsonValue,
  CheckoutNotice,
  HeldPayment,
  PaymentResult,
  RepeatPrompt,
} from "./checkout-words";
import { PaymentList } from "../../../../features/donor/components/payment-list";

export type CheckoutSurface = "website" | "donor_account";

export type CheckoutPageClientProps = {
  challenge?: typeof CheckoutTurnstile;
  link: CheckoutLink;
  surface: CheckoutSurface;
  siteId: string | null;
  accountOrigin: string | null;
  websiteHost: string | null;
  websiteHomeName: string | null;
  accountLinks: boolean;
  turnstileSiteKey: string;
  signedInEmail?: string | null;
  signedInUserId?: string | null;
  sessionUnavailable?: boolean;
};

type NameStart = "show" | "hide" | "unread";

type Config =
  | { state: "idle" | "loading" | "unavailable" | "sign_in"; failed?: boolean }
  | { state: "no_account"; guestHost: string | null }
  | {
      state: "ready";
      monthlyStart: string | null;
      verifiedHeldKey: string | null;
      actorUserId: string | null;
      publishableKey: string;
      account: string;
      wayBackHost: string | null;
      recipientName: string | null;
      needsLegalName: boolean;
      nameStart: NameStart;
      fundTerms: FundTerms[];
      reviewedRefusals?: ReadonlySet<string>;
      offeredFee: OfferedFee | null;
      feeOff: boolean;
    };

type ReadyConfig = Extract<Config, { state: "ready" }>;

const IDLE: Config = { state: "idle" };
const LOADING: Config = { state: "loading" };
const SIGN_IN: Config = { state: "sign_in" };
const NOT_KNOWN: Config = { state: "unavailable", failed: true };
const TARGET_REFUSED: Config = { state: "unavailable", failed: false };

const NOBODY: Pick<
  ReadyConfig,
  "recipientName" | "fundTerms" | "reviewedRefusals"
> = {
  recipientName: null,
  fundTerms: [],
};

type ConfigAnswer =
  | { kind: "ready"; config: ReadyConfig }
  | {
      kind: "refused" | "unknown";
      status: number;
      body: CheckoutJsonRecord | null;
    };

type OutcomeNotice = {
  notice: CheckoutNotice;
  key?: string;
  focusNotice?: boolean;
  feeToo?: string | null;
};

type UnmatchedPayment =
  | { from: "bank_return" }
  | { from: "unreadable_record" }
  | { from: "saved_payment"; stored: StoredPayment; readAgain: boolean };

type UnmatchedOutcome = OutcomeNotice & {
  final: true;
  kind: "unmatched";
  unmatched: UnmatchedPayment;
};

type SettledOutcome = OutcomeNotice & { final: true } & (
    | { kind: "known" }
    | {
        kind: "check";
        check: { stored: MatchedPayment; paymentIntentId?: string };
        replayed: boolean;
      }
  );

type FinalOutcome = SettledOutcome | UnmatchedOutcome;

type OpenOutcome = OutcomeNotice & {
  final: false;
  signIn?: boolean;
  signInOnly?: boolean;
  wayBack?: boolean;
  guestHost?: string;
  refusal?: GivingRefusal;
  forGift?: string;
  otherGiftNotice?: CheckoutNotice;
  termsRefused?: boolean;
};

type Outcome = OpenOutcome | FinalOutcome;

type EarlierGift = {
  gift: string;
  coverFees?: boolean;
  feeCents?: number;
  recoverKey: string;
};

type OpenPayment = {
  amountCents: number | null;
  mayBePaid: boolean;
};

type WayBack = { host: string; href: string } | null;

type GuestInstead = { href: string } | null;

const DEFAULT_CENTS = 2500;

const LOST: OpenOutcome = {
  notice: { tone: "error", text: CHECKOUT_WORDS.lostConnection },
  final: false,
};

function CheckoutDetailsSkeleton({ feeLabel }: { feeLabel: string }) {
  return (
    <div
      role="status"
      aria-label="Loading gift details"
      className="flex flex-col gap-6"
    >
      <Skeleton className="h-6 w-4/5" />
      <Field>
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-9 w-full pointer-coarse:h-11" />
      </Field>
      <div aria-hidden="true" className="flex flex-col gap-1">
        <div className="flex items-center gap-3">
          <Skeleton className="size-4 shrink-0" />
          <span className="invisible flex items-center text-sm pointer-coarse:min-h-11">
            {feeLabel}
          </span>
        </div>
        <p className="invisible pl-7 text-sm">{CHECKOUT_WORDS.coverFeeHint}</p>
      </div>
    </div>
  );
}

type RepeatDecision = "confirmed_repeat" | "confirmed_unchecked";

function readRepeat(value: CheckoutJsonValue): RepeatPrompt | null {
  if (!isCheckoutRecordValue(value)) {
    return null;
  }

  const { state, amountCents, priorAmountCents, minutesAgo } = value;

  if (!isCheckoutNumber(amountCents)) {
    return null;
  }

  if (state === "unavailable") {
    return { state, amountCents };
  }

  if (
    (state === "paid" || state === "processing") &&
    isCheckoutNumber(priorAmountCents) &&
    isCheckoutNumber(minutesAgo)
  ) {
    return { state, amountCents, priorAmountCents, minutesAgo };
  }

  return null;
}

const say = (text: string): OpenOutcome => ({
  notice: { tone: "error", text },
  final: false,
});

const unmatchedOutcome = (
  unmatched: UnmatchedPayment,
  key?: string,
): UnmatchedOutcome => ({
  notice: { tone: "error", text: CHECKOUT_WORDS.unmatchedPayment },
  final: true,
  kind: "unmatched",
  unmatched,
  key,
});

const centsOf = (value: CheckoutJsonValue): number | null =>
  isCheckoutNumber(value) && Number.isSafeInteger(value) && value > 0
    ? value
    : null;

const withUnconfirmed = (
  text: string,
  unconfirmed: CheckoutNotice | undefined,
) => (unconfirmed ? `${text} ${unconfirmed.text}` : text);

function termsNotice(
  terms: readonly FundTerms[],
  reading: RecipientReading,
  feeToo: string | null,
  unconfirmed: CheckoutNotice | undefined,
): string {
  if (reading) {
    return withUnconfirmed(CHECKOUT_WORDS.termsRefused, unconfirmed);
  }

  const text =
    terms.length > 0 ? CHECKOUT_WORDS.termsChanged : CHECKOUT_WORDS.termsGone;

  return withUnconfirmed(feeToo ? `${text} ${feeToo}` : text, unconfirmed);
}

const feeOutcome = (
  text: string,
  unconfirmed: CheckoutNotice | undefined,
): OpenOutcome => ({
  notice: { tone: "info", text: withUnconfirmed(text, unconfirmed) },
  final: false,
});

function outcomeOf(
  payment: HeldPayment,
  stored: StoredPayment,
  replayed = false,
): Outcome {
  const { key } = stored;
  const notice = paymentStateNotice(payment);

  if (paymentPhase(payment.status) !== "may_be_paid") {
    return { notice, final: false, key };
  }

  if (!isMatchedPayment(stored)) {
    return unmatchedOutcome(
      {
        from: "saved_payment",
        stored,
        readAgain: payment.status !== "succeeded",
      },
      key,
    );
  }

  if (!stored.checking) {
    rememberPayment(safeStorage("session"), { ...stored, checking: true });
  }

  return {
    notice,
    final: true,
    kind: "check",
    key,
    replayed,
    check: { stored, paymentIntentId: payment.id },
  };
}

const { min: MIN_TOTAL_CENTS, max: MAX_TOTAL_CENTS } = USD_GIFT_BOUNDS_CENTS;

const usd = (cents: number) => formatCurrency(cents / 100);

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

const amountTextOf = (cents: number) => (cents / 100).toFixed(2);

function sameTarget(held: StoredPayment, target: CheckoutTarget | null) {
  return Boolean(
    target && held.target?.kind === target.kind && held.target.id === target.id,
  );
}

function supportsScrollIntoView(
  node: HTMLElement,
): node is HTMLElement & { scrollIntoView: HTMLElement["scrollIntoView"] } {
  return typeof node.scrollIntoView === "function";
}

function bringToReader(node: HTMLElement) {
  node.focus({ preventScroll: true });

  if (supportsScrollIntoView(node)) {
    node.scrollIntoView({ block: "start" });
  }
}

function keepInView(node: HTMLElement | null) {
  if (node && supportsScrollIntoView(node)) {
    node.scrollIntoView({ block: "nearest" });
  }
}

type ProviderPayment = {
  id?: string;
  status?: string;
  amount?: number;
  last_payment_error?: { code?: string; type?: string } | null;
};

function heldOf(intent: ProviderPayment | undefined): HeldPayment | null {
  if (!intent?.status) {
    return null;
  }

  const failed = intent.last_payment_error;

  return {
    id: intent.id,
    status: paymentStatusOf(intent.status),
    amountCents: centsOf(intent.amount),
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

function ownerOf(accountSurface: boolean, userId: string | null) {
  if (!accountSurface) {
    return "guest";
  }

  return userId ? `user:${userId}` : null;
}

const OLD_OWNER_FORM = "login:";

const oldOwnerOf = (accountSurface: boolean, email: string | null) =>
  accountSurface && email
    ? `${OLD_OWNER_FORM}${email.trim().toLowerCase()}`
    : null;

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

function paymentForPage(
  stored: StoredPayment | null,
  target: CheckoutTarget | null,
): StoredPayment | null {
  return stored && !sameTarget(stored, target)
    ? { ...stored, target: null }
    : stored;
}

function forgetUnmatchedPayment(tab: ReturnType<typeof safeStorage>) {
  const stored = rememberedPayment(tab);

  if (
    hasUnreadablePayment(tab) ||
    (stored && !isMatchedPayment(stored) && !inOldForm(stored))
  ) {
    forgetPayment(tab);
  }
}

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
    target &&
    ownsPayment(
      stored,
      owner === "guest" ? "guest" : "signed_in",
      owner,
      oldOwner,
    ) &&
    (!isMatchedPayment(stored) || sameTarget(stored, target))
    ? {
        key: stored.key,
        legacy: inOldForm(stored),
        matched: isMatchedPayment(stored),
      }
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

type CheckoutConfigRequestPayload = {
  targets: ({ fundId: string } | { missionaryId: string })[];
  surface: CheckoutSurface;
  sourceSiteId?: string;
  key?: string;
  returnHost?: string;
};

type DonateRequestPayload = ShownTerms & {
  cadence?: "monthly";
  anchorDate?: string;
  key: string;
  mode: "guest" | "signed_in";
  surface: CheckoutSurface;
  lines: ReturnType<typeof targetLine>[];
  coverFees: boolean;
  paymentMethod: "card";
  isAnonymous: boolean;
  contact: {
    email: string;
    firstName?: string;
    lastName?: string;
  };
  challengeToken: string;
  sourceSiteId?: string;
  repeatDecision?: RepeatDecision;
  cardRateBps?: number;
  restart?: { groupId: string; known: string[] };
};

function askGiving(
  target: CheckoutTarget,
  surface: CheckoutSurface,
  sourceSiteId: string | null,
  heldKey: string | null,
  returnHost: string | null = null,
  signal: AbortSignal | null = null,
): Promise<Response> {
  const payload: CheckoutConfigRequestPayload = {
    targets: [
      target.kind === "fund"
        ? { fundId: target.id }
        : { missionaryId: target.id },
    ],
    surface,
  };

  if (sourceSiteId) {
    payload.sourceSiteId = sourceSiteId;
  }

  if (heldKey) {
    payload.key = heldKey;
  }

  if (returnHost) {
    payload.returnHost = returnHost;
  }

  return ownApiFetch("/api/checkout/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
}

function keepHiddenName(choice: boolean | null) {
  return choice || null;
}

function nameStartFor(mode: "guest" | "signed_in", config: Config): NameStart {
  return mode === "signed_in" && config.state === "ready"
    ? config.nameStart
    : "show";
}

function nameStartOf(
  value: CheckoutJsonRecord[string],
  surface: CheckoutSurface,
): NameStart {
  if (surface !== "donor_account") {
    return "show";
  }

  return value === "show" || value === "hide" ? value : "unread";
}

function readyConfigOf(
  body: CheckoutJsonRecord,
  requestedKey: string | null,
  surface: CheckoutSurface,
  monthlyStart: string | null,
): ReadyConfig | null {
  const { publishableKey, connectedAccountId: account } = body;

  if (!isCheckoutString(publishableKey) || !isCheckoutString(account)) {
    return null;
  }

  const recipientName = isCheckoutString(body.recipientName)
    ? body.recipientName.trim()
    : "";

  return {
    state: "ready",
    monthlyStart: isMonthlyDate(monthlyStart) ? monthlyStart : null,
    verifiedHeldKey:
      requestedKey && body.verifiedHeldKey === requestedKey
        ? requestedKey
        : null,
    actorUserId:
      requestedKey && isCheckoutString(body.actorUserId)
        ? body.actorUserId
        : null,
    publishableKey,
    account,
    wayBackHost: isCheckoutString(body.wayBackHost) ? body.wayBackHost : null,
    recipientName: recipientName || null,
    needsLegalName: surface === "donor_account" && body.needsLegalName === true,
    nameStart: nameStartOf(body.nameStart, surface),
    fundTerms: fundTermsFrom(body.fundTerms),
    ...feeSettingFrom(body.cardFee),
  };
}

async function readConfigAnswer(
  response: Response,
  surface: CheckoutSurface,
  requestedKey: string | null = null,
  pendingRefusals?: ReadonlySet<string>,
): Promise<ConfigAnswer> {
  const raw: unknown = await response.json().catch(() => null);
  const body = isCheckoutJsonRecord(raw) ? raw : null;

  const ready =
    response.ok && body
      ? readyConfigOf(
          body,
          requestedKey,
          surface,
          response.headers?.get("X-Asym-Monthly-Start") ?? null,
        )
      : null;

  if (ready) {
    const hasSnapshot =
      response.headers?.get("X-Asym-Checkout-Terms-Count") ===
      String(ready.fundTerms.length);

    return {
      kind: "ready",
      config: {
        ...ready,
        reviewedRefusals: hasSnapshot ? pendingRefusals : undefined,
      },
    };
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

  const body: CheckoutJsonRecord = answer.body ?? {};

  if (answer.status === 401 && surface === "donor_account") {
    return SIGN_IN;
  }

  if (answer.status === 403 && body.error === "no_donor_account") {
    return {
      state: "no_account",
      guestHost:
        isCheckoutString(body.guestGivingHost) && body.guestGivingHost
          ? body.guestGivingHost
          : null,
    };
  }

  return { state: "unavailable", failed: false };
}

type PressRefusal = { refusal: GivingRefusal; forget: boolean };

async function mayStillGive(
  target: CheckoutTarget | null,
  surface: CheckoutSurface,
  sourceSiteId: string | null,
  heldKey: string,
): Promise<PressRefusal | "unreached" | ReadyConfig> {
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
      return answer.config;
    }

    if (answer.kind === "unknown" && !isCheckoutString(answer.body?.error)) {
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
      isCheckoutJsonRecord(body) &&
      isCheckoutRecordValue(body.user) &&
      isCheckoutString(body.user.id) &&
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

async function checkHeldPayment(
  stored: StoredPayment,
  owner: string,
  stop: () => boolean,
) {
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve(null);
    }, 5000);
  });

  try {
    return await Promise.race([
      readHeld(stored, owner, () => expired || stop()).catch(() => null),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function restoredOutcome(payment: HeldPayment, stored: StoredPayment) {
  if (payment.status === "canceled") {
    Promise.resolve(forgetGiftKey(safeStorage("local"), stored.key)).catch(
      () => undefined,
    );
    forgetPayment(safeStorage("session"));
  }

  return outcomeOf(payment, stored);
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

function FinalNotice(props: {
  region: React.RefObject<HTMLDivElement | null>;
  text: string;
}) {
  const { region } = props;
  useEffect(() => {
    if (region.current) {
      bringToReader(region.current);
    }
  }, [region]);

  return (
    <div ref={region} role="status" tabIndex={-1} className="scroll-mt-28">
      <Alert role="none">
        <AlertDescription>{props.text}</AlertDescription>
      </Alert>
    </div>
  );
}

const paymentReaderRetired = (surface: CheckoutSurface) => {
  const session = liveCheckoutOwner();

  return () =>
    sessionEnded() ||
    (surface === "donor_account" && session !== liveCheckoutOwner());
};

function UnmatchedView(props: {
  outcome: UnmatchedOutcome;
  owner: string;
  surface: CheckoutSurface;
  onOpen: (outcome: Outcome) => void;
  onAgain: () => void;
}) {
  const { owner, surface, onOpen } = props;
  const { unmatched, notice } = props.outcome;

  const readable =
    unmatched.from === "saved_payment" && unmatched.readAgain
      ? unmatched.stored
      : null;

  const [reading, setReading] = useState(false);
  const region = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!reading || !readable) {
      return () => undefined;
    }

    let active = true;
    const sessionChanged = paymentReaderRetired(surface);
    const retired = () => !active || sessionChanged();

    const readAgain = async () => {
      const payment = await checkHeldPayment(readable, owner, retired);

      if (retired()) {
        return;
      }

      setReading(false);

      if (payment) {
        onOpen({ ...restoredOutcome(payment, readable), focusNotice: true });
      }
    };

    readAgain().catch(() => undefined);

    return () => {
      active = false;
    };
  }, [reading, readable, owner, surface, onOpen]);

  return (
    <div className="flex flex-col gap-4">
      <FinalNotice
        region={region}
        text={reading ? CHECKOUT_WORDS.checkingPayment : notice.text}
      />
      <div className="flex flex-wrap items-center gap-3">
        {readable ? (
          <Button
            type="button"
            variant="outline"
            disabled={reading}
            onClick={() => {
              if (region.current) {
                bringToReader(region.current);
              }

              setReading(true);
            }}
          >
            Check again
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={reading}
          onClick={props.onAgain}
        >
          Start a new gift
        </Button>
      </div>
    </div>
  );
}

type FinalViewProps = {
  owner: string;
  onOpen: (outcome: Outcome) => void;
  outcome: SettledOutcome;
  wayBack: WayBack;
  onAgain: () => void;
  unknownPayment: (except: string | null) => boolean;
  renderAfterGift?: RestartedGift["renderAfterGift"];
  client: CheckoutPageClientProps;
};

function SettledView(props: FinalViewProps) {
  const { surface, siteId, accountOrigin, websiteHomeName } = props.client;

  const settled = props.outcome;
  const check = settled.kind === "check" ? settled.check : null;
  const replayed = settled.kind === "check" && settled.replayed;
  const { owner, onOpen } = props;
  const [phase, setPhase] = useState<PaymentResult | "retry" | null>(null);
  const result = phase === "retry" ? null : phase;

  useEffect(() => {
    if (!check || result || sessionEnded()) {
      return () => undefined;
    }

    const { stored } = check;
    let paymentIntentId = check.paymentIntentId;
    const sessionChanged = paymentReaderRetired(surface);
    let active = true;
    let stop: (() => void) | undefined;

    const retired = () => !active || sessionChanged();

    const reopen = async () => {
      const payment = await checkHeldPayment(stored, owner, retired);

      if (retired()) {
        return true;
      }

      if (payment && paymentPhase(payment.status) !== "may_be_paid") {
        onOpen({
          ...restoredOutcome(payment, stored),
          focusNotice: phase === "retry",
        });

        return true;
      }

      paymentIntentId = payment?.id ?? paymentIntentId;

      return false;
    };

    const report = async (state: PaymentResult) => {
      if (retired() || (state === "waiting" && (await reopen()))) {
        return;
      }

      if (state === "paid" || state === "canceled") {
        pageGifts
          .markKnown(safeStorage("local"), stored.key)
          .catch(() => undefined);
      }

      setPhase(state);
    };

    const start = async () => {
      if (phase === "retry" && (await reopen())) {
        return;
      }

      const request = paymentCheck(stored, paymentIntentId);

      if (!request) {
        setPhase("waiting");

        return;
      }

      stop = watchPayment(request, (state) => {
        report(state).catch(() => undefined);
      });
    };

    start().catch(() => undefined);

    return () => {
      active = false;
      stop?.();
    };
  }, [check, result, phase, surface, owner, onOpen]);

  const known = settled.kind === "known" || result === "paid";

  const anotherPayment = useSyncExternalStore(
    subscribeShared,
    () => props.unknownPayment(props.outcome.key ?? null),
    () => false,
  );

  const text = result
    ? confirmationWords(result, replayed)
    : props.outcome.notice.text;

  let claimHref: string | null = null;

  if (surface === "donor_account" && siteId) {
    claimHref = "/auth/claim";
  } else if (siteId && accountOrigin) {
    const params = new URLSearchParams({ site: siteId, to: "claim" });

    if (websiteHomeName) {
      params.set("home", websiteHomeName);
    }

    claimHref = `${accountOrigin}/auth/hand-off?${params.toString()}`;
  }

  const announced = useRef<HTMLDivElement>(null);

  return (
    <div className="flex flex-col gap-4">
      <FinalNotice region={announced} text={text} />
      {result === "waiting" ? (
        <Button
          type="button"
          className="self-start"
          variant="outline"
          onClick={() => {
            if (announced.current) {
              bringToReader(announced.current);
            }

            setPhase("retry");
          }}
        >
          Check again
        </Button>
      ) : null}
      {result === "canceled" && !anotherPayment ? (
        <Button
          type="button"
          className="self-start"
          variant="outline"
          onClick={props.onAgain}
        >
          Start again
        </Button>
      ) : null}
      {known && claimHref ? (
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
        {known && !anotherPayment && props.renderAfterGift === undefined ? (
          <Button type="button" variant="outline" onClick={props.onAgain}>
            Give again
          </Button>
        ) : null}
        {known &&
          props.renderAfterGift?.({
            known: !anotherPayment,
            again: props.onAgain,
          })}
        {props.wayBack && known && !anotherPayment ? (
          <WayBackLink wayBack={props.wayBack} />
        ) : null}
      </div>
    </div>
  );
}

function FinalView(
  props: Omit<FinalViewProps, "outcome"> & { outcome: FinalOutcome },
) {
  const { outcome, ...rest } = props;

  return outcome.kind === "unmatched" ? (
    <UnmatchedView
      outcome={outcome}
      owner={props.owner}
      surface={props.client.surface}
      onOpen={props.onOpen}
      onAgain={props.onAgain}
    />
  ) : (
    <SettledView {...rest} outcome={outcome} />
  );
}

type ClaimedKeyHolder = { key: string | null };

function useDonorDetails(choice: boolean | null) {
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [anonymousChoice, setAnonymousChoice] = useState(choice);

  return {
    email,
    setEmail,
    firstName,
    setFirstName,
    lastName,
    setLastName,
    anonymousChoice,
    setAnonymousChoice,
  };
}

function GiveForm(props: {
  monthly: boolean;
  donorDetails: ReturnType<typeof useDonorDetails>;
  monthlyStart: string | null;
  onScheduleChanged: (date: string) => void;
  recipientName: string | null;
  recipientReading: RecipientReading;
  onReadRecipient: () => void;
  onFreshAnswer: (now: ReadyConfig) => void;
  fundTerms: FundTerms[];
  reviewedRefusals?: ReadonlySet<string>;
  earlier: EarlierGift | null;
  onEarlier: (earlier: EarlierGift | null) => void;
  client: CheckoutPageClientProps;
  config: Extract<Config, { state: "ready" }>;
  amountCents: number;
  feeCents: number;
  amountValid: boolean;
  amountInBounds: boolean;
  onAmountRefused: () => void;
  coverFees: boolean;
  anonymous: boolean;
  cardRateBps: number | null;
  feeToo: string | null;
  onFeeChanged: (offered: OfferedFee | null) => void;
  onFreshFee: (fresh: FeeSetting) => void;
  onCanceled: (fresh?: FeeSetting) => string | null;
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
  unknownPayment: (except: string | null) => boolean;
  onFinal: (final: boolean) => void;
  onBusy?: (busy: boolean) => void;
  onTargetRefused: () => void;
  onRestartRefused?: () => void;
  onAnonymousChoice?: RestartedGift["onAnonymousChoice"];
  renderAfterGift?: RestartedGift["renderAfterGift"];
}) {
  const stripe = useStripe();
  const elements = useElements();

  const [cardState, setCardState] = useState<"loading" | "ready" | "failed">(
    "loading",
  );

  const cardReady = cardState === "ready";

  const {
    email,
    setEmail,
    firstName,
    setFirstName,
    lastName,
    setLastName,
    setAnonymousChoice,
  } = props.donorDetails;

  const [earlierSchedule, setEarlierSchedule] = useState<{
    terms: string;
    date: string;
  } | null>(null);

  const [nameChecked, setNameChecked] = useState(false);
  const challengeToken = useRef<string | null>(null);
  const [challengeReady, setChallengeReady] = useState(false);

  const setToken = useCallback((token: string | null) => {
    challengeToken.current = token;
    setChallengeReady(token !== null);
  }, []);

  const [resetSignal, setResetSignal] = useState(0);
  const Challenge = props.client.challenge ?? CheckoutTurnstile;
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

  const { coverFees } = props;
  const total = props.amountCents + props.feeCents;
  const payable = props.amountValid && props.amountInBounds;

  const { restart, target } = props.client.link;
  const signedIn = props.mode === "signed_in";
  const nameStart = nameStartFor(props.mode, props.config);
  const { anonymous } = props;
  const wasAnonymous = restart?.wasAnonymous === true && nameStart === "show";
  const needsLegalName = signedIn && props.config.needsLegalName;
  const last = touched ? outcome : (outcome ?? props.heldOutcome);
  const { onFinal, onBusy, earlier, onEarlier } = props;
  const isFinal = Boolean(last?.final);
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

  const giftInputs = (covers = coverFees): GiftKeyInputs => ({
    monthly: props.monthly,
    lines: [targetLine(props.client.link.target, props.amountCents)],
    coverFees: covers,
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
    restart: props.client.link.restart,
  });

  const termsKeyOf = (covers: boolean) =>
    JSON.stringify([props.amountValid, giftInputs(covers)]);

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

  const unconfirmedNotice = (
    shared: ReturnType<typeof safeStorage>,
    key: string,
  ): CheckoutNotice | undefined =>
    pageGifts.mayBePaid(shared, key, [props.scope, props.oldScope])
      ? { tone: "error", text: CHECKOUT_WORDS.earlierUnconfirmed }
      : undefined;

  const readChangedTerms = (
    shared: ReturnType<typeof safeStorage>,
    key: string,
    stuck: boolean,
  ) => {
    props.onReadRecipient();
    setOutcome(
      stuck
        ? say(notStoredWords(true))
        : {
            notice: { tone: "info", text: CHECKOUT_WORDS.termsRefused },
            final: false,
            termsRefused: true,
            otherGiftNotice: unconfirmedNotice(shared, key),
          },
    );
  };

  const settle = (
    payment: HeldPayment,
    stored: StoredPayment,
    replayed = false,
    freshFee?: FeeSetting,
  ) => {
    const { key } = stored;
    let feeToo: string | null = null;

    if (payment.status === "canceled") {
      feeToo = props.onCanceled(freshFee);
      setEarlierSchedule(null);
      onEarlier(null);
      Promise.resolve(forgetGiftKey(safeStorage("local"), key)).catch(
        () => undefined,
      );
      forgetPayment(safeStorage("session"));
    }

    setOutcome({ ...outcomeOf(payment, stored, replayed), feeToo });
  };

  const askAboutFee = (
    recoverKey: string,
    earlierFeeCents: number | undefined,
    unconfirmed: CheckoutNotice | undefined,
    covers = coverFees,
  ) => {
    const gift = termsKeyOf(covers);
    onEarlier({
      ...earlier,
      gift,
      coverFees: covers,
      feeCents: earlierFeeCents,
      recoverKey,
    });
    setOutcome({
      ...feeOutcome(CHECKOUT_WORDS.earlierFee, unconfirmed),
      forGift: gift,
      otherGiftNotice: unconfirmed,
    });
  };

  const refuseToSend = (
    reason: Exclude<Awaited<ReturnType<typeof pageGifts.beginSending>>, "sent">,
    mayHavePayment: boolean,
  ) => {
    if (reason === "unresolved") {
      setOutcome(say(CHECKOUT_WORDS.earlierUnconfirmed));
    } else if (reason === "unstorable" || reason === "unreadable") {
      setOutcome(
        say(notStoredWords(mayHavePayment || reason === "unreadable")),
      );
    } else if ("state" in reason) {
      readChangedTerms(safeStorage("local"), reason.key, false);
    } else {
      askAboutFee(
        reason.key,
        coverFees ? undefined : feeCents(props.amountCents, reason.cardRateBps),
        { tone: "error", text: CHECKOUT_WORDS.earlierUnconfirmed },
        !coverFees,
      );
    }
  };

  const askAboutAmount = (payment: OpenPayment, key: string) => {
    const shared = safeStorage("local");

    const paymentFee =
      payment.amountCents === null
        ? null
        : payment.amountCents - props.amountCents;

    const paymentRate =
      coverFees && paymentFee !== null
        ? cardRateOf(props.amountCents, paymentFee)
        : null;

    if (!payment.mayBePaid) {
      pageGifts.markUnpaid(shared, key);
    }

    if (paymentRate !== null) {
      pageGifts.replaceCardRate(shared, key, paymentRate);
    }

    pageGifts.release(key);

    if (paymentRate === null || paymentFee === null) {
      setOutcome(say(CHECKOUT_WORDS.earlierUnconfirmed));

      return;
    }

    askAboutFee(
      key,
      paymentFee,
      payment.mayBePaid
        ? { tone: "error", text: CHECKOUT_WORDS.earlierUnconfirmed }
        : undefined,
    );
  };

  const confirmWith = async (
    stored: StoredPayment,
    payment: OpenPayment,
    replayed = false,
    gone: () => boolean = () => false,
  ) => {
    const { key, clientSecret } = stored;

    if (!stripe || !elements) {
      setOutcome(LOST);

      return;
    }

    if (!pageGifts.holds(key)) {
      setOutcome(
        say(replayed ? CHECKOUT_WORDS.unconfirmed : CHECKOUT_WORDS.notStarted),
      );

      return;
    }

    if (gone()) {
      return;
    }

    const canConfirm = await providerAllowed(props.owner, gone);

    if (gone()) {
      return;
    }

    if (!canConfirm || !pageGifts.holds(key)) {
      setOutcome(LOST);

      return;
    }

    if (payment.amountCents !== total) {
      askAboutAmount(payment, key);

      return;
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
      settle(
        heldOf(confirmed.paymentIntent) ?? { status: "processing" },
        stored,
      );

      return;
    }

    const { code, type, message } = confirmed.error;

    if (code === "payment_intent_authentication_failure") {
      pageGifts.markUnpaid(safeStorage("local"), key);
      setOutcome(say(CHECKOUT_WORDS.cancelled));

      return;
    }

    if (type === "card_error") {
      if (signedIn && code === "card_declined") {
        await pageGifts.markKnown(safeStorage("local"), key);
      } else {
        pageGifts.markUnpaid(safeStorage("local"), key);
      }

      if (gone()) {
        return;
      }

      setOutcome(say(CHECKOUT_WORDS.declined));

      return;
    }

    if (type === "validation_error") {
      setOutcome(say(message ?? CHECKOUT_WORDS.unconfirmed));

      return;
    }

    const canRead = await providerAllowed(props.owner, gone);

    if (gone()) {
      return;
    }

    if (!canRead) {
      setOutcome(LOST);

      return;
    }

    const current = await retrieve(stripe, clientSecret).catch(() => null);

    if (gone()) {
      return;
    }

    if (current && paymentPhase(current.status) !== "open") {
      settle(current, stored, replayed);

      return;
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
          props.recipientName,
        ),
        usd,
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

  const termsKey = termsKeyOf(coverFees);

  const earlierDate =
    earlierSchedule?.terms === termsKey ? earlierSchedule.date : null;

  const previewTime = earlierDate ?? props.monthlyStart;

  const schedule =
    props.monthly && props.amountInBounds && previewTime
      ? previewMonthlySchedule(
          "UTC",
          new Date(`${previewTime}T00:00:00Z`),
          total,
        )
      : null;

  const termsNow = useRef(termsKey);
  useEffect(() => {
    termsNow.current = termsKey;
  }, [termsKey, termsNow]);

  useEffect(() => {
    const key = openRepeatKey.current;

    if (!key || !termsKey) {
      return;
    }

    openRepeatKey.current = null;
    Promise.resolve(
      forgetGiftKey(safeStorage("local"), key, safeStorage("session")),
    ).catch(() => undefined);
    setRepeat(null);
  }, [termsKey]);

  useEffect(() => {
    if (earlier && earlier.gift !== termsKey) {
      onEarlier(null);
    }
  }, [earlier, onEarlier, termsKey]);

  const lastOpen = last?.final ? null : last;

  const isPastGift =
    lastOpen?.forGift !== undefined &&
    (lastOpen.forGift !== termsKey || earlier?.gift !== termsKey);

  const otherGift: Outcome | null = lastOpen?.otherGiftNotice
    ? { notice: lastOpen.otherGiftNotice, final: false }
    : null;

  const shown = isPastGift ? otherGift : last;

  const alertRef = useRef<HTMLDivElement>(null);
  const alertOutcome = isPastGift ? null : outcome;
  const focusNotice = shown?.focusNotice;
  useEffect(() => {
    const node = alertRef.current;

    if (focusNotice && node) {
      bringToReader(node);
    } else if (alertOutcome) {
      keepInView(node);
    }
  }, [alertOutcome, focusNotice]);

  const termsRefused =
    alertOutcome?.final === false && alertOutcome.termsRefused === true;

  useEffect(() => {
    if (termsRefused && props.recipientReading !== "reading") {
      keepInView(alertRef.current);
    }
  }, [termsRefused, props.recipientReading]);

  const stopRepeat = () => {
    if (!repeat || giving.current) {
      return;
    }

    openRepeatKey.current = null;
    focusGive.current = true;
    setRepeat(null);
    onEarlier(null);
    Promise.resolve(
      forgetGiftKey(safeStorage("local"), repeat.key, safeStorage("session")),
    ).catch(() => undefined);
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

  const earlierTotal = async (pressedAt: number, owner: string | null) => {
    const account =
      signedIn && props.scope ? { scope: props.scope, owner } : null;

    if (signedIn && !account) {
      return null;
    }

    const shared = safeStorage("local");
    const tab = safeStorage("session");

    for (const covers of [coverFees, !coverFees]) {
      const prior = await pageGifts.earlierAttempt(
        shared,
        tab,
        giftInputs(covers),
        pressedAt,
        account,
      );

      if (prior === "unreadable") {
        return prior;
      }

      if (!prior || "state" in prior) {
        continue;
      }

      const fee = covers
        ? feeCents(props.amountCents, prior.cardRateBps)
        : undefined;

      if (withinBounds(props.amountCents, null, fee)) {
        return { covers, fee, key: prior.key };
      }
    }

    return null;
  };

  const give = async (decision?: RepeatDecision) => {
    if (
      giving.current ||
      !stripe ||
      !elements ||
      !cardReady ||
      !props.amountValid ||
      props.recipientReading
    ) {
      return;
    }

    if (props.amountInBounds && props.monthly && !schedule) {
      return;
    }

    if (
      props.amountInBounds &&
      needsLegalName &&
      (trimmedFirstName === "" || trimmedLastName === "")
    ) {
      setNameChecked(true);
      document
        .querySelector<HTMLElement>(
          trimmedFirstName === ""
            ? "#checkout-first-name"
            : "#checkout-last-name",
        )
        ?.focus();

      return;
    }

    const pressedAt = Date.now();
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

    const claimedRef: ClaimedKeyHolder = { key: null };
    giving.current = true;

    try {
      if (!props.amountInBounds) {
        const prior = await earlierTotal(pressedAt, sessionOwner);

        if (gone()) {
          return;
        }

        if (termsNow.current !== termsKey) {
          return;
        }

        if (prior === "unreadable") {
          refuseToSend(prior, true);
        } else if (prior) {
          askAboutFee(
            prior.key,
            prior.fee,
            { tone: "error", text: CHECKOUT_WORDS.earlierUnconfirmed },
            prior.covers,
          );
        } else {
          props.onAmountRefused();
        }

        return;
      }

      setBusy(true);
      setTouched(true);
      setOutcome(null);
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

      const otherAnswer = await pageGifts.withOtherFeeAnswer(
        shared,
        tab,
        giftInputs(),
        pressedAt,
        signedIn && props.scope
          ? { scope: props.scope, owner: sessionOwner }
          : null,
        props.reviewedRefusals,
      );

      if (gone()) {
        return;
      }

      if (otherAnswer !== null) {
        refuseToSend(otherAnswer, true);

        return;
      }

      const differentGift =
        signedIn &&
        props.scope !== null &&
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
          recoverKey: earlier?.recoverKey,
          anchorDate: schedule?.todayDate,
          fundTerms: withoutWords(props.fundTerms),
          reviewedRefusals: props.reviewedRefusals,
          cardRateBps: props.cardRateBps ?? undefined,
          tab,
          target: props.scope,
          owner: sessionOwner,
          pressedAt,
          signal,
        })
        .then((answer) => {
          if (answer.state === "held") {
            claimedRef.key = answer.key;
          }

          return answer;
        });

      if (gone()) {
        return;
      }

      if (claimed.state === "terms_changed") {
        readChangedTerms(shared, claimed.key, false);

        return;
      }

      if (claimed.state !== "held") {
        setOutcome(say(claimWords(claimed)));

        return;
      }

      const { key, reused, digest } = claimed;

      const held = paymentForPage(
        rememberedPayment(tab),
        props.client.link.target,
      );

      const previouslyMayBePaid = pageGifts.mayBePaid(shared, key, []);

      if (
        schedule &&
        claimed.anchorDate &&
        claimed.anchorDate !== schedule.todayDate
      ) {
        pageGifts.release(key);
        setEarlierSchedule({ terms: termsKey, date: claimed.anchorDate });
        setOutcome(say(CHECKOUT_WORDS.earlierSchedule));

        return;
      }

      if (
        held?.key !== key &&
        coverFees &&
        claimed.cardRateBps !== undefined &&
        feeCents(props.amountCents, claimed.cardRateBps) !== props.feeCents
      ) {
        const unconfirmed = unconfirmedNotice(shared, key);
        pageGifts.release(key);

        if (claimed.cardRateBps === props.cardRateBps) {
          onEarlier(earlier && { ...earlier, feeCents: undefined });
          setOutcome(feeOutcome(CHECKOUT_WORDS.feeChanged, unconfirmed));

          return;
        }

        askAboutFee(
          key,
          feeCents(props.amountCents, claimed.cardRateBps),
          unconfirmed,
        );

        return;
      }

      if (held?.key === key) {
        if (!ownsPayment(held, props.mode, owner)) {
          pageGifts.release(key);
          setOutcome(LOST);

          return;
        }

        let freshFee: FeeSetting | undefined;

        if (signedIn) {
          const answer = await mayStillGive(
            props.client.link.target,
            props.client.surface,
            props.sourceSiteId,
            key,
          );

          if (gone()) {
            return;
          }

          if (answer === "unreached") {
            pageGifts.release(key);
            setOutcome(LOST);

            return;
          }

          if ("refusal" in answer) {
            if (answer.forget) {
              forgetPayment(tab);
            }

            pageGifts.release(key);
            setOutcome({
              key,
              notice: {
                tone: "error",
                text: intakeRefusalWords(
                  answer.refusal,
                  true,
                  props.guestInstead !== null,
                  restart !== undefined,
                ),
              },
              final: false,
              signIn: answer.refusal.status === 401,
              signInOnly: true,
            });

            return;
          }

          props.onFreshAnswer(answer);
          freshFee = answer;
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

        if (paymentPhase(current.status) !== "open") {
          settle(current, held, false, freshFee);

          return;
        }

        if (held.account !== props.config.account) {
          forgetPayment(tab);
          pageGifts.release(key);

          if (freshFee) {
            props.onFreshFee(freshFee);
          }

          setOutcome(say(CHECKOUT_WORDS.accountChanged));

          return;
        }

        if (isMatchedPayment(held)) {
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
            refuseToSend(reservation, true);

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

          await confirmWith(
            held,
            {
              amountCents: current.amountCents ?? null,
              mayBePaid:
                previouslyMayBePaid || current.status === "requires_action",
            },
            false,
            gone,
          );

          return;
        }

        forgetPayment(tab);
      }

      const token = challengeToken.current;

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
        refuseToSend(sending, props.paymentUnknown);

        return;
      }

      const donatePayload: DonateRequestPayload = {
        key,
        mode: props.mode,
        surface: props.client.surface,
        lines: [targetLine(props.client.link.target, props.amountCents)],
        coverFees,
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
      };

      if (props.sourceSiteId) {
        donatePayload.sourceSiteId = props.sourceSiteId;
      }

      if (restart) {
        donatePayload.restart = {
          groupId: restart.groupId,
          known: restart.known,
        };
      }

      Object.assign(donatePayload, shownTerms(claimed.fundTerms ?? []));

      if (coverFees && claimed.cardRateBps !== undefined) {
        donatePayload.cardRateBps = claimed.cardRateBps;
      }

      if (decision && signedIn) {
        donatePayload.repeatDecision = decision;
      }

      let endpoint = "/api/donate";

      if (schedule) {
        donatePayload.cadence = "monthly";
        donatePayload.anchorDate = schedule.todayDate;
        endpoint = signedIn
          ? "/api/donate/recurring"
          : "/api/donate?cadence=monthly";
      }

      const response = await ownApiFetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          props.monthly && !signedIn
            ? { monthlyGift: donatePayload }
            : donatePayload,
        ),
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

      const answer: CheckoutJsonRecord = isCheckoutJsonRecord(raw) ? raw : {};

      if (!response.ok) {
        if (
          schedule &&
          response.status === 409 &&
          answer.error === "schedule_changed" &&
          isMonthlyDate(answer.anchorDate)
        ) {
          await forgetGiftKey(shared, key, tab);

          if (gone()) {
            return;
          }

          setEarlierSchedule(null);
          onEarlier(null);
          props.onScheduleChanged(answer.anchorDate);
          setOutcome(say(CHECKOUT_WORDS.scheduleChanged));

          return;
        }

        const termsChanged =
          response.status === 409 && answer.error === "terms_changed";

        if (
          !previouslyMayBePaid &&
          (signedIn || !termsChanged) &&
          answer.error !== "payment_unconfirmed" &&
          response.status < 500 &&
          isCheckoutString(answer.error)
        ) {
          await pageGifts.markAnswered(shared, key);
        }

        if (gone()) {
          return;
        }

        if (termsChanged) {
          const stuck =
            !pageGifts.dropTerms(shared, key, !previouslyMayBePaid) &&
            pageGifts.mayHavePayment(shared, key);

          pageGifts.release(key);
          readChangedTerms(shared, key, stuck);

          return;
        }

        if (response.status === 409 && answer.error === "fee_changed") {
          const offered = offeredFeeFrom(answer.cardFee);
          const unconfirmed = unconfirmedNotice(shared, key);

          const kept =
            offered !== null &&
            pageGifts.replaceCardRate(shared, key, offered.rateBps);

          if (!kept) {
            if (offered && pageGifts.mayHavePayment(shared, key)) {
              pageGifts.release(key);
              setOutcome(say(notStoredWords(true)));

              return;
            }

            await forgetGiftKey(shared, key, tab);

            if (gone()) {
              return;
            }
          }

          pageGifts.release(key);
          onEarlier(
            offered && earlier ? { ...earlier, feeCents: undefined } : null,
          );
          props.onFeeChanged(offered);
          setOutcome(
            feeOutcome(
              offered ? CHECKOUT_WORDS.feeChanged : CHECKOUT_WORDS.feeGone,
              unconfirmed,
            ),
          );

          return;
        }

        const refusal = readRefusal(response.status, answer);

        if (refusal.error === "idempotency_key_reused") {
          if (previouslyUnresolved) {
            pageGifts.release(key);
            setOutcome(say(CHECKOUT_WORDS.earlierUnconfirmed));

            return;
          }

          onEarlier(null);
          Promise.resolve(forgetGiftKey(shared, key, tab)).catch(
            () => undefined,
          );
          setOutcome(say(CHECKOUT_WORDS.keyReused));

          return;
        }

        const completed = refusal.error === "gift_already_completed";

        const restartRefused =
          props.onRestartRefused !== undefined &&
          RESTART_REFUSALS.has(refusal.error);

        if (restartRefused) {
          await forgetGiftKey(shared, key, tab);

          if (gone()) {
            return;
          }
        }

        const mayHavePayment =
          pageGifts.mayHavePayment(shared, key) ||
          pageGifts.unknownPaymentFor(
            shared,
            [props.scope, props.oldScope],
            key,
          );

        if (completed) {
          Promise.resolve(pageGifts.markKnown(shared, key)).catch(
            () => undefined,
          );
        } else if (refusal.error === "target_not_found" && !mayHavePayment) {
          Promise.resolve(forgetGiftKey(shared, key, tab)).catch(
            () => undefined,
          );
          props.onTargetRefused();

          return;
        } else if (refusal.error === "gift_closed") {
          setEarlierSchedule(null);
          onEarlier(null);
          Promise.resolve(forgetGiftKey(shared, key, tab)).catch(
            () => undefined,
          );
        } else {
          pageGifts.release(key);
        }

        if (restartRefused && !mayHavePayment) {
          props.onRestartRefused?.();

          return;
        }

        const guestHost =
          GUEST_GIFT_REFUSALS.has(refusal.error) && !mayHavePayment && !restart
            ? refusal.guestGivingHost
            : undefined;

        const refusalWords = intakeRefusalWords(
          refusal,
          mayHavePayment,
          props.guestInstead !== null,
          restart !== undefined,
        );

        if (completed) {
          setOutcome({
            key,
            notice: { tone: "success", text: refusalWords },
            final: true,
            kind: "known",
          });

          return;
        }

        const refusalOutcome: OpenOutcome = {
          key,
          notice: { tone: "error", text: refusalWords },
          final: false,
          signIn: response.status === 401,
          signInOnly: mayHavePayment,
          refusal,
        };

        if (guestHost) {
          refusalOutcome.guestHost = guestHost;
        }

        setOutcome(refusalOutcome);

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

      if (props.monthly && answer.anchorDate !== schedule?.todayDate) {
        pageGifts.release(key);
        setOutcome(say(CHECKOUT_WORDS.earlierUnconfirmed));

        return;
      }

      const clientSecret = answer.clientSecret;

      if (!isCheckoutString(clientSecret) || clientSecret === "") {
        pageGifts.release(key);
        setOutcome(LOST);

        return;
      }

      const account = isCheckoutString(answer.connectedAccountId)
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

      const paymentToRemember: StoredPayment = {
        key,
        intakeId: isCheckoutString(answer.intakeId)
          ? answer.intakeId
          : undefined,
        anchorDate: schedule?.todayDate,
        fundTerms: claimed.fundTerms,
        cardRateBps: coverFees ? claimed.cardRateBps : undefined,
        digest,
        clientSecret,
        account,
        publishableKey: props.config.publishableKey,
        target: props.client.link.target,
        mode: props.mode,
      };

      if (sessionOwner) {
        paymentToRemember.owner = sessionOwner;
      }

      if (signedIn) {
        paymentToRemember.checkoutOwner = props.owner;
      }

      if (restart) {
        paymentToRemember.restartOf = restart.groupId;
      }

      rememberPayment(tab, paymentToRemember);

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
        } else if (paymentPhase(replayed.status) === "open") {
          forgetPayment(tab);
          pageGifts.release(key);
          setOutcome(say(CHECKOUT_WORDS.accountChanged));
        } else {
          settle(replayed, paymentToRemember, true);
        }

        return;
      }

      await confirmWith(
        paymentToRemember,
        {
          amountCents: centsOf(answer.amountCents),
          mayBePaid: previouslyMayBePaid,
        },
        reused,
        gone,
      );
    } catch {
      setOutcome(LOST);
    } finally {
      if (claimedRef.key && gone() && !signal?.aborted) {
        pageGifts.release(claimedRef.key);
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
        owner={props.owner}
        onOpen={setOutcome}
        renderAfterGift={props.renderAfterGift}
        key={shown.key}
        unknownPayment={props.unknownPayment}
        wayBack={props.wayBack}
        onAgain={() => {
          setEarlierSchedule(null);
          onEarlier(null);
          forgetPayment(safeStorage("session"));

          if (shown.key && shown.kind === "unmatched") {
            pageGifts.release(shown.key);
          } else if (shown.key) {
            Promise.resolve(
              forgetGiftKey(safeStorage("local"), shown.key),
            ).catch(() => undefined);
          }

          setTouched(true);
          setOutcome(null);
          setAnonymousChoice(keepHiddenName);
        }}
      />
    );
  }

  const refusedThen =
    shown?.refusal && !shown.signInOnly && props.paymentUnknown
      ? shown.refusal
      : null;

  let noticeText = shown?.notice.text;

  if (refusedThen) {
    noticeText = intakeRefusalWords(
      refusedThen,
      true,
      props.guestInstead !== null,
      restart !== undefined,
    );
  } else if (shown?.termsRefused) {
    noticeText = termsNotice(
      props.fundTerms,
      props.recipientReading,
      props.feeToo,
      shown.otherGiftNotice,
    );
  } else if (shown?.feeToo) {
    noticeText = `${shown.notice.text} ${shown.feeToo}`;
  }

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
        give().catch(() => undefined);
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
      <div className="relative grid min-h-40 items-center">
        {cardState === "failed" ? (
          <Alert variant="destructive">
            <AlertDescription>
              <p>We couldn’t load the card fields.</p>
              <Button
                className="mt-2"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setCardState("loading")}
              >
                Reload card fields
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <PaymentElement
            className="min-h-40 min-w-0"
            onReady={() => setCardState("ready")}
            onLoadError={() => setCardState("failed")}
            options={{
              layout: { type: "tabs", defaultCollapsed: false },
              wallets: { applePay: "never", googlePay: "never", link: "never" },
              fields: { billingDetails: { email: "never" } },
            }}
          />
        )}
        {cardState === "loading" ? (
          <div
            role="status"
            className="absolute inset-0 flex flex-col justify-center gap-3 bg-card text-sm text-muted-foreground"
          >
            Loading card details…
            <Skeleton className="h-11 w-full" />
            <div className="grid grid-cols-2 gap-3">
              <Skeleton className="h-11" />
              <Skeleton className="h-11" />
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-3">
        <Checkbox
          id="checkout-anonymous"
          aria-labelledby="checkout-anonymous-label"
          aria-describedby={
            [
              nameStart === "show" ? null : "checkout-name-start",
              wasAnonymous ? "checkout-was-anonymous" : null,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          disabled={busy}
          checked={anonymous}
          onCheckedChange={(checked) => {
            setAnonymousChoice(checked);
            props.onAnonymousChoice?.(checked);
          }}
        />
        <label
          id="checkout-anonymous-label"
          htmlFor="checkout-anonymous"
          className="flex cursor-pointer items-center text-sm pointer-coarse:min-h-11"
        >
          Give anonymously to the missionary and the public
        </label>
      </div>
      {nameStart === "show" ? null : (
        <p id="checkout-name-start" className="text-sm text-muted-foreground">
          {nameStart === "hide"
            ? CHECKOUT_WORDS.nameStartsHidden
            : CHECKOUT_WORDS.nameSettingUnread}
        </p>
      )}
      {wasAnonymous ? (
        <p id="checkout-was-anonymous" className="text-sm">
          {RESTART_WORDS.wasAnonymous}
        </p>
      ) : null}
      <Challenge
        siteKey={props.client.turnstileSiteKey}
        onToken={setToken}
        resetSignal={resetSignal}
      />
      {schedule ? (
        <p className="text-sm">
          {monthlyTerms(usd(total), schedule, earlierDate !== null)}
        </p>
      ) : null}
      {restart?.hadFinalDate ? (
        <p className="text-sm">{RESTART_WORDS.noFinalDate}</p>
      ) : null}
      {payable && target ? (
        <PaymentList
          gifts={[
            {
              id: target.id,
              label: props.recipientReading
                ? CHECKOUT_WORDS.toNobody
                : giftLabel(target.kind, props.recipientName),
              cents: props.amountCents,
            },
          ]}
          feeCents={props.feeCents}
          totalCents={total}
          monthly={props.monthly}
          money={usd}
        />
      ) : null}
      <Button
        ref={giveRef}
        type="submit"
        size="multiline"
        disabled={
          !stripe ||
          !elements ||
          !cardReady ||
          !props.amountValid ||
          repeat !== null
        }
        aria-disabled={busy || props.recipientReading !== null || undefined}
        aria-busy={busy}
      >
        {payable
          ? `Give ${usd(total)}${props.monthly ? " monthly" : ""}`
          : "Give"}
      </Button>
      <div
        ref={alertRef}
        tabIndex={-1}
        role="alert"
        aria-atomic="true"
        className="min-h-24 scroll-mt-28 scroll-mb-4"
      >
        {shown ? (
          <Alert
            variant={shown.notice.tone === "error" ? "destructive" : "default"}
            role="none"
          >
            <AlertDescription>
              <p className="wrap-anywhere">{noticeText}</p>
            </AlertDescription>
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
            {restart &&
            shown.refusal &&
            ACCOUNT_REFUSALS.has(shown.refusal.error) ? (
              <div className="mt-3">
                <MonthlyGiftsLink />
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
        <RecipientNotice
          reading={props.recipientReading}
          onReadAgain={() => {
            giveRef.current?.focus();
            props.onReadRecipient();
          }}
        />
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
          confirmReady={challengeReady && cardReady}
          busy={busy}
          onConfirm={() => {
            give(
              repeat.state === "unavailable"
                ? "confirmed_unchecked"
                : "confirmed_repeat",
            ).catch(() => undefined);
          }}
          onStop={stopRepeat}
        />
      ) : null}
    </form>
  );
}

function CheckoutGift(
  props: CheckoutPageClientProps &
    Partial<
      Pick<
        RestartedGift,
        | "renderIntro"
        | "renderAfterGift"
        | "onRestartRefused"
        | "anonymousChoice"
        | "onAnonymousChoice"
      >
    >,
) {
  const { link } = props;
  const accountSurface = props.surface === "donor_account";
  const sourceSiteId = accountSurface ? link.sourceSiteId : null;
  const [monthly, setMonthly] = useState(link.monthly);
  const donorDetails = useDonorDetails(props.anonymousChoice ?? null);
  const [updatedStart, setUpdatedStart] = useState<string | null>(null);

  const [fresh, setFresh] = useState<{
    config: Config;
    now: ReadyConfig;
  } | null>(null);

  const [earlier, setEarlier] = useState<EarlierGift | null>(null);

  const amountUnknown = link.restart?.amountUnknown === true;

  const [amountText, setAmountText] = useState(
    amountUnknown ? "" : amountTextOf(link.amountCents ?? DEFAULT_CENTS),
  );

  const [giving, setGiving] = useState(false);

  const [lastCents, setLastCents] = useState(() =>
    link.amountCents !== null && withinBounds(link.amountCents, null)
      ? link.amountCents
      : DEFAULT_CENTS,
  );

  const typedCents = parseTypedAmount(amountText);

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

  const [targetRefused, setTargetRefused] = useState(false);
  const noticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (targetRefused && noticeRef.current) {
      bringToReader(noticeRef.current);
    }
  }, [targetRefused]);

  let config: Config;

  if (!link.target) {
    config = IDLE;
  } else if (targetRefused) {
    config = TARGET_REFUSED;
  } else if (signedOutOnCore) {
    config = SIGN_IN;
  } else if (sessionUnread) {
    config = NOT_KNOWN;
  } else if (answered && answered.owner === owner) {
    config = answered.config;
  } else {
    config = LOADING;
  }

  const cardFee = useCardFee(
    config.state === "ready" ? config.offeredFee : null,
    link.coverFees,
  );

  const { offered } = cardFee;
  const coverFees = earlier?.coverFees ?? cardFee.coverFees;
  const cardRateBps = coverFees && offered ? offered.rateBps : null;

  const boundedCents =
    typedCents !== null &&
    withinBounds(typedCents, cardRateBps, earlier?.feeCents)
      ? typedCents
      : null;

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

  let heldGate: "wait" | "read" | "keep" | "refused";

  if (!accountSurface || config.state === "ready") {
    heldGate = "read";
  } else if (config.state === "loading") {
    heldGate = "wait";
  } else if (config.state === "unavailable" && config.failed) {
    heldGate = "keep";
  } else {
    heldGate = "refused";
  }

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
  const bankReturn = useRef<string | null>(null);

  useEffect(() => {
    const secret = takeSecretFromAddress();

    if (secret) {
      const stored = rememberedPayment(safeStorage("session"));
      bankReturn.current = stored?.clientSecret === secret ? stored.key : "";
    }
  }, []);

  const saysAnonymous = link.anonymous === true;
  const { anonymousChoice } = donorDetails;

  const anonymous =
    anonymousChoice ??
    (saysAnonymous ||
      link.restart?.wasAnonymous === true ||
      nameStartFor(mode, config) !== "show");

  const isRestart = link.restart !== undefined;
  const staysAnonymous = anonymousChoice ?? saysAnonymous;
  useEffect(() => {
    if (!isRestart) {
      keepAnonymousInAddress(staysAnonymous);
    }
  }, [isRestart, staysAnonymous]);

  useEffect(() => {
    if (sessionEnded()) {
      return () => undefined;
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

      return () => undefined;
    }

    if (sessionUnread) {
      return () => undefined;
    }

    const target: CheckoutTarget | null =
      targetKind && targetValue ? { kind: targetKind, id: targetValue } : null;

    const unmatched =
      bankReturn.current !== null &&
      (!stored ||
        stored.key !== bankReturn.current ||
        (isMatchedPayment(stored) && !sameTarget(stored, target)) ||
        !ownsPayment(stored, mode, owner, oldOwner));

    if (unmatched && scope) {
      markUnmatchedReturn(tab, scope);
    }

    const fromBank =
      unmatched || (scope !== null && hasUnmatchedReturn(tab, scope));

    if (fromBank || (scope && hasUnreadablePayment(tab))) {
      setHeld(
        unmatchedOutcome({
          from: fromBank ? "bank_return" : "unreadable_record",
        }),
      );

      return () => undefined;
    }

    if (!stored || !ownsPayment(stored, mode, owner, oldOwner)) {
      if (
        verifiedKey &&
        scope &&
        oldScope &&
        pageGifts.sharedHeldKey(safeStorage("local"), oldScope) === verifiedKey
      ) {
        Promise.resolve(
          pageGifts.verifyOwner(
            safeStorage("local"),
            verifiedKey,
            scope,
            oldScope,
            sessionOwner,
            retired,
          ),
        ).catch(() => undefined);
      }

      if (stored && (stored.mode === "signed_in" || !inOldForm(stored))) {
        forgetPayment(tab);
      }

      return () => undefined;
    }

    if (!target || (isMatchedPayment(stored) && !sameTarget(stored, target))) {
      return () => undefined;
    }

    if (inOldForm(stored)) {
      if (heldGate === "wait" || heldGate === "keep") {
        return () => undefined;
      }

      if (!owner || verifiedKey !== stored.key) {
        if (heldGate === "read" && !isMatchedPayment(stored)) {
          setHeld(unmatchedOutcome({ from: "unreadable_record" }));
        }

        return () => undefined;
      }

      if (stored.mode === "signed_in") {
        stored.checkoutOwner = owner;
      } else {
        stored.owner = owner;
      }

      rememberPayment(tab, stored);
    }

    if (heldGate === "refused") {
      if (isMatchedPayment(stored)) {
        forgetPayment(tab);
      }

      return () => undefined;
    }

    if (heldGate === "wait" || heldGate === "keep") {
      return () => undefined;
    }

    let active = true;

    const retrieveHeld = async () => {
      if (verifiedKey === stored.key && scope) {
        await pageGifts.verifyOwner(
          safeStorage("local"),
          stored.key,
          scope,
          oldScope,
          sessionOwner,
          retired,
          stored.digest,
        );
      }

      if (!active || retired()) {
        return null;
      }

      return await checkHeldPayment(
        stored,
        owner ?? "",
        () => !active || retired(),
      );
    };

    const readHeldPayment = async () => {
      const payment = await retrieveHeld().catch(() => null);

      if (!active || retired()) {
        return;
      }

      setHeldRead(true);

      if (payment) {
        setHeld(restoredOutcome(payment, stored));

        return;
      }

      const pending = outcomeOf({ status: "processing" }, stored);
      setHeld(
        stored.checking ||
          bankReturn.current === stored.key ||
          !isMatchedPayment(stored)
          ? pending
          : { ...pending, notice: LOST.notice },
      );
    };

    readHeldPayment().catch(() => undefined);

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
      return () => undefined;
    }

    let active = true;
    const asked = owner;

    const requestedKey = heldKeyFor(
      link.target,
      props.surface,
      owner,
      oldOwner,
    );

    const pendingRefusals = accountSurface
      ? undefined
      : pageGifts.guestTermsRefusals(safeStorage("local"));

    askGiving(
      link.target,
      props.surface,
      accountSurface ? sourceSiteId : props.siteId,
      requestedKey,
      accountSurface
        ? returnHostFor(props.surface, link.returnUrl)
        : props.websiteHost,
    )
      .then((response) =>
        readConfigAnswer(
          response,
          props.surface,
          requestedKey,
          pendingRefusals,
        ),
      )
      .then((answer) => {
        if (!active) {
          return null;
        }

        setAnswered({ owner: asked, config: configOf(answer, props.surface) });

        return null;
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

    stripePromise
      ?.then((stripe) => {
        if (!active || stripe) {
          return null;
        }

        setStripeFailed(true);

        return null;
      })
      .catch(() => undefined);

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

  const unmatchedKept =
    heldGate === "refused" && holdsPayment?.matched === false;

  const otherPaymentUnknown = useSyncExternalStore(
    subscribeShared,
    () =>
      (unavailableNow || noAccountNow) && !heldReading
        ? unmatchedKept || unknownPayment(heldKey)
        : false,
    () => false,
  );

  const cents = boundedCents ?? lastCents;

  const cardFeeCents =
    earlier?.feeCents ?? feeCents(cents, offered?.rateBps ?? null);

  const fee = coverFees ? cardFeeCents : 0;
  const total = cents + fee;

  const shownFee = useRef({
    cents,
    fee,
    earlier,
    coversWith: cardFee.coversWith,
  });

  useLayoutEffect(() => {
    shownFee.current = { cents, fee, earlier, coversWith: cardFee.coversWith };
  });

  const [feeToo, setFeeToo] = useState<string | null>(null);

  const changeOfFee = (
    { offeredFee, feeOff }: FeeSetting,
    kept: EarlierGift | null,
  ) => {
    const before = shownFee.current;
    let after = 0;

    if (kept?.coverFees ?? before.coversWith(offeredFee)) {
      after =
        kept?.feeCents ?? feeCents(before.cents, offeredFee?.rateBps ?? null);
    }

    return feeChangeWords(before.fee, after, feeOff);
  };

  const details = {
    target: link.target,
    amountCents: cents,
    coverFees: cardFee.chosen,
    anonymous,
  };

  const signInHref = `/login?next=${encodeURIComponent(
    checkoutPath({
      ...details,
      monthly,
      sourceSiteId: link.sourceSiteId,
      returnUrl: link.returnUrl,
      restart: link.restart,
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
    accountSurface &&
    wayBackHost &&
    link.target &&
    !link.restart &&
    !paymentUnknown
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
          coverFees: cardFee.chosen,
          anonymous,
          returnUrl: handOffReturn(
            props.websiteHost,
            link.returnUrl,
            checkoutPath({ ...details, monthly, sourceSiteId: null }),
          ),
        })
      : null;

  const giveSignedInLink = handOffOffered ? (
    <div className="flex flex-col items-start gap-1">
      {giveSignedInHref ? (
        <a
          className="text-sm underline"
          href={giveSignedInHref}
          aria-describedby="checkout-signed-in-for"
        >
          Give signed in
        </a>
      ) : (
        <span aria-hidden="true" className="invisible text-sm">
          Give signed in
        </span>
      )}
      <p
        id="checkout-signed-in-for"
        className={cn(
          "text-sm text-muted-foreground",
          giveSignedInHref ? null : "invisible",
        )}
      >
        {CHECKOUT_WORDS.signedInOnWebsite}
      </p>
    </div>
  ) : null;

  let unavailableWords: string;
  let nothingCharged = false;

  if (
    sessionUnread ||
    otherPaymentUnknown ||
    (holdsPayment && heldGate === "keep")
  ) {
    unavailableWords = CHECKOUT_WORDS.unavailableUnconfirmed;
  } else if (held) {
    const unpaid = unpaidAndUnavailable(held.notice);
    unavailableWords = unpaid ?? held.notice.text;
    nothingCharged = unpaid !== null;
  } else {
    unavailableWords = targetRefused
      ? CHECKOUT_WORDS.targetNotFound
      : CHECKOUT_WORDS.unavailable;
    nothingCharged = true;
  }

  const startAgain = () => {
    bankReturn.current = null;

    const unmatched = held?.final === true && held.kind === "unmatched";

    if (unmatched) {
      if (scope) {
        clearUnmatchedReturn(safeStorage("session"), scope);
      }

      forgetUnmatchedPayment(safeStorage("session"));
    } else {
      forgetPayment(safeStorage("session"));
    }

    if (held?.key && !unmatched) {
      Promise.resolve(forgetGiftKey(safeStorage("local"), held.key)).catch(
        () => undefined,
      );
    }

    setHeld(null);
    donorDetails.setAnonymousChoice(keepHiddenName);
  };

  const signInFirst =
    accountSurface && (mode !== "signed_in" || config.state === "sign_in");

  const signInLink =
    props.accountLinks &&
    signInFirst &&
    (config.state === "ready" || config.state === "sign_in") ? (
      <div className="flex flex-col items-start gap-1">
        <TenantLink
          className="text-sm underline"
          href={signInHref}
          aria-describedby={link.restart ? undefined : "checkout-sign-in-for"}
        >
          Sign in to give from your account
        </TenantLink>
        {link.restart ? null : (
          <p
            id="checkout-sign-in-for"
            className="text-sm text-muted-foreground"
          >
            {CHECKOUT_WORDS.signedInOnCore}
          </p>
        )}
      </div>
    ) : null;

  const configPending = config.state === "loading";
  const showDetails = !formFinal && !heldReading;

  let pageNotice: string | null = null;

  if (!heldReading) {
    if (config.state === "unavailable") {
      pageNotice = unavailableWords;
    } else if (stripeFailed && !signInFirst) {
      pageNotice = held ? CHECKOUT_WORDS.lostConnection : unavailableWords;
    }
  }

  let nextStep: React.ReactNode = null;

  if (nothingCharged && pageNotice === unavailableWords) {
    if (props.websiteHost) {
      nextStep = (
        <WayBackLink
          wayBack={{
            host: props.websiteHost,
            href: wayBackHref(props.websiteHost, link.returnUrl) ?? "",
          }}
        />
      );
    } else if (email) {
      nextStep = (
        <TenantLink className="text-sm underline" href="/donor-dashboard">
          Go to your Donor Portal
        </TenantLink>
      );
    }
  }

  const readyConfig =
    !heldReading &&
    !signInFirst &&
    !stripeFailed &&
    config.state === "ready" &&
    stripePromise !== null
      ? config
      : null;

  let amountError: string | null = null;

  if (typedCents === null) {
    amountError =
      amountUnknown && amountText.trim() === ""
        ? null
        : CHECKOUT_WORDS.amountInvalid;
  } else if (boundedCents === null) {
    amountError = amountBounds(MIN_TOTAL_CENTS, MAX_TOTAL_CENTS, "usd");
  }

  let spokenTotal = typedCents === null ? "" : (amountError ?? "");

  if (boundedCents !== null) {
    spokenTotal = `Total ${usd(total)}${monthly ? " each month" : ""}`;
  }

  const noAccountNotice =
    config.state === "no_account" && !heldReading ? (
      <Alert role="none" variant="destructive">
        <AlertDescription>
          <p>
            {otherPaymentUnknown
              ? CHECKOUT_WORDS.noDonorAccountUnconfirmed
              : CHECKOUT_WORDS.noDonorAccount}
          </p>
          {link.restart ? (
            <p className="mt-3">
              <MonthlyGiftsLink />
            </p>
          ) : null}
          {config.guestHost && !otherPaymentUnknown && !link.restart ? (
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

  const showNow = (now: ReadyConfig) => setFresh({ config, now });

  const recipient = useRecipient(
    async (signal) => {
      const pendingRefusals = accountSurface
        ? undefined
        : pageGifts.guestTermsRefusals(safeStorage("local"));

      return link.target
        ? await readConfigAnswer(
            await askGiving(
              link.target,
              props.surface,
              accountSurface ? sourceSiteId : props.siteId,
              null,
              null,
              signal,
            ),
            props.surface,
            null,
            pendingRefusals,
          )
        : null;
    },
    (answer) => {
      if (answer?.kind === "ready") {
        if (!accountSurface && !answer.config.reviewedRefusals) {
          return false;
        }

        showNow(answer.config);
        setFeeToo(changeOfFee(answer.config, shownFee.current.earlier));
        cardFee.renew(answer.config.offeredFee);

        return true;
      }

      const refused = answer ? configOf(answer, props.surface) : NOT_KNOWN;

      if (refused.state !== "unavailable") {
        setAnswered({ owner, config: refused });
      }

      return false;
    },
  );

  const shownConfig = fresh?.config === config ? fresh.now : config;

  const { recipientName, fundTerms, reviewedRefusals } =
    shownConfig.state === "ready" && !recipient.reading ? shownConfig : NOBODY;

  const feeLabel =
    boundedCents === null || !offered
      ? CHECKOUT_WORDS.coverFee
      : `Add ${usd(cardFeeCents)} for the card processing fee`;

  let detailsSection: React.ReactNode = null;

  if (showDetails && link.target) {
    detailsSection = configPending ? (
      <CheckoutDetailsSkeleton feeLabel={feeLabel} />
    ) : (
      <>
        {config.state === "ready" ? (
          <div className="flex flex-col gap-3">
            <p className="text-base font-medium">
              {recipient.reading
                ? CHECKOUT_WORDS.toNobody
                : recipientLine(link.target.kind, recipientName)}
            </p>
            {fundTerms.length > 0 ? (
              <div
                role="group"
                aria-labelledby="checkout-purpose-label"
                className="flex flex-col gap-1"
              >
                <p
                  id="checkout-purpose-label"
                  className="text-sm text-muted-foreground"
                >
                  {CHECKOUT_WORDS.purposeLabel}
                </p>
                <FundTermsList terms={fundTerms} />
              </div>
            ) : null}
          </div>
        ) : null}
        <Field>
          <FieldLabel htmlFor="checkout-amount">Amount (USD)</FieldLabel>
          <Input
            id="checkout-amount"
            inputMode="decimal"
            aria-required="true"
            disabled={giving}
            value={amountText}
            aria-invalid={amountError !== null}
            aria-describedby={
              [
                amountUnknown ? "checkout-amount-unknown" : null,
                amountError === null ? null : "checkout-amount-error",
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            onChange={(event) => {
              setAmountText(event.target.value);
              const next = parseTypedAmount(event.target.value);

              if (next !== null && withinBounds(next, cardRateBps)) {
                setLastCents(next);
              }
            }}
            onBlur={() => {
              if (typedCents !== null) {
                setAmountText(amountTextOf(typedCents));
              }
            }}
          />
          {amountUnknown ? (
            <p
              id="checkout-amount-unknown"
              className="text-sm text-muted-foreground"
            >
              {RESTART_WORDS.amountUnknown} {RESTART_WORDS.enterAmount}
            </p>
          ) : null}
          {amountError === null ? null : (
            <p id="checkout-amount-error" className="text-sm text-destructive">
              {amountError}
            </p>
          )}
        </Field>
        {offered ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-3">
              <Checkbox
                id="checkout-cover"
                aria-labelledby="checkout-cover-label"
                aria-describedby="checkout-cover-hint"
                disabled={giving}
                checked={coverFees}
                onCheckedChange={(checked) => {
                  setEarlier(null);
                  cardFee.choose(checked);
                }}
              />
              <label
                id="checkout-cover-label"
                htmlFor="checkout-cover"
                className="flex cursor-pointer items-center text-sm pointer-coarse:min-h-11"
              >
                {feeLabel}
              </label>
            </div>
            <p
              id="checkout-cover-hint"
              className="text-sm text-muted-foreground sm:pl-7"
            >
              {CHECKOUT_WORDS.coverFeeHint}
            </p>
          </div>
        ) : null}
        {config.state === "ready" && config.monthlyStart && !link.restart ? (
          <div className="flex items-center gap-3">
            <Checkbox
              id="checkout-monthly"
              aria-labelledby="checkout-monthly-label"
              disabled={giving || paymentUnknown}
              checked={monthly}
              onCheckedChange={setMonthly}
            />
            <label
              htmlFor="checkout-monthly"
              id="checkout-monthly-label"
              className="text-sm"
            >
              {CHECKOUT_WORDS.monthly}
            </label>
          </div>
        ) : null}
        {config.state === "unavailable" ? null : giveSignedInLink}
        {readyConfig ? <SpokenTotal text={spokenTotal} /> : null}
      </>
    );
  }

  let checkoutBody: React.ReactNode;

  if (!link.target) {
    checkoutBody = (
      <Alert role="status">
        <AlertDescription>{CHECKOUT_WORDS.chooseDesignation}</AlertDescription>
      </Alert>
    );
  } else if (
    !held?.final &&
    !heldReading &&
    monthly &&
    config.state === "ready" &&
    !config.monthlyStart
  ) {
    checkoutBody = (
      <div className="flex flex-col gap-3">
        <Alert role="status">
          <AlertDescription>
            {link.restart
              ? chargeKnown(
                  RESTART_WORDS.monthlyUnavailable,
                  !paymentUnknown && !held,
                )
              : CHECKOUT_WORDS.monthlyUnavailable}
          </AlertDescription>
        </Alert>
        {link.restart ? (
          <MonthlyGiftsLink />
        ) : (
          <Button
            type="button"
            className="self-start"
            onClick={() => setMonthly(false)}
          >
            Give once instead
          </Button>
        )}
        {giveSignedInLink}
        {signInLink}
      </div>
    );
  } else if (held?.final) {
    checkoutBody = (
      <FinalView
        client={props}
        outcome={held}
        owner={owner ?? ""}
        onOpen={setHeld}
        renderAfterGift={props.renderAfterGift}
        key={held.key}
        unknownPayment={unknownPayment}
        wayBack={wayBack}
        onAgain={startAgain}
      />
    );
  } else {
    const alertFallback =
      noAccountNotice ??
      (pageNotice ? (
        <Alert role="none" variant="destructive">
          <AlertDescription>
            <p>{pageNotice}</p>
            {nextStep ? <div className="mt-3">{nextStep}</div> : null}
          </AlertDescription>
        </Alert>
      ) : null);

    checkoutBody = (
      <>
        {showDetails && !pageNotice
          ? props.renderIntro?.({ unfinished: giving || paymentUnknown })
          : null}
        {showDetails ? (
          <p className="text-sm text-muted-foreground">
            {CHECKOUT_WORDS.oneEntityNotice}
          </p>
        ) : null}
        {detailsSection}
        {heldReading ? (
          <p role="status" className="text-sm text-muted-foreground">
            {CHECKOUT_WORDS.checkingPayment}
          </p>
        ) : null}
        {heldReading ? null : signInLink}
        {readyConfig ? (
          <Elements
            key={monthly ? "monthly" : "once"}
            stripe={stripePromise}
            options={{
              mode: "payment",
              setupFutureUsage: monthly ? "off_session" : null,
              amount: boundedTotal(total),
              currency: "usd",
              allowedPaymentMethodTypes: ["card"],
            }}
          >
            <GiveForm
              monthly={monthly}
              donorDetails={donorDetails}
              monthlyStart={updatedStart ?? readyConfig.monthlyStart}
              onScheduleChanged={setUpdatedStart}
              recipientName={recipientName}
              recipientReading={recipient.reading}
              onReadRecipient={recipient.readAgain}
              onFreshAnswer={showNow}
              fundTerms={fundTerms}
              reviewedRefusals={reviewedRefusals}
              earlier={earlier}
              onEarlier={setEarlier}
              client={{ ...props, signedInEmail: email }}
              config={readyConfig}
              amountCents={typedCents ?? cents}
              feeCents={fee}
              amountValid={typedCents !== null}
              amountInBounds={boundedCents !== null}
              onAmountRefused={() =>
                document.querySelector<HTMLElement>("#checkout-amount")?.focus()
              }
              coverFees={coverFees}
              anonymous={anonymous}
              cardRateBps={cardRateBps}
              feeToo={feeToo}
              onFeeChanged={cardFee.change}
              onFreshFee={({ offeredFee }) => cardFee.renew(offeredFee)}
              onCanceled={(read) => {
                const words = changeOfFee(
                  read ?? { offeredFee: offered, feeOff: false },
                  null,
                );

                if (read) {
                  cardFee.renew(read.offeredFee);
                }

                return words;
              }}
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
              unknownPayment={unknownPayment}
              onFinal={setFormFinal}
              onBusy={setGiving}
              onTargetRefused={() => {
                setHeld(null);
                setTargetRefused(true);
              }}
              onRestartRefused={props.onRestartRefused}
              onAnonymousChoice={props.onAnonymousChoice}
              renderAfterGift={props.renderAfterGift}
            />
          </Elements>
        ) : (
          <div
            ref={noticeRef}
            role={targetRefused ? "status" : "alert"}
            aria-atomic="true"
            tabIndex={-1}
            className="scroll-mt-28 empty:absolute"
          >
            {alertFallback}
          </div>
        )}
      </>
    );
  }

  return (
    <CheckoutFrame
      title={link.restart ? RESTART_WORDS.title : "Give"}
      busy={giving}
    >
      {checkoutBody}
    </CheckoutFrame>
  );
}

export function CheckoutPageClient(props: CheckoutPageClientProps) {
  const { restart, target } = props.link;

  if (restart && !target) {
    return (
      <RestartCheckout
        key={restart.groupId}
        groupId={restart.groupId}
        anonymous={props.link.anonymous === true}
        onCore={props.surface === "donor_account"}
        signedInUserId={
          props.signedInEmail ? (props.signedInUserId ?? null) : null
        }
        sessionUnavailable={props.sessionUnavailable === true}
        accountOrigin={props.accountOrigin}
        renderGift={({ link, ...gift }) => (
          <CheckoutGift
            key={`${link.target?.id}:${link.restart?.known.join(",")}`}
            {...props}
            {...gift}
            link={link}
          />
        )}
      />
    );
  }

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
