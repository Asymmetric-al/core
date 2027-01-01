// @vitest-environment jsdom

import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import type { Mock } from "vitest";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";

import {
  DonorPolicyBoundary,
  expectDocumentClick,
} from "./donor-policy-navigation-fixture";

import { isCallable } from "../../../../packages/ui/lib/guards";
import { runDetached } from "../../../../packages/database/detached";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { quoteGiftProcessingFee } from "../../../../packages/api/src/donate/fee-policy";

configure({ asyncUtilTimeout: 5000 });

declare const jsdom: {
  cookieJar: { setCookieSync: (cookie: string, url: string) => void };
};

async function isolatedCheckout() {
  vi.resetModules();

  const { CheckoutPageClient: Client } =
    await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client");

  const { forgetPageGifts } =
    await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key");

  const { SessionDocument, retireDocumentScope, readDocumentScopeForSend } =
    await import("@asym/database/document-scope");

  const retire = () => {
    render(
      <SessionDocument signal="checkout-session-a">{null}</SessionDocument>,
    );
    act(() => retireDocumentScope());
    expect(readDocumentScopeForSend()).toEqual({ kind: "retired" });
  };

  return { Client, retire, forgetPageGifts };
}

type Intent = {
  id?: string;
  status: string;
  amount?: number;
  last_payment_error?: { code: string; type: string } | null;
};

type Outcome =
  | "succeed"
  | "decline"
  | "authentication_failure"
  | "lost"
  | "lost_after_success"
  | "bare_validation"
  | "processing";

type SubmitResult = { error?: { type: string; message?: string } };

type Confirmation = {
  clientSecret: string;
  confirmParams: {
    return_url?: string;
    payment_method_data?: {
      billing_details?: Partial<Record<string, string>>;
    };
  };
};

type ElementsOptions = {
  amount: number;
  setupFutureUsage: "off_session" | null;
};

type PaymentOptions = {
  fields?: { billingDetails?: Partial<Record<string, string>> };
};

type StripeFixture = {
  loads: { key: string; options: { stripeAccount?: string } }[];
  submit: Mock<() => Promise<SubmitResult>>;
  confirms: (Confirmation & { key: string; account?: string })[];
  refused: string[];
  outcomes: Outcome[];
  intents: Map<string, Intent>;
  amounts: Map<string, number>;
  retrieved: { secret: string; key: string; account?: string }[];
  elementsOptions: ElementsOptions[];
  paymentElementOptions: PaymentOptions[];
  failLoad: boolean;
  card: { waiting: boolean; fail: (() => void) | undefined };
  loadGate: Promise<void> | null;
  retrieveGate: Promise<void> | null;
  confirmGate: Promise<void> | null;
};

const stripe = vi.hoisted<StripeFixture>(() => ({
  loads: [],
  submit: vi.fn(async (): Promise<SubmitResult> => ({})),
  confirms: [],
  refused: [],
  outcomes: [],
  intents: new Map<string, Intent>(),
  amounts: new Map<string, number>(),
  retrieved: [],
  elementsOptions: [],
  paymentElementOptions: [],
  failLoad: false,
  card: { waiting: false, fail: undefined },
  loadGate: null,
  retrieveGate: null,
  confirmGate: null,
}));

const turnstile = vi.hoisted<{
  resets: number;
  issued: number;
  withhold: boolean;
  onRefresh: ((deliver: () => void) => void) | null;
}>(() => ({
  resets: 0,
  issued: 0,
  withhold: false,
  onRefresh: null,
}));

function instance(key: string, options: { stripeAccount?: string }) {
  return {
    key,
    account: options.stripeAccount,
    async confirmPayment(params: Confirmation) {
      stripe.confirms.push({ ...params, key, account: options.stripeAccount });

      if (stripe.confirmGate) {
        await stripe.confirmGate;
      }

      const fields =
        stripe.paymentElementOptions.at(-1)?.fields?.billingDetails ?? {};

      const details =
        params.confirmParams.payment_method_data?.billing_details ?? {};

      for (const [field, rule] of Object.entries(fields)) {
        const given = details[field];

        if (rule === "never" && !z.string().min(1).safeParse(given).success) {
          stripe.refused.push(field);
          throw new Error(
            `IntegrationError: billing_details.${field} is required when fields.billingDetails.${field} is never`,
          );
        }
      }

      if (stripe.intents.get(params.clientSecret)?.status === "succeeded") {
        return {
          error: {
            type: "invalid_request_error",
            code: "payment_intent_unexpected_state",
            message: "This PaymentIntent has already succeeded.",
          },
        };
      }

      const outcome = stripe.outcomes.shift() ?? "succeed";
      const secret = params.clientSecret;

      if (outcome === "decline") {
        stripe.intents.set(secret, {
          status: "requires_payment_method",
          last_payment_error: { code: "card_declined", type: "card_error" },
        });

        return {
          error: { type: "card_error", code: "card_declined", message: "x" },
        };
      }

      if (outcome === "authentication_failure") {
        stripe.intents.set(secret, {
          status: "requires_payment_method",
          last_payment_error: {
            code: "payment_intent_authentication_failure",
            type: "card_error",
          },
        });

        return {
          error: {
            type: "card_error",
            code: "payment_intent_authentication_failure",
          },
        };
      }

      if (outcome === "lost") {
        return { error: { type: "api_connection_error" } };
      }

      if (outcome === "bare_validation") {
        return { error: { type: "validation_error" } };
      }

      if (outcome === "processing") {
        stripe.intents.set(secret, { status: "processing" });

        return { paymentIntent: { status: "processing" } };
      }

      const paymentIntent = {
        id: stripe.intents.get(secret)?.id,
        status: "succeeded",
      };

      stripe.intents.set(secret, paymentIntent);

      if (outcome === "lost_after_success") {
        return { error: { type: "api_connection_error" } };
      }

      return { paymentIntent };
    },
    async retrievePaymentIntent(secret: string) {
      if (stripe.retrieveGate) {
        await stripe.retrieveGate;
      }

      stripe.retrieved.push({ secret, key, account: options.stripeAccount });

      return {
        paymentIntent: {
          amount: stripe.amounts.get(secret) ?? 2500,
          ...(stripe.intents.get(secret) ?? {
            status: "requires_payment_method",
            last_payment_error: null,
          }),
        },
      };
    },
  };
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Loading Stripe.js would contact Stripe. The checkout cases control account-specific loader failures and settlement order offline.
vi.mock("@stripe/stripe-js", () => ({
  loadStripe: async (key: string, options: { stripeAccount?: string }) => {
    stripe.loads.push({ key, options });

    if (stripe.loadGate) {
      await stripe.loadGate;
    }

    if (stripe.failLoad) {
      throw new Error("Stripe.js failed to load");
    }

    return instance(key, options);
  },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Card fields live in Stripe frames that jsdom cannot host. These cases control readiness, submission and confirmation independently.
vi.mock("@stripe/react-stripe-js", async () => {
  const { createContext, useContext, useEffect, useState } =
    await import("react");

  const Ctx = createContext<unknown>(null);

  return {
    Elements: ({
      stripe: promise,
      options,
      children,
    }: {
      stripe: Promise<unknown> | null;
      options: ElementsOptions;
      children: React.ReactNode;
    }) => {
      const [ready, setReady] = useState<unknown>(null);
      useEffect(() => {
        if (promise) {
          runDetached(promise.then(setReady));
        }
      }, [promise]);
      stripe.elementsOptions.push(options);

      return (
        <Ctx.Provider value={ready}>
          <div data-testid="elements">{children}</div>
        </Ctx.Provider>
      );
    },
    PaymentElement: ({
      options,
      onReady,
      onLoadError,
    }: {
      options: PaymentOptions;
      onReady?: () => void;
      onLoadError?: () => void;
    }) => {
      stripe.paymentElementOptions.push(options);
      useEffect(() => {
        stripe.card.fail = onLoadError;

        if (!stripe.card.waiting) {
          onReady?.();
        }
      }, [onLoadError, onReady]);

      return <div data-testid="payment-element" />;
    },
    useStripe: () => useContext(Ctx),
    useElements: () => ({ submit: stripe.submit }),
  };
});

function installChallenge() {
  const widgets = new Map<string, (token: string) => void>();
  let nextId = 0;

  function issue(onToken: (token: string) => void, refreshed: boolean) {
    const token = `token-${turnstile.issued}`;
    turnstile.issued += 1;

    const deliver = () => {
      if (!turnstile.withhold) {
        onToken(token);
      }
    };

    if (refreshed && turnstile.onRefresh) {
      turnstile.onRefresh(deliver);
    } else {
      deliver();
    }
  }

  const challenge: NonNullable<Window["turnstile"]> = {
    render(element, options) {
      const id = String(++nextId);
      element.dataset.testid = "turnstile";
      widgets.set(id, options.callback);
      issue(options.callback, false);

      return id;
    },
    reset(id) {
      const callback = widgets.get(id ?? "");

      if (!callback) {
        unexpected.push("Reset of unknown challenge");
        throw new Error("Missing challenge");
      }

      turnstile.resets += 1;
      issue(callback, true);
    },
    remove(id) {
      if (!widgets.delete(id ?? "")) {
        unexpected.push("Removal of unknown challenge");
      }
    },
  };

  vi.stubGlobal("turnstile", challenge);
}

const { CheckoutTurnstile } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-turnstile");

const resetSignals = vi.fn<(signal: number) => void>();

function ObservedChallenge(
  options: React.ComponentProps<typeof CheckoutTurnstile>,
) {
  const { resetSignal } = options;
  React.useEffect(() => {
    if (resetSignal > 0) {
      resetSignals(resetSignal);
    }
  }, [resetSignal]);

  return <CheckoutTurnstile {...options} />;
}

const { CheckoutPageClient } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client");

const {
  GIFT_KEY_PREFIX,
  GIFT_PAYMENT_STORAGE,
  digestGiftInputs,
  forgetPageGifts: newPage,
  giftKeyFor,
} = await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key");

const { createGiftBook } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key");

type CheckoutLink = React.ComponentProps<typeof CheckoutPageClient>["link"];

const { CHECKOUT_WORDS, claimWords, repeatRecipient } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-words");

type OnGrant = (lock: { name: string } | null) => Promise<void> | void;

function browserLocks() {
  const held = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();

  const locks = {
    held,
    request: async (
      name: string,
      options: LockOptions | OnGrant,
      grant?: OnGrant,
    ) => {
      let onGrant: OnGrant | undefined;
      let ifAvailable = false;

      if (isCallable(options)) {
        onGrant = options;
      } else {
        onGrant = grant;
        ifAvailable = options !== null && options.ifAvailable === true;
      }

      if (!onGrant) {
        throw new TypeError("no callback");
      }

      if (held.has(name)) {
        if (ifAvailable) {
          await onGrant(null);

          return;
        }

        await new Promise<void>((resolve) => {
          waiting.set(name, [...(waiting.get(name) ?? []), resolve]);
        });
      }

      held.add(name);

      try {
        await onGrant({ name });
      } finally {
        held.delete(name);
        const queue = waiting.get(name) ?? [];
        const releaseNext = queue.shift();
        waiting.set(name, queue);
        releaseNext?.();
      }
    },
  };

  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: locks,
  });

  return locks;
}

let pageLocks: ReturnType<typeof browserLocks>;

const checkoutTargets =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-targets");

function heldPayment() {
  const raw = window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE);
  assert.isNotNull(raw);

  return z
    .looseObject({ key: z.string(), account: z.string() })
    .parse(JSON.parse(raw));
}

function storedGiftKeys(): string[] {
  const found: string[] = [];

  const collect = (value: unknown, depth: number) => {
    if (depth > 2) {
      return;
    }

    const container = z
      .union([z.array(z.unknown()), z.looseObject({})])
      .safeParse(value);

    if (!container.success) {
      return;
    }

    const key = z.object({ key: z.string() }).safeParse(value);

    if (key.success) {
      found.push(key.data.key);

      return;
    }

    for (const inner of Object.values(container.data)) {
      collect(inner, depth + 1);
    }
  };

  for (let i = 0; i < window.localStorage.length; i += 1) {
    const name = window.localStorage.key(i);

    if (!name || name === GIFT_PAYMENT_STORAGE) {
      continue;
    }

    try {
      collect(JSON.parse(window.localStorage.getItem(name) ?? "null"), 0);
    } catch {
      continue;
    }
  }

  return found;
}

async function plantOtherGiftKey(): Promise<string> {
  return (
    await giftKeyFor(
      {
        lines: [
          { fundId: "99999999-9999-4999-8999-999999999999", amountCents: 999 },
        ],
        coverFees: false,
        isAnonymous: false,
        surface: "website",
        mode: "guest",
        contact: { email: "other-tab@example.test" },
        sourceSiteId: null,
      },
      window.localStorage,
    )
  ).key;
}

async function setupCheckoutSessionSignal() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");

  const { browserSessionCookiePolicy } =
    await import("../../../../packages/database/session-cookie");

  const policy = browserSessionCookiePolicy();
  assert.isNotNull(policy);
  const { signalName } = policy;
  jsdom.cookieJar.setCookieSync(
    `${signalName}=checkout-session-a; Path=/`,
    document.URL,
  );

  return () => {
    jsdom.cookieJar.setCookieSync(
      `${signalName}=; Path=/; Max-Age=0`,
      document.URL,
    );
    vi.unstubAllEnvs();
  };
}

const FUND = "11111111-1111-4111-8111-111111111111";
const OTHER_FUND = "22222222-2222-4222-8222-222222222222";
const SITE = "33333333-3333-4333-8333-333333333333";
const SECRET = "pi_1_secret_abc";

const requestBody = z.looseObject({
  key: z.string().optional(),
  challengeToken: z.string().nullish(),
  contact: z.looseObject({ email: z.string() }).optional(),
  lines: z.array(z.looseObject({ amountCents: z.number() })).optional(),
  coverFees: z.boolean().optional(),
  cardRateBps: z.number().optional(),
  repeatDecision: z.string().optional(),
});

const monthlyGiftBody = requestBody.extend({
  key: z.string().min(1),
  cadence: z.literal("monthly"),
  anchorDate: z.iso.date(),
});

type Call = { url: string; body: z.infer<typeof requestBody> };

type Answer = { status: number; body: unknown };

const startedPayment = z.looseObject({ clientSecret: z.string() });

function askedCents({
  lines = [],
  coverFees,
  cardRateBps,
}: z.infer<typeof requestBody>) {
  const giftCents = lines.reduce((sum, line) => sum + line.amountCents, 0);

  return coverFees
    ? quoteGiftProcessingFee({
        giftAmountCents: giftCents,
        coverFees: true,
        paymentMethod: "card",
        cardRateBps,
      }).chargedAmountCents
    : giftCents;
}

function started(answer: Answer, gift: z.infer<typeof requestBody>): Answer {
  const payment = startedPayment.safeParse(answer.body);

  if (answer.status !== 200 || !payment.success) {
    return answer;
  }

  const { amountCents = askedCents(gift), ...rest } = payment.data;
  const amount = z.number().safeParse(amountCents);

  if (amount.success) {
    stripe.amounts.set(rest.clientSecret, amount.data);
  }

  return { ...answer, body: { ...rest, amountCents } };
}

function checkoutResponse({ status, body }: Answer, extra?: HeadersInit) {
  const headers = new Headers(extra);

  if (body === undefined) {
    return new Response(null, { status, headers });
  }

  headers.set("content-type", "text/plain;charset=UTF-8");

  return Response.json(body, { status, headers });
}

let calls: Call[] = [];
let paymentReads: Call[] = [];
let paymentAnswers: string[] = [];
let donateAnswers: Answer[] = [];
let restartAnswers: Answer[] = [];
let configAnswer: Answer & { headers?: HeadersInit };
let sessionUser: string | null;
let configGate: Promise<void> | null;
let donateGate: Promise<void> | null;
let verified: Set<string>;
let completedKeys: Set<string>;
let completeNextKey: boolean;

const feeSetting = (choice: string, rateBps = 290) => ({ choice, rateBps });

function withFeeSetting(answer: Answer): Answer {
  const body = z
    .looseObject({ publishableKey: z.string() })
    .safeParse(answer.body);

  return body.success
    ? {
        ...answer,
        body: { cardFee: feeSetting("optional_opt_out"), ...body.data },
      }
    : answer;
}

const created = (
  secret = SECRET,
  account = "acct_1",
  anchorDate?: string,
): Answer => ({
  status: 200,
  body: {
    intakeId: "i-1",
    clientSecret: secret,
    connectedAccountId: account,
    anchorDate,
  },
});

const userIdOf = (email: string) => `id-${email}`;

function props(
  over: Partial<React.ComponentProps<typeof CheckoutPageClient>> = {},
) {
  const login =
    over.signedInEmail && over.signedInUserId === undefined
      ? { signedInUserId: userIdOf(over.signedInEmail) }
      : {};

  sessionUser = over.signedInUserId ?? login.signedInUserId ?? null;

  return {
    ...login,
    link: {
      target: { kind: "fund" as const, id: FUND },
      amountCents: 2500,
      monthly: false,
      coverFees: false,
      sourceSiteId: null,
      returnUrl: null,
    },
    surface: "website" as const,
    siteId: null,
    accountOrigin: null,
    websiteHost: null,
    websiteHomeName: null,
    accountLinks: true,
    turnstileSiteKey: "1x00000000000000000000AA",
    ...over,
  };
}

function hrefOf(link: HTMLElement) {
  const href = link.getAttribute("href");
  assert.isNotNull(href);

  return href;
}

const inert = (el: Element) =>
  el.hasAttribute("disabled") ||
  el.getAttribute("aria-disabled") === "true" ||
  el.hasAttribute("data-disabled");

const giveButton = () =>
  screen.getByRole("button", { name: /^Give( \$\S+)?$/ });

async function waitForEnabledGive() {
  await waitFor(() => expect(inert(giveButton())).toBe(false));
}

async function fill(
  email = "gail@example.test",
  first = "Gail",
  last = "Guest",
) {
  fireEvent.change(await screen.findByLabelText("Email"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText("First name"), {
    target: { value: first },
  });
  fireEvent.change(screen.getByLabelText("Last name"), {
    target: { value: last },
  });
  await screen.findByTestId("payment-element");
  await waitForEnabledGive();
}

async function fillAndGive(email?: string, first?: string, last?: string) {
  await fill(email, first, last);
  fireEvent.click(giveButton());
}

async function aPaymentWasHandedOut() {
  stripe.outcomes = ["lost"];
  const first = render(<CheckoutPageClient {...props()} />);
  await fillAndGive();
  await screen.findByText(/We lost the connection/);
  first.unmount();
  window.sessionStorage.clear();
  newPage();
  calls = [];
}

function typeInto(field: HTMLElement, text: string) {
  assert.instanceOf(field, HTMLInputElement);
  fireEvent.change(field, { target: { value: "" } });

  for (const ch of text) {
    fireEvent.change(field, { target: { value: field.value + ch } });
  }
}

const donates = () => calls.filter((c) => c.url === "/api/donate");

async function firstPaymentRead() {
  await waitFor(() => expect(paymentReads).toHaveLength(1), { timeout: 5000 });

  return paymentReads[0]?.body;
}

async function alerted() {
  return await waitFor(() => {
    const region = screen.getByRole("alert");
    expect(region.textContent).not.toBe("");

    return region;
  });
}

async function withScroll(
  run: (scrolled: ReturnType<typeof vi.fn>) => Promise<void>,
) {
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollIntoView",
  );

  const scrolled = vi.fn<Element["scrollIntoView"]>();
  Element.prototype.scrollIntoView = scrolled;

  try {
    await run(scrolled);
  } finally {
    if (original) {
      Object.defineProperty(Element.prototype, "scrollIntoView", original);
    } else {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  }
}

const unexpected: string[] = [];

beforeEach(() => {
  calls = [];
  paymentReads = [];
  paymentAnswers = ["paid"];
  verified = new Set();
  completedKeys = new Set();
  completeNextKey = false;
  donateAnswers = [created()];
  restartAnswers = [];
  getQueryClient().clear();
  configAnswer = {
    status: 200,
    body: {
      publishableKey: "pk_test_1",
      connectedAccountId: "acct_1",
      wayBackHost: null,
      nameStart: "show",
    },
  };
  stripe.loads = [];
  stripe.confirms = [];
  stripe.refused = [];
  stripe.outcomes = [];
  stripe.intents = new Map();
  stripe.amounts = new Map();
  stripe.retrieved = [];
  stripe.elementsOptions = [];
  stripe.paymentElementOptions = [];
  stripe.failLoad = false;
  stripe.card.waiting = false;
  stripe.card.fail = undefined;
  stripe.loadGate = null;
  stripe.retrieveGate = null;
  stripe.confirmGate = null;

  configGate = null;
  donateGate = null;
  stripe.submit.mockClear();
  turnstile.resets = 0;
  turnstile.issued = 0;
  turnstile.withhold = false;
  turnstile.onRefresh = null;
  installChallenge();
  window.localStorage.clear();
  window.sessionStorage.clear();
  newPage();
  pageLocks = browserLocks();
  window.history.replaceState({}, "", "/checkout");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const request = `${init?.method ?? "GET"} ${url}`;

      if (
        ![
          "GET /api/auth/session",
          "POST /api/checkout/config",
          "POST /api/checkout/config?read=payment",
          "POST /api/checkout/restart",
          "POST /api/donate",
          "POST /api/donate/recurring",
          "POST /api/donate?cadence=monthly",
        ].includes(request)
      ) {
        unexpected.push(request);
        throw new Error(request);
      }

      const body = requestBody.parse(
        JSON.parse(z.string().parse(init?.body ?? "{}")),
      );

      if (url === "/api/checkout/config?read=payment") {
        paymentReads.push({ url, body });

        const state =
          paymentAnswers.length > 1
            ? paymentAnswers.shift()
            : paymentAnswers[0];

        return Response.json({ state });
      }

      calls.push({ url, body });

      if (url === "/api/auth/session") {
        return Response.json({
          user: sessionUser ? { id: sessionUser } : null,
        });
      }

      if (url === "/api/checkout/config") {
        if (configGate) {
          await configGate;
        }

        if (configAnswer.status === 0) {
          throw new TypeError("Failed to fetch");
        }

        return checkoutResponse(
          withFeeSetting(configAnswer),
          configAnswer.headers,
        );
      }

      if (url === "/api/checkout/restart") {
        const next = restartAnswers.length > 1 ? restartAnswers.shift() : null;
        const terms = next ?? restartAnswers[0];
        assert.isDefined(terms);

        return checkoutResponse(terms);
      }

      if (donateGate) {
        await donateGate;
      }

      let gift = body;

      if (url === "/api/donate?cadence=monthly") {
        gift = monthlyGiftBody.parse(body.monthlyGift);
      } else if (url === "/api/donate/recurring") {
        gift = monthlyGiftBody.parse(body);
      }

      const token = gift.challengeToken ?? "";

      if (!token || verified.has(token)) {
        return checkoutResponse({
          status: 400,
          body: { error: "challenge_failed" },
        });
      }

      verified.add(token);
      const key = String(gift.key);

      if (completeNextKey) {
        completeNextKey = false;
        completedKeys.add(key);
      }

      if (completedKeys.has(key)) {
        return checkoutResponse({
          status: 409,
          body: { error: "gift_already_completed" },
        });
      }

      const answer = started(donateAnswers.shift() ?? created(), gift);

      return checkoutResponse(
        answer,
        answer.status === 429 ? { "retry-after": "40" } : {},
      );
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

describe("AL-2681 PR 2b: the guest checkout page", () => {
  it("waits for the card fields, then retries a failed load without submitting or discarding the donor's details", async () => {
    stripe.card.waiting = true;
    render(<CheckoutPageClient {...props()} />);
    const email = await screen.findByLabelText("Email");
    fireEvent.change(email, { target: { value: "avery@example.test" } });
    const form = email.closest("form");

    if (!form) {
      throw new Error("Missing gift form");
    }

    await screen.findByTestId("payment-element");
    expect(giveButton()).toHaveProperty("disabled", true);
    expect(screen.getByText("Loading card details…")).toBeTruthy();
    fireEvent.submit(form);
    await act(async () => stripe.card.fail?.());
    expect(screen.getByText("We couldn’t load the card fields.")).toBeTruthy();
    expect(giveButton()).toHaveProperty("disabled", true);
    fireEvent.submit(form);
    stripe.card.waiting = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload card fields" }));
    await waitFor(() => expect(giveButton()).toHaveProperty("disabled", false));
    expect(screen.getByLabelText("Email")).toHaveProperty(
      "value",
      "avery@example.test",
    );
    expect(screen.queryByText("We couldn’t load the card fields.")).toBeNull();
    expect(stripe.submit).not.toHaveBeenCalled();
    expect(donates()).toHaveLength(0);
    expect(stripe.confirms).toHaveLength(0);
  });

  it("asks only for email, name, the card in Stripe's element and an unticked anonymity choice; says one gift covers one legal entity without asking about designations this page cannot combine; shows no country, postal code, bank or wallet field of its own", async () => {
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByLabelText("Email")).resolves.toBeTruthy();
    expect(screen.getByLabelText("First name")).toBeTruthy();
    expect(screen.getByLabelText("Last name")).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", {
          name: /anonymously/i,
        })
        .getAttribute("aria-checked") ?? "false",
    ).toBe("false");
    expect(
      screen.getByText("Each gift goes to one legal entity of this ministry."),
    ).toBeTruthy();
    expect(
      screen.queryByText(/designations of different entities/i),
    ).toBeNull();
    expect(screen.queryByLabelText(/country|postal|zip/i)).toBeNull();
    expect(screen.queryByText(/bank|apple pay|google pay/i)).toBeNull();
    await expect(screen.findByTestId("payment-element")).resolves.toBeTruthy();
    expect(screen.queryByText(/receipt/i)).toBeNull();
  });

  describe("where the choice to give without a name starts (AL-2671)", () => {
    const box = () => screen.findByRole("checkbox", { name: /anonymously/i });

    const HIDDEN_NOTE =
      "This box starts ticked because your settings hide your name on new gifts. Untick it to show your name with this gift.";

    const UNREAD_NOTE =
      "We couldn't read your name setting, so this box starts ticked. Untick it to show your name with this gift.";

    const signedIn = (link: { monthly?: boolean } = {}) => {
      const client = props({
        surface: "donor_account",
        signedInEmail: "dana@example.test",
      });

      return { ...client, link: { ...client.link, ...link } };
    };

    const answerWith = (nameStart: string | undefined) => {
      configAnswer = {
        ...configAnswer,
        headers: { "X-Asym-Monthly-Start": "2027-04-30" },
        body: {
          publishableKey: "pk_test_1",
          connectedAccountId: "acct_1",
          wayBackHost: null,
          nameStart,
        },
      };
    };

    const give = async (name: string) => {
      const button = await screen.findByRole("button", { name });
      await waitFor(() => expect(button).toHaveProperty("disabled", false));
      fireEvent.click(button);
      await waitFor(() =>
        expect(calls.some(({ url }) => url.startsWith("/api/donate"))).toBe(
          true,
        ),
      );

      return calls.find(({ url }) => url.startsWith("/api/donate"))?.body;
    };

    it.each([
      ["show", false, null],
      ["hide", true, HIDDEN_NOTE],
      ["unread", true, UNREAD_NOTE],
      [undefined, true, UNREAD_NOTE],
      ["something else", true, UNREAD_NOTE],
    ] as const)(
      "a signed-in giver whose setting answers %s starts with the box at %s, and the gift carries what the box shows",
      async (nameStart, ticked, note) => {
        answerWith(nameStart);
        render(<CheckoutPageClient {...signedIn()} />);
        const checkbox = await box();
        expect(checkbox.getAttribute("aria-checked")).toBe(String(ticked));

        for (const text of [HIDDEN_NOTE, UNREAD_NOTE]) {
          expect(screen.queryAllByText(text)).toHaveLength(
            text === note ? 1 : 0,
          );
        }

        await expect(give("Give $25.00")).resolves.toMatchObject({
          isAnonymous: ticked,
        });
      },
    );

    it.each([
      ["show", true],
      ["hide", false],
    ] as const)(
      "the giver's own tick wins over a setting of %s, one-time and monthly",
      async (nameStart, chosen) => {
        answerWith(nameStart);
        render(<CheckoutPageClient {...signedIn()} />);
        fireEvent.click(await box());
        fireEvent.click(screen.getByRole("checkbox", { name: "Give monthly" }));
        expect((await box()).getAttribute("aria-checked")).toBe(String(chosen));

        await expect(give("Give $25.00 monthly")).resolves.toMatchObject({
          isAnonymous: chosen,
        });
      },
    );

    it.each([
      ["hide", true, HIDDEN_NOTE],
      ["unread", true, UNREAD_NOTE],
      ["show", true, null],
    ] as const)(
      "with a setting of %s, a gift after one with the other choice starts with the box at %s",
      async (nameStart, ticked, note) => {
        answerWith(nameStart);
        donateAnswers = [created(SECRET), created("pi_2_secret_def")];
        render(<CheckoutPageClient {...signedIn()} />);
        fireEvent.click(await box());
        await expect(give("Give $25.00")).resolves.toMatchObject({
          isAnonymous: nameStart === "show",
        });
        await screen.findByText("Your gift was received.");
        fireEvent.click(screen.getByRole("button", { name: "Give again" }));
        expect((await box()).getAttribute("aria-checked")).toBe(String(ticked));

        for (const text of [HIDDEN_NOTE, UNREAD_NOTE]) {
          expect(screen.queryAllByText(text)).toHaveLength(
            text === note ? 1 : 0,
          );
        }

        calls.length = 0;
        await expect(give("Give $25.00")).resolves.toMatchObject({
          isAnonymous: ticked,
        });
      },
    );

    it("a monthly gift starts from the setting too", async () => {
      answerWith("hide");
      render(<CheckoutPageClient {...signedIn({ monthly: true })} />);
      expect((await box()).getAttribute("aria-checked")).toBe("true");

      await expect(give("Give $25.00 monthly")).resolves.toMatchObject({
        isAnonymous: true,
      });
    });

    it("a guest starts as before, whatever the answer holds", async () => {
      answerWith("hide");
      render(<CheckoutPageClient {...props()} />);
      expect((await box()).getAttribute("aria-checked")).toBe("false");
      expect(screen.queryByText(HIDDEN_NOTE)).toBeNull();
    });
  });

  it("reads the config for its target and surface, and loads Stripe on the connected account with cards only", async () => {
    render(<CheckoutPageClient {...props()} />);
    await screen.findByTestId("payment-element");
    expect(calls[0]).toEqual({
      url: "/api/checkout/config",
      body: { targets: [{ fundId: FUND }], surface: "website" },
    });
    expect(stripe.loads).toEqual([
      { key: "pk_test_1", options: { stripeAccount: "acct_1" } },
    ]);
    expect(stripe.elementsOptions.at(-1)).toMatchObject({
      mode: "payment",
      amount: 2500,
      currency: "usd",
      allowedPaymentMethodTypes: ["card"],
    });
  });

  it("waits for Core after browser success and checks the same gift on reload", async () => {
    paymentAnswers = ["pending", "paid"];
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(
      "We're confirming your payment. You don't need to pay again.",
    );
    await waitFor(() => expect(paymentReads).toHaveLength(1));
    expect(screen.queryByText(CHECKOUT_WORDS.received)).toBeNull();
    expect(screen.queryByText("Give again")).toBeNull();
    expect(paymentReads[0]?.body).toEqual({
      key: donates()[0]?.body.key,
      intakeId: "i-1",
      monthly: false,
      target: { kind: "fund", id: FUND },
    });
    await screen.findByText(CHECKOUT_WORDS.received, {}, { timeout: 3000 });
    expect(paymentReads).toHaveLength(2);
    first.unmount();
    paymentAnswers = ["pending", "paid"];
    render(<CheckoutPageClient {...props()} />);
    await screen.findByText(CHECKOUT_WORDS.pending);
    await screen.findByText(CHECKOUT_WORDS.received, {}, { timeout: 3000 });
    expect(paymentReads).toHaveLength(4);
    expect(
      paymentReads.every(({ body }) => body.key === donates()[0]?.body.key),
    ).toBe(true);
    expect(stripe.confirms).toHaveLength(1);
    expect(donates()).toHaveLength(1);
  });

  it("when the wait ends, Check again asks about the same anonymous payment without a second charge", async () => {
    let release!: () => void;
    stripe.confirmGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    paymentAnswers = ["pending"];
    render(<CheckoutPageClient {...props()} />);
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Give anonymously/ }),
    );
    await fillAndGive();
    await waitFor(() => expect(stripe.confirms).toHaveLength(1));
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByText(CHECKOUT_WORDS.stillConfirming)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    expect(paymentReads).toHaveLength(5);
    expect(donates()[0]?.body.isAnonymous).toBe(true);
    expect(window.location.search).toContain("anonymous=1");
    expect(
      screen.queryByRole("button", { name: "Start a new gift" }),
    ).toBeNull();
    paymentAnswers = ["paid"];
    await act(async () => {
      const check = screen.getByRole("button", { name: "Check again" });
      check.focus();
      fireEvent.click(check);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText(CHECKOUT_WORDS.received)).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByText(CHECKOUT_WORDS.received).closest('[role="status"]'),
    );
    expect(paymentReads).toHaveLength(6);
    expect(paymentReads.at(-1)).toEqual(paymentReads[0]);
    expect(donates()).toHaveLength(1);
    expect(stripe.confirms).toHaveLength(1);
  });

  it.each(["deadline", "Check again"])(
    "restores a failed processing payment at %s with the same key",
    async (when) => {
      let release!: () => void;
      stripe.confirmGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      stripe.outcomes = ["processing"];
      paymentAnswers = ["pending"];
      render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      await waitFor(() => expect(stripe.confirms).toHaveLength(1));

      const key = donates()[0]?.body.key;

      const decline = () =>
        stripe.intents.set(SECRET, {
          status: "requires_payment_method",
          last_payment_error: { type: "card_error", code: "card_declined" },
        });

      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      await act(async () => {
        release();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText(CHECKOUT_WORDS.pending)).toBeTruthy();

      if (when === "deadline") {
        decline();
      }

      await act(async () => {
        await vi.advanceTimersByTimeAsync(25_000);
      });

      if (when === "Check again") {
        decline();
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Check again" }));
          await vi.advanceTimersByTimeAsync(0);
        });
      }

      vi.useRealTimers();
      const reason = await screen.findByText(CHECKOUT_WORDS.declined);

      expect(document.activeElement === reason.closest('[role="alert"]')).toBe(
        when === "Check again",
      );
      expect(stripe.confirms).toHaveLength(1);
      paymentAnswers = ["paid"];
      await waitFor(() =>
        expect(giveButton()).not.toHaveProperty("disabled", true),
      );
      fireEvent.click(giveButton());
      await screen.findByText(CHECKOUT_WORDS.received);
      expect(
        stripe.confirms.map((confirmation) => confirmation.clientSecret),
      ).toEqual([SECRET, SECRET]);
      expect(donates()).toHaveLength(1);
      expect(paymentReads.at(-1)?.body.key).toBe(key);
    },
  );

  it.each([
    [
      "requires_payment_method",
      "payment_intent_authentication_failure",
      CHECKOUT_WORDS.cancelled,
    ],
    ["requires_payment_method", "card_declined", CHECKOUT_WORDS.declined],
    ["requires_action", "", CHECKOUT_WORDS.cardCheckUnfinished],
    ["canceled", "", CHECKOUT_WORDS.paymentCancelled],
  ])(
    "reads a bank return with memory on %s %s",
    async (status, code, words) => {
      stripe.outcomes = ["lost"];
      const view = render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      await screen.findByText(CHECKOUT_WORDS.lostConnection);
      view.unmount();
      newPage();
      stripe.intents.set(SECRET, {
        status,
        last_payment_error: code ? { type: "card_error", code } : null,
      });
      paymentAnswers = ["pending"];
      window.history.replaceState(
        {},
        "",
        `/checkout?fund_id=${FUND}&payment_intent_client_secret=${SECRET}&redirect_status=failed`,
      );
      render(<CheckoutPageClient {...props()} />);
      await screen.findByText(words);
      expect(paymentReads).toEqual([]);
      expect(giveButton()).toBeTruthy();
      expect(donates()).toHaveLength(1);
    },
  );

  it("on reload reads a processing payment again and lets the donor correct a failed card check", async () => {
    stripe.outcomes = ["processing"];
    paymentAnswers = ["pending"];
    const view = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(CHECKOUT_WORDS.pending);
    view.unmount();
    newPage();
    stripe.intents.set(SECRET, { status: "requires_action" });
    render(<CheckoutPageClient {...props()} />);
    await screen.findByText(CHECKOUT_WORDS.cardCheckUnfinished);
    expect(giveButton()).toBeTruthy();
    expect(stripe.retrieved).toHaveLength(1);
    expect(paymentReads).toHaveLength(1);
    expect(donates()).toHaveLength(1);
  });

  it("asks Core after a bank return even when the held payment cannot be read", async () => {
    const view = render(<CheckoutPageClient {...props()} />);
    stripe.outcomes = ["lost"];
    await fillAndGive();
    await screen.findByText(CHECKOUT_WORDS.lostConnection);
    view.unmount();
    newPage();
    stripe.retrieveGate = Promise.reject(new Error("unavailable"));
    stripe.retrieveGate.catch(() => undefined);
    window.history.replaceState(
      {},
      "",
      `/checkout?fund_id=${FUND}&payment_intent_client_secret=${SECRET}`,
    );
    render(<CheckoutPageClient {...props()} />);
    await screen.findByText(CHECKOUT_WORDS.received);
    expect(paymentReads).toHaveLength(1);
    expect(donates()).toHaveLength(1);
  });

  it("after processing, only Core can confirm cancellation and allow a fresh start", async () => {
    stripe.outcomes = ["processing"];
    paymentAnswers = ["pending", "canceled"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(CHECKOUT_WORDS.pending);
    expect(screen.queryByRole("button", { name: /again/i })).toBeNull();
    await screen.findByText(
      CHECKOUT_WORDS.paymentCancelled,
      {},
      { timeout: 3000 },
    );
    expect(screen.queryByText(CHECKOUT_WORDS.received)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
    await screen.findByLabelText("Email");
    expect(donates()).toHaveLength(1);
  });

  it("does not take another payment on a bank return without the saved attempt", async () => {
    window.history.replaceState(
      {},
      "",
      `/checkout?fund_id=${FUND}&payment_intent_client_secret=${SECRET}&redirect_status=succeeded`,
    );
    const view = render(<CheckoutPageClient {...props()} />);
    await screen.findByText(CHECKOUT_WORDS.unmatchedPayment);
    expect(window.location.search).toBe(`?fund_id=${FUND}`);
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    expect(paymentReads).toEqual([]);
    expect(stripe.confirms).toEqual([]);
    expect(JSON.stringify(window.sessionStorage)).not.toContain(SECRET);
    view.unmount();
    newPage();
    render(<CheckoutPageClient {...props()} />);
    await screen.findByText(CHECKOUT_WORDS.unmatchedPayment);
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start a new gift" }));
    await screen.findByLabelText("Email");
    expect(stripe.confirms).toEqual([]);
  });

  it("creates the gift only on Give, with a gift key, and confirms on the same page with the e-mail and name typed", async () => {
    render(<CheckoutPageClient {...props()} />);
    await screen.findByTestId("payment-element");
    expect(donates()).toEqual([]);
    await fillAndGive();
    await screen.findByText("Your gift was received.");
    const entry1 = donates()[0];
    assert.isDefined(entry1);
    expect(entry1.body).toMatchObject({
      mode: "guest",
      surface: "website",
      lines: [{ fundId: FUND, amountCents: 2500 }],
      paymentMethod: "card",
      isAnonymous: false,
      contact: {
        email: "gail@example.test",
        firstName: "Gail",
        lastName: "Guest",
      },
      challengeToken: "token-0",
    });
    const entry2 = donates()[0];
    assert.isDefined(entry2);
    expect(String(entry2.body.key)).toMatch(/^[0-9a-f-]{36}$/);
    expect(stripe.submit).toHaveBeenCalledOnce();
    expect(stripe.confirms[0]).toMatchObject({
      clientSecret: SECRET,
      redirect: "if_required",
      confirmParams: {
        payment_method_data: {
          billing_details: { email: "gail@example.test", name: "Gail Guest" },
        },
      },
    });
  });

  it("a 429 shows the bucket's sentence, keeps what was typed and asks for a fresh challenge", async () => {
    donateAnswers = [
      {
        status: 429,
        body: {
          error: "too_many_requests",
          retryAfterSeconds: 40,
          bucket: "address",
        },
      },
    ];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(
      "Many people are giving from this network. Your card wasn't charged. Your details are saved: try again in 40 seconds.",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Email").value).toBe(
      "gail@example.test",
    );
    await waitFor(() => expect(turnstile.resets).toBe(1));
    expect(stripe.confirms).toEqual([]);
  });

  it("keeps contact details and anonymity when changing cadence in either direction", async () => {
    configAnswer.headers = { "X-Asym-Monthly-Start": "2027-04-30" };
    render(<CheckoutPageClient {...props()} />);
    await fill();
    fireEvent.click(screen.getByRole("checkbox", { name: /anonymously/i }));

    for (const monthly of [true, false]) {
      const card = screen.getByTestId("payment-element");
      fireEvent.click(screen.getByRole("checkbox", { name: "Give monthly" }));
      expect(screen.getByTestId("payment-element")).not.toBe(card);
      expect(stripe.elementsOptions.at(-1)).toMatchObject({
        setupFutureUsage: monthly ? "off_session" : null,
      });
      expect(screen.getByLabelText("Email")).toHaveProperty(
        "value",
        "gail@example.test",
      );
      expect(screen.getByLabelText("First name")).toHaveProperty(
        "value",
        "Gail",
      );
      expect(screen.getByLabelText("Last name")).toHaveProperty(
        "value",
        "Guest",
      );
      expect(
        screen.getByRole("checkbox", { name: /anonymously/i, checked: true }),
      ).toBeTruthy();
    }

    expect(
      calls.filter(({ url }) => url.startsWith("/api/donate")),
    ).toHaveLength(0);
  });

  describe("the words for what the gift is for (AL-695)", () => {
    const terms = (name: string, text: string, digest: string) => ({
      fundId: FUND,
      name,
      text,
      digest: digest.repeat(64),
    });

    const WATER = terms("Clean water", "Clean water\nWells in the north", "a");

    const SCHOOLS = terms(
      "Clean water and schools",
      "Clean water and schools\nSchools in the south",
      "b",
    );

    const withTerms = (
      fundTerms: unknown,
      recipientName?: string | null,
      feeChoice = "optional_opt_out",
      rateBps = 290,
    ) => {
      const [first] = z
        .array(z.looseObject({ name: z.string().optional() }))
        .catch([])
        .parse(fundTerms);

      configAnswer = {
        status: 200,
        body: {
          publishableKey: "pk_test_1",
          connectedAccountId: "acct_1",
          wayBackHost: null,
          cardFee: feeSetting(feeChoice, rateBps),
          recipientName:
            recipientName === undefined
              ? (first?.name ?? "Clean water")
              : recipientName,
          fundTerms,
        },
        headers: {
          "X-Asym-Monthly-Start": "2027-04-30",
          ...(Array.isArray(fundTerms) && {
            "X-Asym-Checkout-Terms-Count": String(fundTerms.length),
          }),
        },
      };
    };

    const toSchools = "Your gift goes to Clean water and schools.";

    const purpose = () =>
      screen.getByRole("group", { name: "What your gift is for" });

    const sent = () =>
      calls
        .filter(({ url }) => url.startsWith("/api/donate"))
        .map(({ body }) =>
          z
            .looseObject({
              key: z.string(),
              fundTerms: z.unknown().optional(),
              missionaryTerms: z.unknown().optional(),
            })
            .parse(body.monthlyGift ?? body),
        );

    const changedNow = (
      fundTerms: unknown[],
      recipientName?: string | null,
    ): Answer => {
      withTerms(fundTerms, recipientName);

      return { status: 409, body: { error: "terms_changed", fundTerms } };
    };

    const changedNotice = async () => {
      await screen.findByText(CHECKOUT_WORDS.termsChanged, { exact: false });

      return screen.getByRole("alert");
    };

    const configReads = () =>
      calls.filter(({ url }) => url === "/api/checkout/config");

    const everOnThePage = () => {
      const texts: string[] = [];

      const observer = new MutationObserver(() => {
        texts.push(document.body.textContent);
      });

      observer.observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      onTestFinished(() => observer.disconnect());

      return () => [...texts, document.body.textContent].join("\n");
    };

    const browserEntries = () =>
      [window.localStorage, window.sessionStorage].flatMap((store) =>
        Array.from({ length: store.length }, (_, index) => {
          const name = store.key(index);
          assert.isNotNull(name);

          return { store, name, value: store.getItem(name) ?? "" };
        }),
      );

    const inTheBrowser = () =>
      browserEntries()
        .map(({ value }) => value)
        .join("\n");

    const payment = () => screen.getByRole("list", { name: "Your payment" });

    const giveNow = async (monthly = false) => {
      const button = await screen.findByRole("button", {
        name: monthly ? "Give $25.00 monthly" : "Give $25.00",
      });

      await waitFor(() => expect(button).toHaveProperty("disabled", false));
      fireEvent.click(button);
    };

    const nextChallenge = () => {
      const { promise, resolve } = Promise.withResolvers<() => void>();
      turnstile.onRefresh = resolve;

      return async () => {
        const deliverChallenge = await promise;
        await act(async () => deliverChallenge());
      };
    };

    it("shows each fund's words as information and sends back only their digests", async () => {
      withTerms([WATER, { ...SCHOOLS, fundId: OTHER_FUND }]);
      donateAnswers = [created()];
      render(<CheckoutPageClient {...props()} />);
      fireEvent.change(await screen.findByLabelText("Email"), {
        target: { value: "gail@example.test" },
      });
      expect(
        within(purpose())
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual([WATER.text, SCHOOLS.text]);
      expect(within(purpose()).queryByRole("checkbox")).toBeNull();
      await giveNow();
      await screen.findByText("Your gift was received.");
      expect(sent()).toMatchObject([
        {
          fundTerms: [
            { fundId: FUND, digest: WATER.digest },
            { fundId: OTHER_FUND, digest: SCHOOLS.digest },
          ],
        },
      ]);
      expect(JSON.stringify(sent())).not.toContain("Wells");
    });

    it.each([
      ["an older server", undefined],
      ["none", []],
      ["another shape", [{ fundId: FUND, text: "Clean water" }]],
    ])("takes the gift without words when it gets %s", async (_what, given) => {
      withTerms(given);
      donateAnswers = [created()];
      render(<CheckoutPageClient {...props()} />);
      fireEvent.change(await screen.findByLabelText("Email"), {
        target: { value: "gail@example.test" },
      });
      expect(screen.getByText("Your gift goes to Clean water.")).toBeTruthy();
      expect(screen.queryByRole("group", { name: /gift is for/ })).toBeNull();
      await giveNow();
      await screen.findByText("Your gift was received.");
      expect(sent()[0]).not.toHaveProperty("fundTerms");
    });

    it.each([false, true])(
      "shows the new words, keeps what the donor entered and waits for a second Give (monthly %s)",
      async (monthly) => {
        withTerms([WATER]);
        const client = props();
        render(
          <CheckoutPageClient {...client} link={{ ...client.link, monthly }} />,
        );
        fireEvent.change(await screen.findByLabelText("Email"), {
          target: { value: "gail@example.test" },
        });
        fireEvent.change(screen.getByLabelText("Last name"), {
          target: { value: "Guest" },
        });
        const card = screen.getByTestId("payment-element");
        const loads = stripe.loads.length;
        const challengeArrives = nextChallenge();
        donateAnswers = [
          changedNow([SCHOOLS]),
          created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined),
        ];
        await giveNow(monthly);
        await screen.findByText(toSchools);
        const notice = await alerted();
        expect(notice.textContent).toBe(CHECKOUT_WORDS.termsChanged);
        expect(notice.textContent).toContain(CHECKOUT_WORDS.purposeLabel);
        expect(purpose().textContent).toContain(SCHOOLS.text);
        expect(purpose().textContent).not.toContain("Wells");
        expect(screen.getAllByText(/Schools in the south/)).toHaveLength(1);
        expect(stripe.confirms).toHaveLength(0);
        expect(screen.getByLabelText("Email")).toHaveProperty(
          "value",
          "gail@example.test",
        );
        expect(screen.getByLabelText("Last name")).toHaveProperty(
          "value",
          "Guest",
        );
        expect(screen.getByLabelText("Amount (USD)")).toHaveProperty(
          "value",
          "25.00",
        );
        expect(screen.getByTestId("payment-element")).toBe(card);
        expect(stripe.loads).toHaveLength(loads);
        await challengeArrives();
        await giveNow(monthly);
        await screen.findByText("Your gift was received.");
        const [first, second] = sent();
        assert.isDefined(first);
        expect(second).toMatchObject({
          key: first.key,
          fundTerms: [{ fundId: FUND, digest: SCHOOLS.digest }],
        });
        expect(stripe.confirms).toHaveLength(1);
      },
    );

    it("stops showing words that are gone and still takes the gift", async () => {
      withTerms([WATER]);
      render(<CheckoutPageClient {...props()} />);
      fireEvent.change(await screen.findByLabelText("Email"), {
        target: { value: "gail@example.test" },
      });
      const challengeArrives = nextChallenge();
      donateAnswers = [changedNow([], null), created()];
      await giveNow();
      await screen.findByText(CHECKOUT_WORDS.toFund);
      const notice = await alerted();
      expect(notice.textContent).toBe(CHECKOUT_WORDS.termsGone);
      expect(screen.queryByRole("group", { name: /gift is for/ })).toBeNull();
      await challengeArrives();
      await giveNow();
      await screen.findByText("Your gift was received.");
      expect(sent()[1]).not.toHaveProperty("fundTerms");
    });

    it("still warns about an earlier unconfirmed gift when the words change for another amount", async () => {
      withTerms([WATER]);
      stripe.outcomes = ["lost"];
      donateAnswers = [
        created(),
        { status: 409, body: { error: "terms_changed", fundTerms: [SCHOOLS] } },
      ];
      render(<CheckoutPageClient {...props()} />);
      fireEvent.change(await screen.findByLabelText("Email"), {
        target: { value: "gail@example.test" },
      });
      const challengeArrives = nextChallenge();
      await giveNow();
      await alerted();
      expect(stripe.confirms).toHaveLength(1);
      await challengeArrives();
      fireEvent.change(screen.getByLabelText("Amount (USD)"), {
        target: { value: "40" },
      });

      const other = await screen.findByRole("button", { name: "Give $40.00" });

      await waitFor(() => expect(other).toHaveProperty("disabled", false));
      fireEvent.click(other);
      await screen.findByText(
        `${CHECKOUT_WORDS.termsChanged} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
      );
      expect(sent()).toHaveLength(2);
      expect(stripe.confirms).toHaveLength(1);
    });

    describe.each([
      ["a guest", "one-time", "the same tab", false, false, false],
      ["a guest", "one-time", "a new tab", false, false, true],
      ["a guest", "monthly", "the same tab", false, true, false],
      ["a guest", "monthly", "a new tab", false, true, true],
      ["a signed-in giver", "one-time", "the same tab", true, false, false],
      ["a signed-in giver", "one-time", "a new tab", true, false, true],
      ["a signed-in giver", "monthly", "the same tab", true, true, false],
      ["a signed-in giver", "monthly", "a new tab", true, true, true],
    ])(
      "%s who comes back to an unpaid %s gift in %s",
      (_who, _kind, _where, signedIn, monthly, newTab) => {
        beforeEach(setupCheckoutSessionSignal);

        const open = async () => {
          const client = props(
            signedIn
              ? { surface: "donor_account", signedInEmail: "dana@example.test" }
              : {},
          );

          const page = render(
            <CheckoutPageClient
              {...client}
              link={{ ...client.link, monthly }}
            />,
          );

          await screen.findByTestId("payment-element");

          if (!signedIn) {
            fireEvent.change(screen.getByLabelText("Email"), {
              target: { value: "gail@example.test" },
            });
          }

          return page;
        };

        const startedAndDeclined = async (first: unknown) => {
          withTerms(first);
          stripe.outcomes = ["decline"];
          donateAnswers = [
            created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined),
            created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined),
          ];
          const page = await open();
          await giveNow(monthly);
          await alerted();
          expect(stripe.confirms).toHaveLength(1);
          page.unmount();
          newPage();

          if (newTab) {
            window.sessionStorage.clear();
          }
        };

        const paidOnce = async () => {
          await screen.findByText("Your gift was received.");
          expect(new Set(sent().map(({ key }) => key)).size).toBe(1);
          expect(sent()).toHaveLength(newTab ? 2 : 1);
          expect(
            stripe.confirms.map(({ clientSecret }) => clientSecret),
          ).toEqual([SECRET, SECRET]);
        };

        it("shows only the words of now, and pays the gift with the ones it was started with", async () => {
          await startedAndDeclined([WATER]);
          withTerms([SCHOOLS]);
          const shown = everOnThePage();
          await open();
          expect(purpose().textContent).toContain(SCHOOLS.text);
          expect(screen.getByText(toSchools)).toBeTruthy();
          await giveNow(monthly);
          await paidOnce();
          expect(shown()).not.toContain("Wells");
          expect(sent().at(-1)).toMatchObject({
            fundTerms: [{ fundId: FUND, digest: WATER.digest }],
          });
          fireEvent.click(
            await screen.findByRole("button", { name: "Give again" }),
          );
          expect(purpose().textContent).toContain(SCHOOLS.text);
          expect(screen.getByText(toSchools)).toBeTruthy();
        });

        it("pays a gift that was started without a description, and sends the words of now with it", async () => {
          await startedAndDeclined([]);
          withTerms([WATER]);
          await open();
          expect(purpose().textContent).toContain(WATER.text);
          await giveNow(monthly);
          await paidOnce();
          expect(sent()[0]).not.toHaveProperty("fundTerms");
          expect(sent().slice(1)).toMatchObject(
            newTab
              ? [{ fundTerms: [{ fundId: FUND, digest: WATER.digest }] }]
              : [],
          );
        });

        it("pays at once when the words are still the same", async () => {
          await startedAndDeclined([WATER]);
          await open();
          expect(purpose().textContent).toContain(WATER.text);
          await giveNow(monthly);
          await paidOnce();
        });

        it.each([
          ["no words", {}, SCHOOLS.digest],
          ["the words themselves", { fundTerms: [WATER] }, WATER.digest],
        ])(
          "pays as before when the browser's entry is an older one with %s",
          async (_what, older, digest) => {
            await startedAndDeclined([WATER]);
            const entries = browserEntries();
            expect(entries).toHaveLength(newTab ? 1 : 2);

            for (const { store, name, value } of entries) {
              const { fundTerms, ...entry } = z
                .looseObject({ fundTerms: z.unknown().optional() })
                .parse(JSON.parse(value));

              expect(fundTerms).toEqual([
                { fundId: FUND, digest: WATER.digest },
              ]);
              store.setItem(name, JSON.stringify({ ...entry, ...older }));
            }

            withTerms([SCHOOLS]);
            const shown = everOnThePage();
            await open();
            await giveNow(monthly);
            await paidOnce();
            expect(shown()).not.toContain("Wells");
            expect(sent().slice(1)).toMatchObject(
              newTab ? [{ fundTerms: [{ fundId: FUND, digest }] }] : [],
            );
            expect(
              browserEntries()
                .filter(({ store }) => store === window.localStorage)
                .map(({ value }) => value)
                .join("\n"),
            ).not.toContain("Wells");
          },
        );
      },
    );

    const openAsGail = async () => {
      const page = render(<CheckoutPageClient {...props()} />);
      fireEvent.change(await screen.findByLabelText("Email"), {
        target: { value: "gail@example.test" },
      });

      return page;
    };

    const comeBackWith = async (
      page: Awaited<ReturnType<typeof openAsGail>>,
      fundTerms: unknown,
    ) => {
      page.unmount();
      newPage();
      withTerms(fundTerms);

      return await openAsGail();
    };

    const refusedOnce = {
      status: 429,
      body: { error: "too_many_attempts" },
    };

    const termsChanged = {
      status: 409,
      body: { error: "terms_changed", fundTerms: [SCHOOLS] },
    };

    it.each([
      ["was lost", { status: 502, body: {} }],
      [
        "was refused because a payment may exist",
        { status: 409, body: { error: "payment_unconfirmed" } },
      ],
    ])(
      "hears that the words changed, reads those of now and sends them when the earlier request %s and made no gift",
      async (_what, answer) => {
        withTerms([WATER]);
        donateAnswers = [answer];
        const first = await openAsGail();
        await giveNow();
        await alerted();
        window.sessionStorage.clear();
        await comeBackWith(first, [SCHOOLS]);
        const shown = everOnThePage();
        const challengeArrives = nextChallenge();
        donateAnswers = [termsChanged, created()];
        await giveNow();
        await screen.findByText(
          `${CHECKOUT_WORDS.termsChanged} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
        );
        expect(purpose().textContent).toContain(SCHOOLS.text);
        await challengeArrives();
        await giveNow();
        await screen.findByText("Your gift was received.");
        expect(shown()).not.toContain("Wells");
        const [lost, refused, given] = sent();
        expect(refused).toMatchObject({
          key: lost?.key,
          fundTerms: [{ fundId: FUND, digest: WATER.digest }],
        });
        expect(given).toMatchObject({
          key: lost?.key,
          fundTerms: [{ fundId: FUND, digest: SCHOOLS.digest }],
        });
        expect(stripe.confirms).toHaveLength(1);
      },
    );

    it.each(["decline", "authentication_failure"] as const)(
      "does not say that a payment may exist after a %s, also when Core refused the next request",
      async (outcome) => {
        withTerms([WATER]);
        stripe.outcomes = [outcome];
        donateAnswers = [created(), refusedOnce, termsChanged];
        const first = await openAsGail();
        await giveNow();
        await alerted();
        window.sessionStorage.clear();
        const second = await comeBackWith(first, [WATER]);
        await giveNow();
        await alerted();
        expect(sent()).toHaveLength(2);
        await comeBackWith(second, [SCHOOLS]);
        await giveNow();
        await expect(
          screen.findByText(CHECKOUT_WORDS.termsChanged),
        ).resolves.toBeTruthy();
      },
    );

    it.each([
      [
        "refused because a payment may exist",
        { status: 409, body: { error: "payment_unconfirmed" } },
      ],
      ["lost", { status: 502, body: {} }],
    ])(
      "warns again when the next request with the declined gift was %s",
      async (_what, answer) => {
        withTerms([WATER]);
        stripe.outcomes = ["decline"];
        donateAnswers = [created(), answer, termsChanged];
        const first = await openAsGail();
        await giveNow();
        await screen.findByText(CHECKOUT_WORDS.declined);
        window.sessionStorage.clear();
        const second = await comeBackWith(first, [WATER]);
        await giveNow();
        await alerted();
        expect(sent()).toHaveLength(2);
        window.sessionStorage.clear();
        await comeBackWith(second, [SCHOOLS]);
        await giveNow();
        await expect(
          screen.findByText(
            `${CHECKOUT_WORDS.termsChanged} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
          ),
        ).resolves.toBeTruthy();
      },
    );

    it("warns again when a later try with the declined gift is lost", async () => {
      withTerms([WATER]);
      stripe.outcomes = ["decline", "lost"];
      donateAnswers = [created(), termsChanged];
      const first = await openAsGail();
      await giveNow();
      await screen.findByText(CHECKOUT_WORDS.declined);
      await giveNow();
      await screen.findByText(CHECKOUT_WORDS.lostConnection);
      expect(stripe.confirms).toHaveLength(2);
      window.sessionStorage.clear();
      await comeBackWith(first, [SCHOOLS]);
      await giveNow();
      await expect(
        screen.findByText(
          `${CHECKOUT_WORDS.termsChanged} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
        ),
      ).resolves.toBeTruthy();
    });

    it("brings the notice into view again when the words of now have moved it", async () => {
      withTerms([WATER]);
      donateAnswers = [termsChanged];
      await openAsGail();
      let configAnswers!: () => void;
      configGate = new Promise<void>((resolve) => {
        configAnswers = resolve;
      });
      withTerms([SCHOOLS]);
      await withScroll(async (scrolled) => {
        await giveNow();
        await screen.findByText(CHECKOUT_WORDS.readingRecipient);
        await waitFor(() =>
          expect(scrolled).toHaveBeenCalledWith({ block: "nearest" }),
        );
        scrolled.mockClear();
        await act(async () => configAnswers());
        await screen.findByText(toSchools);
        await waitFor(() =>
          expect(scrolled).toHaveBeenCalledExactlyOnceWith({
            block: "nearest",
          }),
        );
      });
    });

    const refusing = (refused: (value: string) => boolean) => {
      const setItem = window.localStorage.setItem.bind(window.localStorage);

      return vi
        .spyOn(window.localStorage, "setItem")
        .mockImplementation((name, value) => {
          if (refused(value)) {
            throw new DOMException("full", "QuotaExceededError");
          }

          setItem(name, value);
        });
    };

    it("gives with the new words as soon as the browser can save them", async () => {
      withTerms([WATER]);
      donateAnswers = [termsChanged, created()];
      const full = refusing((value) => value.includes(SCHOOLS.digest));

      try {
        await openAsGail();
        withTerms([SCHOOLS]);
        const challengeArrives = nextChallenge();
        await giveNow();
        await screen.findByText(CHECKOUT_WORDS.termsChanged);
        await challengeArrives();

        for (const _press of [1, 2]) {
          await giveNow();
          await expect(
            screen.findByText(CHECKOUT_WORDS.notStored),
          ).resolves.toBeTruthy();
          expect(purpose().textContent).toContain(SCHOOLS.text);
        }

        expect(sent()).toHaveLength(1);
        full.mockRestore();
        await giveNow();
        await screen.findByText("Your gift was received.");
        expect(sent()[1]).toMatchObject({
          fundTerms: [{ fundId: FUND, digest: SCHOOLS.digest }],
        });
        expect(stripe.confirms).toHaveLength(1);
      } finally {
        full.mockRestore();
      }
    });

    it("stops with the warning when the browser can't change what it keeps of a gift that may be paid", async () => {
      withTerms([WATER]);
      donateAnswers = [{ status: 502, body: {} }, termsChanged, termsChanged];
      await openAsGail();
      let challengeArrives = nextChallenge();
      await giveNow();
      await alerted();
      const [kept] = storedGiftKeys();
      withTerms([SCHOOLS]);
      const full = refusing((value) => !value.includes(WATER.digest));

      try {
        for (const press of [2, 3]) {
          await challengeArrives();
          challengeArrives = nextChallenge();
          await giveNow();
          await waitFor(() => expect(sent()).toHaveLength(press));
          await expect(
            screen.findByText(
              `${CHECKOUT_WORDS.notStoredAttempt} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
            ),
          ).resolves.toBeTruthy();
          await screen.findByText(toSchools);
          expect(purpose().textContent).toContain(SCHOOLS.text);
        }

        expect(storedGiftKeys()).toEqual([kept]);
        expect(stripe.confirms).toHaveLength(0);
      } finally {
        full.mockRestore();
      }
    });

    it("keeps the words the donor read when the earlier request never became a gift", async () => {
      withTerms([]);
      donateAnswers = [refusedOnce, created()];
      const first = await openAsGail();
      await giveNow();
      await alerted();
      await comeBackWith(first, [WATER]);
      expect(purpose().textContent).toContain(WATER.text);
      await giveNow();
      await screen.findByText("Your gift was received.");
      expect(sent()).toHaveLength(2);
      expect(sent()[1]).toMatchObject({
        key: sent()[0]?.key,
        fundTerms: [{ fundId: FUND, digest: WATER.digest }],
      });
      expect(heldPayment().fundTerms).toEqual([
        { fundId: FUND, digest: WATER.digest },
      ]);
    });

    describe("of a gift toward a missionary", () => {
      const WORKER = "44444444-4444-4444-8444-444444444444";
      const TEAM = "Your gift goes to Field Team North.";

      const statement = (text: string, digest: string) => ({
        missionary: true,
        text,
        digest: digest.repeat(64),
        lines: [1],
      });

      const shownFor = ({ digest, lines }: ReturnType<typeof statement>) => ({
        digest,
        lines,
      });

      const STATEMENT = statement(
        "Your gift supports the ministry of the missionary you chose.\nExample Missions is responsible for how all gifts are used.",
        "c",
      );

      const NEW_STATEMENT = statement(
        "Example Missions uses your gift for the missionary you chose.",
        "d",
      );

      const NAMING_STATEMENT = statement(
        "Taylor Example and all our missionaries thank you for your gift.",
        "e",
      );

      const toMissionary = { kind: "missionary" as const, id: WORKER };
      const toFund = { kind: "fund" as const, id: FUND };

      const openFor = async (
        target: typeof toMissionary | typeof toFund,
        {
          monthly = false,
          signedIn = false,
          useDefault = false,
          asksForFee = false,
        } = {},
      ) => {
        const client = props(
          signedIn
            ? { surface: "donor_account", signedInEmail: "dana@example.test" }
            : {},
        );

        const page = render(
          <CheckoutPageClient
            {...client}
            link={{
              ...client.link,
              target,
              monthly,
              coverFees: useDefault
                ? null
                : asksForFee || client.link.coverFees,
            }}
          />,
        );

        await screen.findByTestId("payment-element");

        if (!signedIn) {
          fireEvent.change(screen.getByLabelText("Email"), {
            target: { value: "gail@example.test" },
          });
        }

        return page;
      };

      it.each([
        ["a missionary", toMissionary],
        ["a Fund that stands for one", toFund],
      ])(
        "shows the statement once, right below who receives the gift, for %s",
        async (_what, target) => {
          withTerms([STATEMENT], "Field Team North");
          donateAnswers = [created()];
          await openFor(target);
          const shown = within(purpose()).getAllByRole("listitem");
          expect(shown.map((item) => item.textContent)).toEqual([
            STATEMENT.text,
          ]);
          expect(within(purpose()).queryByRole("checkbox")).toBeNull();
          expect(screen.getByText(TEAM).nextElementSibling).toBe(purpose());
          await giveNow();
          await screen.findByText("Your gift was received.");
          const [gift] = sent();
          expect(gift?.missionaryTerms).toStrictEqual(shownFor(STATEMENT));
          expect(gift).not.toHaveProperty("fundTerms");
          expect(JSON.stringify(sent())).not.toContain("the missionary you");
        },
      );

      it.each([false, true])(
        "shows the new statement, keeps the name and takes the gift at the second Give (monthly %s)",
        async (monthly) => {
          withTerms([STATEMENT], "Field Team North");
          await openFor(toMissionary, { monthly });
          const challengeArrives = nextChallenge();
          donateAnswers = [
            changedNow([NEW_STATEMENT], "Field Team North"),
            created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined),
          ];
          await giveNow(monthly);
          const notice = await changedNotice();
          await screen.findByText(TEAM);
          expect(notice.textContent).toBe(CHECKOUT_WORDS.termsChanged);
          expect(purpose().textContent).toBe(
            `${CHECKOUT_WORDS.purposeLabel}${NEW_STATEMENT.text}`,
          );
          expect(screen.getByLabelText("Email")).toHaveProperty(
            "value",
            "gail@example.test",
          );
          expect(stripe.confirms).toHaveLength(0);
          await challengeArrives();
          await giveNow(monthly);
          await screen.findByText("Your gift was received.");
          const [first, second] = sent();
          assert.isDefined(first);
          expect(second).toMatchObject({
            key: first.key,
            missionaryTerms: shownFor(NEW_STATEMENT),
          });
          expect(stripe.confirms).toHaveLength(1);
        },
      );

      it("keeps the name when the statement was cleared, and still takes the gift", async () => {
        withTerms([STATEMENT], "Field Team North");
        await openFor(toMissionary);
        const challengeArrives = nextChallenge();
        donateAnswers = [changedNow([], "Field Team North"), created()];
        await giveNow();
        await screen.findByText(CHECKOUT_WORDS.termsGone);
        await screen.findByText(TEAM);
        expect(screen.queryByRole("group", { name: /gift is for/ })).toBeNull();
        await challengeArrives();
        await giveNow();
        await screen.findByText("Your gift was received.");
        expect(sent()[1]).not.toHaveProperty("fundTerms");
        expect(sent()[1]).not.toHaveProperty("missionaryTerms");
      });

      const ANA = "Your gift goes to Ana and Luis Ortega.";
      const WELLS = "Your gift goes to Clean water.";

      const nobodyIsNamed = (...names: string[]) => {
        expect(screen.getAllByText(CHECKOUT_WORDS.toNobody)).toHaveLength(2);

        for (const name of names) {
          expect(document.body.textContent).not.toContain(name);
        }
      };

      const noWordsAreShown = () => {
        expect(screen.queryByRole("group", { name: /gift is for/ })).toBeNull();
        expect(screen.getByRole("alert").textContent).toContain(
          CHECKOUT_WORDS.termsRefused,
        );
      };

      it.each([false, true])(
        "keeps Give blocked when only the guest terms read fails after a change (monthly %s)",
        async (monthly) => {
          withTerms([STATEMENT], "Field Team North");
          await openFor(toMissionary, { monthly });
          const challengeArrives = nextChallenge();
          donateAnswers = [
            changedNow([NEW_STATEMENT], "Field Team North"),
            created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined),
          ];
          const complete = configAnswer;
          withTerms(undefined, "Field Team North");
          await giveNow(monthly);
          await challengeArrives();
          await screen.findByText(CHECKOUT_WORDS.recipientUnread);

          const give = screen.getByRole("button", {
            name: monthly ? "Give $25.00 monthly" : "Give $25.00",
          });

          fireEvent.click(give);
          fireEvent.submit(give);
          expect(sent()).toHaveLength(1);
          expect(stripe.confirms).toHaveLength(0);
          expect(inert(give)).toBe(true);
          noWordsAreShown();
          nobodyIsNamed("Field Team North");

          configAnswer = complete;
          fireEvent.click(
            screen.getByRole("button", {
              name: CHECKOUT_WORDS.readRecipientAgain,
            }),
          );
          await screen.findByText(TEAM);
          expect(purpose().textContent).toContain(NEW_STATEMENT.text);
          await giveNow(monthly);
          await screen.findByText("Your gift was received.");
          expect(sent()[1]).toMatchObject({
            key: sent()[0]?.key,
            missionaryTerms: shownFor(NEW_STATEMENT),
          });
          expect(stripe.confirms).toHaveLength(1);
        },
      );

      const leaveAfterRefusal = async (monthly: boolean) => {
        withTerms([STATEMENT], "Field Team North");
        const page = await openFor(toMissionary, { monthly });
        donateAnswers = [
          changedNow([NEW_STATEMENT], "Field Team North"),
          created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined),
        ];
        withTerms(undefined, "Field Team North");
        await giveNow(monthly);
        await screen.findByText(CHECKOUT_WORDS.recipientUnread);
        expect(sent()[0]?.missionaryTerms).toEqual(shownFor(STATEMENT));
        page.unmount();
        newPage();
      };

      it.each([
        ["a reload", false, false],
        ["closing the tab", true, true],
      ] as const)(
        "still needs a complete guest read after %s interrupted a change of terms",
        async (_when, monthly, closeTab) => {
          await leaveAfterRefusal(monthly);

          if (closeTab) {
            window.sessionStorage.clear();
          }

          await openFor(toMissionary, { monthly });
          await giveNow(monthly);
          await screen.findByText(CHECKOUT_WORDS.recipientUnread);
          expect(sent()).toHaveLength(1);
          expect(stripe.confirms).toHaveLength(0);
          noWordsAreShown();
          nobodyIsNamed("Field Team North");
          withTerms([NEW_STATEMENT], "Field Team North");
          fireEvent.click(
            screen.getByRole("button", {
              name: CHECKOUT_WORDS.readRecipientAgain,
            }),
          );
          await screen.findByText(TEAM);
          expect(purpose().textContent).toContain(NEW_STATEMENT.text);
          await giveNow(monthly);
          await screen.findByText("Your gift was received.");
          expect(sent()[1]).toMatchObject({
            key: sent()[0]?.key,
            missionaryTerms: shownFor(NEW_STATEMENT),
          });
          expect(stripe.confirms).toHaveLength(1);
        },
      );

      it.each([false, true])(
        "still requires fresh guest terms when the organization stops offering fees after a refusal (monthly %s)",
        async (monthly) => {
          withTerms([STATEMENT], "Field Team North");

          const page = await openFor(toMissionary, {
            monthly,
            useDefault: true,
          });

          donateAnswers = [
            changedNow([NEW_STATEMENT], "Field Team North"),
            created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined),
          ];
          withTerms(undefined, "Field Team North", "off");

          const give = await screen.findByRole("button", {
            name: monthly ? "Give $26.06 monthly" : "Give $26.06",
          });

          await waitFor(() => expect(give).toHaveProperty("disabled", false));
          fireEvent.click(give);
          await screen.findByText(CHECKOUT_WORDS.recipientUnread);
          expect(sent()[0]).toMatchObject({
            coverFees: true,
            missionaryTerms: shownFor(STATEMENT),
          });
          page.unmount();
          window.sessionStorage.clear();
          newPage();

          await openFor(toMissionary, { monthly, useDefault: true });
          await giveNow(monthly);
          await screen.findByText(CHECKOUT_WORDS.recipientUnread);
          expect(sent()).toHaveLength(1);
          expect(stripe.confirms).toHaveLength(0);
          noWordsAreShown();
          withTerms([NEW_STATEMENT], "Field Team North", "off");
          fireEvent.click(
            screen.getByRole("button", {
              name: CHECKOUT_WORDS.readRecipientAgain,
            }),
          );
          await screen.findByText(TEAM);
          expect(purpose().textContent).toContain(NEW_STATEMENT.text);
          await giveNow(monthly);
          await screen.findByText("Your gift was received.");
          expect(sent()[1]?.missionaryTerms).toEqual(shownFor(NEW_STATEMENT));
          expect(stripe.confirms).toHaveLength(1);
        },
      );

      const changesWithTheFee = (
        choice: string,
        monthly: boolean,
        rateBps = 220,
      ) => {
        donateAnswers = [
          changedNow([NEW_STATEMENT], "Field Team North"),
          created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined),
        ];
        withTerms([NEW_STATEMENT], "Field Team North", choice, rateBps);
      };

      const giveAt = async (total: string, monthly: boolean) => {
        const give = await screen.findByRole("button", {
          name: `Give ${total}${monthly ? " monthly" : ""}`,
        });

        await waitFor(() => expect(give).toHaveProperty("disabled", false));
        fireEvent.click(give);
      };

      const coverBox = () =>
        screen.getByRole("checkbox", { name: /card processing fee$/ });

      it.each([
        ["a single gift", false, "optional_opt_out"],
        ["a monthly gift", true, "optional_opt_out"],
        ["a gift whose box now starts empty", false, "optional_opt_in"],
      ])(
        "shows and sends the newer card rate that came with the new words: %s (AL-705)",
        async (_gift, monthly, choice) => {
          withTerms([STATEMENT], "Field Team North");
          await openFor(toMissionary, { monthly, useDefault: true });
          const challengeArrives = nextChallenge();
          changesWithTheFee(choice, monthly);
          await giveAt("$26.06", monthly);
          await changedNotice();
          await screen.findByText(TEAM);
          expect(coverBox().getAttribute("aria-checked")).toBe("true");
          await challengeArrives();
          await giveAt("$25.87", monthly);
          await screen.findByText("Your gift was received.");
          expect(sent()).toHaveLength(2);
          expect(sent()[0]).toMatchObject({ cardRateBps: 290 });
          expect(sent()[1]).toMatchObject({
            key: sent()[0]?.key,
            coverFees: true,
            cardRateBps: 220,
          });
          expect(stripe.confirms).toHaveLength(1);
        },
      );

      it.each([
        ["took it off", "optional_opt_out", true, "false", "$25.00"],
        ["added it", "optional_opt_in", true, "true", "$25.87"],
        ["left it empty", "optional_opt_in", false, "false", "$25.00"],
      ])(
        "keeps the fee as it stood for a donor who %s when the newer setting would start it the other way (AL-705)",
        async (_how, before, pressed, after, total) => {
          withTerms([STATEMENT], "Field Team North", before);
          await openFor(toMissionary, { useDefault: true });

          if (pressed) {
            fireEvent.click(coverBox());
          }

          const challengeArrives = nextChallenge();
          changesWithTheFee(
            after === "true" ? "optional_opt_in" : "optional_opt_out",
            false,
          );
          await giveAt(after === "true" ? "$26.06" : "$25.00", false);
          await changedNotice();
          await screen.findByText(TEAM);
          expect(coverBox().getAttribute("aria-checked")).toBe(after);
          await challengeArrives();
          await giveAt(total, false);
          await screen.findByText("Your gift was received.");
          expect(sent()).toHaveLength(2);
          expect(sent()[1]).toMatchObject({ coverFees: after === "true" });
        },
      );

      it("takes the fee away with the new words once the organization stopped asking for it (AL-705)", async () => {
        withTerms([STATEMENT], "Field Team North");
        await openFor(toMissionary, { useDefault: true });
        const challengeArrives = nextChallenge();
        changesWithTheFee("off", false);
        await giveAt("$26.06", false);
        await changedNotice();
        await screen.findByText(TEAM);
        expect(
          screen.queryByRole("checkbox", { name: /card processing fee$/ }),
        ).toBeNull();
        await challengeArrives();
        await giveAt("$25.00", false);
        await screen.findByText("Your gift was received.");
        expect(sent()).toHaveLength(2);
        expect(sent()[1]).toMatchObject({ coverFees: false });
        expect(stripe.confirms).toHaveLength(1);
      });

      it.each([
        ["changed", "optional_opt_out", 220, CHECKOUT_WORDS.feeChangedToo],
        ["gone", "off", 290, CHECKOUT_WORDS.feeGoneToo],
      ])(
        "says with the new words that the fee is %s for a donor who pays it (AL-705)",
        async (_what, choice, rateBps, sentence) => {
          withTerms([STATEMENT], "Field Team North");
          await openFor(toMissionary, { useDefault: true });
          changesWithTheFee(choice, false, rateBps);
          await giveAt("$26.06", false);
          const notice = await changedNotice();
          await waitFor(() =>
            expect(notice.textContent).toBe(
              `${CHECKOUT_WORDS.termsChanged} ${sentence}`,
            ),
          );
        },
      );

      it.each([
        ["took the fee off", true, 220, "$25.00"],
        ["pays a fee that stays the same to the cent", false, 291, "$26.06"],
      ])(
        "says nothing about the fee to a donor who %s (AL-705)",
        async (_who, pressed, rateBps, total) => {
          withTerms([STATEMENT], "Field Team North");
          await openFor(toMissionary, { useDefault: true });

          if (pressed) {
            fireEvent.click(coverBox());
          }

          changesWithTheFee("optional_opt_out", false, rateBps);
          await giveAt(total, false);
          const notice = await changedNotice();
          await screen.findByText(TEAM);
          await screen.findByRole("button", { name: `Give ${total}` });
          expect(notice.textContent).toBe(CHECKOUT_WORDS.termsChanged);
        },
      );

      it.each([
        ["couldn't be read", undefined],
        ["has a rate the page can't use", feeSetting("optional_opt_out", 0)],
      ])(
        "doesn't say that the ministry stopped asking when the setting %s (AL-705)",
        async (_what, cardFee) => {
          withTerms([STATEMENT], "Field Team North");
          await openFor(toMissionary, { useDefault: true });
          changesWithTheFee("optional_opt_out", false);
          const { body } = configAnswer;
          configAnswer = {
            ...configAnswer,
            body: { ...z.looseObject({}).parse(body), cardFee },
          };
          await giveAt("$26.06", false);
          const notice = await changedNotice();
          await screen.findByRole("button", { name: "Give $25.00" });
          await waitFor(() =>
            expect(notice.textContent).toBe(
              `${CHECKOUT_WORDS.termsChanged} ${CHECKOUT_WORDS.feeNotAdded}`,
            ),
          );
        },
      );

      it.each([
        ["added", "$25.00", "$25.87", ` ${CHECKOUT_WORDS.feeChangedToo}`],
        ["took off", "$26.06", "$25.00", ""],
      ])(
        "goes by the total just before the new answer for a donor who %s the fee while it was missing (AL-705)",
        async (what, first, after, sentence) => {
          withTerms([STATEMENT], "Field Team North");
          await openFor(toMissionary, { useDefault: true });

          if (what === "added") {
            fireEvent.click(coverBox());
          }

          donateAnswers = [changedNow([NEW_STATEMENT], "Field Team North")];
          configAnswer = { status: 500, body: {} };
          await giveAt(first, false);
          await screen.findByText(CHECKOUT_WORDS.recipientUnread);
          await waitFor(() =>
            expect(coverBox().hasAttribute("data-disabled")).toBe(false),
          );
          fireEvent.click(coverBox());
          withTerms(
            [NEW_STATEMENT],
            "Field Team North",
            "optional_opt_out",
            220,
          );
          fireEvent.click(
            screen.getByRole("button", {
              name: CHECKOUT_WORDS.readRecipientAgain,
            }),
          );
          const notice = await changedNotice();
          await screen.findByRole("button", { name: `Give ${after}` });
          expect(notice.textContent).toBe(
            `${CHECKOUT_WORDS.termsChanged}${sentence}`,
          );
        },
      );

      it("goes by the total just before the new answer for a donor who takes the fee off while the page reads (AL-705)", async () => {
        withTerms([STATEMENT], "Field Team North");
        await openFor(toMissionary, { useDefault: true });
        changesWithTheFee("optional_opt_out", false);
        let configAnswers!: () => void;

        configGate = new Promise<void>((resolve) => {
          configAnswers = resolve;
        });
        await giveAt("$26.06", false);
        await screen.findByText(CHECKOUT_WORDS.readingRecipient);
        await waitFor(() =>
          expect(coverBox().hasAttribute("data-disabled")).toBe(false),
        );
        fireEvent.click(coverBox());
        await screen.findByRole("button", { name: "Give $25.00" });
        await act(async () => configAnswers());
        const notice = await changedNotice();
        await screen.findByText(TEAM);
        expect(notice.textContent).toBe(CHECKOUT_WORDS.termsChanged);
      });

      it("still says that the fee changed after the donor takes it off (AL-705)", async () => {
        withTerms([STATEMENT], "Field Team North");
        await openFor(toMissionary, { useDefault: true });
        changesWithTheFee("optional_opt_out", false);
        await giveAt("$26.06", false);
        const notice = await changedNotice();
        await screen.findByRole("button", { name: "Give $25.87" });
        fireEvent.click(coverBox());
        await screen.findByRole("button", { name: "Give $25.00" });
        expect(notice.textContent).toBe(
          `${CHECKOUT_WORDS.termsChanged} ${CHECKOUT_WORDS.feeChangedToo}`,
        );
      });

      it("says nothing about the fee when an earlier gift keeps its total (AL-705)", async () => {
        withTerms([STATEMENT], "Field Team North");
        donateAnswers = [{ status: 502, body: {} }];
        const first = await openFor(toMissionary, { useDefault: true });
        await giveAt("$26.06", false);
        await screen.findByText(CHECKOUT_WORDS.unconfirmed);
        first.unmount();
        window.sessionStorage.clear();
        newPage();
        withTerms([STATEMENT], "Field Team North", "optional_opt_out", 220);
        await openFor(toMissionary, { useDefault: true });
        await giveAt("$25.87", false);
        await screen.findByText(CHECKOUT_WORDS.earlierFee, { exact: false });
        changesWithTheFee("optional_opt_out", false, 400);
        await giveAt("$26.06", false);
        const notice = await changedNotice();
        await screen.findByText(TEAM);
        await screen.findByRole("button", { name: "Give $26.06" });
        expect(notice.textContent).toContain(CHECKOUT_WORDS.termsChanged);
        expect(notice.textContent).not.toContain("card processing fee");
      });

      it("starts a fee that arrives later unticked, also for a link that asked for it (AL-705)", async () => {
        withTerms([STATEMENT], "Field Team North", "off");
        await openFor(toMissionary, { asksForFee: true });
        const challengeArrives = nextChallenge();
        changesWithTheFee("optional_opt_out", false);
        await giveAt("$25.00", false);
        const notice = await changedNotice();
        await screen.findByText(TEAM);
        expect(coverBox().getAttribute("aria-checked")).toBe("false");
        expect(notice.textContent).toBe(CHECKOUT_WORDS.termsChanged);
        await challengeArrives();
        await giveAt("$25.00", false);
        await screen.findByText("Your gift was received.");
        expect(sent()[1]).toMatchObject({ coverFees: false });
      });

      it("starts a fee that comes back unticked for a donor who had paid it (AL-705)", async () => {
        withTerms([STATEMENT], "Field Team North");
        await openFor(toMissionary, { useDefault: true });
        fireEvent.click(coverBox());
        fireEvent.click(coverBox());
        const secondChallenge = nextChallenge();
        changesWithTheFee("off", false);
        await giveAt("$26.06", false);
        await changedNotice();
        await screen.findByText(TEAM);
        await secondChallenge();
        const thirdChallenge = nextChallenge();
        donateAnswers = [
          changedNow([STATEMENT], "Field Team North"),
          created(),
        ];
        await giveAt("$25.00", false);
        await screen.findByRole("checkbox", { name: /card processing fee$/ });
        expect(coverBox().getAttribute("aria-checked")).toBe("false");
        await thirdChallenge();
        await giveAt("$25.00", false);
        await screen.findByText("Your gift was received.");
        expect(sent().at(-1)).toMatchObject({ coverFees: false });
      });

      it("accepts a confirmed clearing on the first read after reopening the guest checkout", async () => {
        await leaveAfterRefusal(false);
        window.sessionStorage.clear();
        withTerms([], "Field Team North");
        await openFor(toMissionary);
        await giveNow();
        await screen.findByText("Your gift was received.");
        expect(sent()[1]?.key).toBe(sent()[0]?.key);
        expect(sent()[1]).not.toHaveProperty("missionaryTerms");
        expect(configReads()).toHaveLength(3);
      });

      it("keeps the original digests if storage cannot record the guest refusal", async () => {
        withTerms([STATEMENT], "Field Team North");
        const page = await openFor(toMissionary);
        const changed = changedNow([NEW_STATEMENT], "Field Team North");
        donateAnswers = [changed, changed];
        withTerms(undefined, "Field Team North");
        const full = refusing((value) => !value.includes(STATEMENT.digest));

        try {
          await giveNow();
          await screen.findByText(CHECKOUT_WORDS.recipientUnread);
        } finally {
          full.mockRestore();
        }

        page.unmount();
        newPage();
        window.sessionStorage.clear();
        await openFor(toMissionary);
        await giveNow();
        await screen.findByText(CHECKOUT_WORDS.recipientUnread);
        expect(sent()[1]).toMatchObject({
          key: sent()[0]?.key,
          missionaryTerms: shownFor(STATEMENT),
        });
        expect(stripe.confirms).toHaveLength(0);
      });

      it("does not carry a refused guest's terms over to another guest giving to the same missionary", async () => {
        await leaveAfterRefusal(false);
        await openFor(toMissionary);
        fireEvent.change(screen.getByLabelText("Email"), {
          target: { value: "other@example.test" },
        });
        await giveNow();
        await screen.findByText("Your gift was received.");
        expect(sent()[1]?.key).not.toBe(sent()[0]?.key);
        expect(sent()[1]).not.toHaveProperty("missionaryTerms");
      });

      it("shows only the words of the fresh answer, never those that came with the refusal", async () => {
        withTerms([STATEMENT], "Taylor Example");
        await openFor(toMissionary);
        const shown = everOnThePage();
        const challengeArrives = nextChallenge();
        donateAnswers = [
          {
            status: 409,
            body: { error: "terms_changed", fundTerms: [NAMING_STATEMENT] },
          },
          created(),
        ];
        withTerms([], "Field Team North");
        await giveNow();
        await screen.findByText(TEAM);
        expect((await alerted()).textContent).toBe(CHECKOUT_WORDS.termsGone);
        expect(screen.queryByRole("group", { name: /gift is for/ })).toBeNull();
        expect(shown()).not.toContain("Taylor Example and");
        expect(inTheBrowser()).not.toContain("Taylor Example");
        await challengeArrives();
        await giveNow();
        await screen.findByText("Your gift was received.");
        expect(sent()[1]).not.toHaveProperty("missionaryTerms");
      });

      it("ends a reading of the recipient that hangs, and lets the donor try again without losing anything", async () => {
        withTerms([STATEMENT], "Ana and Luis Ortega");
        await openFor(toMissionary);
        fireEvent.change(screen.getByLabelText("Last name"), {
          target: { value: "Guest" },
        });
        let configAnswers!: () => void;
        configGate = new Promise<void>((resolve) => {
          configAnswers = resolve;
        });
        let coreRefuses!: () => void;
        donateGate = new Promise<void>((resolve) => {
          coreRefuses = resolve;
        });
        const challengeArrives = nextChallenge();
        donateAnswers = [
          changedNow([NEW_STATEMENT], "Field Team North"),
          created(),
        ];
        await giveNow();
        await waitFor(() => expect(sent()).toHaveLength(1));
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

        try {
          await act(async () => {
            coreRefuses();
            await vi.waitFor(() => expect(configReads()).toHaveLength(2));
          });
          await challengeArrives();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(9000);
          });
          expect(
            screen.getByText(CHECKOUT_WORDS.readingRecipient),
          ).toBeTruthy();
          noWordsAreShown();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(1000);
          });
        } finally {
          vi.useRealTimers();
        }

        expect(screen.queryByText(CHECKOUT_WORDS.readingRecipient)).toBeNull();
        expect(screen.getByText(CHECKOUT_WORDS.recipientUnread)).toBeTruthy();
        nobodyIsNamed("Ana and Luis Ortega", "Field Team North");
        noWordsAreShown();
        expect(inert(giveButton())).toBe(true);
        withTerms([NAMING_STATEMENT], "Taylor Example");
        await act(async () => configAnswers());
        expect(screen.getByText(CHECKOUT_WORDS.recipientUnread)).toBeTruthy();
        nobodyIsNamed("Taylor Example");
        withTerms([NEW_STATEMENT], "Field Team North");
        configGate = null;
        fireEvent.click(
          screen.getByRole("button", {
            name: CHECKOUT_WORDS.readRecipientAgain,
          }),
        );
        await screen.findByText(TEAM);
        expect(purpose().textContent).toContain(NEW_STATEMENT.text);
        expect(screen.getByLabelText("Last name")).toHaveProperty(
          "value",
          "Guest",
        );
        await giveNow();
        await screen.findByText("Your gift was received.");
        expect(sent()).toHaveLength(2);
        expect(sent()[1]).toMatchObject({
          key: sent()[0]?.key,
          missionaryTerms: shownFor(NEW_STATEMENT),
        });
      });

      describe.each([
        [
          "a missionary's Fund that became an ordinary one with a note",
          toFund,
          { shown: [STATEMENT], name: "Ana and Luis Ortega", line: ANA },
          { shown: [WATER], name: "Clean water", line: WELLS },
        ],
        [
          "a missionary's Fund that became an ordinary one without a note",
          toFund,
          { shown: [STATEMENT], name: "Ana and Luis Ortega", line: ANA },
          { shown: [], name: "Clean water", line: WELLS },
        ],
        [
          "an ordinary Fund that became a missionary's",
          toFund,
          { shown: [WATER], name: "Clean water", line: WELLS },
          { shown: [STATEMENT], name: "Ana and Luis Ortega", line: ANA },
        ],
        [
          "a missionary who is no longer shown",
          toMissionary,
          { shown: [STATEMENT], name: "Ana and Luis Ortega", line: ANA },
          { shown: [], name: null, line: CHECKOUT_WORDS.toMissionary },
        ],
      ])("%s while the page was open", (_what, target, before, after) => {
        it("names nobody and takes no gift until the page has read who receives it", async () => {
          withTerms(before.shown, before.name);
          await openFor(target);
          expect(screen.getByText(before.line)).toBeTruthy();
          expect(payment().textContent).toContain(`Gift to ${before.name}`);
          let configAnswers!: () => void;
          configGate = new Promise<void>((resolve) => {
            configAnswers = resolve;
          });
          const challengeArrives = nextChallenge();
          donateAnswers = [changedNow(after.shown, after.name), created()];
          await giveNow();
          await screen.findByText(CHECKOUT_WORDS.readingRecipient);
          await challengeArrives();
          nobodyIsNamed("Ana and Luis Ortega", `Gift to ${before.name}`);
          noWordsAreShown();
          expect(payment().textContent).toContain(CHECKOUT_WORDS.toNobody);
          expect(inert(giveButton())).toBe(true);
          fireEvent.click(giveButton());
          fireEvent.submit(giveButton());
          await act(async () => configAnswers());
          await screen.findByText(after.line);
          expect(sent()).toHaveLength(1);
          expect(configReads()).toHaveLength(2);
          expect(screen.queryByText(before.line)).toBeNull();
          expect(
            screen.queryByText(CHECKOUT_WORDS.readingRecipient),
          ).toBeNull();
          expect(payment().textContent).not.toContain(`Gift to ${before.name}`);
          expect(inert(giveButton())).toBe(false);
          await giveNow();
          await screen.findByText("Your gift was received.");
          expect(sent()).toHaveLength(2);
        });
      });

      it.each([
        ["the network failed", { status: 0, body: {} }],
        [
          "an older server answered without confirming the terms",
          {
            status: 200,
            body: {
              publishableKey: "pk_test_1",
              connectedAccountId: "acct_1",
              recipientName: "Clean water",
              fundTerms: [WATER],
            },
          },
        ],
        [
          "the confirmed words were missing from the response",
          {
            status: 200,
            headers: { "X-Asym-Checkout-Terms-Count": "1" },
            body: {
              publishableKey: "pk_test_1",
              connectedAccountId: "acct_1",
              recipientName: "Clean water",
            },
          },
        ],
        [
          "Core was unavailable",
          { status: 503, body: { error: "giving_unavailable" } },
        ],
        [
          "too many people asked",
          { status: 429, body: { error: "too_many_attempts" } },
        ],
      ])(
        "lets the donor read the recipient again when %s, and loses nothing else",
        async (_what, failing) => {
          withTerms([STATEMENT], "Ana and Luis Ortega");
          await openFor(toFund);
          fireEvent.change(screen.getByLabelText("Last name"), {
            target: { value: "Guest" },
          });
          fireEvent.change(screen.getByLabelText("Amount (USD)"), {
            target: { value: "31.50" },
          });
          const card = screen.getByTestId("payment-element");
          const challengeArrives = nextChallenge();
          donateAnswers = [changedNow([WATER]), created()];
          const { headers, ...answered } = configAnswer;
          configAnswer = failing;
          fireEvent.click(
            await screen.findByRole("button", { name: "Give $31.50" }),
          );

          const again = await screen.findByRole("button", {
            name: CHECKOUT_WORDS.readRecipientAgain,
          });

          await challengeArrives();
          const notice = screen.getByRole("alert");
          expect(notice.textContent).toContain(CHECKOUT_WORDS.recipientUnread);
          noWordsAreShown();
          nobodyIsNamed("Ana and Luis Ortega", "Gift to Clean water");
          const give = screen.getByRole("button", { name: "Give $31.50" });
          expect(inert(give)).toBe(true);
          fireEvent.click(give);
          fireEvent.click(again);
          await waitFor(() => expect(configReads()).toHaveLength(3));

          const secondTry = await screen.findByRole("button", {
            name: CHECKOUT_WORDS.readRecipientAgain,
          });

          configAnswer = { ...answered, headers };
          fireEvent.click(secondTry);
          await screen.findByText(WELLS);
          expect(screen.queryByText(CHECKOUT_WORDS.recipientUnread)).toBeNull();
          expect(screen.getByRole("alert").textContent).toBe(
            CHECKOUT_WORDS.termsChanged,
          );
          expect(sent()).toHaveLength(1);
          expect(screen.getByTestId("payment-element")).toBe(card);
          expect(screen.getByLabelText("Email")).toHaveProperty(
            "value",
            "gail@example.test",
          );
          expect(screen.getByLabelText("Last name")).toHaveProperty(
            "value",
            "Guest",
          );
          expect(inert(give)).toBe(false);
          fireEvent.click(give);
          await screen.findByText("Your gift was received.");
          expect(sent()[1]).toMatchObject({
            key: sent()[0]?.key,
            fundTerms: [{ fundId: FUND, digest: WATER.digest }],
          });
          expect(sent()[1]).not.toHaveProperty("missionaryTerms");
        },
      );

      it("asks a donor whose session ended in between to sign in again", async () => {
        withTerms([STATEMENT], "Ana and Luis Ortega");
        await openFor(toMissionary, { signedIn: true });
        donateAnswers = [changedNow([NEW_STATEMENT], "Ana and Luis Ortega")];
        configAnswer = { status: 401, body: { error: "sign_in_required" } };
        await giveNow();
        await screen.findByRole("link", { name: /sign in/i });
        expect(document.body.textContent).not.toContain("Ana and Luis Ortega");
        expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
      });

      it("reads who receives the gift each time the words change", async () => {
        withTerms([STATEMENT], "Ana and Luis Ortega");
        await openFor(toFund);
        let challengeArrives = nextChallenge();
        donateAnswers = [changedNow([WATER])];
        await giveNow();
        await screen.findByText(WELLS);
        await challengeArrives();
        challengeArrives = nextChallenge();
        donateAnswers = [
          changedNow([NEW_STATEMENT], "Field Team North"),
          created(),
        ];
        await giveNow();
        await screen.findByText(TEAM);
        expect(screen.queryByText(WELLS)).toBeNull();
        await challengeArrives();
        await giveNow();
        await screen.findByText("Your gift was received.");
        expect(sent().at(-1)?.missionaryTerms).toStrictEqual(
          shownFor(NEW_STATEMENT),
        );
        expect(sent().at(-1)).not.toHaveProperty("fundTerms");
        expect(configReads()).toHaveLength(3);
      });

      it.each([
        ["no positions", undefined],
        ["an empty list of positions", []],
        ["something else as positions", [0, "1"]],
      ])("shows no statement that came with %s", async (_what, lines) => {
        withTerms([{ ...STATEMENT, lines }], "Field Team North");
        donateAnswers = [created()];
        await openFor(toMissionary);
        expect(screen.queryByRole("group", { name: /gift is for/ })).toBeNull();
        await giveNow();
        await screen.findByText("Your gift was received.");
        expect(sent()[0]).not.toHaveProperty("missionaryTerms");
      });

      describe.each([
        ["a guest", "one-time", false, false],
        ["a guest", "monthly", false, true],
        ["a signed-in giver", "one-time", true, false],
        ["a signed-in giver", "monthly", true, true],
      ])(
        "%s who closed the tab while the %s payment was being confirmed",
        (_who, _kind, signedIn, monthly) => {
          beforeEach(setupCheckoutSessionSignal);

          it.each([
            ["other words", [NEW_STATEMENT], "Field Team North", TEAM],
            [
              "no words, because the earlier ones name somebody who is withheld since",
              [],
              null,
              CHECKOUT_WORDS.toMissionary,
            ],
          ])(
            "comes back to %s, sees only what the server says now and is led to the first payment, never to a second one",
            async (_what, now, nameNow, lineNow) => {
              const answer = () =>
                created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined);

              let bankAnswers!: () => void;
              stripe.confirmGate = new Promise<void>((resolve) => {
                bankAnswers = resolve;
              });
              withTerms([NAMING_STATEMENT], "Taylor Example");
              donateAnswers = [answer(), answer()];
              const first = await openFor(toMissionary, { monthly, signedIn });
              await giveNow(monthly);
              await waitFor(() => expect(stripe.confirms).toHaveLength(1));
              expect(inTheBrowser()).toContain(NAMING_STATEMENT.digest);
              expect(inTheBrowser()).not.toContain("Taylor Example");
              first.unmount();
              newPage();
              window.sessionStorage.clear();
              bankAnswers();
              await waitFor(() =>
                expect(stripe.intents.get(SECRET)?.status).toBe("succeeded"),
              );
              withTerms(now, nameNow);
              const shown = everOnThePage();
              await openFor(toMissionary, { monthly, signedIn });
              expect(screen.getByText(lineNow)).toBeTruthy();
              await giveNow(monthly);
              await screen.findByText(CHECKOUT_WORDS.alreadyReceived);
              expect(shown()).not.toContain("Taylor Example");
              const [before, after] = sent();
              expect(after).toMatchObject({
                key: before?.key,
                missionaryTerms: shownFor(NAMING_STATEMENT),
              });
              expect(sent()).toHaveLength(2);
              expect(
                new Set(
                  stripe.confirms.map(({ clientSecret }) => clientSecret),
                ),
              ).toEqual(new Set([SECRET]));
            },
          );
        },
      );

      describe.each([
        ["one-time", false],
        ["monthly", true],
      ])("when a signed-in %s card is declined twice", (_kind, monthly) => {
        beforeEach(setupCheckoutSessionSignal);

        it.each([
          {
            what: "no statement and another name",
            target: toMissionary,
            before: NAMING_STATEMENT,
            name: "Taylor Example",
            now: [],
            nameNow: "Field Team North",
            lineNow: TEAM,
          },
          {
            what: "another note and another name of the Fund",
            target: toFund,
            before: WATER,
            name: "Clean water",
            now: [{ ...SCHOOLS, text: "Schools in the south" }],
            nameNow: "Field schools",
            lineNow: "Your gift goes to Field schools.",
          },
          {
            what: "no note and no name of the Fund",
            target: toFund,
            before: WATER,
            name: "Clean water",
            now: [],
            nameNow: null,
            lineNow: CHECKOUT_WORDS.toFund,
          },
        ])(
          "shows $what before the second try goes on, and keeps the payment",
          async ({ target, before, name, now, nameNow, lineNow }) => {
            withTerms([before], name);
            stripe.outcomes = ["decline", "decline"];
            donateAnswers = [
              created(SECRET, "acct_1", monthly ? "2027-04-30" : undefined),
            ];
            await openFor(target, { monthly, signedIn: true });
            await giveNow(monthly);
            await screen.findByText(CHECKOUT_WORDS.declined);
            expect(purpose().textContent).toContain(before.text);

            let bankAnswers!: () => void;
            stripe.confirmGate = new Promise<void>((resolve) => {
              bankAnswers = resolve;
            });
            withTerms(now, nameNow);
            await giveNow(monthly);
            await waitFor(() => expect(stripe.confirms).toHaveLength(2));

            const onlyNow = () => {
              const page = document.body.textContent;
              expect(screen.getByText(lineNow)).toBeTruthy();
              expect(page).not.toContain(name);
              expect(page).not.toContain(before.text);
              expect(
                screen.queryAllByRole("group", {
                  name: "What your gift is for",
                }),
              ).toHaveLength(now.length);

              for (const { text } of now) {
                expect(page).toContain(text);
              }
            };

            onlyNow();
            await act(async () => bankAnswers());
            await screen.findByText(CHECKOUT_WORDS.declined);
            onlyNow();
            expect(configReads()).toHaveLength(2);
            expect(sent()).toHaveLength(1);
            expect(inTheBrowser()).toContain(sent()[0]?.key);
            expect(inTheBrowser()).toContain(before.digest);
            expect(
              stripe.confirms.map(({ clientSecret }) => clientSecret),
            ).toEqual([SECRET, SECRET]);
          },
        );
      });
    });

    it("takes the new words at once when Core refused the request before it made a gift", async () => {
      withTerms([WATER]);
      stripe.outcomes = ["decline"];
      donateAnswers = [refusedOnce, created(), created()];
      const first = await openAsGail();
      await giveNow();
      await alerted();
      const second = await comeBackWith(first, [SCHOOLS]);
      await giveNow();
      await screen.findByText(CHECKOUT_WORDS.declined);
      expect(sent()[1]).toMatchObject({
        fundTerms: [{ fundId: FUND, digest: SCHOOLS.digest }],
      });
      await comeBackWith(second, [SCHOOLS]);
      await giveNow();
      await screen.findByText("Your gift was received.");
      expect(new Set(sent().map(({ key }) => key)).size).toBe(1);
      expect(stripe.confirms).toHaveLength(2);
    });
  });

  it("discloses refreshed dates after midnight and waits for a second Give before confirming", async () => {
    const refresh = Promise.withResolvers<() => void>();
    turnstile.onRefresh = refresh.resolve;
    configAnswer.headers = { "X-Asym-Monthly-Start": "2027-04-30" };
    donateAnswers = [
      {
        status: 409,
        body: { error: "schedule_changed", anchorDate: "2027-05-01" },
      },
      created(SECRET, "acct_1", "2027-05-01"),
    ];
    const client = props();
    render(
      <CheckoutPageClient
        {...client}
        link={{ ...client.link, monthly: true }}
      />,
    );
    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: "gail@example.test" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: /anonymously/i }));

    const monthlyGive = () =>
      screen.getByRole("button", { name: "Give $25.00 monthly" });

    await waitFor(() =>
      expect(monthlyGive()).toHaveProperty("disabled", false),
    );
    expect(screen.getByText(/^By giving monthly/).textContent).toContain(
      "Apr 30, 2027",
    );
    fireEvent.click(monthlyGive());
    const notice = await alerted();

    const submissions = () =>
      calls.filter(({ url }) => url === "/api/donate?cadence=monthly");

    expect(submissions()).toHaveLength(1);
    const initial = submissions()[0];
    assert.isDefined(initial);
    expect(initial.body.monthlyGift).toMatchObject({
      anchorDate: "2027-04-30",
      isAnonymous: true,
      contact: { email: "gail@example.test" },
    });
    expect(notice.textContent).toMatch(/review.*dates/i);
    expect(screen.getByText(/^By giving monthly/).textContent).toMatch(
      /May 1, 2027.*Jun 1, 2027.*Jul 1, 2027.*Aug 1, 2027/,
    );

    const deliverChallenge = await refresh.promise;
    await act(async () => deliverChallenge());
    expect(stripe.confirms).toHaveLength(0);
    fireEvent.click(monthlyGive());
    await screen.findByText("Your gift was received.");
    expect(submissions()).toHaveLength(2);
    const refreshed = submissions()[1];
    assert.isDefined(refreshed);
    expect(refreshed.body.monthlyGift).toMatchObject({
      anchorDate: "2027-05-01",
      isAnonymous: true,
    });
    expect(stripe.confirms).toHaveLength(1);
  });

  it("allows a one-time gift after a first monthly request is refused for a missing account link, even after reload", async () => {
    const client = props({
      surface: "donor_account",
      signedInEmail: "giver@example.test",
    });

    const monthly = { ...client, link: { ...client.link, monthly: true } };
    configAnswer.headers = { "X-Asym-Monthly-Start": "2027-04-30" };
    donateAnswers = [
      { status: 403, body: { error: "monthly_account_required" } },
      created(),
    ];
    const first = render(<CheckoutPageClient {...monthly} />);

    const give = await screen.findByRole("button", {
      name: "Give $25.00 monthly",
    });

    await waitFor(() => expect(give).toHaveProperty("disabled", false));
    fireEvent.click(give);
    const warning = await alerted();
    expect(warning.textContent).toMatch(/linked donor account/i);
    expect(warning.textContent).toMatch(/one-time gift/i);
    expect(stripe.confirms).toHaveLength(0);

    const monthlyToggle = () =>
      waitFor(() => {
        const checkbox = screen.getByRole("checkbox", {
          name: "Give monthly",
          checked: true,
        });

        expect(inert(checkbox)).toBe(false);

        return checkbox;
      });

    fireEvent.click(await monthlyToggle());
    await screen.findByRole("button", { name: "Give $25.00" });

    first.unmount();
    newPage();
    render(<CheckoutPageClient {...monthly} />);
    await screen.findByTestId("payment-element");
    fireEvent.click(await monthlyToggle());
    await waitFor(() => expect(giveButton()).toHaveProperty("disabled", false));
    fireEvent.click(giveButton());
    await screen.findByText("Your gift was received.");

    const submissions = calls.filter(({ url }) =>
      url.startsWith("/api/donate"),
    );

    expect(submissions.map(({ url }) => url)).toEqual([
      "/api/donate/recurring",
      "/api/donate",
    ]);
    const [monthlyAttempt, oneTimeAttempt] = submissions;
    assert.isDefined(monthlyAttempt);
    assert.isDefined(oneTimeAttempt);
    assert.isString(oneTimeAttempt.body.key);
    expect(oneTimeAttempt.body.key).not.toBe(monthlyAttempt.body.key);
    expect(stripe.confirms).toHaveLength(1);
  });

  it.each([
    [
      "no_donor_account",
      "Your account isn't a donor account with this ministry, so you can't give to it signed in. Nothing was charged.",
    ],
    [
      "monthly_account_required",
      "You need a linked donor account with this ministry to give monthly signed in. Nothing was charged. Give monthly as a guest instead, or turn off “Give monthly” to try a one-time gift.",
    ],
  ])(
    "offers a refused monthly giver (%s) the same gift as a guest, still monthly and with the terms on the page",
    async (reason, words) => {
      const client = props({
        surface: "donor_account",
        signedInEmail: "giver@example.test",
      });

      configAnswer.headers = { "X-Asym-Monthly-Start": "2027-04-30" };
      donateAnswers = [
        {
          status: 403,
          body: { error: reason, guestGivingHost: "www.hope-mission.org" },
        },
      ];
      render(
        <CheckoutPageClient
          {...client}
          link={{ ...client.link, monthly: true, coverFees: true }}
        />,
      );

      await screen.findByTestId("payment-element");
      fireEvent.change(screen.getByLabelText("Amount (USD)"), {
        target: { value: "40" },
      });

      const give = await screen.findByRole("button", {
        name: /^Give \$4\d\.\d\d monthly$/,
      });

      await waitFor(() => expect(give).toHaveProperty("disabled", false));
      fireEvent.click(give);
      const alert = await alerted();
      expect(within(alert).getByText(words)).toBeTruthy();
      expect(
        within(alert)
          .getByRole("link", {
            name: `Give as a guest on www.hope-mission.org`,
          })
          .getAttribute("href"),
      ).toBe(
        `https://www.hope-mission.org/checkout?fund_id=${FUND}&amount=40.00&frequency=monthly&coverFees=1`,
      );
      expect(stripe.confirms).toHaveLength(0);
    },
  );

  it("keeps an earlier uncertain payment protected if the monthly account link is unavailable on retry", async () => {
    const client = props({
      surface: "donor_account",
      signedInEmail: "giver@example.test",
    });

    const monthly = { ...client, link: { ...client.link, monthly: true } };

    const give = () =>
      screen.getByRole("button", { name: "Give $25.00 monthly" });

    configAnswer.headers = { "X-Asym-Monthly-Start": "2027-04-30" };
    donateAnswers = [
      { status: 409, body: { error: "payment_unconfirmed" } },
      {
        status: 403,
        body: {
          error: "monthly_account_required",
          guestGivingHost: "www.hope-mission.org",
        },
      },
    ];
    const first = render(<CheckoutPageClient {...monthly} />);
    await waitFor(() => expect(give()).toHaveProperty("disabled", false));
    fireEvent.click(give());
    await alerted();
    first.unmount();
    newPage();
    render(<CheckoutPageClient {...monthly} />);
    await waitFor(() => expect(give()).toHaveProperty("disabled", false));
    fireEvent.click(give());
    const warning = await alerted();
    expect(warning.textContent).toMatch(/could not confirm what happened/i);
    expect(warning.textContent).not.toMatch(
      /one-time gift|wasn't charged|guest/i,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Give monthly" }));
    expect(
      screen.getByRole("checkbox", { name: "Give monthly", checked: true }),
    ).toBeTruthy();
    expect(give()).toBeTruthy();
    const retries = calls.filter(({ url }) => url === "/api/donate/recurring");
    expect(retries).toHaveLength(2);
    const [initial, retry] = retries;
    assert.isDefined(initial);
    assert.isDefined(retry);
    expect(retry.body.key).toBe(initial.body.key);
    expect(donates()).toEqual([]);
    expect(stripe.confirms).toHaveLength(0);
  });

  it("recovers the original schedule and key for a signed-in retry after a reload on the next UTC day", async () => {
    const client = props({
      surface: "donor_account",
      signedInEmail: "giver@example.test",
    });

    const monthly = { ...client, link: { ...client.link, monthly: true } };

    const give = () =>
      screen.getByRole("button", { name: "Give $25.00 monthly" });

    const submissions = () =>
      calls.filter(({ url }) => url === "/api/donate/recurring");

    configAnswer.headers = { "X-Asym-Monthly-Start": "2027-04-30" };
    donateAnswers = [
      { status: 409, body: { error: "payment_unconfirmed" } },
      created(SECRET, "acct_1", "2027-04-30"),
    ];
    const first = render(<CheckoutPageClient {...monthly} />);
    await screen.findByTestId("payment-element");
    await waitFor(() => expect(give()).toHaveProperty("disabled", false));
    fireEvent.click(give());
    await alerted();
    const initial = submissions()[0];
    assert.isDefined(initial);
    expect(initial.body).toMatchObject({ anchorDate: "2027-04-30" });
    first.unmount();
    newPage();
    configAnswer.headers = { "X-Asym-Monthly-Start": "2027-05-01" };
    render(<CheckoutPageClient {...monthly} />);
    await screen.findByTestId("payment-element");
    await waitFor(() => expect(give()).toHaveProperty("disabled", false));
    fireEvent.click(give());
    await screen.findByText(/review.*dates/i);
    expect(screen.getByText(/^By giving monthly/).textContent).toContain(
      "May 30, 2027",
    );
    expect(stripe.confirms).toHaveLength(0);
    fireEvent.click(give());
    await screen.findByText("Your gift was received.");
    expect(submissions()).toHaveLength(2);
    const retry = submissions()[1];
    assert.isDefined(retry);
    expect(retry.body).toMatchObject({
      key: initial.body.key,
      anchorDate: "2027-04-30",
    });
    expect(stripe.confirms).toHaveLength(1);
    fireEvent.click(await screen.findByRole("button", { name: "Give again" }));
    expect(screen.getByText(/^By giving monthly/).textContent).toContain(
      "today (May 1, 2027)",
    );
    expect(submissions()).toHaveLength(2);
  });

  it("keeps a monthly link selected until the donor switches to one payment", async () => {
    configAnswer.headers = { "X-Asym-Monthly-Start": "2026-12-16" };
    const client = props();
    render(
      <CheckoutPageClient
        {...client}
        link={{ ...client.link, monthly: true }}
      />,
    );

    const monthly = await screen.findByRole("checkbox", {
      name: "Give monthly",
      checked: true,
    });

    await screen.findByRole("button", { name: "Give $25.00 monthly" });
    expect(screen.getByText(/^By giving monthly, you authorize/)).toBeTruthy();
    expect(stripe.elementsOptions.at(-1)).toMatchObject({
      setupFutureUsage: "off_session",
    });
    fireEvent.click(monthly);
    await screen.findByRole("button", { name: "Give $25.00" });
    expect(screen.queryByText(/^By giving monthly, you authorize/)).toBeNull();
    expect(stripe.elementsOptions.at(-1)).toMatchObject({
      setupFutureUsage: null,
    });
    expect(
      calls.filter(({ url }) => url.startsWith("/api/donate")),
    ).toHaveLength(0);
    expect(stripe.confirms).toHaveLength(0);
  });

  it("a monthly link says monthly is unavailable and gives once only after the explicit switch", async () => {
    render(
      <CheckoutPageClient
        {...props({
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 2500,
            monthly: true,
            coverFees: false,
            sourceSiteId: null,
            returnUrl: null,
          },
        })}
      />,
    );
    await expect(
      screen.findByText(
        "Monthly giving isn't available online yet. You can give once now instead.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Give \$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Give once instead" }));
    await expect(
      screen.findByRole("button", { name: /^Give \$/ }),
    ).resolves.toBeTruthy();
  });

  it("with no designation it asks the donor to choose one and shows no payment", async () => {
    render(
      <CheckoutPageClient
        {...props({
          link: {
            target: null,
            amountCents: null,
            monthly: false,
            coverFees: false,
            sourceSiteId: null,
            returnUrl: null,
          },
        })}
      />,
    );
    await expect(
      screen.findByText(
        "Choose a missionary or project to give to, then come back to give.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(screen.queryByTestId("payment-element")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("a config read that is unavailable says so for the designation as well, and offers no payment", async () => {
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText(
        "Giving here is unavailable right now. Nothing was charged.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByTestId("payment-element")).toBeNull();
  });

  describe("AL-694: a designation that takes no gift leaves one next step", () => {
    const WEBSITE = "www.hope-mission.org";

    const websiteProps = (returnUrl: string | null) => {
      const base = props({
        accountOrigin: "https://give.asymmetric.al",
        siteId: SITE,
        websiteHost: WEBSITE,
        websiteHomeName: WEBSITE,
      });

      return { ...base, link: { ...base.link, returnUrl } };
    };

    const linksOf = () =>
      screen
        .queryAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]);

    const refuseTheDesignation = () => {
      configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    };

    it.each([
      [null, `https://${WEBSITE}`],
      [`https://${WEBSITE}/our-work`, `https://${WEBSITE}/our-work`],
      ["https://elsewhere.example.test/", `https://${WEBSITE}`],
    ])(
      "on the website with the return %s it goes back, and not to a sign-in that is refused as well",
      async (returnUrl, href) => {
        refuseTheDesignation();
        render(<CheckoutPageClient {...websiteProps(returnUrl)} />);
        await screen.findByText(CHECKOUT_WORDS.unavailable);
        expect(linksOf()).toEqual([[`Back to ${WEBSITE}`, href]]);
      },
    );

    it("for a signed-in donor it goes to the Donor Portal", async () => {
      refuseTheDesignation();
      render(
        <CheckoutPageClient
          {...props({
            surface: "donor_account",
            signedInEmail: "dana@example.test",
          })}
        />,
      );
      await screen.findByText(CHECKOUT_WORDS.unavailable);
      expect(linksOf()).toEqual([
        ["Go to your Donor Portal", "/donor-dashboard"],
      ]);
    });

    it("offers no way on while an earlier payment is unconfirmed", async () => {
      await aPaymentWasHandedOut();
      refuseTheDesignation();
      render(<CheckoutPageClient {...websiteProps(null)} />);
      await screen.findByText(CHECKOUT_WORDS.unavailableUnconfirmed);
      expect(linksOf()).toEqual([]);
    });

    it("goes back as well when the designation is refused only on Give", async () => {
      configAnswer = {
        status: 200,
        body: {
          publishableKey: "pk_test_x",
          connectedAccountId: "acct_x",
          wayBackHost: WEBSITE,
        },
      };
      donateAnswers = [{ status: 400, body: { error: "target_not_found" } }];
      render(<CheckoutPageClient {...websiteProps(null)} />);
      await fillAndGive();

      const notice = await screen.findByText(CHECKOUT_WORDS.targetNotFound);

      expect(linksOf()).toEqual([[`Back to ${WEBSITE}`, `https://${WEBSITE}`]]);
      expect(screen.queryByTestId("payment-element")).toBeNull();
      expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
      await waitFor(() =>
        expect(notice.closest('[role="status"]')).toBe(document.activeElement),
      );
      const [attempt] = donates();
      assert.isDefined(attempt);
      await waitFor(() => expect(keysHeld()).not.toContain(attempt.body.key));
      expect(donates()).toHaveLength(1);
      expect(stripe.confirms).toEqual([]);
    });

    it("speaks about this gift, not about an earlier cancelled one, when the designation is refused on Give", async () => {
      window.sessionStorage.setItem(
        GIFT_PAYMENT_STORAGE,
        JSON.stringify({
          key: "k-held",
          intakeId: "i-1",
          clientSecret: SECRET,
          account: "acct_1",
          publishableKey: "pk_test_1",
          target: { kind: "fund", id: FUND },
        }),
      );
      stripe.intents.set(SECRET, { status: "canceled" });
      donateAnswers = [{ status: 400, body: { error: "target_not_found" } }];
      render(<CheckoutPageClient {...websiteProps(null)} />);
      await screen.findByText(CHECKOUT_WORDS.paymentCancelled);
      await fillAndGive();
      await screen.findByText(CHECKOUT_WORDS.targetNotFound);
      expect(screen.queryByText(/payment was cancelled/)).toBeNull();
      expect(linksOf()).toEqual([[`Back to ${WEBSITE}`, `https://${WEBSITE}`]]);
    });

    it("keeps the form when a refusal can't say what happened to an earlier payment", async () => {
      configAnswer = {
        status: 200,
        body: {
          publishableKey: "pk_test_x",
          connectedAccountId: "acct_x",
          wayBackHost: WEBSITE,
        },
      };
      donateAnswers = [
        { status: 409, body: { error: "payment_unconfirmed" } },
        { status: 400, body: { error: "target_not_found" } },
      ];
      const refresh = Promise.withResolvers<() => void>();
      turnstile.onRefresh = refresh.resolve;
      render(<CheckoutPageClient {...websiteProps(null)} />);
      await fillAndGive();
      await alerted();
      const deliverChallenge = await refresh.promise;
      await waitFor(() => expect(inert(giveButton())).toBe(false));
      await act(async () => deliverChallenge());
      fireEvent.click(giveButton());
      await waitFor(() => expect(donates()).toHaveLength(2));
      await waitFor(() => expect(inert(giveButton())).toBe(false));
      await screen.findByText(CHECKOUT_WORDS.unconfirmed);
      expect(screen.queryByText(CHECKOUT_WORDS.targetNotFound)).toBeNull();
      expect(screen.getByTestId("payment-element")).toBeTruthy();
      expect(linksOf()).toEqual([]);
    });
  });
});

describe("AL-2681 B fix round X2: a fresh challenge after every answer, and a second card on the same open payment", () => {
  it("a declined card, then a second card: Stripe confirms the same open payment directly, with no second request, challenge or key", async () => {
    stripe.outcomes = ["decline", "succeed"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(
      /Your card was declined, and you haven't been charged/,
    );
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await screen.findByText("Your gift was received.");
    expect(donates()).toHaveLength(1);
    expect(stripe.confirms.map((c) => c.clientSecret)).toEqual([
      SECRET,
      SECRET,
    ]);
  });

  it.each([
    [401, { error: "sign_in_required" }],
    [409, { error: "idempotency_key_reused" }],
    [503, { error: "giving_unavailable" }],
  ])(
    "after a %s answer the next Give carries a new challenge token, never the spent one",
    async (status, body) => {
      donateAnswers = [{ status, body }, created()];
      const refresh = Promise.withResolvers<() => void>();
      turnstile.onRefresh = refresh.resolve;
      render(
        <CheckoutPageClient
          {...props(
            status === 401
              ? { surface: "donor_account", signedInEmail: "dana@example.test" }
              : {},
          )}
        />,
      );

      if (status === 401) {
        await screen.findByTestId("payment-element");
        await waitForEnabledGive();
        fireEvent.click(giveButton());
      } else {
        await fillAndGive();
      }

      await waitFor(() => expect(donates()).toHaveLength(1));
      const deliverChallenge = await refresh.promise;
      await waitFor(() => expect(inert(giveButton())).toBe(false));
      await act(async () => deliverChallenge());
      fireEvent.click(giveButton());
      await waitFor(() => expect(donates()).toHaveLength(2));
      expect(donates().map((c) => c.body.challengeToken)).toEqual([
        "token-0",
        "token-1",
      ]);
    },
  );
});

describe("AL-2681 B fix round X3: what the element is told never to collect, the page always sends", () => {
  it("the element collects neither the e-mail nor a wallet, and Link is off", async () => {
    render(<CheckoutPageClient {...props()} />);
    await screen.findByTestId("payment-element");
    expect(stripe.paymentElementOptions.at(-1)).toEqual({
      layout: { type: "tabs", defaultCollapsed: false },
      wallets: { applePay: "never", googlePay: "never", link: "never" },
      fields: { billingDetails: { email: "never" } },
    });
  });

  it.each([null, SITE])(
    "a signed-in gift is received and offers a claim only for a bound entry site (%s)",
    async (siteId) => {
      render(
        <CheckoutPageClient
          {...props({
            surface: "donor_account",
            siteId,
            signedInEmail: "dana@example.test",
          })}
        />,
      );
      await expect(
        screen.findByText("Giving as dana@example.test"),
      ).resolves.toBeTruthy();
      await screen.findByTestId("payment-element");
      await waitForEnabledGive();
      fireEvent.click(giveButton());
      await screen.findByText("Your gift was received.");

      const claim = siteId
        ? screen
            .getByRole("link", { name: CHECKOUT_WORDS.claimOffer })
            .getAttribute("href")
        : screen.queryByText(CHECKOUT_WORDS.claimOffer);

      expect(claim).toBe(siteId ? "/auth/claim" : null);

      expect(stripe.refused).toEqual([]);
      const entry3 = donates()[0];
      assert.isDefined(entry3);
      expect(entry3.body).toMatchObject({
        mode: "signed_in",
        contact: { email: "dana@example.test" },
      });
    },
  );

  it("a guest who leaves both names empty can give", async () => {
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive("gail@example.test", "", "");
    await screen.findByText("Your gift was received.");
    expect(stripe.refused).toEqual([]);
  });
});

describe("AL-2681 B fix round X4: one gift, one key", () => {
  it("a decline, then a corrected e-mail, then a second card: the card is tried under a new key", async () => {
    stripe.outcomes = ["decline", "succeed"];
    donateAnswers = [created(SECRET), created("pi_2_secret_def")];
    const refresh = Promise.withResolvers<() => void>();
    turnstile.onRefresh = refresh.resolve;
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive("gail@exmaple.test");
    await screen.findByText(/Your card was declined/);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "gail@example.test" },
    });
    const deliverChallenge = await refresh.promise;
    await waitFor(() => expect(inert(giveButton())).toBe(false));
    await act(async () => deliverChallenge());
    fireEvent.click(giveButton());
    await screen.findByText("Your gift was received.");
    expect(donates()).toHaveLength(2);
    const entry4 = donates()[1];
    assert.isDefined(entry4);
    const entry5 = donates()[0];
    assert.isDefined(entry5);
    expect(entry4.body.key).not.toBe(entry5.body.key);
    expect(stripe.confirms.at(-1)?.clientSecret).toBe("pi_2_secret_def");
  });

  it("two pages in one browser with two different gifts, then Give again in the first: the first gift's key is sent again", async () => {
    stripe.outcomes = ["lost", "lost", "succeed"];
    donateAnswers = [
      created(SECRET),
      created("pi_2_secret_def"),
      { status: 409, body: { error: "idempotency_key_reused" } },
    ];
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(/We lost the connection/);
    const entry6 = donates()[0];
    assert.isDefined(entry6);
    const firstKey = entry6.body.key;
    first.unmount();
    window.sessionStorage.clear();
    newPage();

    const second = render(
      <CheckoutPageClient
        {...props({
          link: {
            target: { kind: "fund", id: OTHER_FUND },
            amountCents: 2500,
            monthly: false,
            coverFees: false,
            sourceSiteId: null,
            returnUrl: null,
          },
        })}
      />,
    );

    await fillAndGive();
    await screen.findByText(/We lost the connection/);
    second.unmount();
    window.sessionStorage.clear();
    newPage();
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await waitFor(() => expect(donates()).toHaveLength(3));
    const entry7 = donates()[2];
    assert.isDefined(entry7);
    expect(entry7.body.key).toBe(firstKey);
  });

  it.each([
    ["succeeded", "Your gift was received."],
    [
      "processing",
      "We're confirming your payment. You don't need to pay again.",
    ],
  ])(
    "a 409 for a key whose payment this tab holds in a final state (%s) shows that state",
    async (status, sentence) => {
      stripe.outcomes = ["lost"];
      donateAnswers = [
        created(),
        { status: 409, body: { error: "idempotency_key_reused" } },
      ];
      render(
        <CheckoutPageClient
          {...props({
            siteId: SITE,
            accountOrigin: "https://give.asymmetric.al",
          })}
        />,
      );
      await fillAndGive();
      await screen.findByText(/We lost the connection/);
      paymentAnswers = [status === "processing" ? "pending" : "paid"];
      stripe.intents.set(SECRET, { status });
      await waitForEnabledGive();
      fireEvent.click(giveButton());
      await expect(screen.findByText(sentence)).resolves.toBeTruthy();
      expect(Boolean(screen.queryByText(CHECKOUT_WORDS.claimOffer))).toBe(
        status === "succeeded",
      );
      expect(
        screen.queryByText(/already started with different details/),
      ).toBeNull();
    },
  );
});

describe("AL-2681 B fix round X5: the amount can be typed", () => {
  it("select, type, clear, type again, tab away: the typed amount is the gift, the form stays while the field is empty, and Give waits for a valid amount", async () => {
    render(<CheckoutPageClient {...props()} />);
    await fill();
    const amount = screen.getByLabelText<HTMLInputElement>("Amount (USD)");
    expect(amount.getAttribute("aria-required")).toBe("true");
    typeInto(amount, "50");
    expect(giveButton().textContent).toBe("Give $50.00");
    typeInto(amount, "");
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByTestId("payment-element")).toBeTruthy();
    expect(giveButton()).toHaveProperty("disabled", true);
    typeInto(amount, "7.5");
    expect(giveButton().textContent).toBe("Give $7.50");
    fireEvent.blur(amount);
    expect(amount.value).toBe("7.50");
    fireEvent.click(giveButton());
    await screen.findByText("Your gift was received.");
    const entry8 = donates()[0];
    assert.isDefined(entry8);
    expect(entry8.body.lines).toEqual([{ fundId: FUND, amountCents: 750 }]);
  });
});

describe("AL-2681 B fix round X6: the hand-off and the sign-in keep the gift", () => {
  it("on the website surface a source Site in the address is not sent", async () => {
    render(
      <CheckoutPageClient
        {...props({
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 2500,
            monthly: false,
            coverFees: false,
            sourceSiteId: SITE,
            returnUrl: null,
          },
        })}
      />,
    );
    await fillAndGive();
    await screen.findByText("Your gift was received.");
    const call1 = calls[0];
    assert.isDefined(call1);
    expect(call1.body).not.toHaveProperty("sourceSiteId");
    const entry9 = donates()[0];
    assert.isDefined(entry9);
    expect(entry9.body).not.toHaveProperty("sourceSiteId");
  });

  it("signed out on the account surface, the sign-in link keeps the designation, amount, fee choice and source Site", async () => {
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 4000,
            monthly: false,
            coverFees: true,
            sourceSiteId: SITE,
            returnUrl: "https://www.hope-mission.org/about-us",
          },
        })}
      />,
      { wrapper: DonorPolicyBoundary },
    );

    const link = await screen.findByRole("link", {
      name: "Sign in to give from your account",
    });

    expectDocumentClick(link);

    const next = new URL(
      hrefOf(link),
      "https://home.example.test",
    ).searchParams.get("next");

    assert.isNotNull(next);

    const query = new URL(next, "https://home.example.test").searchParams;
    expect(Object.fromEntries(query)).toEqual({
      fund_id: FUND,
      amount: "40.00",
      coverFees: "1",
      sourceSiteId: SITE,
      return: "https://www.hope-mission.org/about-us",
    });
  });

  it("signed out on Core with a monthly link, the monthly notice offers the sign-in link, and it keeps monthly (AL-2671 N5 part 2 PR 2, invariant 1)", async () => {
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 2500,
            monthly: true,
            coverFees: true,
            sourceSiteId: SITE,
            returnUrl: null,
          },
        })}
      />,
    );

    const link = await screen.findByRole("link", {
      name: "Sign in to give from your account",
    });

    const next = new URL(
      hrefOf(link),
      "https://give.asymmetric.al",
    ).searchParams.get("next");

    assert.isNotNull(next);

    expect(next).toBe(
      `/checkout?fund_id=${FUND}&amount=25.00&frequency=monthly&coverFees=1&sourceSiteId=${SITE}`,
    );
  });

  it("on the account surface 'Give as a guest instead' goes to the Site the donor came from, with the gift's details; with no way back it is not offered", async () => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: "site.example.test",
        nameStart: "show",
      },
    };

    const accountProps = props({
      surface: "donor_account",
      signedInEmail: "dana@example.test",
      link: {
        target: { kind: "fund", id: FUND },
        amountCents: 2500,
        monthly: false,
        coverFees: false,
        sourceSiteId: SITE,
        returnUrl: null,
      },
    });

    const view = render(<CheckoutPageClient {...accountProps} />);

    const guest = await screen.findByRole("link", {
      name: "Give as a guest instead",
    });

    expect(guest.getAttribute("href")).toBe(
      `https://site.example.test/checkout?fund_id=${FUND}&amount=25.00&coverFees=0`,
    );
    view.unmount();
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: null,
      },
    };
    render(<CheckoutPageClient {...accountProps} />);
    await screen.findByTestId("payment-element");
    expect(screen.queryByText("Give as a guest instead")).toBeNull();
  });

  it("the fee choice the hand-off carries is taken", async () => {
    render(
      <CheckoutPageClient
        {...props({
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 2500,
            monthly: false,
            coverFees: true,
            sourceSiteId: null,
            returnUrl: null,
          },
        })}
      />,
    );
    expect(
      (
        await screen.findByRole("checkbox", { name: /card processing fee/ })
      ).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("'Sign in again' after a 401 keeps the typed amount and the fee choice", async () => {
    donateAnswers = [{ status: 401, body: { error: "sign_in_required" } }];
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
      { wrapper: DonorPolicyBoundary },
    );
    await screen.findByTestId("payment-element");
    typeInto(screen.getByLabelText("Amount (USD)"), "60");
    fireEvent.click(
      screen.getByRole("checkbox", { name: /card processing fee/ }),
    );
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText(/Your sign-in has ended/);
    const again = screen.getByRole("link", { name: "Sign in again" });
    expectDocumentClick(again);
    expect(screen.queryByText(/give as a guest/)).toBeNull();

    const next = new URL(
      hrefOf(again),
      "https://home.example.test",
    ).searchParams.get("next");

    assert.isNotNull(next);

    expect(
      Object.fromEntries(new URL(next, "https://h.example.test").searchParams),
    ).toMatchObject({ fund_id: FUND, amount: "60.00", coverFees: "1" });
  });
});

describe("AL-2681 B fix round X7: the page says what happened to the payment, and goes on saying it", () => {
  const held = (
    over: {
      account?: string;
      publishableKey?: string;
      intakeId?: string;
      anchorDate?: string;
    } = {},
  ) =>
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "k-held",
        intakeId: "i-1",
        clientSecret: SECRET,
        account: "acct_held",
        publishableKey: "pk_test_held",
        target: { kind: "fund", id: FUND },
        ...over,
      }),
    );

  it.each([
    ["reload", "succeeded"],
    ["bank return", "processing"],
  ])(
    "checks a payment saved before intake IDs on %s (%s)",
    async (arrival, status) => {
      const monthly = arrival === "bank return";
      held({
        intakeId: undefined,
        anchorDate: monthly ? "2026-12-27" : undefined,
      });
      stripe.intents.set(SECRET, { status, id: "pi_1" });
      paymentAnswers = ["pending", "paid"];

      if (monthly) {
        window.history.replaceState(
          {},
          "",
          `/checkout?fund_id=${FUND}&payment_intent_client_secret=${SECRET}`,
        );
      }

      render(<CheckoutPageClient {...props()} />);
      await screen.findByText(CHECKOUT_WORDS.pending);
      expect(screen.queryByText(CHECKOUT_WORDS.received)).toBeNull();

      const request = {
        key: "k-held",
        paymentIntentId: "pi_1",
        monthly,
        target: { kind: "fund", id: FUND },
      };

      await expect(firstPaymentRead()).resolves.toEqual(request);
      await screen.findByText(CHECKOUT_WORDS.received, {}, { timeout: 3000 });
      expect(paymentReads.map((read) => read.body)).toEqual([request, request]);
      expect(donates()).toEqual([]);
      expect(stripe.confirms).toEqual([]);
    },
  );

  it("never uses a client secret as the payment ID for an older checkout", async () => {
    held({ intakeId: undefined });
    stripe.intents.set(SECRET, { status: "succeeded", id: SECRET });
    render(<CheckoutPageClient {...props()} />);
    await screen.findByRole("button", { name: "Check again" });
    expect(paymentReads).toEqual([]);
    expect(donates()).toEqual([]);
    expect(stripe.confirms).toEqual([]);
  });

  it("uses the saved intake ID when the provider also returns a payment ID", async () => {
    held();
    stripe.intents.set(SECRET, { status: "succeeded", id: "pi_1" });
    render(<CheckoutPageClient {...props()} />);
    await expect(firstPaymentRead()).resolves.toEqual({
      key: "k-held",
      intakeId: "i-1",
      monthly: false,
      target: { kind: "fund", id: FUND },
    });
    await screen.findByText(CHECKOUT_WORDS.received);
  });

  it("keeps an older anonymous checkout read-only when the provider cannot answer a plain reload", async () => {
    stripe.outcomes = ["lost"];
    const first = render(<CheckoutPageClient {...props()} />);

    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Give anonymously/ }),
    );
    await fillAndGive();
    await screen.findByText(CHECKOUT_WORDS.lostConnection);
    expect(donates()[0]?.body.isAnonymous).toBe(true);
    first.unmount();

    const stored = heldPayment();
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({ ...stored, intakeId: undefined }),
    );
    newPage();
    window.history.replaceState({}, "", `/checkout?fund_id=${FUND}`);
    stripe.retrieveGate = Promise.reject(new Error("unavailable"));
    stripe.retrieveGate.catch(() => undefined);
    render(<CheckoutPageClient {...props()} />);

    const again = await screen.findByRole("button", { name: "Check again" });

    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    expect(screen.queryByTestId("payment-element")).toBeNull();
    expect(paymentReads).toEqual([]);
    stripe.retrieveGate = null;
    stripe.intents.set(SECRET, { status: "succeeded", id: "pi_1" });
    fireEvent.click(again);
    await expect(firstPaymentRead()).resolves.toEqual({
      key: stored.key,
      paymentIntentId: "pi_1",
      target: { kind: "fund", id: FUND },
      monthly: false,
    });
    await screen.findByText(CHECKOUT_WORDS.received);
    expect(donates()).toHaveLength(1);
    expect(stripe.confirms).toHaveLength(1);
  });

  it("allows Check again for a bank return saved before intake IDs when the first provider read fails", async () => {
    held({ intakeId: undefined });
    stripe.retrieveGate = Promise.reject(new Error("unavailable"));
    stripe.retrieveGate.catch(() => undefined);
    window.history.replaceState(
      {},
      "",
      `/checkout?fund_id=${FUND}&payment_intent_client_secret=${SECRET}`,
    );
    render(<CheckoutPageClient {...props()} />);
    const again = await screen.findByRole("button", { name: "Check again" });
    expect(paymentReads).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    stripe.retrieveGate = null;
    stripe.intents.set(SECRET, { status: "succeeded", id: "pi_1" });
    fireEvent.click(again);
    await expect(firstPaymentRead()).resolves.toEqual({
      key: "k-held",
      paymentIntentId: "pi_1",
      monthly: false,
      target: { kind: "fund", id: FUND },
    });
    await screen.findByText(CHECKOUT_WORDS.received);
    expect(donates()).toEqual([]);
    expect(stripe.confirms).toEqual([]);
  });

  it("a payment this tab holds is read with its own key and account although the config read now fails, and its state is what the page says", async () => {
    held();
    stripe.intents.set(SECRET, { status: "succeeded" });
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
    expect(stripe.retrieved).toEqual([
      { secret: SECRET, key: "pk_test_held", account: "acct_held" },
    ]);
    expect(screen.queryByText(/haven't been charged/)).toBeNull();
  });

  it("after a gift, a reload of the page shows the same thank-you", async () => {
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText("Your gift was received.");
    first.unmount();
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
    expect(screen.queryByLabelText("Email")).toBeNull();
  });

  it.each([
    [
      "naming the website for the way back, so that the claim page can link to giving (plan 5.2; FR-111, FR-218)",
      "www.hope-mission.org",
      "&home=www.hope-mission.org",
    ],
    ["alone when the website has no public address to go back to", null, ""],
  ])(
    "the website thank-you offers the neutral giving-history invitation through its own entry Site, %s",
    async (_label, websiteHomeName, back) => {
      render(
        <CheckoutPageClient
          {...props({
            siteId: SITE,
            accountOrigin: "https://give.asymmetric.al",
            websiteHomeName,
          })}
        />,
      );
      await fillAndGive();
      await screen.findByText("Your gift was received.");

      const link = screen.getByRole("link", {
        name: "Verify your email to claim your giving history.",
      });

      expect(link.getAttribute("href")).toBe(
        `https://give.asymmetric.al/auth/hand-off?site=${SITE}&to=claim${back}`,
      );
    },
  );

  it("a cancelled card check says so, though Stripe reports it as a card error", async () => {
    stripe.outcomes = ["authentication_failure"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await expect(
      screen.findByText(
        "The card check was cancelled, so your card wasn't charged. You can try again.",
      ),
    ).resolves.toBeTruthy();
  });

  it("when the intake answers another account than the config read, nothing is confirmed and the page says so", async () => {
    donateAnswers = [created(SECRET, "acct_moved")];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await expect(
      screen.findByText(
        "This ministry's payment details changed while you were giving. Nothing was charged. Reload this page to give.",
      ),
    ).resolves.toBeTruthy();
    expect(stripe.confirms).toEqual([]);
  });

  it("a confirm error that is not a decline reads the payment: one that already succeeded ends in received", async () => {
    stripe.outcomes = ["lost_after_success"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
  });

  it("Stripe.js failing to load while a payment is held says the connection was lost", async () => {
    held({ account: "acct_1", publishableKey: "pk_test_1" });
    stripe.failLoad = true;
    paymentAnswers = ["pending"];
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findAllByText(/We lost the connection/),
    ).resolves.not.toEqual([]);
    await expect(firstPaymentRead()).resolves.toMatchObject({
      intakeId: "i-1",
    });
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
  });

  it("a key this browser was handed a payment for, with no payment in this tab, turns the unavailable sentence into the one that says we could not confirm", async () => {
    await aPaymentWasHandedOut();
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText(
        "Giving here is unavailable right now, and we could not confirm what happened to your payment. Check your card or bank statement before you give again.",
      ),
    ).resolves.toBeTruthy();
  });
});

describe("AL-2671: an interrupted payment whose designation this page can't match", () => {
  const UNMATCHED =
    "We can't match your earlier payment to a gift on this page, so we can't tell you whether it was received. Please don't pay again until you've checked your card or bank statement, or asked the ministry you gave to.";

  const DAMAGES: [string, unknown][] = [
    ["missing", undefined],
    ["not an object", "fund"],
    ["without a usable ID", { kind: "fund", id: "not-an-id" }],
    ["of an unknown kind", { kind: "project", id: FUND }],
  ];

  const plant = (target: unknown, over: Record<string, string> = {}) =>
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "k-held",
        intakeId: "i-1",
        clientSecret: SECRET,
        account: "acct_held",
        publishableKey: "pk_test_held",
        target,
        ...over,
      }),
    );

  const damage = (target: unknown) =>
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({ ...heldPayment(), target }),
    );

  const comeBackFromBank = () =>
    window.history.replaceState(
      {},
      "",
      `/checkout?fund_id=${FUND}&payment_intent_client_secret=${SECRET}&redirect_status=succeeded`,
    );

  const nextPage = (view: ReturnType<typeof render>) => {
    view.unmount();
    newPage();
  };

  const startNew = () =>
    fireEvent.click(screen.getByRole("button", { name: "Start a new gift" }));

  const noPaymentTaken = () => {
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    expect(screen.queryByTestId("payment-element")).toBeNull();
    expect(screen.queryByText(CHECKOUT_WORDS.received)).toBeNull();
    expect(paymentReads).toEqual([]);
  };

  it.each([
    ...DAMAGES,
    ["of another designation", { kind: "fund", id: OTHER_FUND }],
  ] satisfies [string, unknown][])(
    "a retry with the saved designation %s gives a way forward, and the next try sends the same key without a second confirmation",
    async (_damage, target) => {
      stripe.outcomes = ["lost_after_success"];
      stripe.retrieveGate = Promise.reject(new Error("unavailable"));
      stripe.retrieveGate.catch(() => undefined);
      donateAnswers = [
        created(),
        { status: 409, body: { error: "payment_unconfirmed" } },
      ];
      render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      await screen.findByText(CHECKOUT_WORDS.lostConnection);
      stripe.retrieveGate = null;
      damage(target);
      await waitForEnabledGive();
      fireEvent.click(giveButton());
      await screen.findByText(UNMATCHED);
      noPaymentTaken();
      expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
      startNew();
      await waitForEnabledGive();
      expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
      fireEvent.click(giveButton());
      await screen.findByText(CHECKOUT_WORDS.earlierConfirming);
      expect(donates()).toHaveLength(2);
      expect(donates()[1]?.body.key).toBe(donates()[0]?.body.key);
      expect(stripe.confirms).toHaveLength(1);
    },
  );

  it("a retry of an unpaid payment with a damaged designation asks Core for the same payment again and finishes it", async () => {
    const refresh = Promise.withResolvers<() => void>();
    turnstile.onRefresh = refresh.resolve;
    stripe.outcomes = ["lost"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(CHECKOUT_WORDS.lostConnection);
    damage(undefined);
    const deliverChallenge = await refresh.promise;
    await waitForEnabledGive();
    act(() => {
      deliverChallenge();
      fireEvent.click(giveButton());
    });
    await screen.findByText(CHECKOUT_WORDS.received);
    expect(donates().map(({ body }) => body.challengeToken)).toEqual([
      "token-0",
      "token-1",
    ]);
    expect(donates()[1]?.body.key).toBe(donates()[0]?.body.key);
    expect(
      stripe.confirms.map((confirmation) => confirmation.clientSecret),
    ).toEqual([SECRET, SECRET]);
    expect(paymentReads.map(({ body }) => body)).toEqual([
      {
        key: donates()[0]?.body.key,
        intakeId: "i-1",
        monthly: false,
        target: { kind: "fund", id: FUND },
      },
    ]);
  });

  it.each(
    DAMAGES.flatMap(([name, target]) => [
      { name, target, arrival: "reload" },
      { name, target, arrival: "bank return" },
    ]),
  )(
    "a $arrival with the saved designation $name holds the form back until the donor chooses a new gift",
    async ({ target, arrival }) => {
      plant(target);
      stripe.intents.set(SECRET, { status: "succeeded", id: "pi_1" });

      if (arrival === "bank return") {
        comeBackFromBank();
      }

      const first = render(<CheckoutPageClient {...props()} />);
      await screen.findByText(UNMATCHED);
      noPaymentTaken();
      expect(window.location.search).not.toContain(SECRET);
      nextPage(first);

      const second = render(<CheckoutPageClient {...props()} />);
      await screen.findByText(UNMATCHED);
      noPaymentTaken();
      startNew();
      await screen.findByLabelText("Email");
      nextPage(second);
      render(<CheckoutPageClient {...props()} />);
      await screen.findByLabelText("Email");
      expect(screen.queryByText(UNMATCHED)).toBeNull();
      expect(donates()).toEqual([]);
      expect(stripe.confirms).toEqual([]);
    },
  );

  it.each([
    [
      "an unread payment turns out declined",
      null,
      {
        status: "requires_payment_method",
        last_payment_error: { type: "card_error", code: "card_declined" },
      },
      CHECKOUT_WORDS.declined,
    ],
    [
      "a processing payment is canceled",
      { status: "processing" },
      { status: "canceled" },
      CHECKOUT_WORDS.paymentCancelled,
    ],
  ] satisfies [string, Intent | null, Intent, string][])(
    "Check again reads the provider when %s",
    async (_case, before, after, words) => {
      plant(undefined);

      if (before) {
        stripe.intents.set(SECRET, before);
      } else {
        stripe.retrieveGate = Promise.reject(new Error("unavailable"));
        stripe.retrieveGate.catch(() => undefined);
      }

      render(<CheckoutPageClient {...props()} />);
      await screen.findByText(UNMATCHED);
      noPaymentTaken();
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Check again" }),
        ).not.toHaveProperty("disabled", true),
      );
      expect(screen.getByText(UNMATCHED)).toBeTruthy();
      stripe.retrieveGate = null;
      stripe.intents.set(SECRET, after);
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await screen.findByText(words);
      await waitFor(() => expect(giveButton()).toBeTruthy());
      expect(paymentReads).toEqual([]);
      expect(donates()).toEqual([]);
      expect(stripe.confirms).toEqual([]);
    },
  );

  it.each(["{", "[]", JSON.stringify({ key: "k-held" })])(
    "a saved payment that can't be read (%s) warns without asking anyone, and a new gift clears it",
    async (raw) => {
      window.sessionStorage.setItem(GIFT_PAYMENT_STORAGE, raw);

      const view = render(<CheckoutPageClient {...props()} />);
      await screen.findByText(UNMATCHED);
      noPaymentTaken();
      expect(stripe.retrieved).toEqual([]);
      startNew();
      await screen.findByLabelText("Email");
      nextPage(view);
      render(<CheckoutPageClient {...props()} />);
      await screen.findByLabelText("Email");
      expect(screen.queryByText(UNMATCHED)).toBeNull();
    },
  );

  it("a gift key kept in this tab before any payment is not taken for a damaged payment", async () => {
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({ key: "k-kept", digest: "a digest", kept: true }),
    );
    render(<CheckoutPageClient {...props()} />);
    await screen.findByLabelText("Email");
    expect(screen.queryByText(UNMATCHED)).toBeNull();
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toContain(
      "k-kept",
    );
  });

  it("a bank return with an unreadable saved payment is cleared by one choice", async () => {
    window.sessionStorage.setItem(GIFT_PAYMENT_STORAGE, "{");
    comeBackFromBank();

    const view = render(<CheckoutPageClient {...props()} />);
    await screen.findByText(UNMATCHED);
    startNew();
    await screen.findByLabelText("Email");
    nextPage(view);
    render(<CheckoutPageClient {...props()} />);
    await screen.findByLabelText("Email");
    expect(screen.queryByText(UNMATCHED)).toBeNull();
  });

  it("a payment saved for another designation stays with that designation", async () => {
    plant({ kind: "fund", id: OTHER_FUND });
    render(<CheckoutPageClient {...props()} />);
    await screen.findByLabelText("Email");
    expect(screen.queryByText(UNMATCHED)).toBeNull();
    expect(heldPayment().key).toBe("k-held");
    expect(stripe.retrieved).toEqual([]);
  });

  it("a page that refuses its own designation keeps an unmatched payment unread and never says nothing was charged", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    plant(undefined, {
      mode: "signed_in",
      owner: "checkout-session-a",
      checkoutOwner: `user:${userIdOf("dana@example.test")}`,
    });
    configAnswer = { status: 404, body: { error: "target_not_found" } };
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );
    await screen.findByText(CHECKOUT_WORDS.unavailableUnconfirmed);
    expect(screen.queryByText(/Nothing was charged/)).toBeNull();
    expect(heldPayment().key).toBe("k-held");
    expect(stripe.retrieved).toEqual([]);
  });

  it.each(["requires_capture", "a_status_added_later"])(
    "asks Core about a matched payment in the provider state %s and never calls it unpaid",
    async (status) => {
      plant({ kind: "fund", id: FUND });
      stripe.intents.set(SECRET, { status, id: "pi_1" });
      paymentAnswers = ["pending", "paid"];
      render(<CheckoutPageClient {...props()} />);
      await screen.findByText(CHECKOUT_WORDS.stillConfirming);
      expect(screen.queryByText(/wasn't charged/)).toBeNull();
      expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
      await screen.findByText(CHECKOUT_WORDS.received, {}, { timeout: 3000 });
      expect(paymentReads).toHaveLength(2);
      expect(stripe.confirms).toEqual([]);
    },
  );

  it.each([undefined, Number.NaN, 2500.5])(
    "never confirms an open payment whose amount is %s",
    async (amount) => {
      stripe.outcomes = ["lost"];
      render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      await screen.findByText(CHECKOUT_WORDS.lostConnection);
      stripe.intents.set(SECRET, { status: "requires_payment_method", amount });
      await waitForEnabledGive();
      fireEvent.click(giveButton());
      await screen.findByText(CHECKOUT_WORDS.earlierUnconfirmed);
      expect(stripe.confirms).toHaveLength(1);
    },
  );
});

describe("AL-2681 B fix round X8: a client secret never stays in the address", () => {
  it("a client secret in the address is taken out of it on load, and the held payment's state is shown", async () => {
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "k-held",
        intakeId: "i-1",
        clientSecret: SECRET,
        account: "acct_1",
        publishableKey: "pk_test_1",
        target: { kind: "fund", id: FUND },
      }),
    );
    stripe.intents.set(SECRET, { status: "succeeded" });
    window.history.replaceState(
      {},
      "",
      `/checkout?fund_id=${FUND}&payment_intent=pi_1&payment_intent_client_secret=${SECRET}&redirect_status=succeeded`,
    );
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
    expect(stripe.retrieved).toHaveLength(1);
    expect(paymentReads).toHaveLength(1);
    expect(window.location.search).toBe(`?fund_id=${FUND}`);
  });
});

const ACCOUNT_CHANGED =
  "This ministry's payment details changed while you were giving. Nothing was charged. Reload this page to give.";

const UNAVAILABLE =
  "Giving here is unavailable right now. Nothing was charged.";

const UNCONFIRMED =
  "Giving here is unavailable right now, and we could not confirm what happened to your payment. Check your card or bank statement before you give again.";

const NOT_CHARGED = /haven't been charged|Nothing was charged/;

describe("AL-2681 closing round Q2: after 'this gift is already complete', Give again starts a new gift", () => {
  it("the first gift's key completed elsewhere: the page says a gift with these details was already received; Give again sends a new key and a second payment is confirmed", async () => {
    completeNextKey = true;
    donateAnswers = [created("pi_2_secret_def")];
    render(<CheckoutPageClient {...props()} challenge={ObservedChallenge} />);
    await fillAndGive();
    await screen.findByText(
      "A gift with these details was already received, so nothing was charged this time. Choose Give again to make another gift.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Give again" }));
    await waitFor(() => expect(resetSignals).toHaveBeenCalledOnce());
    expect(resetSignals).toHaveBeenCalledWith(1);
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await waitFor(() => expect(stripe.confirms).toHaveLength(1));
    await screen.findByText("Your gift was received.");
    expect(donates()).toHaveLength(2);
    const entry10 = donates()[1];
    assert.isDefined(entry10);
    const entry11 = donates()[0];
    assert.isDefined(entry11);
    expect(entry10.body.key).not.toBe(entry11.body.key);
    const confirm1 = stripe.confirms[0];
    assert.isDefined(confirm1);
    expect(confirm1.clientSecret).toBe("pi_2_secret_def");
  });
});

describe("AL-2681 closing round Q3: a replay on another account than the page loaded is read before anything is said", () => {
  async function replayOnOldAccount(status: string) {
    stripe.outcomes = ["lost"];
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(/We lost the connection/);
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    stripe.intents.set(SECRET, { status });
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_2",
        wayBackHost: null,
      },
    };
    donateAnswers = [created(SECRET, "acct_1")];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
  }

  it("a payment that went through on the earlier account reads already received, never 'nothing was charged'", async () => {
    await replayOnOldAccount("succeeded");
    await expect(
      screen.findByText(
        "A gift with these details was already received, so nothing was charged this time. Choose Give again to make another gift.",
      ),
    ).resolves.toBeTruthy();
    expect(stripe.retrieved.at(-1)).toMatchObject({
      secret: SECRET,
      account: "acct_1",
    });
    expect(stripe.confirms).toHaveLength(1);
    expect(screen.queryByText(NOT_CHARGED)).toBeNull();
  });

  it("a payment the read shows unpaid on the earlier account says the details changed and nothing was charged", async () => {
    await replayOnOldAccount("requires_payment_method");
    await expect(screen.findByText(ACCOUNT_CHANGED)).resolves.toBeTruthy();
    expect(stripe.retrieved.at(-1)).toMatchObject({ account: "acct_1" });
    expect(stripe.confirms).toHaveLength(1);
  });
});

describe("AL-2681 closing round Q4: a held payment of this key is read before the intake is asked again", () => {
  it("held on another account and still open: read with its own key and account, nothing is posted, and the page says the details changed", async () => {
    stripe.outcomes = ["lost"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(/We lost the connection/);

    const stored = heldPayment();

    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({ ...stored, account: "acct_other" }),
    );
    await waitFor(() => expect(turnstile.resets).toBe(1));
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await expect(screen.findByText(ACCOUNT_CHANGED)).resolves.toBeTruthy();
    expect(donates()).toHaveLength(1);
    expect(stripe.retrieved.at(-1)).toMatchObject({ account: "acct_other" });
  });

  it("held, and its read fails: the page says it could not confirm, and nothing is posted", async () => {
    stripe.outcomes = ["lost"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(/We lost the connection/);
    stripe.failLoad = true;
    await waitFor(() => expect(turnstile.resets).toBe(1));
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await waitFor(() => expect(stripe.loads.length).toBeGreaterThan(1));
    await expect(
      screen.findByText(/We lost the connection/),
    ).resolves.toBeTruthy();
    expect(donates()).toHaveLength(1);
    expect(stripe.confirms).toHaveLength(1);
  });
});

describe("AL-2681 closing round Q5: 'unavailable' says 'nothing was charged' only when the page knows", () => {
  const liveKey = aPaymentWasHandedOut;

  it("the config read fails on the network while this browser holds a live key: we could not confirm", async () => {
    await liveKey();
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNCONFIRMED)).resolves.toBeTruthy();
    expect(screen.queryByText(NOT_CHARGED)).toBeNull();
  });

  it("Stripe.js fails to load while this browser holds a live key and no payment: we could not confirm", async () => {
    await liveKey();
    stripe.failLoad = true;
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNCONFIRMED)).resolves.toBeTruthy();
    expect(screen.queryByText(NOT_CHARGED)).toBeNull();
  });

  it("a reload during a suspension: the fast 503 waits for the held payment's read, and a payment that went through is received", async () => {
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "k-held",
        intakeId: "i-1",
        clientSecret: SECRET,
        account: "acct_held",
        publishableKey: "pk_test_held",
        target: { kind: "fund", id: FUND },
      }),
    );
    stripe.intents.set(SECRET, { status: "succeeded" });
    let release!: () => void;
    stripe.retrieveGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(<CheckoutPageClient {...props()} />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(screen.queryByText(NOT_CHARGED)).toBeNull();
    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
    release();
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(NOT_CHARGED)).toBeNull();
  });

  it("with no key and no payment in this browser, the page knows: unavailable, nothing was charged", async () => {
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNAVAILABLE)).resolves.toBeTruthy();
  });
});

describe("AL-2681 closing round Q6: smaller things", () => {
  it("(a) an amount with a comma that is not a thousands separator is refused with the amount's own message, never another amount", async () => {
    render(<CheckoutPageClient {...props()} />);
    await fill();
    typeInto(screen.getByLabelText("Amount (USD)"), "50,50");
    expect(giveButton()).toHaveProperty("disabled", true);
    expect(
      screen.getByText("Enter the amount in dollars, like 25 or 1,000.50."),
    ).toBeTruthy();
    typeInto(screen.getByLabelText("Amount (USD)"), "5,050");
    expect(giveButton().textContent).toBe("Give $5,050.00");
  });

  it("(b) a cancelled payment is not a final state: the form stays, with no Give again and no 'your details are saved'", async () => {
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "k-held",
        intakeId: "i-1",
        clientSecret: SECRET,
        account: "acct_1",
        publishableKey: "pk_test_1",
        target: { kind: "fund", id: FUND },
      }),
    );
    stripe.intents.set(SECRET, { status: "canceled" });
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText(
        "This payment was cancelled, so your card wasn't charged. You can start the gift again here.",
      ),
    ).resolves.toBeTruthy();
    await expect(screen.findByLabelText("Email")).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    expect(screen.queryByText(/details are saved/)).toBeNull();
  });

  it("(d) on an organization's website no sign-in link is offered, signed out or not (AL-2671 N5 part 2 PR 2: giving signed in is the hand-off to Core)", async () => {
    render(<CheckoutPageClient {...props()} />);
    await screen.findByTestId("payment-element");
    expect(
      screen.queryByRole("link", { name: "Sign in to give from your account" }),
    ).toBeNull();
  });

  it("(d) a 401 on the account surface with no guest way back does not offer to give as a guest", async () => {
    donateAnswers = [{ status: 401, body: { error: "sign_in_required" } }];
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    const alert = await alerted();
    expect(alert.textContent).toMatch(/Your sign-in has ended/);
    expect(alert.textContent).not.toMatch(/guest/i);
  });
});

const UNCONFIRMED_ONLY =
  "We could not confirm what happened to your payment. Check your card or bank statement before you give again.";

const SIGN_IN_UNCONFIRMED =
  "Your sign-in has ended, and we could not confirm what happened to your payment. Check your card or bank statement before you sign in again to give.";

const SAYS_NOT_CHARGED =
  /wasn't charged|haven't been charged|Nothing was charged|nothing was charged/;

const PAYMENT_CANCELLED =
  "This payment was cancelled, so your card wasn't charged. You can start the gift again here.";

const keysHeld = storedGiftKeys;

async function giveIn(signedIn: boolean) {
  if (!signedIn) {
    await fillAndGive();

    return;
  }

  await screen.findByTestId("payment-element");
  await waitFor(() =>
    expect(giveButton()).not.toHaveProperty("disabled", true),
  );
  fireEvent.click(giveButton());
}

async function secondTab(
  over: Partial<React.ComponentProps<typeof CheckoutPageClient>> = {},
  signedIn = false,
  beforeSecond: () => void = () => undefined,
) {
  stripe.outcomes = ["lost"];
  const first = render(<CheckoutPageClient {...props(over)} />);
  await giveIn(signedIn);
  await screen.findByText(/We lost the connection/);
  first.unmount();
  window.sessionStorage.clear();
  newPage();
  beforeSecond();
  render(<CheckoutPageClient {...props(over)} />);
  await giveIn(signedIn);
}

describe("AL-2681 bounded addition R1: a key held for this gift with no payment read back: a refusal never says the card wasn't charged", () => {
  it.each([
    ["503 payment_not_started", 503, { error: "payment_not_started" }],
    ["400 challenge_required", 400, { error: "challenge_required" }],
    ["400 challenge_failed", 400, { error: "challenge_failed" }],
    ["400 actor_not_admitted", 400, { error: "actor_not_admitted" }],
    ["400 actor_required", 400, { error: "actor_required" }],
    ["a 502 the page does not know", 502, {}],
  ] as const)(
    "a second tab, the gift's key held, the intake answers %s: we could not confirm",
    async (_name, status, body) => {
      donateAnswers = [created(), { status, body }];
      await secondTab();
      const alert = await alerted();
      expect(alert.textContent).toBe(UNCONFIRMED_ONLY);
      expect(donates()).toHaveLength(2);
      const entry12 = donates()[1];
      assert.isDefined(entry12);
      const entry13 = donates()[0];
      assert.isDefined(entry13);
      expect(entry12.body.key).toBe(entry13.body.key);
      expect(screen.queryByText(SAYS_NOT_CHARGED)).toBeNull();
    },
  );

  it("a second tab with no challenge token and the gift's key held: we could not confirm, and nothing is posted", async () => {
    await secondTab({}, false, () => {
      turnstile.withhold = true;
    });
    const alert = await alerted();
    expect(alert.textContent).toBe(UNCONFIRMED_ONLY);
    expect(donates()).toHaveLength(1);
  });

  it("a 401 on Core's account surface, signed in, the gift's key held in a second tab: sign in only, no way to give as a guest", async () => {
    donateAnswers = [
      created(),
      { status: 401, body: { error: "sign_in_required" } },
    ];
    await secondTab(
      { surface: "donor_account", signedInEmail: "dana@example.test" },
      true,
    );
    const alert = await alerted();
    expect(alert.textContent).toContain(SIGN_IN_UNCONFIRMED);
    expect(
      within(alert).getByRole("link", { name: "Sign in again" }),
    ).toBeTruthy();
    expect(screen.queryByText("Give as a guest instead")).toBeNull();
    expect(screen.queryByText(SAYS_NOT_CHARGED)).toBeNull();
  });

  it("a 401 on the account surface with a guest way back, the gift's key held in a second tab: sign in only, no link to give as a guest", async () => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: "site-a.example.test",
      },
    };
    donateAnswers = [
      created(),
      { status: 401, body: { error: "sign_in_required" } },
    ];
    await secondTab(
      {
        surface: "donor_account",
        signedInEmail: "dana@example.test",
        link: {
          target: { kind: "fund", id: FUND },
          amountCents: 2500,
          monthly: false,
          coverFees: false,
          sourceSiteId: SITE,
          returnUrl: null,
        },
      },
      true,
    );
    const alert = await alerted();
    expect(alert.textContent).toContain(SIGN_IN_UNCONFIRMED);
    expect(screen.queryByText("Give as a guest instead")).toBeNull();
    expect(screen.queryByText(SAYS_NOT_CHARGED)).toBeNull();
  });
});

describe("AL-2681 bounded addition R2: a held payment belongs to one gift, across Back and Forward in the tab", () => {
  const at = (id: string) =>
    props({
      link: {
        target: { kind: "fund", id },
        amountCents: 2500,
        monthly: false,
        coverFees: false,
        sourceSiteId: null,
        returnUrl: null,
      },
    });

  const heldFor = (id: string) =>
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "k-held-b",
        intakeId: "i-1",
        clientSecret: SECRET,
        account: "acct_held",
        publishableKey: "pk_test_held",
        target: { kind: "fund", id },
      }),
    );

  const configReadsFor = (id: string) =>
    calls.filter(
      (c) =>
        c.url === "/api/checkout/config" && JSON.stringify(c.body).includes(id),
    );

  const gate = () => {
    let release!: () => void;
    stripe.retrieveGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    return () => release();
  };

  it("moving to a gift whose payment this tab holds, during a suspension: the fast 503 waits for that payment's read", async () => {
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    heldFor(OTHER_FUND);
    stripe.intents.set(SECRET, { status: "succeeded" });
    const view = render(<CheckoutPageClient {...at(FUND)} />);
    await expect(screen.findByText(UNAVAILABLE)).resolves.toBeTruthy();
    const release = gate();
    view.rerender(<CheckoutPageClient {...at(OTHER_FUND)} />);
    await waitFor(() => expect(configReadsFor(OTHER_FUND)).toHaveLength(1));
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(screen.queryByText(NOT_CHARGED)).toBeNull();
    release();
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
  });

  it("leaving a gift while its held payment is read: the next gift says its own words", async () => {
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    heldFor(OTHER_FUND);
    const release = gate();
    const view = render(<CheckoutPageClient {...at(OTHER_FUND)} />);
    await waitFor(() => expect(configReadsFor(OTHER_FUND)).toHaveLength(1));
    view.rerender(<CheckoutPageClient {...at(FUND)} />);

    try {
      await expect(screen.findByText(UNAVAILABLE)).resolves.toBeTruthy();
    } finally {
      release();
    }
  });

  it("leaving a gift whose thank-you is shown: the next gift shows its own form", async () => {
    heldFor(OTHER_FUND);
    stripe.intents.set(SECRET, { status: "succeeded" });
    const view = render(<CheckoutPageClient {...at(OTHER_FUND)} />);
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
    view.rerender(<CheckoutPageClient {...at(FUND)} />);
    await expect(screen.findByLabelText("Email")).resolves.toBeTruthy();
    expect(screen.queryByText("Your gift was received.")).toBeNull();
  });
});

describe("AL-2681 bounded addition R3: a cancelled payment is cancelled everywhere it is read", () => {
  it("a payment cancelled before it is confirmed reads as cancelled, and its key and the tab's payment end", async () => {
    stripe.intents.set(SECRET, { status: "canceled" });
    stripe.outcomes = ["lost"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await expect(screen.findByText(PAYMENT_CANCELLED)).resolves.toBeTruthy();
    expect(screen.queryByText(/We lost the connection/)).toBeNull();
    const [attempt] = donates();
    assert.isDefined(attempt);
    expect(keysHeld()).not.toContain(attempt.body.key);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
  });

  it("a replayed payment on the earlier account that is cancelled reads as cancelled, and its key and the tab's payment end", async () => {
    stripe.outcomes = ["lost"];
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(/We lost the connection/);
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    stripe.intents.set(SECRET, { status: "canceled" });
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_2",
        wayBackHost: null,
      },
    };
    donateAnswers = [created(SECRET, "acct_1")];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await expect(screen.findByText(PAYMENT_CANCELLED)).resolves.toBeTruthy();
    expect(screen.queryByText(ACCOUNT_CHANGED)).toBeNull();
    const [attempt] = donates();
    assert.isDefined(attempt);
    expect(keysHeld()).not.toContain(attempt.body.key);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
  });

  it("a reload during a suspension of a cancelled payment: the sentence does not offer to start the gift again where no form is shown", async () => {
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "k-held",
        intakeId: "i-1",
        clientSecret: SECRET,
        account: "acct_1",
        publishableKey: "pk_test_1",
        target: { kind: "fund", id: FUND },
      }),
    );
    stripe.intents.set(SECRET, { status: "canceled" });
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText(
        "This payment was cancelled, so your card wasn't charged. Giving here is unavailable right now.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/start the gift again/)).toBeNull();
    expect(screen.queryByLabelText("Email")).toBeNull();
  });
});

const ALREADY_RECEIVED =
  "A gift with these details was already received, so nothing was charged this time. Choose Give again to make another gift.";

describe("AL-2681 first real runs N1: the card fields are open on every load", () => {
  it("the page tells the element to show the card fields open, never leaving it to the provider", async () => {
    render(<CheckoutPageClient {...props()} />);
    await screen.findByTestId("payment-element");
    expect(stripe.paymentElementOptions.at(-1)).toMatchObject({
      layout: { type: "tabs", defaultCollapsed: false },
    });
  });
});

describe("AL-2681 first real runs N2: the same gift re-sends its key until Give again, and never charges again", () => {
  async function receivedInFirstTab() {
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText("Your gift was received.");
    const entry14 = donates()[0];
    assert.isDefined(entry14);
    const key = String(entry14.body.key);

    return { first, key };
  }

  it("after a gift is received, the same gift in another tab re-sends its key; Core says complete; nothing is confirmed; the page says a gift with these details was already received", async () => {
    const { first, key } = await receivedInFirstTab();
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    completedKeys.add(key);
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await expect(screen.findByText(ALREADY_RECEIVED)).resolves.toBeTruthy();
    expect(screen.queryByText("Your gift was received.")).toBeNull();
    expect(donates()).toHaveLength(2);
    const entry15 = donates()[1];
    assert.isDefined(entry15);
    expect(entry15.body.key).toBe(key);
    expect(stripe.confirms).toHaveLength(1);
  });

  it("after a gift is received, the same gift in another tab re-sends its key; a replay of the paid payment is refused by Stripe; the page says already received, and nothing more is charged", async () => {
    donateAnswers = [created(SECRET), created(SECRET)];
    const { first, key } = await receivedInFirstTab();
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await expect(screen.findByText(ALREADY_RECEIVED)).resolves.toBeTruthy();
    const entry16 = donates()[1];
    assert.isDefined(entry16);
    expect(entry16.body.key).toBe(key);
    expect([...stripe.intents.keys()]).toEqual([SECRET]);
  });

  it("Give again is the one way to a new gift: it forgets the key, and the next Give sends a new key and is charged once", async () => {
    const { first, key } = await receivedInFirstTab();
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    completedKeys.add(key);
    donateAnswers = [created("pi_2_secret_def")];
    render(<CheckoutPageClient {...props()} challenge={ObservedChallenge} />);
    await fillAndGive();
    await screen.findByText(ALREADY_RECEIVED);
    fireEvent.click(screen.getByRole("button", { name: "Give again" }));
    await waitFor(() =>
      expect(resetSignals.mock.calls.length).toBeGreaterThan(0),
    );
    expect(resetSignals).toHaveBeenCalledWith(1);
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText("Your gift was received.");
    expect(donates()).toHaveLength(3);
    const entry17 = donates()[2];
    assert.isDefined(entry17);
    expect(entry17.body.key).not.toBe(key);
    expect(stripe.confirms.at(-1)?.clientSecret).toBe("pi_2_secret_def");
  });

  it("the tab that paid keeps the gift's key, also across a reload, until Give again", async () => {
    const { first, key } = await receivedInFirstTab();
    const held = storedGiftKeys;
    expect(held()).toContain(key);
    first.unmount();
    render(<CheckoutPageClient {...props()} />);
    await screen.findByText("Your gift was received.");
    expect(held()).toContain(key);
    fireEvent.click(screen.getByRole("button", { name: "Give again" }));
    await waitFor(() => expect(held()).not.toContain(key));
  });
});

describe("AL-2681: checkout feedback after Give", () => {
  it("reveals each new in-form alert without moving focus or scrolling during edits", async () => {
    await withScroll(async (scrolled) => {
      stripe.outcomes = ["decline", "decline"];
      const view = render(<CheckoutPageClient {...props()} />);
      await fill();
      expect(scrolled).not.toHaveBeenCalled();

      const give = giveButton();
      give.focus();
      fireEvent.click(give);
      const alert = await alerted();
      await waitFor(() =>
        expect(scrolled).toHaveBeenCalledExactlyOnceWith({ block: "nearest" }),
      );
      expect(scrolled.mock.contexts[0]).toBe(alert);
      expect(document.activeElement).toBe(give);

      fireEvent.click(give);
      await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(2));
      expect(scrolled.mock.contexts[1]).toBe(alert);
      typeInto(screen.getByLabelText("First name"), "Grace");
      view.rerender(<CheckoutPageClient {...props()} />);
      expect(scrolled).toHaveBeenCalledTimes(2);
    });
  });

  it("the thank-you that replaces the form takes focus and is scrolled to the top of the view, and nothing of the form stays above it", async () => {
    await withScroll(async (scrolled) => {
      render(<CheckoutPageClient {...props()} />);
      await fillAndGive();

      const status = (
        await screen.findByText("Your gift was received.")
      ).closest('[role="status"]');

      expect(status).not.toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(status));
      expect(scrolled).toHaveBeenCalledWith({ block: "start" });
      expect(scrolled.mock.contexts.at(-1)).toBe(status);
      expect(screen.queryByLabelText("Amount (USD)")).toBeNull();
      expect(screen.queryByText(/card processing fee/)).toBeNull();
    });
  });

  it("the thank-you a reload shows does the same", async () => {
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText("Your gift was received.");
    first.unmount();
    await withScroll(async (scrolled) => {
      render(<CheckoutPageClient {...props()} />);

      const status = (
        await screen.findByText("Your gift was received.")
      ).closest('[role="status"]');

      await waitFor(() => expect(document.activeElement).toBe(status));
      expect(scrolled).toHaveBeenCalledWith({ block: "start" });
    });
  });
});

describe("AL-2681 part C item 48: the donor sees who receives the gift before paying", () => {
  const WORKER = "44444444-4444-4444-8444-444444444444";

  const workerLink = {
    target: { kind: "missionary" as const, id: WORKER },
    amountCents: 2500,
    monthly: false,
    coverFees: false,
    sourceSiteId: null,
    returnUrl: null,
  };

  const answer = (recipientName: unknown) => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: null,
        recipientName,
      },
    };
  };

  it("the name the server admitted is shown above the amount and the Give button, before anything is asked of the intake", async () => {
    answer("Field Team North");
    render(<CheckoutPageClient {...props({ link: workerLink })} />);
    const line = await screen.findByText("Your gift goes to Field Team North.");
    await screen.findByTestId("payment-element");
    expect(
      line.compareDocumentPosition(screen.getByLabelText("Amount (USD)")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      line.compareDocumentPosition(giveButton()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(donates()).toEqual([]);
  });

  it("with no name to show, a worker's link says a missionary and a fund's link says a fund, and names no one", async () => {
    answer(null);

    const first = render(
      <CheckoutPageClient {...props({ link: workerLink })} />,
    );

    await expect(
      screen.findByText("Your gift goes to a missionary of this ministry."),
    ).resolves.toBeTruthy();
    first.unmount();
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText("Your gift goes to a fund of this ministry."),
    ).resolves.toBeTruthy();
  });

  it("an answer without a name says the general line", async () => {
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText("Your gift goes to a fund of this ministry."),
    ).resolves.toBeTruthy();
  });

  it("while the config read is pending or refused, no recipient is named", async () => {
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(<CheckoutPageClient {...props({ link: workerLink })} />);
    await screen.findByText(
      "Giving here is unavailable right now. Nothing was charged.",
    );
    expect(screen.queryByText(/^Your gift goes to/)).toBeNull();
  });
});

describe("AL-2681 part C item 52: the cautious sentence only where a payment may exist", () => {
  const NOT_STARTED = CHECKOUT_WORDS.challenge;
  const notStarted = { status: 400, body: { error: "challenge_failed" } };

  it("this tab's own Give did not start; Give again with the same details does not start either: it says so again, never 'could not confirm'", async () => {
    const refresh = Promise.withResolvers<() => void>();
    turnstile.onRefresh = refresh.resolve;
    donateAnswers = [notStarted, notStarted];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    expect((await alerted()).textContent).toBe(NOT_STARTED);
    const deliverChallenge = await refresh.promise;
    await waitFor(() => expect(inert(giveButton())).toBe(false));
    await act(async () => deliverChallenge());
    fireEvent.click(giveButton());
    await waitFor(() => expect(donates()).toHaveLength(2));
    const entry18 = donates()[1];
    assert.isDefined(entry18);
    const entry19 = donates()[0];
    assert.isDefined(entry19);
    expect(entry18.body.key).toBe(entry19.body.key);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(NOT_STARTED),
    );
    expect(screen.queryByText(UNCONFIRMED_ONLY)).toBeNull();
  });

  it("this tab's own Give did not start, and Give again has no challenge token: the security check sentence, never 'could not confirm'", async () => {
    donateAnswers = [notStarted];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    turnstile.withhold = true;
    await screen.findByText(NOT_STARTED);
    await waitFor(() => expect(turnstile.resets).toBe(1));
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await expect(
      screen.findByText(
        "We couldn't finish our quick security check. Your card wasn't charged. Please try again.",
      ),
    ).resolves.toBeTruthy();
    expect(donates()).toHaveLength(1);
  });

  it("a second tab holds the gift's key, but no payment was ever handed out for it: a refusal keeps its own sentence", async () => {
    donateAnswers = [notStarted, notStarted];
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(NOT_STARTED);
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await waitFor(() => expect(donates()).toHaveLength(2));
    const entry20 = donates()[1];
    assert.isDefined(entry20);
    const entry21 = donates()[0];
    assert.isDefined(entry21);
    expect(entry20.body.key).toBe(entry21.body.key);
    expect((await alerted()).textContent).toBe(NOT_STARTED);
  });

  it("a 401 for a key no payment was handed out for: the usual sign-in sentence, with the guest way", async () => {
    donateAnswers = [
      notStarted,
      { status: 401, body: { error: "sign_in_required" } },
    ];
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: "site-a.example.test",
      },
    };

    const signedIn = {
      surface: "donor_account" as const,
      signedInEmail: "dana@example.test",
    };

    const first = render(<CheckoutPageClient {...props(signedIn)} />);
    await giveIn(true);
    await screen.findByText(NOT_STARTED);
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    render(<CheckoutPageClient {...props(signedIn)} />);
    await giveIn(true);
    const alert = await alerted();
    expect(alert.textContent).toContain(
      "Your sign-in has ended. Your card wasn't charged. Sign in again to give from your account, or give as a guest.",
    );
    expect(within(alert).getByText("Give as a guest instead")).toBeTruthy();
  });

  it("the config read fails while this browser holds keys that no payment was handed out for: unavailable, nothing was charged", async () => {
    await plantOtherGiftKey();
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNAVAILABLE)).resolves.toBeTruthy();
    expect(screen.queryByText(UNCONFIRMED)).toBeNull();
  });
});

describe("AL-2681 part C item 56: the fee choice end to end, from the hand-off link to the box", () => {
  const { giftHandOffHref, readCheckoutLink } = checkoutTargets;

  const boxFor = async (search: Record<string, string>) => {
    const link = readCheckoutLink({ fund_id: FUND, amount: "25", ...search });
    const view = render(<CheckoutPageClient {...props({ link })} />);

    const checked = (
      await screen.findByRole("checkbox", { name: /card processing fee/ })
    ).getAttribute("aria-checked");

    view.unmount();

    return checked;
  };

  it("the hand-off's own link, read back by the checkout, ticks the box exactly when the donor had ticked it", async () => {
    for (const coverFees of [true, false]) {
      const url = new URL(
        giftHandOffHref({
          accountOrigin: "https://give.asymmetric.al",
          siteId: SITE,
          target: { kind: "fund", id: FUND },
          amountCents: 2500,
          monthly: false,
          coverFees,
          returnUrl: null,
        }),
      );

      await expect(boxFor(Object.fromEntries(url.searchParams))).resolves.toBe(
        String(coverFees),
      );
    }
  });

  it("a link with 0 leaves the box unchecked; a link that says nothing leaves it to the organization (AL-705)", async () => {
    await expect(boxFor({ coverFees: "0" })).resolves.toBe("false");
    await expect(boxFor({})).resolves.toBe("true");
    await expect(boxFor({ coverFees: "true" })).resolves.toBe("true");
  });

  it("the fee choice names an estimated cost and never promises that the full gift arrives (ADR-0118, AL-2988)", async () => {
    render(<CheckoutPageClient {...props()} />);

    const box = await screen.findByRole("checkbox", {
      name: "Add $1.06 for the card processing fee",
      description: "An estimate of what it costs to process your card payment.",
    });

    expect(
      screen.queryAllByRole("checkbox", {
        name: /\b(?:full|whole|entire|all|every)\b|100 ?%|\b(?:reach|arrive)/i,
      }),
    ).not.toContain(box);
  });
});

describe("the choice to give without a name travels with the gift (AL-2671)", () => {
  const ORIGIN = "https://give.asymmetric.al";
  const WEBSITE = "www.hope-mission.org";
  const box = () => screen.findByRole("checkbox", { name: /anonymously/i });

  const ticked = async () =>
    (await box()).getAttribute("aria-checked") === "true";

  const linkOf = (search: Record<string, string> = {}) =>
    checkoutTargets.readCheckoutLink({
      fund_id: FUND,
      amount: "25",
      sourceSiteId: SITE,
      ...search,
    });

  const onWebsite = (search?: Record<string, string>) =>
    props({
      accountOrigin: ORIGIN,
      siteId: SITE,
      websiteHost: WEBSITE,
      link: linkOf(search),
    });

  const onAccount = (search?: Record<string, string>) =>
    props({
      surface: "donor_account",
      signedInEmail: "dana@example.test",
      link: linkOf(search),
    });

  const settingAnswers = (nameStart: string) => {
    configAnswer = {
      ...configAnswer,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: WEBSITE,
        nameStart,
      },
    };
  };

  const hrefBy = async (name: string) =>
    new URL(hrefOf(await screen.findByRole("link", { name })), ORIGIN);

  const nextOf = (login: URL) =>
    new URL(login.searchParams.get("next") ?? "", ORIGIN);

  const signInHref = async () => {
    donateAnswers = [{ status: 401, body: { error: "sign_in_required" } }];
    await waitForEnabledGive();
    fireEvent.click(giveButton());

    return nextOf(await hrefBy("Sign in again"));
  };

  const carried = (url: URL) => url.searchParams.get("anonymous");

  it.each([
    [{ anonymous: "1" }, "show", true],
    [{ anonymous: "1" }, "hide", true],
    [{}, "show", false],
    [{}, "hide", true],
    [{ anonymous: "0" }, "hide", true],
    [{ anonymous: "true" }, "show", false],
  ])(
    "an address with %o and a setting of %s start the box at %s, and the donor can change it",
    async (search, nameStart, start) => {
      settingAnswers(nameStart);
      render(<CheckoutPageClient {...onAccount(search)} />);
      await expect(ticked()).resolves.toBe(start);
      fireEvent.click(await box());
      await expect(ticked()).resolves.toBe(!start);
      await waitForEnabledGive();
      fireEvent.click(giveButton());
      await waitFor(() => expect(donates()).toHaveLength(1));
      expect(donates()[0]?.body).toMatchObject({ isAnonymous: !start });
    },
  );

  it("'Give signed in' and its way back follow the box on the website", async () => {
    render(<CheckoutPageClient {...onWebsite()} />);

    const both = async () => {
      const handOff = await hrefBy("Give signed in");

      return [
        carried(handOff),
        carried(new URL(handOff.searchParams.get("return") ?? "")),
      ];
    };

    await box();
    await expect(both()).resolves.toEqual([null, null]);
    fireEvent.click(await box());
    await expect(both()).resolves.toEqual(["1", "1"]);
    fireEvent.click(await box());
    await expect(both()).resolves.toEqual([null, null]);
  });

  it.each([
    ["show", {}, null, "1"],
    ["show", { anonymous: "1" }, "1", null],
    ["hide", {}, "1", null],
    ["unread", {}, "1", null],
  ])(
    "with a setting of %s and an address with %o, 'Give as a guest instead' carries %s, and %s after a click on the box",
    async (nameStart, search, before, after) => {
      settingAnswers(nameStart);
      render(<CheckoutPageClient {...onAccount(search)} />);
      await box();
      expect(carried(await hrefBy("Give as a guest instead"))).toBe(before);
      fireEvent.click(await box());
      expect(carried(await hrefBy("Give as a guest instead"))).toBe(after);
    },
  );

  it.each([
    ["show", null],
    ["hide", "1"],
  ])(
    "with a setting of %s, 'Sign in again' leads back to a checkout with %s",
    async (nameStart, value) => {
      settingAnswers(nameStart);
      render(<CheckoutPageClient {...onAccount()} />);
      await box();
      expect(carried(await signInHref())).toBe(value);
    },
  );

  it("'Sign in again' follows a box the donor ticked", async () => {
    settingAnswers("show");
    render(<CheckoutPageClient {...onAccount()} />);
    fireEvent.click(await box());
    expect(carried(await signInHref())).toBe("1");
  });

  it("signed out on Core, the sign-in link keeps what the hand-off carried", async () => {
    const name = "Sign in to give from your account";

    for (const [search, value] of [
      [{ anonymous: "1" }, "1"],
      [{}, null],
    ] as const) {
      const view = render(
        <CheckoutPageClient
          {...props({ surface: "donor_account", link: linkOf(search) })}
        />,
      );

      expect(carried(nextOf(await hrefBy(name)))).toBe(value);
      view.unmount();
    }
  });

  it("a giver without a donor account here takes the choice along to the website", async () => {
    configAnswer = {
      status: 403,
      body: { error: "no_donor_account", guestGivingHost: WEBSITE },
    };
    render(<CheckoutPageClient {...onAccount({ anonymous: "1" })} />);
    expect(carried(await hrefBy(`Give as a guest on ${WEBSITE}`))).toBe("1");
  });

  it("goes from the website to the account and back to the website as the donor left it", async () => {
    const read = (url: URL) => Object.fromEntries(url.searchParams);
    const first = render(<CheckoutPageClient {...onWebsite()} />);
    fireEvent.click(await box());
    const handOff = await hrefBy("Give signed in");
    first.unmount();

    settingAnswers("show");
    const second = render(<CheckoutPageClient {...onAccount(read(handOff))} />);
    await expect(ticked()).resolves.toBe(true);
    const guest = await hrefBy("Give as a guest instead");
    second.unmount();

    render(<CheckoutPageClient {...onWebsite(read(guest))} />);
    await expect(ticked()).resolves.toBe(true);
  });

  it("the page's own address follows the box, for a reload and for a payment that comes back", async () => {
    const start = `?fund_id=${FUND}&amount=25.00&coverFees=0`;
    window.history.replaceState({}, "", `/checkout${start}`);
    render(<CheckoutPageClient {...onWebsite()} />);
    await box();
    expect(window.location.search).toBe(start);
    fireEvent.click(await box());
    await waitFor(() =>
      expect(window.location.search).toBe(`${start}&anonymous=1`),
    );
    fireEvent.click(await box());
    await waitFor(() => expect(window.location.search).toBe(start));

    fireEvent.click(await box());
    stripe.outcomes = ["decline"];
    await fillAndGive();
    await screen.findByText(/Your card was declined/);
    const [confirmed] = stripe.confirms;
    assert.isDefined(confirmed);
    const back = new URL(String(confirmed.confirmParams.return_url));
    expect(carried(back)).toBe("1");
    await expect(ticked()).resolves.toBe(true);
  });

  const returnToAnonymousPayment = async (arrival: string) => {
    window.history.replaceState({}, "", `/checkout?fund_id=${FUND}&amount=25`);
    stripe.outcomes = ["processing"];
    paymentAnswers = ["pending"];
    const first = render(<CheckoutPageClient {...onWebsite()} />);
    fireEvent.click(await box());
    await fillAndGive();
    await screen.findByText(CHECKOUT_WORDS.pending);
    expect(donates()[0]?.body.isAnonymous).toBe(true);
    const [confirmation] = stripe.confirms;
    assert.isDefined(confirmation);
    const back = new URL(String(confirmation.confirmParams.return_url));
    expect(back.searchParams.get("anonymous")).toBe("1");
    first.unmount();
    newPage();

    if (arrival !== "reload") {
      back.searchParams.set("payment_intent_client_secret", SECRET);
      back.searchParams.set("redirect_status", "succeeded");
      window.history.replaceState({}, "", back);
    }

    const unmatched = arrival === "unmatched bank return";

    if (unmatched) {
      window.sessionStorage.clear();
    }

    const reads = paymentReads.length;

    const search = Object.fromEntries(
      new URL(window.location.href).searchParams,
    );

    render(<CheckoutPageClient {...onWebsite(search)} />);
    await screen.findByText(
      unmatched ? CHECKOUT_WORDS.unmatchedPayment : CHECKOUT_WORDS.pending,
    );
    expect(window.location.search).toContain("anonymous=1");
    expect(window.location.search).not.toContain(SECRET);
    expect(screen.queryByText(CHECKOUT_WORDS.received)).toBeNull();

    expect(donates()).toHaveLength(1);
    expect(stripe.confirms).toHaveLength(1);

    return reads;
  };

  it.each(["reload", "bank return"])(
    "keeps the anonymous choice with an open payment after a %s",
    async (arrival) => {
      const reads = await returnToAnonymousPayment(arrival);
      await waitFor(() => expect(paymentReads.length).toBeGreaterThan(reads));
      expect(paymentReads.at(-1)).toEqual(paymentReads[0]);
      expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    },
  );

  it("keeps the anonymous choice with an open payment when starting a new gift after an unmatched bank return", async () => {
    const reads = await returnToAnonymousPayment("unmatched bank return");
    expect(paymentReads).toHaveLength(reads);
    fireEvent.click(screen.getByRole("button", { name: "Start a new gift" }));
    await expect(ticked()).resolves.toBe(true);
    expect(window.location.search).toContain("anonymous=1");
    expect(donates()).toHaveLength(1);
    expect(stripe.confirms).toHaveLength(1);
  });

  it("a tick that only comes from the setting is not written into the page's address", async () => {
    settingAnswers("hide");
    window.history.replaceState({}, "", `/checkout?fund_id=${FUND}`);
    render(<CheckoutPageClient {...onAccount()} />);
    await expect(ticked()).resolves.toBe(true);
    expect(window.location.search).toBe(`?fund_id=${FUND}`);
  });

  describe.each([
    ["a guest on the website", onWebsite, "/api/donate?cadence=monthly"],
    ["a signed-in donor on the account", onAccount, "/api/donate/recurring"],
  ])("a monthly gift of %s", (_who, client, route) => {
    const monthlyLink = `/checkout?fund_id=${FUND}&amount=25.00&frequency=monthly&coverFees=0`;

    const visit = (path: string) => {
      window.history.replaceState({}, "", path);

      return render(
        <CheckoutPageClient
          {...client(Object.fromEntries(new URL(path, ORIGIN).searchParams))}
        />,
      );
    };

    const sent = () =>
      calls
        .filter(({ url }) => url.startsWith("/api/donate"))
        .map(({ body }) => requestBody.parse(body.monthlyGift ?? body))
        .map(({ isAnonymous }) => isAnonymous);

    const give = async () => {
      await screen.findByTestId("payment-element");

      const button = await screen.findByRole("button", {
        name: "Give $25.00 monthly",
      });

      if (client === onWebsite) {
        for (const [label, value] of [
          ["Email", "gail@example.test"],
          ["First name", "Gail"],
          ["Last name", "Guest"],
        ] as const) {
          fireEvent.change(screen.getByLabelText(label), { target: { value } });
        }
      }

      await waitFor(() => expect(inert(button)).toBe(false));
      const before = sent().length;
      fireEvent.click(button);
      await waitFor(() => expect(sent()).toHaveLength(before + 1));
    };

    beforeEach(() => {
      settingAnswers("show");
      configAnswer.headers = { "X-Asym-Monthly-Start": "2027-04-30" };
      donateAnswers = [{ status: 503, body: {} }];
    });

    it.each([
      ["&anonymous=1", true],
      ["", false],
    ])("follows a link with '%s'", async (search, start) => {
      visit(`${monthlyLink}${search}`);
      await expect(ticked()).resolves.toBe(start);
      await give();
      expect(sent()).toEqual([start]);
      expect(calls.at(-1)?.url).toBe(route);
    });

    it("keeps a click through a reload", async () => {
      const first = visit(monthlyLink);
      fireEvent.click(await box());
      await waitFor(() =>
        expect(window.location.search).toContain("&anonymous=1"),
      );
      first.unmount();
      newPage();

      visit(`${window.location.pathname}${window.location.search}`);
      await expect(ticked()).resolves.toBe(true);
      await give();
      expect(sent()).toEqual([true]);
    });
  });

  it("a monthly gift keeps a click through a new sign-in, up to the request", async () => {
    settingAnswers("show");
    configAnswer.headers = { "X-Asym-Monthly-Start": "2027-04-30" };
    donateAnswers = [{ status: 401, body: { error: "sign_in_required" } }];

    const give = async () => {
      const button = await screen.findByRole("button", {
        name: "Give $26.06 monthly",
      });

      await waitFor(() => expect(inert(button)).toBe(false));
      fireEvent.click(button);
    };

    const first = render(
      <CheckoutPageClient {...onAccount({ frequency: "monthly" })} />,
    );

    fireEvent.click(await box());
    await give();
    const next = nextOf(await hrefBy("Sign in again"));
    expect(next.searchParams.get("frequency")).toBe("monthly");
    first.unmount();
    newPage();

    render(
      <CheckoutPageClient
        {...onAccount(Object.fromEntries(next.searchParams))}
      />,
    );
    await expect(ticked()).resolves.toBe(true);
    await give();

    const sent = () =>
      calls.filter(({ url }) => url === "/api/donate/recurring");

    await waitFor(() => expect(sent()).toHaveLength(2));

    for (const { body } of sent()) {
      expect(body).toMatchObject({
        isAnonymous: true,
        coverFees: true,
        cardRateBps: 290,
      });
    }
  });

  it("'Give again' starts from the address again", async () => {
    settingAnswers("show");
    render(<CheckoutPageClient {...onAccount({ anonymous: "1" })} />);
    fireEvent.click(await box());
    await waitForEnabledGive();
    fireEvent.click(giveButton());

    const read = await firstPaymentRead();

    expect(donates()).toHaveLength(1);
    expect(read).toMatchObject({
      key: donates()[0]?.body.key,
      monthly: false,
    });
    await screen.findByText("Your gift was received.");
    fireEvent.click(screen.getByRole("button", { name: "Give again" }));
    await expect(ticked()).resolves.toBe(true);
  });
});

describe("AL-705: the page says what goes to the project and what is the card processing fee", () => {
  const WORKER = "44444444-4444-4444-8444-444444444444";
  const START = { "X-Asym-Monthly-Start": "2027-04-30" };

  const linkFor = (over: Partial<CheckoutLink> = {}): CheckoutLink => ({
    target: { kind: "fund", id: FUND },
    amountCents: 10_000,
    monthly: false,
    coverFees: false,
    sourceSiteId: null,
    returnUrl: null,
    ...over,
  });

  const named = (recipientName: string | null) => {
    configAnswer = {
      status: 200,
      headers: START,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: null,
        recipientName,
      },
    };
  };

  const list = () => screen.queryByRole("list", { name: "Your payment" });

  const rows = () => {
    const lines = list();
    assert.isNotNull(lines);

    return within(lines)
      .getAllByRole("listitem")
      .map((line) =>
        [...line.children].map((part) => part.textContent).join(" | "),
      );
  };

  const box = () =>
    screen.getByRole("checkbox", { name: /card processing fee$/ });

  const give = () => screen.getByRole("button", { name: /^Give/ });

  const timesSaid = (text: string) =>
    [...document.querySelectorAll('[aria-live="polite"], [role="status"]')]
      .map((region) => region.textContent)
      .join("\n")
      .split(text).length - 1;

  const pause = (milliseconds: number) =>
    act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
      });
    });

  const announcementsSettle = () => pause(600);

  const heard = () => {
    const said: string[] = [];

    const observer = new MutationObserver((changes) => {
      for (const { target } of changes) {
        const region = (
          target instanceof Element ? target : target.parentElement
        )?.closest('[aria-live="polite"]');

        if (region?.textContent) {
          said.push(region.textContent);
        }
      }
    });

    observer.observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    onTestFinished(() => observer.disconnect());

    return said;
  };

  const paid = (amountCents: unknown): Answer => ({
    status: 200,
    body: {
      intakeId: "i-1",
      clientSecret: SECRET,
      connectedAccountId: "acct_1",
      anchorDate: START["X-Asym-Monthly-Start"],
      amountCents,
    },
  });

  const fillIn = async () => {
    typeInto(await screen.findByLabelText("Email"), "gail@example.test");
    typeInto(screen.getByLabelText("First name"), "Gail");
    typeInto(screen.getByLabelText("Last name"), "Guest");
    await waitFor(() => expect(give()).toHaveProperty("disabled", false));
  };

  const giveNow = async (name: string) => {
    fireEvent.click(await screen.findByRole("button", { name }));
  };

  const open = async (over: Partial<CheckoutLink> = {}) => {
    render(<CheckoutPageClient {...props({ link: linkFor(over) })} />);
    await screen.findByTestId("payment-element");
  };

  it("lists the gift, the fee and the total of a single gift, and charges that total", async () => {
    named("Clean Water Project");
    await open();

    expect(rows()).toEqual([
      "Gift to Clean Water Project | $100.00",
      "Total | $100.00",
    ]);
    expect(give().textContent).toBe("Give $100.00");

    fireEvent.click(box());

    expect(rows()).toEqual([
      "Gift to Clean Water Project | $100.00",
      "Card processing fee | $3.30",
      "Total | $103.30",
    ]);
    expect(give().textContent).toBe("Give $103.30");
    expect(stripe.elementsOptions.at(-1)).toMatchObject({ amount: 10_330 });

    await fillAndGive();
    await screen.findByText("Your gift was received.");
    expect(donates()[0]?.body).toMatchObject({
      lines: [{ fundId: FUND, amountCents: 10_000 }],
      coverFees: true,
    });
    expect(list()).toBeNull();
  });

  it("stands just above the Give button", async () => {
    named("Clean Water Project");
    await open();
    const lines = list();
    assert.isNotNull(lines);

    expect(
      lines.compareDocumentPosition(give()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", { name: /anonymously/i })
        .compareDocumentPosition(lines) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("says 'each month' once, at the total of a monthly gift", async () => {
    named("Clean Water Project");
    await open({ monthly: true, coverFees: true });

    expect(rows()).toEqual([
      "Gift to Clean Water Project | $100.00",
      "Card processing fee | $3.30",
      "Total each month | $103.30",
    ]);
    expect(give().textContent).toBe("Give $103.30 monthly");

    fireEvent.click(box());

    expect(rows()).toEqual([
      "Gift to Clean Water Project | $100.00",
      "Total each month | $100.00",
    ]);
    expect(give().textContent).toBe("Give $100.00 monthly");
  });

  it.each([
    ["fund", FUND, "Gift to a fund of this ministry"],
    ["missionary", WORKER, "Gift to a missionary of this ministry"],
  ] as const)(
    "names no one when the server gave no name for a %s",
    async (kind, id, words) => {
      named(null);
      await open({ target: { kind, id } });

      expect(rows()[0]).toBe(`${words} | $100.00`);
    },
  );

  it("shows a long name in full", async () => {
    const name = `${"Clean Water and Community Health ".repeat(6)}Project`;
    named(name);
    await open();

    expect(rows()[0]).toBe(`Gift to ${name} | $100.00`);
  });

  it.each([
    ["the smallest without the fee", "0.50", false, "$0.50", null, "$0.50"],
    ["the smallest with the fee", "0.19", true, "$0.19", "$0.31", "$0.50"],
    [
      "the largest without the fee",
      "999999.99",
      false,
      "$999,999.99",
      null,
      "$999,999.99",
    ],
    [
      "the largest with the fee",
      "970999.69",
      true,
      "$970,999.69",
      "$29,000.30",
      "$999,999.99",
    ],
  ])(
    "adds up at a limit: %s",
    async (_limit, typed, coverFees, gift, fee, total) => {
      named("Clean Water Project");
      await open({ coverFees });
      typeInto(screen.getByLabelText("Amount (USD)"), typed);

      expect(rows()).toEqual([
        `Gift to Clean Water Project | ${gift}`,
        ...(fee === null ? [] : [`Card processing fee | ${fee}`]),
        `Total | ${total}`,
      ]);
      expect(give().textContent).toBe(`Give ${total}`);
    },
  );

  it.each([
    ["no amount", "", false],
    ["words", "ten", false],
    ["an amount below the limit", "0.49", false],
    ["an amount above the limit", "1000000", false],
    ["an amount the fee takes above the limit", "970999.70", true],
  ])("shows no list and no fee amount for %s", async (_what, typed, cover) => {
    named("Clean Water Project");
    await open({ coverFees: cover });
    typeInto(screen.getByLabelText("Amount (USD)"), typed);

    expect(list()).toBeNull();
    expect(give().textContent).toBe("Give");
    expect(
      screen.getByRole("checkbox", {
        name: "Add the card processing fee",
        description:
          "An estimate of what it costs to process your card payment.",
      }),
    ).toBeTruthy();
  });

  it("keeps the fee in the box's own words at the amount typed", async () => {
    named("Clean Water Project");
    await open();
    expect(
      screen.getByRole("checkbox", {
        name: "Add $3.30 for the card processing fee",
      }),
    ).toBeTruthy();

    typeInto(screen.getByLabelText("Amount (USD)"), "5");

    expect(
      screen.getByRole("checkbox", {
        name: "Add $0.46 for the card processing fee",
      }),
    ).toBeTruthy();
    expect(screen.queryByText(/2\.9|30 ?¢|%/)).toBeNull();
  });

  describe.each([
    ["a single gift", false, "", ""],
    ["a monthly gift", true, " monthly", " each month"],
  ])("the total of %s", (_gift, monthly, often, spokenOften) => {
    it("is said once when the box changes, and nothing moves", async () => {
      named("Clean Water Project");
      await open({ monthly });
      await announcementsSettle();
      expect(timesSaid("$100.00")).toBe(0);
      const said = heard();
      await withScroll(async (scrolled) => {
        const choice = box();
        choice.focus();
        fireEvent.click(choice);
        await announcementsSettle();

        expect(said).toEqual([`Total $103.30${spokenOften}`]);
        expect(timesSaid("$103.30")).toBe(1);
        expect(document.activeElement).toBe(choice);
        expect(scrolled).not.toHaveBeenCalled();
      });
    });

    it("is said once when another amount has been typed", async () => {
      named("Clean Water Project");
      await open({ monthly, coverFees: true });
      await announcementsSettle();
      const said = heard();

      for (const value of ["", "2", "25", "250"]) {
        fireEvent.change(screen.getByLabelText("Amount (USD)"), {
          target: { value },
        });
        await pause(60);
      }

      await announcementsSettle();

      expect(give().textContent).toBe(`Give $257.78${often}`);
      expect(said).toEqual([`Total $257.78${spokenOften}`]);
      expect(timesSaid("$257.78")).toBe(1);
    });

    it("is never charged at another amount than the button's: a new payment of another amount isn't confirmed, and is asked about", async () => {
      named("Clean Water Project");
      await open({ monthly, coverFees: true });
      await announcementsSettle();
      const said = heard();
      donateAnswers = [paid(10_256)];
      await fillIn();
      await giveNow(`Give $103.30${often}`);

      expect((await alerted()).textContent).toBe(CHECKOUT_WORDS.earlierFee);
      expect(stripe.confirms).toHaveLength(0);
      expect(rows()).toEqual([
        "Gift to Clean Water Project | $100.00",
        "Card processing fee | $2.56",
        `Total${spokenOften} | $102.56`,
      ]);
      expect(stripe.elementsOptions.at(-1)).toMatchObject({ amount: 10_256 });
      await announcementsSettle();
      expect(said).toEqual([`Total $102.56${spokenOften}`]);
      expect(timesSaid("$102.56")).toBe(1);

      await giveNow(`Give $102.56${often}`);
      await screen.findByText(/^Your gift was received/);
      expect(stripe.confirms.map(({ clientSecret }) => clientSecret)).toEqual([
        SECRET,
      ]);
    });

    it("is never charged at another amount than the button's: a payment held in the tab isn't confirmed at another amount, and is asked about", async () => {
      named("Clean Water Project");
      stripe.outcomes = ["lost"];
      donateAnswers = [paid(10_330)];

      const first = render(
        <CheckoutPageClient
          {...props({ link: linkFor({ monthly, coverFees: true }) })}
        />,
      );

      await fillIn();
      await giveNow(`Give $103.30${often}`);
      await screen.findByText(/We lost the connection/);
      expect(stripe.confirms).toHaveLength(1);
      first.unmount();
      newPage();
      stripe.amounts.set(SECRET, 10_256);

      await open({ monthly, coverFees: true });
      await fillIn();
      await giveNow(`Give $103.30${often}`);

      expect((await alerted()).textContent).toBe(
        `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
      );
      expect(stripe.confirms).toHaveLength(1);
      expect(rows()[1]).toBe("Card processing fee | $2.56");

      await giveNow(`Give $102.56${often}`);
      await screen.findByText(/^Your gift was received/);
      expect(stripe.confirms).toHaveLength(2);
      expect(
        calls.filter(({ url }) => url.startsWith("/api/donate")),
      ).toHaveLength(1);
    });

    it.each([
      ["more, with no fee chosen", false, "$100.00", 10_330],
      ["less than the gift", true, "$103.30", 9900],
      ["the gift alone, with the fee chosen", true, "$103.30", 10_000],
      ["not said", true, "$103.30", null],
      ["no number", true, "$103.30", "10330"],
    ])(
      "confirms nothing and names no fee when the payment's amount is %s",
      async (_what, coverFees, shown, amountCents) => {
        named("Clean Water Project");
        await open({ monthly, coverFees });
        donateAnswers = [paid(amountCents)];
        await fillIn();
        await giveNow(`Give ${shown}${often}`);

        expect((await alerted()).textContent).toBe(
          CHECKOUT_WORDS.earlierUnconfirmed,
        );
        expect(stripe.confirms).toHaveLength(0);
        expect(give().textContent).toBe(`Give ${shown}${often}`);
      },
    );
  });

  it("goes back to today's fee when the donor changes the gift after being asked about an earlier one", async () => {
    named("Clean Water Project");
    await open({ coverFees: true });
    donateAnswers = [paid(10_256)];
    await fillIn();
    await giveNow("Give $103.30");
    await screen.findByRole("button", { name: "Give $102.56" });

    typeInto(screen.getByLabelText("Amount (USD)"), "200");
    expect(rows()[1]).toBe("Card processing fee | $6.28");
    expect(give().textContent).toBe("Give $206.28");
    expect(screen.queryByText(CHECKOUT_WORDS.earlierFee)).toBeNull();
  });

  it("keeps the authorization of a monthly gift readable, and not in a live region", async () => {
    named("Clean Water Project");
    await open({ monthly: true, coverFees: true });

    const authorization = screen.getByText(/\$103\.30.*month/, {
      selector: "form > p",
    });

    expect(authorization.closest("[aria-live], [role=status]")).toBeNull();
  });

  it.each([
    [
      "the box",
      async () => {
        typeInto(screen.getByLabelText("Amount (USD)"), "999999.99");
        await announcementsSettle();
        fireEvent.click(box());
      },
    ],
    [
      "the amount",
      async () => {
        typeInto(screen.getByLabelText("Amount (USD)"), "1000000");
      },
    ],
  ])(
    "says the limit once when %s takes the gift above it",
    async (_what, change) => {
      named("Clean Water Project");
      await open();
      await change();
      await announcementsSettle();

      expect(timesSaid("between $0.50 and $999,999.99")).toBe(1);
    },
  );
});

describe("AL-705: the organization decides whether donors pay the card processing fee", () => {
  const START = { "X-Asym-Monthly-Start": "2027-04-30" };
  const GIFT = "Gift to Clean Water Project";

  const decided = (
    cardFee: ReturnType<typeof feeSetting> | null | undefined,
  ) => {
    configAnswer = {
      status: 200,
      headers: START,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: null,
        recipientName: "Clean Water Project",
        cardFee,
      },
    };
  };

  const linkFor = (over: Partial<CheckoutLink> = {}): CheckoutLink => ({
    target: { kind: "fund", id: FUND },
    amountCents: 10_000,
    monthly: false,
    coverFees: null,
    sourceSiteId: null,
    returnUrl: null,
    ...over,
  });

  const box = () =>
    screen.queryByRole("checkbox", { name: /card processing fee$/ });

  const ticked = () => box()?.getAttribute("aria-checked") ?? "no box";

  const rows = () =>
    within(screen.getByRole("list", { name: "Your payment" }))
      .getAllByRole("listitem")
      .map((line) =>
        [...line.children].map((part) => part.textContent).join(" | "),
      );

  const open = async (
    over: Partial<CheckoutLink> = {},
    Page = CheckoutPageClient,
  ) => {
    const view = render(<Page {...props({ link: linkFor(over) })} />);
    await within(view.container).findByTestId("payment-element");
    const email = view.container.querySelector("input[type=email]");
    assert.isNotNull(email);
    fireEvent.change(email, { target: { value: "gail@example.test" } });

    return view;
  };

  const sent = () =>
    calls
      .filter(({ url }) => url.startsWith("/api/donate"))
      .map(({ body }) =>
        z
          .looseObject({
            key: z.string(),
            coverFees: z.boolean(),
            cardRateBps: z.number().optional(),
          })
          .parse(body.monthlyGift ?? body),
      );

  const giveNow = async (name: string) => {
    const button = await screen.findByRole("button", { name });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
  };

  const nextChallenge = () => {
    const { promise, resolve } = Promise.withResolvers<() => void>();
    turnstile.onRefresh = resolve;

    return async () => {
      const deliverChallenge = await promise;
      await act(async () => deliverChallenge());
    };
  };

  const feeChanged = (cardFee: ReturnType<typeof feeSetting> | null) => ({
    status: 409,
    body: { error: "fee_changed", cardFee },
  });

  const paid = (amountCents: number, monthly = false): Answer => ({
    status: 200,
    body: {
      intakeId: "i-1",
      clientSecret: SECRET,
      connectedAccountId: "acct_1",
      amountCents,
      ...(monthly && { anchorDate: "2027-04-30" }),
    },
  });

  it.each([
    ["Donors pay it unless they take it off", "optional_opt_out", null, "true"],
    ["Donors can add it", "optional_opt_in", null, "false"],
    ["Donors don't pay it", "off", null, "no box"],
    ["take it off, with a link without it", "optional_opt_out", false, "false"],
    ["can add it, with a link that has it", "optional_opt_in", true, "true"],
    ["don't pay it, with a link that has it", "off", true, "no box"],
  ])(
    "starts the box as the organization and the link say: %s",
    async (_answer, choice, coverFees, expected) => {
      decided(feeSetting(choice));
      await open({ coverFees });

      expect(ticked()).toBe(expected);
      expect(rows()).toEqual(
        expected === "true"
          ? [
              `${GIFT} | $100.00`,
              "Card processing fee | $3.30",
              "Total | $103.30",
            ]
          : [`${GIFT} | $100.00`, "Total | $100.00"],
      );
    },
  );

  it.each([
    ["the organization doesn't offer it", feeSetting("off")],
    ["the server didn't say", undefined],
    ["the server said something this page doesn't know", feeSetting("always")],
    ["the rate is out of range", feeSetting("optional_opt_out", 0)],
  ])(
    "takes the gift without a fee, and says nothing of one, when %s",
    async (_why, cardFee) => {
      decided(cardFee);
      donateAnswers = [paid(10_000)];
      await open({ coverFees: true });

      expect(document.body.textContent).not.toMatch(/processing/i);
      await giveNow("Give $100.00");
      await screen.findByText("Your gift was received.");
      expect(sent()[0]).toMatchObject({ coverFees: false });
      expect(sent()[0]).not.toHaveProperty("cardRateBps");
    },
  );

  it("shows no box and no fee before the choice is known", async () => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    configGate = promise;
    decided(feeSetting("optional_opt_out"));
    render(
      <CheckoutPageClient {...props({ link: linkFor({ coverFees: true }) })} />,
    );
    await screen.findByRole("status", { name: "Loading gift details" });

    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("list", { name: "Your payment" })).toBeNull();
    expect(
      screen.getByRole("status", { name: "Loading gift details" }).textContent,
    ).not.toMatch(/\$/);

    await act(async () => resolve(undefined));
    await screen.findByTestId("payment-element");
    expect(ticked()).toBe("true");
  });

  it("shows no box to someone who has yet to sign in, and leaves the choice open in the way back", async () => {
    configAnswer = { status: 401, body: { error: "session_required" } };
    render(
      <CheckoutPageClient
        {...props({ link: linkFor(), surface: "donor_account" })}
      />,
    );

    const next = new URL(
      hrefOf(await screen.findByRole("link", { name: /Sign in to give/ })),
      "https://core.example.test",
    ).searchParams.get("next");

    expect(box()).toBeNull();
    expect(next).toContain(FUND);
    expect(next).not.toContain("coverFees");
  });

  it.each([
    ["100", 220, "$2.56", "$102.56"],
    ["5", 220, "$0.42", "$5.42"],
    ["100", 290, "$3.30", "$103.30"],
    ["5", 290, "$0.46", "$5.46"],
    ["100", 500, "$5.58", "$105.58"],
  ])(
    "works out the fee on %s dollars at a card rate of %i basis points and sends the rate it showed",
    async (typed, rateBps, fee, total) => {
      decided(feeSetting("optional_opt_out", rateBps));
      donateAnswers = [paid(Math.round(Number(total.slice(1)) * 100))];
      await open();
      typeInto(screen.getByLabelText("Amount (USD)"), typed);

      expect(
        screen.getByRole("checkbox", {
          name: `Add ${fee} for the card processing fee`,
        }),
      ).toBeTruthy();
      expect(rows().slice(1)).toEqual([
        `Card processing fee | ${fee}`,
        `Total | ${total}`,
      ]);
      await giveNow(`Give ${total}`);
      await screen.findByText("Your gift was received.");
      expect(sent()).toMatchObject([{ coverFees: true, cardRateBps: rateBps }]);
    },
  );

  it("sends no rate when the donor takes the fee off", async () => {
    decided(feeSetting("optional_opt_out", 220));
    donateAnswers = [paid(10_000)];
    await open();
    const choice = box();
    assert.isNotNull(choice);
    fireEvent.click(choice);
    await giveNow("Give $100.00");
    await screen.findByText("Your gift was received.");
    expect(sent()[0]).toMatchObject({ coverFees: false });
    expect(sent()[0]).not.toHaveProperty("cardRateBps");
  });

  it.each([
    ["a single gift", false],
    ["a monthly gift", true],
  ])(
    "shows the new amount of %s when the rate changed in between, and waits for a second Give",
    async (_gift, monthly) => {
      const each = monthly ? " monthly" : "";
      decided(feeSetting("optional_opt_out"));
      donateAnswers = [
        feeChanged(feeSetting("optional_opt_in", 220)),
        paid(10_256, monthly),
      ];
      await open({ monthly });
      const card = screen.getByTestId("payment-element");
      const challengeArrives = nextChallenge();
      await giveNow(`Give $103.30${each}`);
      const notice = await alerted();

      expect(notice.textContent).toBe(CHECKOUT_WORDS.feeChanged);
      expect(stripe.confirms).toHaveLength(0);
      expect(ticked()).toBe("true");
      expect(rows()).toEqual([
        `${GIFT} | $100.00`,
        "Card processing fee | $2.56",
        `Total${monthly ? " each month" : ""} | $102.56`,
      ]);
      expect(stripe.elementsOptions.at(-1)).toMatchObject({ amount: 10_256 });
      expect(screen.getByTestId("payment-element")).toBe(card);
      expect(screen.getByLabelText("Email")).toHaveProperty(
        "value",
        "gail@example.test",
      );

      await challengeArrives();
      await giveNow(`Give $102.56${each}`);
      await screen.findByText("Your gift was received.");
      const [first, second] = sent();
      expect(first).toMatchObject({ coverFees: true, cardRateBps: 290 });
      expect(second).toMatchObject({
        key: first?.key,
        coverFees: true,
        cardRateBps: 220,
      });
      expect(stripe.confirms).toHaveLength(1);
    },
  );

  it.each([
    ["says it doesn't offer it", feeSetting("off")],
    ["gives no setting", null],
  ])(
    "takes the fee away when it isn't offered any more and the answer %s",
    async (_answer, cardFee) => {
      decided(feeSetting("optional_opt_out"));
      donateAnswers = [feeChanged(cardFee), paid(10_000)];
      await open({ coverFees: true });
      const challengeArrives = nextChallenge();
      await giveNow("Give $103.30");

      expect((await alerted()).textContent).toBe(CHECKOUT_WORDS.feeGone);
      expect(box()).toBeNull();
      expect(rows()).toEqual([`${GIFT} | $100.00`, "Total | $100.00"]);

      await challengeArrives();
      await giveNow("Give $100.00");
      await screen.findByText("Your gift was received.");
      expect(sent()[1]).toMatchObject({ coverFees: false });
      expect(sent()[1]).not.toHaveProperty("cardRateBps");
      expect(sent()[1]?.key).not.toBe(sent()[0]?.key);
      expect(stripe.confirms).toHaveLength(1);
    },
  );

  it.each([
    ["in the same tab", false],
    ["in another tab", true],
  ])(
    "shows the earlier total of a gift that may have gone through, %s, and sends that one again",
    async (_where, anotherTab) => {
      decided(feeSetting("optional_opt_out"));
      donateAnswers = [{ status: 502, body: {} }];
      const first = await open();
      await giveNow("Give $103.30");
      await alerted();
      first.unmount();
      newPage();

      if (anotherTab) {
        window.sessionStorage.clear();
      }

      decided(feeSetting("optional_opt_in", 220));
      donateAnswers = [paid(10_330)];
      await open({ coverFees: true });
      expect(rows()[1]).toBe("Card processing fee | $2.56");
      await giveNow("Give $102.56");

      expect((await alerted()).textContent).toBe(
        `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
      );
      expect(sent()).toHaveLength(1);
      expect(rows().slice(1)).toEqual([
        "Card processing fee | $3.30",
        "Total | $103.30",
      ]);

      await giveNow("Give $103.30");
      await screen.findByText(/received/);
      const [lost, again] = sent();
      expect(again).toMatchObject({ key: lost?.key, cardRateBps: 290 });
    },
  );

  const withoutTheRate = () => {
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < store.length; i += 1) {
        const name = store.key(i);
        assert.isNotNull(name);

        const { cardRateBps, ...record } = z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(store.getItem(name) ?? ""));

        assert.isDefined(cardRateBps);
        store.setItem(name, JSON.stringify(record));
      }
    }
  };

  it.each([
    ["with its rate, in the same tab", false, false],
    ["from before the choice existed, in the same tab", true, false],
    ["with its rate, in another tab", false, true],
    ["from before the choice existed, in another tab", true, true],
  ])(
    "confirms a payment only at its own amount after the rate changed: a payment %s",
    async (_what, older, anotherTab) => {
      decided(feeSetting("optional_opt_out"));
      stripe.outcomes = ["lost"];
      donateAnswers = [paid(10_330)];
      const first = await open();
      await giveNow("Give $103.30");
      await screen.findByText(/We lost the connection/);
      first.unmount();
      newPage();
      stripe.intents.set(SECRET, { status: "requires_action" });

      if (older) {
        withoutTheRate();
      }

      if (anotherTab) {
        window.sessionStorage.clear();
      }

      decided(feeSetting("optional_opt_out", 220));
      donateAnswers = [paid(10_330)];
      await open();
      await giveNow("Give $102.56");

      expect((await alerted()).textContent).toBe(
        `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
      );
      expect(sent()).toHaveLength(1);
      expect(stripe.confirms).toHaveLength(1);
      expect(rows().slice(1)).toEqual([
        "Card processing fee | $3.30",
        "Total | $103.30",
      ]);

      await giveNow("Give $103.30");
      await screen.findByText("Your gift was received.");
      expect(stripe.confirms.map(({ clientSecret }) => clientSecret)).toEqual([
        SECRET,
        SECRET,
      ]);
      expect(new Set(sent().map(({ key }) => key)).size).toBe(1);
    },
  );

  it("names no fee when a payment is higher than any card fee could make it", async () => {
    decided(feeSetting("optional_opt_out"));
    donateAnswers = [paid(10_559)];
    await open();
    await giveNow("Give $103.30");

    expect((await alerted()).textContent).toBe(
      CHECKOUT_WORDS.earlierUnconfirmed,
    );
    expect(stripe.confirms).toHaveLength(0);
    expect(rows()[1]).toBe("Card processing fee | $3.30");
  });

  describe.each([
    ["a single gift", false, "", ""],
    ["a monthly gift", true, " monthly", " each month"],
  ])(
    "one payment of %s, whatever the organization changes",
    (_gift, monthly, often, listed) => {
      const openAccount = async (Page = CheckoutPageClient) => {
        const account = props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
          link: linkFor({ monthly }),
        });

        const view = render(<Page {...account} />);
        await within(view.container).findByTestId("payment-element");

        return view;
      };

      describe("a newer rate read while the earlier payment is still open", () => {
        beforeEach(setupCheckoutSessionSignal);

        const readAgainAt220 = async (
          status: string,
          now: ReturnType<typeof feeSetting> | null = feeSetting(
            "optional_opt_out",
            220,
          ),
        ) => {
          decided(feeSetting("optional_opt_out"));
          stripe.outcomes = ["lost"];
          donateAnswers = [paid(10_330, monthly), paid(10_256, monthly)];
          await openAccount();
          await giveNow(`Give $103.30${often}`);
          await screen.findByText(/We lost the connection/);
          decided(now);
          stripe.intents.set(SECRET, { status });
          await giveNow(`Give $103.30${often}`);
        };

        it("asks for the new total once that payment is canceled", async () => {
          await readAgainAt220("canceled");
          await screen.findByRole("button", { name: `Give $102.56${often}` });
          expect(ticked()).toBe("true");
          expect(rows().slice(1)).toEqual([
            "Card processing fee | $2.56",
            `Total${listed} | $102.56`,
          ]);
          expect(stripe.confirms).toHaveLength(1);
          expect(sent()).toHaveLength(1);
        });

        it.each([
          [
            "the fee changed",
            feeSetting("optional_opt_out", 220),
            "$102.56",
            CHECKOUT_WORDS.feeChangedToo,
          ],
          [
            "the ministry stopped asking for it",
            feeSetting("off"),
            "$100.00",
            CHECKOUT_WORDS.feeGoneToo,
          ],
          [
            "the setting couldn't be read",
            null,
            "$100.00",
            CHECKOUT_WORDS.feeNotAdded,
          ],
          ["the fee stayed", feeSetting("optional_opt_out"), "$103.30", null],
        ])(
          "says with a canceled payment what became of the total: %s",
          async (_what, now, total, sentence) => {
            await readAgainAt220("canceled", now);

            const notice = await screen.findByText(
              CHECKOUT_WORDS.paymentCancelled,
              { exact: false },
            );

            await screen.findByRole("button", {
              name: `Give ${total}${often}`,
            });
            expect(notice.textContent).toBe(
              [CHECKOUT_WORDS.paymentCancelled, sentence]
                .filter(Boolean)
                .join(" "),
            );
          },
        );

        it("confirms that payment at the amount it was made for", async () => {
          await readAgainAt220("requires_action");
          await screen.findByText("Your gift was received.");
          expect(stripe.confirms).toHaveLength(2);
          expect(stripe.elementsOptions.at(-1)).toMatchObject({
            amount: 10_330,
          });
          expect(sent()).toHaveLength(1);
        });
      });

      describe.each(["guest", "signed-in"])("%s fee recovery", (mode) => {
        beforeEach(
          mode === "signed-in" ? setupCheckoutSessionSignal : () => undefined,
        );

        const openGift = () =>
          mode === "signed-in" ? openAccount() : open({ monthly });

        const loseConfirmation = async (
          before: string,
          amount: string | null,
          total: string,
          cents: number,
        ) => {
          decided(feeSetting(before));
          stripe.outcomes = ["lost"];
          donateAnswers = [paid(cents, monthly)];
          const first = await openGift();

          if (amount) {
            typeInto(screen.getByLabelText("Amount (USD)"), amount);
          }

          await giveNow(`Give ${total}${often}`);
          await screen.findByText(/We lost the connection/);
          const [lost] = sent();
          assert.isDefined(lost);
          first.unmount();
          window.sessionStorage.clear();
          newPage();
          completedKeys.add(lost.key);
          stripe.intents.set(SECRET, { status: "succeeded" });

          return lost;
        };

        const expectSamePayment = async (
          lost: Awaited<ReturnType<typeof loseConfirmation>>,
          original: string,
        ) => {
          await giveNow(`Give ${original}${often}`);
          await screen.findByText(CHECKOUT_WORDS.alreadyReceived);
          expect(sent()).toHaveLength(2);
          const retry = sent()[1];
          assert.isDefined(retry);
          const { challengeToken, ...originalGift } = lost;
          const { challengeToken: nextToken, ...retriedGift } = retry;

          expect(nextToken).not.toBe(challengeToken);
          expect(retriedGift).toEqual(originalGift);
          expect(stripe.confirms).toHaveLength(1);
        };

        it.each([
          ["optional_opt_out", "off", "$103.30", "$100.00", true],
          ["off", "optional_opt_out", "$100.00", "$103.30", false],
        ])(
          "recovers the original key after losing confirmation and closing the tab when fees change from %s to %s",
          async (before, after, original, now, covered) => {
            const lost = await loseConfirmation(
              before,
              null,
              original,
              covered ? 10_330 : 10_000,
            );

            decided(feeSetting(after));
            await openGift();
            expect(ticked()).toBe(covered ? "no box" : "true");
            await giveNow(`Give ${now}${often}`);
            expect((await alerted()).textContent).toBe(
              `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
            );
            expect(sent()).toHaveLength(1);
            expect(rows().at(-1)).toBe(`Total${listed} | ${original}`);

            await expectSamePayment(lost, original);
          },
        );

        it("says that the total changed when the payment of an earlier gift turns out canceled", async () => {
          await loseConfirmation("optional_opt_out", null, "$103.30", 10_330);
          decided(feeSetting("optional_opt_out", 220));
          await openGift();
          await giveNow(`Give $102.56${often}`);
          await screen.findByText(CHECKOUT_WORDS.earlierFee, { exact: false });
          stripe.outcomes = ["lost"];
          donateAnswers = [paid(10_330, monthly)];
          completedKeys.clear();
          stripe.intents.set(SECRET, { status: "canceled" });
          await giveNow(`Give $103.30${often}`);

          const notice = await screen.findByText(
            CHECKOUT_WORDS.paymentCancelled,
            { exact: false },
          );

          await screen.findByRole("button", { name: `Give $102.56${often}` });
          expect(notice.textContent).toBe(
            `${CHECKOUT_WORDS.paymentCancelled} ${CHECKOUT_WORDS.feeChangedToo}`,
          );
        });

        const changeKey = (key: string, change: string) => {
          const { localStorage } = window;
          const slot = localStorage.key(0);
          assert.isNotNull(slot);
          expect(slot).toContain(GIFT_KEY_PREFIX);
          const record = localStorage.getItem(slot);
          assert.isNotNull(record);
          expect(record).toContain(key);

          if (change === "removed") {
            localStorage.removeItem(slot);
          } else {
            localStorage.setItem(
              slot,
              record.replace(key, crypto.randomUUID()),
            );
          }
        };

        const expectNoNewPayment = async (
          key: string,
          total: string,
          confirmations: string[],
        ) => {
          donateAnswers = [
            created(
              "pi_2_secret_def",
              "acct_1",
              monthly ? "2027-04-30" : undefined,
            ),
          ];

          const name = `Give ${total}${often}`;
          await giveNow(name);
          await waitFor(() =>
            expect(
              screen.queryByRole("button", { name })?.getAttribute("aria-busy"),
            ).not.toBe("true"),
          );
          expect(
            stripe.confirms.map(({ clientSecret }) => clientSecret),
          ).toEqual(confirmations);
          expect(sent().map((gift) => gift.key)).toEqual([key]);
          expect((await alerted()).textContent).toBe(
            `${CHECKOUT_WORDS.notStoredAttempt} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
          );
          expect(pageLocks.held.size).toBe(0);
        };

        describe.each([
          ["0.19", "$0.50", 50, "optional_opt_out", "off", 290],
          ["0.19", "$0.50", 50, "optional_opt_out", "optional_opt_out", 1],
          [
            "999999.99",
            "$999,999.99",
            99_999_999,
            "off",
            "optional_opt_out",
            290,
          ],
          [
            "970999.69",
            "$999,999.99",
            99_999_999,
            "optional_opt_out",
            "optional_opt_out",
            500,
          ],
        ])(
          "recovers the earlier valid total for %s when the new fee puts it outside the limits (%s, %i cents, %s to %s at %i bps)",
          (amount, total, cents, before, after, rate) => {
            const recover = async () => {
              const lost = await loseConfirmation(before, amount, total, cents);
              decided(feeSetting(after, rate));
              await openGift();
              const field = screen.getByLabelText("Amount (USD)");
              typeInto(field, amount);
              expect(field.getAttribute("aria-invalid")).toBe("true");
              await giveNow("Give");
              expect((await alerted()).textContent).toBe(
                `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
              );
              expect(field.getAttribute("aria-invalid")).toBe("false");
              expect(rows().at(-1)).toBe(`Total${listed} | ${total}`);
              expect(stripe.submit).toHaveBeenCalledOnce();

              return lost;
            };

            it("resumes only the original payment", async () => {
              const lost = await recover();
              expect(sent()).toHaveLength(1);
              await expectSamePayment(lost, total);
            });

            it.each(["removed", "replaced"])(
              "sends nothing when the original key is %s after recovery",
              async (change) => {
                const lost = await recover();
                expect(sent()).toHaveLength(1);
                changeKey(lost.key, change);
                await expectNoNewPayment(lost.key, total, [SECRET]);
              },
            );
          },
        );

        it("does not recover the last valid amount when the donor enters a different small gift", async () => {
          await loseConfirmation("optional_opt_out", "100", "$103.30", 10_330);
          decided(feeSetting("off"));
          await openGift();
          const field = screen.getByLabelText("Amount (USD)");
          fireEvent.change(field, { target: { value: "0.19" } });
          await giveNow("Give");
          await waitFor(() => expect(document.activeElement).toBe(field));
          expect(field.getAttribute("aria-invalid")).toBe("true");
          expect(
            screen.queryByRole("list", { name: "Your payment" }),
          ).toBeNull();
          expect(stripe.submit).toHaveBeenCalledOnce();
          expect(sent()).toHaveLength(1);
          expect(pageLocks.held.size).toBe(0);
        });

        describe.each(["removed", "replaced"])("original key %s", (change) => {
          it.each([
            ["off", "optional_opt_out", "$100.00", 10_000, "$102.56"],
            ["optional_opt_out", "off", "$103.30", 10_330, "$100.00"],
            [
              "optional_opt_out",
              "optional_opt_out",
              "$103.30",
              10_330,
              "$102.56",
            ],
          ])(
            "never starts a second payment after a fee prompt from %s to %s",
            async (before, after, original, cents, now) => {
              const lost = await loseConfirmation(
                before,
                null,
                original,
                cents,
              );

              decided(feeSetting(after, 220));
              await openGift();
              await giveNow(`Give ${now}${often}`);
              expect((await alerted()).textContent).toContain(
                CHECKOUT_WORDS.earlierFee,
              );
              changeKey(lost.key, change);
              await expectNoNewPayment(lost.key, original, [SECRET]);
            },
          );

          it("keeps the payment key when the server returns a different total", async () => {
            decided(feeSetting("optional_opt_out", 220));
            donateAnswers = [paid(10_330, monthly)];
            await openGift();
            await giveNow(`Give $102.56${often}`);
            await screen.findByText(CHECKOUT_WORDS.earlierFee);
            const [original] = sent();
            assert.isDefined(original);
            window.sessionStorage.clear();
            changeKey(original.key, change);
            await expectNoNewPayment(original.key, "$103.30", []);
          });
        });
      });

      describe("a signed-in gift and the earlier fee choice", () => {
        beforeEach(setupCheckoutSessionSignal);

        it("resumes the same key at its original rate after the intake answer is lost and the fee is turned off", async () => {
          decided(feeSetting("optional_opt_out", 220));
          donateAnswers = [{ status: 502, body: {} }];
          const first = await openAccount();
          await giveNow(`Give $102.56${often}`);
          await alerted();
          first.unmount();
          window.sessionStorage.clear();
          newPage();

          decided(feeSetting("off"));
          donateAnswers = [paid(10_256, monthly)];
          await openAccount();
          await giveNow(`Give $100.00${often}`);
          expect((await alerted()).textContent).toContain(
            CHECKOUT_WORDS.earlierFee,
          );
          expect(rows().at(-1)).toBe(`Total${listed} | $102.56`);
          expect(sent()).toHaveLength(1);
          expect(stripe.confirms).toHaveLength(0);

          await giveNow(`Give $102.56${often}`);
          await screen.findByText("Your gift was received.");
          const [lost, retry] = sent();
          expect(retry).toMatchObject({
            key: lost?.key,
            coverFees: true,
            cardRateBps: 220,
          });
          expect(stripe.confirms).toHaveLength(1);
        });

        it("keeps a changed amount blocked when the fee is turned off", async () => {
          decided(feeSetting("optional_opt_out"));
          donateAnswers = [{ status: 502, body: {} }];
          const first = await openAccount();
          await giveNow(`Give $103.30${often}`);
          await alerted();
          first.unmount();
          window.sessionStorage.clear();
          newPage();

          decided(feeSetting("off"));
          await openAccount();
          typeInto(screen.getByLabelText("Amount (USD)"), "95.00");
          await giveNow(`Give $95.00${often}`);
          expect((await alerted()).textContent).toBe(
            CHECKOUT_WORDS.earlierUnconfirmed,
          );
          expect(rows().at(-1)).toBe(`Total${listed} | $95.00`);
          expect(sent()).toHaveLength(1);
          expect(stripe.confirms).toHaveLength(0);
        });

        it.each([true, false])(
          "stops the waiting tab after the other tab confirms with the opposite choice (fee first %s)",
          async (covered) => {
            const { Client } = await isolatedCheckout();
            const original = covered ? "$103.30" : "$100.00";
            const opposite = covered ? "$100.00" : "$103.30";
            decided(
              feeSetting(covered ? "optional_opt_out" : "optional_opt_in"),
            );
            await openAccount();
            decided(
              feeSetting(covered ? "optional_opt_in" : "optional_opt_out"),
            );
            const second = within((await openAccount(Client)).container);
            const { promise, resolve } = Promise.withResolvers<undefined>();
            stripe.submit.mockImplementationOnce(async () => {
              await promise;

              return {};
            });
            donateAnswers = [paid(covered ? 10_330 : 10_000, monthly)];

            await giveNow(`Give ${opposite}${often}`);
            await waitFor(() => expect(stripe.submit).toHaveBeenCalledOnce());
            await giveNow(`Give ${original}${often}`);
            await screen.findByText("Your gift was received.");
            resolve(undefined);

            await waitFor(() =>
              expect(second.getByRole("alert").textContent).toContain(
                CHECKOUT_WORDS.earlierFee,
              ),
            );
            expect(sent()).toHaveLength(1);
            expect(stripe.confirms).toHaveLength(1);
          },
        );
      });

      const confirmationLost = async (
        choice: string,
        total: string,
        amountCents: number,
        outcome: "lost" | "decline" = "lost",
      ) => {
        decided(feeSetting(choice));
        stripe.outcomes = [outcome];
        donateAnswers = [paid(amountCents, monthly)];
        const first = await open({ monthly });
        await giveNow(`Give ${total}${often}`);
        await alerted();
        expect(stripe.confirms).toHaveLength(1);
        first.unmount();
        window.sessionStorage.clear();
        newPage();
        const [given] = sent();
        assert.isDefined(given);

        if (outcome === "lost") {
          completedKeys.add(given.key);
          stripe.intents.set(SECRET, { status: "succeeded" });
        }

        return given;
      };

      it.each([
        ["no longer asks for the fee", "off", "no box"],
        ["now leaves it to the donor", "optional_opt_in", "true"],
      ])(
        "puts an earlier gift with the fee first when the organization %s",
        async (_change, choice, boxNow) => {
          const lost = await confirmationLost(
            "optional_opt_out",
            "$103.30",
            10_330,
          );

          decided(feeSetting(choice));
          await open({ monthly });
          expect(rows()).toHaveLength(2);
          await giveNow(`Give $100.00${often}`);

          expect((await alerted()).textContent).toBe(
            `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
          );
          expect(sent()).toHaveLength(1);
          expect(ticked()).toBe(boxNow);
          expect(rows()).toEqual([
            `${GIFT} | $100.00`,
            "Card processing fee | $3.30",
            `Total${listed} | $103.30`,
          ]);

          await giveNow(`Give $103.30${often}`);
          await screen.findByText(CHECKOUT_WORDS.alreadyReceived);
          expect(sent().map(({ key }) => key)).toEqual([lost.key, lost.key]);
          expect(stripe.confirms).toHaveLength(1);
        },
      );

      it("puts an earlier gift without the fee first when the box now starts ticked", async () => {
        const lost = await confirmationLost("off", "$100.00", 10_000);
        decided(feeSetting("optional_opt_out", 220));
        await open({ monthly });
        await giveNow(`Give $102.56${often}`);

        expect((await alerted()).textContent).toBe(
          `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
        );
        expect(ticked()).toBe("false");
        expect(rows()).toEqual([
          `${GIFT} | $100.00`,
          `Total${listed} | $100.00`,
        ]);

        await giveNow(`Give $100.00${often}`);
        await screen.findByText(CHECKOUT_WORDS.alreadyReceived);
        expect(sent().map(({ key }) => key)).toEqual([lost.key, lost.key]);
        expect(stripe.confirms).toHaveLength(1);
      });

      it("takes a new gift without the fee when the card was declined for the earlier one", async () => {
        const declined = await confirmationLost(
          "optional_opt_out",
          "$103.30",
          10_330,
          "decline",
        );

        decided(feeSetting("off"));
        donateAnswers = [paid(10_000, monthly)];
        await open({ monthly });
        await giveNow(`Give $100.00${often}`);
        await screen.findByText("Your gift was received.");
        expect(sent()[1]).toMatchObject({ coverFees: false });
        expect(sent()[1]?.key).not.toBe(declined.key);
      });

      it("lets go of an earlier gift that never reached the server, and takes the new one", async () => {
        decided(feeSetting("optional_opt_out"));
        donateAnswers = [{ status: 502, body: {} }];
        const first = await open({ monthly });
        await giveNow(`Give $103.30${often}`);
        await alerted();
        first.unmount();
        newPage();

        decided(feeSetting("off"));
        donateAnswers = [feeChanged(feeSetting("off")), paid(10_000, monthly)];
        await open({ monthly });
        await giveNow(`Give $100.00${often}`);
        await alerted();
        const challengeArrives = nextChallenge();
        await giveNow(`Give $103.30${often}`);
        await waitFor(() =>
          expect(screen.getByRole("alert").textContent).toContain(
            CHECKOUT_WORDS.feeGone,
          ),
        );
        expect(rows()).toHaveLength(2);

        await challengeArrives();
        await giveNow(`Give $100.00${often}`);
        await screen.findByText("Your gift was received.");
        const [unanswered, refused, taken] = sent();
        expect(refused).toMatchObject({
          key: unanswered?.key,
          coverFees: true,
        });
        expect(taken).toMatchObject({ coverFees: false });
        expect(taken?.key).not.toBe(unanswered?.key);
        expect(stripe.confirms).toHaveLength(1);
      });

      it("takes one payment when two tabs give it at once, one with the fee and one without", async () => {
        const { Client } = await isolatedCheckout();
        decided(feeSetting("optional_opt_out"));
        await open({ monthly });
        decided(feeSetting("optional_opt_in"));
        const second = within((await open({ monthly }, Client)).container);
        const { promise, resolve } = Promise.withResolvers<undefined>();
        donateGate = promise.then(() => undefined);
        donateAnswers = [paid(10_330, monthly), paid(10_000, monthly)];

        await giveNow(`Give $103.30${often}`);
        await giveNow(`Give $100.00${often}`);
        await waitFor(() =>
          expect(second.getByRole("alert").textContent).toBe(
            `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
          ),
        );
        expect(
          second.getByRole("button", { name: `Give $103.30${often}` }),
        ).toBeTruthy();
        resolve(undefined);
        await screen.findByText("Your gift was received.");

        expect(sent()).toMatchObject([{ coverFees: true }]);
        expect(stripe.confirms).toHaveLength(1);
      });

      it.each(["is damaged", "can't be read"])(
        "sends nothing when the record of the same gift with the fee %s",
        async (fault) => {
          await confirmationLost("optional_opt_out", "$103.30", 10_330);
          const { localStorage } = window;
          const name = localStorage.key(0);
          assert.isNotNull(name);
          expect(name).toContain(GIFT_KEY_PREFIX);

          if (fault === "is damaged") {
            localStorage.setItem(name, "{");
          } else {
            const read = localStorage.getItem.bind(localStorage);

            const refusing = vi
              .spyOn(localStorage, "getItem")
              .mockImplementation((asked) => {
                if (asked === name) {
                  throw new DOMException("Refused", "SecurityError");
                }

                return read(asked);
              });

            onTestFinished(() => refusing.mockRestore());
          }

          decided(feeSetting("off"));
          donateAnswers = [paid(10_000, monthly)];
          await open({ monthly });
          await giveNow(`Give $100.00${often}`);

          expect((await alerted()).textContent).toBe(
            `${CHECKOUT_WORDS.notStoredAttempt} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
          );
          expect(sent()).toHaveLength(1);
          expect(stripe.confirms).toHaveLength(1);
        },
      );

      it("sends the same request again after the donor agreed to the server's total", async () => {
        decided(feeSetting("optional_opt_out", 220));
        donateAnswers = [paid(10_330, monthly)];
        const { promise, resolve } = Promise.withResolvers<undefined>();
        stripe.confirmGate = promise.then(() => undefined);
        const first = await open({ monthly });
        await giveNow(`Give $102.56${often}`);
        await giveNow(`Give $103.30${often}`);
        await waitFor(() => expect(stripe.confirms).toHaveLength(1));
        first.unmount();
        resolve(undefined);
        window.sessionStorage.clear();
        newPage();
        const [given] = sent();
        assert.isDefined(given);
        completedKeys.add(given.key);

        decided(feeSetting("optional_opt_out"));
        await open({ monthly });
        await giveNow(`Give $103.30${often}`);
        await screen.findByText(CHECKOUT_WORDS.alreadyReceived);
        expect(sent()).toMatchObject([
          { key: given.key, cardRateBps: 220 },
          { key: given.key, cardRateBps: 290 },
        ]);
        expect(stripe.confirms).toHaveLength(1);
      });

      it("keeps a key that may have been paid when the server knows it with other details", async () => {
        const lost = await confirmationLost(
          "optional_opt_out",
          "$103.30",
          10_330,
        );

        completedKeys.clear();

        const reused = {
          status: 409,
          body: { error: "idempotency_key_reused" },
        };

        donateAnswers = [reused, reused];
        await open({ monthly });
        const challengeArrives = nextChallenge();
        await giveNow(`Give $103.30${often}`);
        expect((await alerted()).textContent).toBe(
          CHECKOUT_WORDS.earlierUnconfirmed,
        );

        await challengeArrives();
        await giveNow(`Give $103.30${often}`);
        await waitFor(() => expect(sent()).toHaveLength(3));
        expect((await alerted()).textContent).toBe(
          CHECKOUT_WORDS.earlierUnconfirmed,
        );
        expect(new Set(sent().map(({ key }) => key))).toEqual(
          new Set([lost.key]),
        );
        expect(stripe.confirms).toHaveLength(1);
      });

      it("takes no second payment without the fee while the first one's confirmation may be on its way", async () => {
        decided(feeSetting("optional_opt_out"));
        stripe.outcomes = ["lost"];
        donateAnswers = [paid(10_330, monthly)];
        const first = await open({ monthly });
        await giveNow(`Give $103.30${often}`);
        await alerted();
        first.unmount();
        newPage();
        stripe.amounts.set(SECRET, 10_256);

        await open({ monthly });
        await giveNow(`Give $103.30${often}`);
        await screen.findByRole("button", { name: `Give $102.56${often}` });
        const choice = box();
        assert.isNotNull(choice);
        await waitFor(() => expect(inert(choice)).toBe(false));
        fireEvent.click(choice);
        donateAnswers = [paid(10_000, monthly)];
        await giveNow(`Give $100.00${often}`);

        await screen.findByRole("button", { name: `Give $102.56${often}` });
        expect((await alerted()).textContent).toBe(
          `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
        );
        expect(sent()).toHaveLength(1);
        expect(stripe.confirms).toHaveLength(1);
      });

      it("reaches an earlier total at the limit, whatever the fee would be today", async () => {
        const amountCents = 97_099_969;
        decided(feeSetting("optional_opt_out"));
        donateAnswers = [{ status: 502, body: {} }];
        const first = await open({ monthly, amountCents });
        await giveNow(`Give $999,999.99${often}`);
        await alerted();
        first.unmount();
        newPage();

        decided(feeSetting("optional_opt_in", 500));
        donateAnswers = [paid(99_999_999, monthly)];
        await open({ monthly, amountCents });
        await giveNow(`Give $970,999.69${often}`);

        expect((await alerted()).textContent).toBe(
          `${CHECKOUT_WORDS.earlierFee} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
        );
        expect(rows().at(-1)).toBe(`Total${listed} | $999,999.99`);
        await giveNow(`Give $999,999.99${often}`);
        await waitFor(() => expect(sent()).toHaveLength(2));
        const [lost, again] = sent();
        expect(again).toMatchObject({ key: lost?.key, cardRateBps: 290 });
      });
    },
  );

  it("lets the donor leave the earlier gift by its box, and asks about it again before any payment", async () => {
    decided(feeSetting("optional_opt_out"));
    donateAnswers = [{ status: 502, body: {} }];
    const first = await open();
    await giveNow("Give $103.30");
    await alerted();
    first.unmount();
    newPage();
    decided(feeSetting("optional_opt_in"));
    await open();
    await giveNow("Give $100.00");
    await screen.findByRole("button", { name: "Give $103.30" });
    const choice = box();
    assert.isNotNull(choice);
    await waitFor(() => expect(inert(choice)).toBe(false));
    fireEvent.click(choice);

    expect(ticked()).toBe("false");
    expect(rows()).toEqual([`${GIFT} | $100.00`, "Total | $100.00"]);
    await giveNow("Give $100.00");
    await screen.findByRole("button", { name: "Give $103.30" });
    expect(sent()).toHaveLength(1);
  });

  it("doesn't ask about an earlier gift of another amount", async () => {
    decided(feeSetting("optional_opt_out"));
    donateAnswers = [{ status: 502, body: {} }];
    const first = await open();
    await giveNow("Give $103.30");
    await alerted();
    first.unmount();
    newPage();
    decided(feeSetting("off"));
    donateAnswers = [paid(20_000)];
    await open({ amountCents: 20_000 });
    await giveNow("Give $200.00");
    await screen.findByText("Your gift was received.");
    expect(sent()[1]?.key).not.toBe(sent()[0]?.key);
  });

  it("lets go of the earlier total when the donor changes the amount", async () => {
    decided(feeSetting("optional_opt_out"));
    donateAnswers = [{ status: 502, body: {} }];
    const first = await open();
    await giveNow("Give $103.30");
    await alerted();
    first.unmount();
    newPage();
    decided(feeSetting("optional_opt_out", 220));
    await open();
    await giveNow("Give $102.56");
    await screen.findByRole("button", { name: "Give $103.30" });
    typeInto(screen.getByLabelText("Amount (USD)"), "5");

    expect(rows()[1]).toBe("Card processing fee | $0.42");
  });

  it("uses the present rate for a gift that was never sent", async () => {
    decided(feeSetting("optional_opt_out"));
    turnstile.withhold = true;
    const first = await open();
    await giveNow("Give $103.30");
    expect((await alerted()).textContent).toBe(CHECKOUT_WORDS.challenge);
    first.unmount();
    newPage();
    turnstile.withhold = false;
    decided(feeSetting("optional_opt_out", 220));
    donateAnswers = [paid(10_256)];
    await open();
    await giveNow("Give $102.56");
    await screen.findByText("Your gift was received.");
    expect(sent()).toMatchObject([{ coverFees: true, cardRateBps: 220 }]);
  });

  it.each([
    ["nobody touched the box", 0, null],
    ["the donor took it off", 1, "0"],
    ["the donor took it off and put it back", 2, "1"],
  ])(
    "carries only what the donor said to the account's checkout: %s",
    async (_what, clicks, expected) => {
      decided(feeSetting("optional_opt_out"));
      render(
        <CheckoutPageClient
          {...props({
            link: linkFor(),
            siteId: SITE,
            accountOrigin: "https://give.asymmetric.al",
            websiteHost: "site.example.test",
          })}
        />,
      );
      await screen.findByTestId("payment-element");

      for (let click = 0; click < clicks; click += 1) {
        const choice = box();
        assert.isNotNull(choice);
        fireEvent.click(choice);
      }

      const url = new URL(
        hrefOf(screen.getByRole("link", { name: "Give signed in" })),
      );

      expect(url.searchParams.get("coverFees")).toBe(expected);
    },
  );
});

describe("AL-2681 part C fix round 2: a page confirms a payment only when it holds the gift's claim and has stored the gift's record", () => {
  const markerSchema = z.looseObject({
    handedOut: z.boolean().optional(),
    sending: z.boolean().optional(),
    known: z.boolean().optional(),
  });

  function storageThat(
    kind: "localStorage" | "sessionStorage",
    refuse: (write: number, marker: z.infer<typeof markerSchema>) => boolean,
  ) {
    const store = new Map<string, string>();
    let writes = 0;

    const fake = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        writes += 1;

        if (refuse(writes, markerSchema.parse(JSON.parse(v)))) {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        }

        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    };

    const original = Object.getOwnPropertyDescriptor(window, kind);
    Object.defineProperty(window, kind, {
      configurable: true,
      get: () => fake,
    });

    return {
      store,
      restore: () => {
        if (original) {
          Object.defineProperty(window, kind, original);
        } else {
          Reflect.deleteProperty(window, kind);
        }
      },
    };
  }

  const NOT_STORED =
    "This page couldn't save your gift in this browser, so it took no payment. Allow this site to store data, then try again.";

  const NO_LOCKS =
    "This browser can't keep a gift from being paid twice, so this page can't take a payment. Please give from a current browser.";

  const OPEN_ELSEWHERE =
    "This gift is open in another tab or window. Finish it there, or close that tab and press Give again.";

  it("findings 1 and 3, threads 4732180770 and 4732180787: localStorage refusing every write: no request is sent, nothing is confirmed, and the page says it took no payment", async () => {
    const local = storageThat("localStorage", () => true);

    try {
      render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      expect((await alerted()).textContent).toBe(NOT_STORED);
      expect(donates()).toEqual([]);
      expect(stripe.confirms).toEqual([]);
    } finally {
      local.restore();
    }
  });

  it("stops before the intake when the in-flight marker cannot be saved", async () => {
    const local = storageThat(
      "localStorage",
      (_, entry) => entry.sending === true,
    );

    try {
      render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      await screen.findByText(NOT_STORED);
      expect(donates()).toEqual([]);
    } finally {
      local.restore();
    }
  });

  it("finding 2: a browser without the Web Locks API takes no payment and says what to do", async () => {
    Reflect.deleteProperty(navigator, "locks");
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    expect((await alerted()).textContent).toBe(NO_LOCKS);
    expect(donates()).toEqual([]);
    expect(stripe.confirms).toEqual([]);
  });

  it("finding 2 and S3: the mark refused: no payment is taken and no client secret is kept; after a reload the page sends the same key and confirms that one payment once", async () => {
    let refuse = true;

    const local = storageThat("localStorage", (_, entry) => {
      if (entry.handedOut === true && refuse) {
        refuse = false;

        return true;
      }

      return false;
    });

    try {
      const first = render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      expect((await alerted()).textContent).toBe(
        `${CHECKOUT_WORDS.notStoredAttempt} ${CHECKOUT_WORDS.earlierUnconfirmed}`,
      );
      expect(stripe.confirms).toEqual([]);
      expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
      first.unmount();
      newPage();
      render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      await expect(
        screen.findByText("Your gift was received."),
      ).resolves.toBeTruthy();
      expect(donates()).toHaveLength(2);
      const [firstAttempt, retry] = donates();
      assert.isDefined(firstAttempt);
      assert.isDefined(retry);
      expect(retry.body.key).toBe(firstAttempt.body.key);
      expect(stripe.confirms.map((c) => c.clientSecret)).toEqual([SECRET]);
    } finally {
      local.restore();
    }
  });

  it("finding 3: both stores refusing writes: no request, before or after a reload", async () => {
    const local = storageThat("localStorage", () => true);
    const tab = storageThat("sessionStorage", () => true);

    try {
      const first = render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      expect((await alerted()).textContent).toBe(NOT_STORED);
      first.unmount();
      newPage();
      render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      expect((await alerted()).textContent).toBe(NOT_STORED);
      expect(donates()).toEqual([]);
      expect(stripe.confirms).toEqual([]);
    } finally {
      tab.restore();
      local.restore();
    }
  });

  it("S1: another tab holds this gift's claim: no request, and the page says the gift is open there; once it lets go, Give goes on", async () => {
    const digest = await digestGiftInputs({
      lines: [{ fundId: FUND, amountCents: 2500 }],
      coverFees: false,
      isAnonymous: false,
      surface: "website",
      mode: "guest",
      contact: {
        email: "gail@example.test",
        firstName: "Gail",
        lastName: "Guest",
      },
      sourceSiteId: null,
    });

    const { promise: otherTab, resolve: letGo }: PromiseWithResolvers<void> =
      Promise.withResolvers();

    const hold = pageLocks.request(
      GIFT_KEY_PREFIX + digest,
      { ifAvailable: true },
      () => otherTab,
    );

    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    expect((await alerted()).textContent).toBe(OPEN_ELSEWHERE);
    expect(donates()).toEqual([]);
    letGo();
    await hold;
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
    expect(donates()).toHaveLength(1);
  });

  it("S4: a payment left processing is not a known outcome: a later failed config read for the designation says we could not confirm", async () => {
    paymentAnswers = ["pending"];
    stripe.outcomes = ["processing"];
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(
      "We're confirming your payment. You don't need to pay again.",
    );
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNCONFIRMED)).resolves.toBeTruthy();
  });

  it("S4: the outcome's write refused after a payment was received: another tab still says we could not confirm", async () => {
    const local = storageThat(
      "localStorage",
      (_, entry) => entry.known === true,
    );

    try {
      const first = render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      await screen.findByText("Your gift was received.");
      first.unmount();
      window.sessionStorage.clear();
      newPage();
      configAnswer = { status: 0, body: null };
      render(<CheckoutPageClient {...props()} />);
      await expect(screen.findByText(UNCONFIRMED)).resolves.toBeTruthy();
    } finally {
      local.restore();
    }
  });

  it("thread 4732180807: a replayed payment's confirmation refused with a bare validation error: the same secret both times, one intake, and we could not confirm", async () => {
    stripe.outcomes = ["lost", "bare_validation"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(/We lost the connection/);
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(UNCONFIRMED_ONLY),
    );
    expect(stripe.confirms.map((c) => c.clientSecret)).toEqual([
      SECRET,
      SECRET,
    ]);
    expect(donates()).toHaveLength(1);
  });
});

describe("AL-2681 part C fix round F3: the mark ends when the gift's outcome is known, and 'could not confirm' on a failed read is about this page's designation", () => {
  const otherFund = {
    target: { kind: "fund" as const, id: OTHER_FUND },
    amountCents: 2500,
    monthly: false,
    coverFees: false,
    sourceSiteId: null,
    returnUrl: null,
  };

  it("a payment handed out for one designation, its outcome unknown: another designation's failed config read says unavailable, nothing was charged", async () => {
    await aPaymentWasHandedOut();
    newPage();
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props({ link: otherFund })} />);
    await expect(screen.findByText(UNAVAILABLE)).resolves.toBeTruthy();
    expect(screen.queryByText(UNCONFIRMED)).toBeNull();
  });

  it("the same designation's failed config read, its payment's outcome still unknown, says we could not confirm", async () => {
    await aPaymentWasHandedOut();
    newPage();
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNCONFIRMED)).resolves.toBeTruthy();
  });

  it("a gift received and its tab closed without Give again: a later failed config read for the same designation says unavailable, nothing was charged", async () => {
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText("Your gift was received.");
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNAVAILABLE)).resolves.toBeTruthy();
    expect(screen.queryByText(UNCONFIRMED)).toBeNull();
  });

  it("a payment handed out, then Core says the gift is already complete: a later failed config read for that designation says unavailable", async () => {
    await aPaymentWasHandedOut();
    completeNextKey = true;
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(
      "A gift with these details was already received, so nothing was charged this time. Choose Give again to make another gift.",
    );
    first.unmount();
    window.sessionStorage.clear();
    newPage();
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNAVAILABLE)).resolves.toBeTruthy();
  });
});

describe("AL-2681 part C fix round F4: no fallback to 'wasn't charged' when a payment may exist", () => {
  const NOT_STARTED =
    "Your payment didn't start, and your card wasn't charged. Please try again.";

  it("a second tab, after the first was handed this gift's payment: a validation error with no message from the card form says we could not confirm", async () => {
    await aPaymentWasHandedOut();
    stripe.submit.mockResolvedValueOnce({
      error: { type: "validation_error" },
    });
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    expect((await alerted()).textContent).toBe(UNCONFIRMED_ONLY);
  });

  it("with no payment handed out for the gift, the same error says the payment did not start", async () => {
    stripe.submit.mockResolvedValueOnce({
      error: { type: "validation_error" },
    });
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    expect((await alerted()).textContent).toBe(NOT_STARTED);
  });

  it("a replayed payment's confirmation refused with a bare validation error says we could not confirm", async () => {
    stripe.outcomes = ["bare_validation"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    expect((await alerted()).textContent).toBe(UNCONFIRMED_ONLY);
  });
});

describe("AL-2681 part C item zero: items 57, 62 to 64 and 67 to 69 on the page", () => {
  const PENDING = "We're confirming your payment. You don't need to pay again.";

  const NOT_STARTED =
    "Your payment didn't start, and your card wasn't charged. Please try again.";

  const NO_LOCKS =
    "This browser can't keep a gift from being paid twice, so this page can't take a payment. Please give from a current browser.";

  const OPEN_ELSEWHERE =
    "This gift is open in another tab or window. Finish it there, or close that tab and press Give again.";

  const CHECKING = "Checking your earlier payment…";
  const BOUNDS = "Online gifts must be between $0.50 and $999,999.99.";

  const holdPayment = (secret: string, key = "k-held") =>
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key,
        intakeId: "i-1",
        clientSecret: secret,
        account: "acct_held",
        publishableKey: "pk_test_held",
        target: { kind: "fund", id: FUND },
      }),
    );

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });

  it("item 62: a payment left processing offers no Give again, and its key and the tab's payment stay", async () => {
    paymentAnswers = ["pending"];
    stripe.outcomes = ["processing"];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(PENDING);
    expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
    expect(storedGiftKeys()).toHaveLength(1);
  });

  it("item 62: a restored payment that is processing offers no Give again either", async () => {
    holdPayment(SECRET);
    paymentAnswers = ["pending"];
    stripe.intents.set(SECRET, { status: "processing" });
    render(<CheckoutPageClient {...props()} />);
    await screen.findByText(PENDING);
    expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
  });

  it("item 62: a received gift still offers Give again", async () => {
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText("Your gift was received.");
    expect(screen.getByRole("button", { name: "Give again" })).toBeTruthy();
  });

  it("item 63: a corrupt gift record in this browser turns the unavailable sentence into the one that says we could not confirm", async () => {
    window.localStorage.setItem(`${GIFT_KEY_PREFIX}corrupt`, "{not json");
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNCONFIRMED)).resolves.toBeTruthy();
    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
  });

  it("item 64: two presses of Give in one tick start one attempt and never say the gift is open elsewhere", async () => {
    render(<CheckoutPageClient {...props()} />);
    await fill();
    const form = giveButton().closest("form");
    assert.isNotNull(form);
    act(() => {
      for (const press of [1, 2]) {
        form.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: press > 0 }),
        );
      }
    });
    await screen.findByText("Your gift was received.");
    expect(stripe.submit).toHaveBeenCalledOnce();
    expect(donates()).toHaveLength(1);
    expect(screen.queryByText(OPEN_ELSEWHERE)).toBeNull();
  });

  it("item 64: a form that goes away while its claim settles lets the gift's lock go and sends nothing", async () => {
    const page = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await waitFor(() => expect(pageLocks.held.size).toBe(1), { interval: 1 });
    page.unmount();
    await sleep(120);
    expect(pageLocks.held.size).toBe(0);
    expect(donates()).toEqual([]);
  });

  it("items 57 and 64: while a payment this tab holds is read, no form is shown and Give cannot be pressed; a received payment then shows only the thank-you", async () => {
    holdPayment(SECRET);
    stripe.intents.set(SECRET, { status: "succeeded" });
    let release!: () => void;
    stripe.retrieveGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    render(<CheckoutPageClient {...props()} />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await sleep(60);
    expect(screen.getByText(CHECKING)).toBeTruthy();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    release();
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByText(CHECKING)).toBeNull();
  });

  it("item 57 and fix round F6: an amount outside what the intake takes is never given to the card form; Give stays enabled and, pressed, sends nothing and takes the donor to the amount, which states the server's bounds", async () => {
    render(
      <CheckoutPageClient
        {...props({
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 10,
            monthly: false,
            coverFees: false,
            sourceSiteId: null,
            returnUrl: null,
          },
        })}
      />,
    );
    await fill();
    expect(screen.getByText(BOUNDS)).toBeTruthy();
    expect(giveButton()).toHaveProperty("disabled", false);
    fireEvent.click(giveButton());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByLabelText("Amount (USD)"),
      ),
    );
    expect(stripe.submit).not.toHaveBeenCalled();
    expect(pageLocks.held.size).toBe(0);
    expect(donates()).toEqual([]);
    typeInto(screen.getByLabelText("Amount (USD)"), "1000000");
    expect(screen.getByText(BOUNDS)).toBeTruthy();
    expect(giveButton()).toHaveProperty("disabled", false);
    typeInto(screen.getByLabelText("Amount (USD)"), "999999.99");
    await waitFor(() => expect(screen.queryByText(BOUNDS)).toBeNull());

    const amounts = stripe.elementsOptions.map((options) => options.amount);

    expect(
      amounts.every((amount) => amount >= 50 && amount <= 99_999_999),
    ).toBe(true);
    expect(amounts.at(-1)).toBe(99_999_999);
  });

  it("fix round F2: while a payment this tab holds is read, the amount, the fee choice and the hand-off link are hidden too", async () => {
    holdPayment(SECRET);
    stripe.intents.set(SECRET, { status: "succeeded" });
    let release!: () => void;
    stripe.retrieveGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    render(
      <CheckoutPageClient
        {...props({
          accountOrigin: "https://give.asymmetric.al",
          siteId: SITE,
          websiteHost: "www.hope-mission.org",
        })}
      />,
    );
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await sleep(60);
    expect(screen.getByText(CHECKING)).toBeTruthy();
    expect(screen.queryByLabelText("Amount (USD)")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /card fee/i })).toBeNull();
    expect(screen.queryByRole("link", { name: "Give signed in" })).toBeNull();
    release();
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
  });

  it("fix round F2: a refresh that hands the page the same designation in a new object does not read the held payment again", async () => {
    holdPayment(SECRET);
    stripe.intents.set(SECRET, { status: "succeeded" });
    const view = render(<CheckoutPageClient {...props()} />);
    await screen.findByText("Your gift was received.");
    view.rerender(<CheckoutPageClient {...props()} />);
    await sleep(60);
    expect(stripe.retrieved).toHaveLength(1);
  });

  it("item 67: a restored unpaid payment does not hide another payment of this designation whose outcome is unknown", async () => {
    await aPaymentWasHandedOut();
    holdPayment("pi_2_secret_other");
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNCONFIRMED)).resolves.toBeTruthy();
    expect(screen.queryByText(NOT_STARTED)).toBeNull();
  });

  it("item 67: with no other payment of this designation, a restored unpaid payment says that it was not charged", async () => {
    holdPayment("pi_2_secret_other");
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(<CheckoutPageClient {...props()} />);
    await expect(
      screen.findByText(CHECKOUT_WORDS.notStartedUnavailable),
    ).resolves.toBeTruthy();
  });

  describe("AL-694: a guest comes back to a payment that was not made", () => {
    const WEBSITE = "www.hope-mission.org";
    const CLOSED = "Giving here is unavailable right now.";

    const UNPAID = [
      [
        "an unfinished card check",
        { status: "requires_action" },
        "Your bank's card check wasn't finished, so your card wasn't charged.",
        "Your bank's card check wasn't finished, so your card wasn't charged. You can try again.",
      ],
      [
        "a payment that never had a card",
        { status: "requires_payment_method" },
        "Your payment didn't start, and your card wasn't charged.",
        "Your payment didn't start, and your card wasn't charged. Please try again.",
      ],
      [
        "a cancelled card check",
        {
          status: "requires_payment_method",
          last_payment_error: {
            code: "payment_intent_authentication_failure",
            type: "invalid_request_error",
          },
        },
        "The card check was cancelled, so your card wasn't charged.",
        "The card check was cancelled, so your card wasn't charged. You can try again.",
      ],
      [
        "a declined card",
        {
          status: "requires_payment_method",
          last_payment_error: { code: "card_declined", type: "card_error" },
        },
        "Your card was declined, and you haven't been charged.",
        "Your card was declined, and you haven't been charged. Check the card details or try another card.",
      ],
      [
        "a cancelled payment",
        { status: "canceled" },
        "This payment was cancelled, so your card wasn't charged.",
        "This payment was cancelled, so your card wasn't charged. You can start the gift again here.",
      ],
    ] as const;

    const comeBack = (payment: (typeof UNPAID)[number][1]) => {
      holdPayment(SECRET);
      stripe.intents.set(SECRET, payment);
      render(
        <CheckoutPageClient
          {...props({
            accountOrigin: "https://give.asymmetric.al",
            siteId: SITE,
            websiteHost: WEBSITE,
            websiteHomeName: WEBSITE,
          })}
        />,
      );
    };

    const wayBack = () =>
      screen.queryByRole("link", { name: `Back to ${WEBSITE}` });

    it.each(UNPAID)(
      "%s, and the designation takes no gift any more: says nothing was charged and leads back, with nothing to try again",
      async (_state, payment, notCharged) => {
        configAnswer = { status: 503, body: { error: "giving_unavailable" } };
        comeBack(payment);
        await screen.findByText(`${notCharged} ${CLOSED}`);
        expect(wayBack()?.getAttribute("href")).toBe(`https://${WEBSITE}`);
        expect(screen.queryAllByRole("link")).toHaveLength(1);
        expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
        expect(document.body.textContent).not.toMatch(/try a|start the gift/i);
      },
    );

    it.each(UNPAID)(
      "%s, and the designation still takes gifts: keeps its sentence and the form",
      async (_state, payment, _notCharged, sentence) => {
        comeBack(payment);
        await screen.findByText(sentence);
        expect(giveButton()).toBeTruthy();
        expect(wayBack()).toBeNull();
        expect(document.body.textContent).not.toContain(CLOSED);
      },
    );

    it("a payment nobody could read stays unconfirmed, with no way on", async () => {
      configAnswer = { status: 503, body: { error: "giving_unavailable" } };
      stripe.failLoad = true;
      comeBack({ status: "requires_action" });
      await screen.findByText(CHECKOUT_WORDS.lostConnection);
      expect(wayBack()).toBeNull();
    });
  });

  it("item 68: a lock API that refuses the request takes no payment and says the browser cannot, never that the gift is open elsewhere", async () => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: () =>
          Promise.reject(
            new DOMException("Locks are blocked.", "SecurityError"),
          ),
      },
    });
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    expect((await alerted()).textContent).toBe(NO_LOCKS);
    expect(donates()).toEqual([]);
  });

  it("item 68: an intake answering another account for a new key keeps the attempt unresolved when a later read fails", async () => {
    donateAnswers = [created(SECRET, "acct_moved")];
    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await screen.findByText(ACCOUNT_CHANGED);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
    first.unmount();
    newPage();
    configAnswer = { status: 0, body: null };
    render(<CheckoutPageClient {...props()} />);
    await expect(screen.findByText(UNCONFIRMED)).resolves.toBeTruthy();
  });

  it("item 69: the form's alert region is on the page before any message, and the message is put into it", async () => {
    donateAnswers = [{ status: 503, body: { error: "payment_not_started" } }];
    render(<CheckoutPageClient {...props()} />);
    await fill();
    const region = screen.getByRole("alert");
    expect(region.textContent).toBe("");
    fireEvent.click(giveButton());
    await waitFor(() => expect(region.textContent).toBe(UNCONFIRMED_ONLY));
    expect(screen.getByRole("alert")).toBe(region);
  });

  it("item 69: the page's alert region is there while the config is read, and the unavailable sentence is put into it", async () => {
    let release!: () => void;
    configGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(<CheckoutPageClient {...props()} />);
    const region = await screen.findByRole("alert");
    expect(region.textContent).toBe("");
    release();
    await waitFor(() => expect(region.textContent).toBe(UNAVAILABLE));
    expect(screen.getByRole("alert")).toBe(region);
  });
});

describe("AL-2681 part C-3, issue 2857 item 72: a submission whose form went away never touches the form that replaced it", () => {
  it("the form goes away while /api/donate is in flight and a new form gives the same gift; when the old answer arrives it marks and confirms nothing, and only the new form's payment is confirmed", async () => {
    const original = globalThis.fetch;
    const gates: (() => void)[] = [];

    const opened: Promise<void>[] = [0, 1].map(
      () =>
        new Promise<void>((resolve) => {
          gates.push(resolve);
        }),
    );

    let donateCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url !== "/api/donate") {
          return await original(url, init);
        }

        const gate = opened[donateCalls] ?? Promise.resolve();
        donateCalls += 1;
        const response = await original(url, init);
        await gate;

        return response;
      }),
    );
    donateAnswers = [created("pi_old_secret_a"), created("pi_new_secret_b")];

    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await waitFor(() => expect(donateCalls).toBe(1));
    first.unmount();

    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await waitFor(() => expect(donateCalls).toBe(2));
    expect(donates()[1]?.body.key).toBe(donates()[0]?.body.key);

    const gate1 = gates[0];
    assert.isDefined(gate1);
    gate1();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(stripe.confirms).toEqual([]);

    const gate2 = gates[1];
    assert.isDefined(gate2);
    gate2();
    await screen.findByText("Your gift was received.");
    expect(stripe.confirms.map((confirm) => confirm.clientSecret)).toEqual([
      "pi_new_secret_b",
    ]);
  });
});

describe("AL-2681 part C-3 fix round R1, issue 2857 item 72: a form that went away changes nothing of the form that replaced it, on every branch", () => {
  function gateDonates() {
    const original = globalThis.fetch;
    const gates: (() => void)[] = [];

    const opened: Promise<void>[] = [0, 1].map(
      () =>
        new Promise<void>((resolve) => {
          gates.push(resolve);
        }),
    );

    const state = { calls: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url !== "/api/donate") {
          return await original(url, init);
        }

        const gate = opened[state.calls] ?? Promise.resolve();
        state.calls += 1;
        const response = await original(url, init);
        await gate;

        return response;
      }),
    );

    return { gates, state };
  }

  it.each<[string, Answer]>([
    ["a 400", { status: 400, body: { error: "invalid_request" } }],
    ["a 503", { status: 503, body: { error: "giving_unavailable" } }],
    ["a 409 gift_closed", { status: 409, body: { error: "gift_closed" } }],
    [
      "idempotency_key_reused",
      { status: 409, body: { error: "idempotency_key_reused" } },
    ],
    ["a 200 without a client secret", { status: 200, body: { intakeId: "i" } }],
    ["the account-changed answer", created("pi_old_secret_a", "acct_other")],
  ])(
    "R1 (a): the old form's stale %s arrives first and leaves the new form's claim and gift record alone; the new form's payment is confirmed",
    async (_label, stale) => {
      const { gates, state } = gateDonates();
      donateAnswers = [stale, created("pi_new_secret_b")];

      const first = render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      await waitFor(() => expect(state.calls).toBe(1));
      first.unmount();

      render(<CheckoutPageClient {...props()} />);
      await fillAndGive();
      await waitFor(() => expect(state.calls).toBe(2));

      const gate3 = gates[0];
      assert.isDefined(gate3);
      gate3();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 50);
      });
      expect(storedGiftKeys()).toEqual([donates()[1]?.body.key]);

      const gate4 = gates[1];
      assert.isDefined(gate4);
      gate4();
      await screen.findByText("Your gift was received.");
      expect(stripe.confirms.map((confirm) => confirm.clientSecret)).toEqual([
        "pi_new_secret_b",
      ]);
    },
  );

  it("R1 (b): the old form goes away while the card form submits; when that submit resolves it claims nothing and never releases the new form's claim", async () => {
    const { gates, state } = gateDonates();
    let finishSubmit!: () => void;
    stripe.submit.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSubmit = () => resolve({});
        }),
    );
    donateAnswers = [created("pi_new_secret_b")];

    const first = render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await waitFor(() => expect(stripe.submit).toHaveBeenCalledOnce());
    first.unmount();

    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await waitFor(() => expect(state.calls).toBe(1));

    finishSubmit();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });

    const gate5 = gates[0];
    assert.isDefined(gate5);
    gate5();
    await screen.findByText("Your gift was received.");
    expect(donates()).toHaveLength(1);
    expect(stripe.confirms.map((confirm) => confirm.clientSecret)).toEqual([
      "pi_new_secret_b",
    ]);
  });
});

describe("AL-2681 WP8c second addendum A10: a gift closed while its payment may still be paid is never called unpaid, and the page starts no second gift", () => {
  const GIFT_CLOSED =
    "This payment can no longer be completed, and your card wasn't charged. Your details are saved: start the gift again.";

  async function replay(ending: string) {
    donateAnswers = [
      created(),
      { status: 409, body: { error: "payment_unconfirmed" } },
      ending === "the cancel is confirmed"
        ? { status: 409, body: { error: "gift_closed" } }
        : { status: 409, body: { error: "gift_already_completed" } },
    ];

    const { promise: refresh, resolve: refreshed } =
      Promise.withResolvers<() => void>();

    await secondTab({}, false, () => {
      turnstile.onRefresh = refreshed;
    });
    const entry22 = donates()[0];
    assert.isDefined(entry22);
    const key = String(entry22.body.key);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(
        /still confirming an earlier payment for this gift/,
      ),
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).not.toMatch(
      /wasn't charged|start the gift again/,
    );
    const entry23 = donates()[1];
    assert.isDefined(entry23);
    expect(entry23.body.key).toBe(key);
    expect(storedGiftKeys()).toContain(key);
    expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    const confirmed = stripe.confirms.length;

    const deliverChallenge = await refresh;
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await screen.findByText(UNCONFIRMED_ONLY);
    expect(donates()).toHaveLength(2);
    expect(storedGiftKeys()).toContain(key);
    expect(stripe.confirms).toHaveLength(confirmed);

    await act(async () => deliverChallenge());
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await waitFor(() => expect(donates()).toHaveLength(3));
    const entry24 = donates()[2];
    assert.isDefined(entry24);
    expect(entry24.body.key).toBe(key);
    expect(
      new Set(donates().map((call) => call.body.challengeToken)).size,
    ).toBe(3);

    return { key, confirmed };
  }

  it("a fresh tab replays the gift's key and hears that the earlier payment is still being confirmed: the key is kept, nothing says the card wasn't charged, and the next Give sends the same key; then the cancel is confirmed", async () => {
    const { key, confirmed } = await replay("the cancel is confirmed");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(GIFT_CLOSED),
    );
    await waitFor(() => expect(storedGiftKeys()).not.toContain(key));
    expect(stripe.confirms).toHaveLength(confirmed);
  });

  it("a fresh tab replays the gift's key and hears that the earlier payment is still being confirmed: the key is kept, nothing says the card wasn't charged, and the next Give sends the same key; then the late success arrives", async () => {
    const { confirmed } = await replay("the late success arrives");
    await expect(screen.findByText(ALREADY_RECEIVED)).resolves.toBeTruthy();
    expect(stripe.confirms).toHaveLength(confirmed);
  });
});

async function openedPanel() {
  const panel = await screen.findByRole("region", { name: /earlier gift/i });
  await waitFor(() => expect(document.activeElement).toBe(panel));

  return panel;
}

describe("AL-2681 issue 2857 item 61: a signed-in repeat gift is asked about first, on this page, with one key", () => {
  const paused = (repeatCheck: {
    state: "paid" | "processing" | "unavailable";
    amountCents: number;
    priorAmountCents?: number;
    minutesAgo?: number;
  }): Answer => ({
    status: 200,
    body: { repeatCheck },
  });

  const paidPause = paused({
    state: "paid",
    priorAmountCents: 2500,
    minutesAgo: 5,
    amountCents: 2500,
  });

  async function signedInGive() {
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());

    return await openedPanel();
  }

  it("a recent paid gift: a neutral panel names it, keeps the card field, takes focus, is announced politely, disables Give, and nothing is charged", async () => {
    donateAnswers = [paidPause];
    const panel = await signedInGive();
    expect(panel.textContent).toMatch(
      /You started a \$25(\.00)? gift to this fund about 5 minutes ago\. This page hasn't taken another payment\. Would you like to give \$25(\.00)? again\?/,
    );
    expect(
      within(panel).getByRole("button", { name: /^Give \$25(\.00)? again$/ }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Don't give again" }),
    ).toBeTruthy();
    expect(screen.getByTestId("payment-element")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(panel));

    const status = screen
      .getAllByRole("status")
      .find((el) => el.getAttribute("aria-live") === "polite");

    expect(status?.textContent).toMatch(/You started a \$25/);
    expect(giveButton()).toHaveProperty("disabled", true);
    expect(stripe.confirms).toEqual([]);
    expect(donates()).toHaveLength(1);
    expect(pageLocks.held.size).toBe(1);
  });

  it("Give again sends the same key, a fresh challenge and the decision, then confirms the payment once", async () => {
    donateAnswers = [paidPause, created()];
    const panel = await signedInGive();

    const again = within(panel).getByRole("button", {
      name: /^Give \$25(\.00)? again$/,
    });

    await waitFor(() => expect(again).not.toHaveProperty("disabled", true));
    fireEvent.click(again);
    await screen.findByText("Your gift was received.");
    const [first, second] = donates();
    assert.isDefined(first);
    assert.isDefined(second);
    expect(second.body.key).toBe(first.body.key);
    expect(second.body.challengeToken).not.toBe(first.body.challengeToken);
    expect(second.body.repeatDecision).toBe("confirmed_repeat");
    expect(first.body.repeatDecision).toBeUndefined();
    expect(stripe.confirms).toHaveLength(1);
  });

  it("Don't give again (or Escape) closes the panel, lets go of the gift and its key, and says this page took no payment", async () => {
    for (const close of ["button", "escape"] as const) {
      cleanup();
      window.localStorage.clear();
      newPage();
      pageLocks = browserLocks();
      calls = [];
      donateAnswers = [paidPause];
      const panel = await signedInGive();
      const entry25 = donates()[0];
      assert.isDefined(entry25);
      const key = String(entry25.body.key);

      if (close === "button") {
        fireEvent.click(
          within(panel).getByRole("button", { name: "Don't give again" }),
        );
      } else {
        fireEvent.keyDown(panel, { key: "Escape" });
      }

      await screen.findByText("This page didn't take another payment.");
      expect(
        screen.queryByRole("region", { name: /earlier gift/i }),
      ).toBeNull();
      await waitFor(() => expect(storedGiftKeys()).not.toContain(key));
      const { held } = pageLocks;
      await waitFor(() => expect(held.size).toBe(0));
      expect(stripe.confirms).toEqual([]);
    }
  });

  it("an earlier payment that could not be checked asks to continue or stop, and Continue sends confirmed_unchecked", async () => {
    donateAnswers = [
      paused({ state: "unavailable", amountCents: 2500 }),
      created(),
    ];
    const panel = await signedInGive();
    expect(panel.textContent).toMatch(
      /We couldn't check your earlier payment\. This page hasn't taken another payment\. Continue with this \$25(\.00)? gift or stop here\./,
    );
    expect(
      within(panel).getByRole("button", { name: "Stop here" }),
    ).toBeTruthy();

    const go = within(panel).getByRole("button", {
      name: /^Continue with this \$25(\.00)? gift$/,
    });

    await waitFor(() => expect(go).not.toHaveProperty("disabled", true));
    fireEvent.click(go);
    await screen.findByText("Your gift was received.");
    const entry26 = donates()[1];
    assert.isDefined(entry26);
    expect(entry26.body.repeatDecision).toBe("confirmed_unchecked");
  });

  it("a processing gift says it is still processing, with its age in words", async () => {
    for (const [minutes, age] of [
      [0, "just now"],
      [1, "about a minute ago"],
    ] as const) {
      cleanup();
      window.localStorage.clear();
      newPage();
      pageLocks = browserLocks();
      calls = [];
      donateAnswers = [
        paused({
          state: "processing",
          priorAmountCents: 2500,
          minutesAgo: minutes,
          amountCents: 2500,
        }),
      ];
      const panel = await signedInGive();
      expect(panel.textContent).toMatch(
        new RegExp(
          `A \\$25(\\.00)? gift to this fund from ${age} is still processing\\. This page hasn't taken another payment\\.`,
        ),
      );
    }
  });

  it("changing the gift while the panel is open closes it and drops its key", async () => {
    donateAnswers = [paidPause];
    await signedInGive();
    const entry27 = donates()[0];
    assert.isDefined(entry27);
    const key = String(entry27.body.key);
    fireEvent.click(screen.getByRole("checkbox", { name: /Give anonymously/ }));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: /earlier gift/i }),
      ).toBeNull(),
    );
    await waitFor(() => expect(storedGiftKeys()).not.toContain(key));
    expect(stripe.confirms).toEqual([]);
  });

  it("a limit on Give again says nothing was charged and keeps the gift", async () => {
    donateAnswers = [
      paidPause,
      {
        status: 429,
        body: {
          error: "too_many_requests",
          retryAfterSeconds: 40,
          bucket: "person",
        },
      },
    ];
    const panel = await signedInGive();

    const again = within(panel).getByRole("button", {
      name: /^Give \$25(\.00)? again$/,
    });

    await waitFor(() => expect(again).not.toHaveProperty("disabled", true));
    fireEvent.click(again);
    const region = await alerted();
    expect(region.textContent).toMatch(/wasn't charged/);
    expect(stripe.confirms).toEqual([]);
  });
});

describe("AL-2681 item 61 fix round: whatever changes the gift lets its key and lock go, focus comes back to Give, and the words hold (R6, R7, R9)", () => {
  const WORKER_ID = "44444444-4444-4444-8444-444444444444";

  const paidPause: Answer = {
    status: 200,
    body: {
      repeatCheck: {
        state: "paid",
        priorAmountCents: 2500,
        minutesAgo: 5,
        amountCents: 2500,
      },
    },
  };

  const region = () => screen.queryByRole("region", { name: /earlier gift/i });

  const configWith = (body: {
    wayBackHost?: string;
    recipientName?: string | null;
  }) => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: null,
        nameStart: "show",
        ...body,
      },
    };
  };

  const freshPage = () => {
    cleanup();
    window.localStorage.clear();
    newPage();
    pageLocks = browserLocks();
    calls = [];
  };

  async function signedInGive(
    over: Partial<React.ComponentProps<typeof CheckoutPageClient>> = {},
  ) {
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
          ...over,
        })}
      />,
    );
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());

    return await openedPanel();
  }

  async function letGo(key: string) {
    await waitFor(() => expect(region()).toBeNull());
    await waitFor(() => expect(storedGiftKeys()).not.toContain(key));
    await waitFor(() => expect(pageLocks.held.size).toBe(0));
  }

  it("R6: on Core giving as a guest is the link to the organization's website, not a switch in place: the open panel offers it with the gift's terms, and following it sends nothing (AL-2671 N5 part 2 PR 2)", async () => {
    configWith({ wayBackHost: "ministry.example.test" });
    donateAnswers = [paidPause, created()];
    await signedInGive();
    expect(region()).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Give as a guest instead" }),
    ).toBeNull();
    const guest = screen.getByRole("link", { name: "Give as a guest instead" });
    expect(guest.getAttribute("href")).toBe(
      `https://ministry.example.test/checkout?fund_id=${FUND}&amount=25.00&coverFees=0`,
    );
    fireEvent.click(guest);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(donates()).toHaveLength(1);
    expect(stripe.confirms).toEqual([]);
  });

  it("R6: an amount edited to one that cannot be given closes the panel and lets the key and the lock go", async () => {
    for (const typed of ["", "0.10"]) {
      freshPage();
      donateAnswers = [paidPause];
      await signedInGive();
      const entry28 = donates()[0];
      assert.isDefined(entry28);
      const key = String(entry28.body.key);
      typeInto(screen.getByLabelText("Amount (USD)"), typed);
      await letGo(key);
      expect(stripe.confirms).toEqual([]);
    }
  });

  it("R6: a card error on Give again keeps the panel, so an edit, Stop or Escape still lets the key and the lock go", async () => {
    for (const close of ["edit", "stop", "escape"] as const) {
      freshPage();
      donateAnswers = [paidPause, created()];
      const panel = await signedInGive();
      const entry29 = donates()[0];
      assert.isDefined(entry29);
      const key = String(entry29.body.key);

      const again = within(panel).getByRole("button", {
        name: /^Give \$25(\.00)? again$/,
      });

      await waitFor(() => expect(again).not.toHaveProperty("disabled", true));
      stripe.submit.mockResolvedValueOnce({
        error: {
          type: "validation_error",
          message: "Your card's security code is incomplete.",
        },
      });
      fireEvent.click(again);
      await screen.findByText("Your card's security code is incomplete.");
      expect(region()).not.toBeNull();
      expect(donates()).toHaveLength(1);

      if (close === "edit") {
        typeInto(screen.getByLabelText("Amount (USD)"), "50");
      } else if (close === "stop") {
        fireEvent.click(
          within(
            screen.getByRole("region", { name: /earlier gift/i }),
          ).getByRole("button", { name: "Don't give again" }),
        );
      } else {
        fireEvent.keyDown(
          screen.getByRole("region", { name: /earlier gift/i }),
          { key: "Escape" },
        );
      }

      await letGo(key);
      expect(stripe.confirms).toEqual([]);
    }
  });

  it("R7: Don't give again and Escape give focus back to Give", async () => {
    for (const close of ["button", "escape"] as const) {
      freshPage();
      donateAnswers = [paidPause];
      const panel = await signedInGive();

      if (close === "button") {
        fireEvent.click(
          within(panel).getByRole("button", { name: "Don't give again" }),
        );
      } else {
        fireEvent.keyDown(panel, { key: "Escape" });
      }

      await screen.findByText(CHECKOUT_WORDS.repeatStopped);
      await waitFor(() => expect(document.activeElement).toBe(giveButton()));
    }
  });

  it("R7: Escape from another field of the form stops while the panel is open", async () => {
    donateAnswers = [paidPause];
    await signedInGive();
    const entry30 = donates()[0];
    assert.isDefined(entry30);
    const key = String(entry30.body.key);
    const box = screen.getByRole("checkbox", { name: /Give anonymously/ });
    box.focus();
    fireEvent.keyDown(box, { key: "Escape" });
    await screen.findByText(CHECKOUT_WORDS.repeatStopped);
    await letGo(key);
    expect(stripe.confirms).toEqual([]);
  });

  it("R7: the stop sentence carries the link back to the host the person came from", async () => {
    configWith({ wayBackHost: "ministry.example.test" });
    donateAnswers = [paidPause];
    const panel = await signedInGive();
    fireEvent.click(
      within(panel).getByRole("button", { name: "Don't give again" }),
    );
    const alert = await alerted();
    expect(alert.textContent).toContain(CHECKOUT_WORDS.repeatStopped);
    expect(
      within(alert)
        .getByRole("link", { name: "Back to ministry.example.test" })
        .getAttribute("href"),
    ).toBe("https://ministry.example.test");
  });

  it("R9: Tab goes from the confirm button to the stop button, and both are reachable", async () => {
    donateAnswers = [paidPause];
    const panel = await signedInGive();
    const buttons = within(panel).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      expect.stringMatching(/^Give \$25(\.00)? again$/),
      "Don't give again",
    ]);

    for (const button of buttons) {
      expect(button.tabIndex).toBe(0);
    }
  });

  it("R9: while the panel holds the gift, a second tab with the same terms is told the gift is open in another tab", async () => {
    donateAnswers = [paidPause];
    await signedInGive();

    const other = createGiftBook({
      locks: navigator.locks,
      events: null,
    });

    const claimed = await other.claim(
      {
        lines: [{ fundId: FUND, amountCents: 2500 }],
        coverFees: false,
        isAnonymous: false,
        surface: "donor_account",
        mode: "signed_in",
        contact: { email: "dana@example.test" },
        sourceSiteId: null,
      },
      window.localStorage,
      {
        tab: null,
        target: `user:${userIdOf("dana@example.test")}|fund:${FUND}`,
      },
    );

    expect(claimed).toEqual({ state: "busy" });
    expect(claimWords({ state: "busy" })).toBe(CHECKOUT_WORDS.openElsewhere);
  });

  it("R9: a withheld name says this missionary or this fund, and control characters never reach the panel", async () => {
    expect(repeatRecipient("missionary", null)).toBe("this missionary");
    expect(repeatRecipient("fund", null)).toBe("this fund");
    expect(repeatRecipient("missionary", "\u0007\u0085 \n")).toBe(
      "this missionary",
    );
    expect(
      repeatRecipient("fund", "Clean\u0000 Water\u009B\u007F Fund\n"),
    ).toBe("Clean Water Fund");

    const workerLink = {
      ...props().link,
      target: { kind: "missionary" as const, id: WORKER_ID },
    };

    configWith({ recipientName: null });
    donateAnswers = [paidPause];
    const withheld = await signedInGive({ link: workerLink });
    expect(withheld.textContent).toMatch(
      /You started a \$25(\.00)? gift to this missionary about 5 minutes ago\./,
    );
    freshPage();
    configWith({ recipientName: "Field\u0007 Team\u009B North" });
    donateAnswers = [paidPause];
    const named = await signedInGive({ link: workerLink });
    expect(named.textContent).toMatch(
      /gift to Field Team North about 5 minutes ago\./,
    );
  });
});

describe("AL-2681 item 61 addendum: after Stop nothing is sent, a prompt belongs to the terms on the page, and Escape is heard from every gift control (B2, B3, B4)", () => {
  const paidPause: Answer = {
    status: 200,
    body: {
      repeatCheck: {
        state: "paid",
        priorAmountCents: 2500,
        minutesAgo: 5,
        amountCents: 2500,
      },
    },
  };

  const region = () => screen.queryByRole("region", { name: /earlier gift/i });

  async function ready() {
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
  }

  async function signedInGive() {
    await ready();
    fireEvent.click(giveButton());

    return await openedPanel();
  }

  function gateFirstDonate() {
    const original = globalThis.fetch;

    const { promise: gate, resolve: open }: PromiseWithResolvers<void> =
      Promise.withResolvers();

    const state = { calls: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url !== "/api/donate") {
          return await original(url, init);
        }

        state.calls += 1;
        const first = state.calls === 1;
        const response = await original(url, init);

        if (first) {
          await gate;
        }

        return response;
      }),
    );

    return { open: () => open(), state };
  }

  it("B2: while Give again's card step is awaited, Stop and Escape are inert and say nothing; the gift then goes on with the decision on its key", async () => {
    donateAnswers = [paidPause, created()];
    const panel = await signedInGive();

    const again = within(panel).getByRole("button", {
      name: /^Give \$25(\.00)? again$/,
    });

    await waitFor(() => expect(again).not.toHaveProperty("disabled", true));
    let release: (value: SubmitResult) => void = () => undefined;
    stripe.submit.mockImplementationOnce(
      () =>
        new Promise<SubmitResult>((resolve) => {
          release = resolve;
        }),
    );
    fireEvent.click(again);
    await waitFor(() =>
      expect(region()?.getAttribute("aria-busy")).toBe("true"),
    );

    const stop = within(
      screen.getByRole("region", { name: /earlier gift/i }),
    ).getByRole("button", {
      name: "Don't give again",
    });

    expect(stop).toHaveProperty("disabled", true);
    fireEvent.click(stop);
    fireEvent.keyDown(screen.getByRole("region", { name: /earlier gift/i }), {
      key: "Escape",
    });
    expect(screen.queryByText(CHECKOUT_WORDS.repeatStopped)).toBeNull();
    expect(region()).not.toBeNull();
    release({});
    await screen.findByText("Your gift was received.");
    expect(donates()).toHaveLength(2);
    const entry31 = donates()[1];
    assert.isDefined(entry31);
    const entry32 = donates()[0];
    assert.isDefined(entry32);
    expect(entry31.body).toMatchObject({
      key: entry32.body.key,
      repeatDecision: "confirmed_repeat",
    });
    expect(screen.queryByText(CHECKOUT_WORDS.repeatStopped)).toBeNull();
  });

  async function holdFirstRequest(guestLink: boolean) {
    const gated = gateFirstDonate();
    donateAnswers = [paidPause];

    if (guestLink) {
      configAnswer = {
        status: 200,
        body: {
          publishableKey: "pk_test_1",
          connectedAccountId: "acct_1",
          wayBackHost: "ministry.example.test",
        },
      };
    }

    await ready();
    fireEvent.click(giveButton());
    await waitFor(() => expect(gated.state.calls).toBe(1));
    const entry33 = donates()[0];
    assert.isDefined(entry33);
    const key = String(entry33.body.key);

    return { gated, key };
  }

  it("B3: an amount edited while the first request is in flight drops its answer: no prompt for the old terms, the lock is let go and the key is kept as the store held it (last list C1); on Core the guest link is inert while the gift is given (AL-2671 N5 part 2 PR 2)", async () => {
    const { gated, key } = await holdFirstRequest(false);
    typeInto(screen.getByLabelText("Amount (USD)"), "50");
    gated.open();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    expect(region()).toBeNull();
    expect(storedGiftKeys()).toContain(key);
    await waitFor(() => expect(pageLocks.held.size).toBe(0));
    expect(stripe.confirms).toEqual([]);
  });

  it("B3: a press of the guest link while the first request is in flight drops its answer: no prompt for the old terms, the lock is let go and the key is kept as the store held it (last list C1); on Core the guest link is inert while the gift is given (AL-2671 N5 part 2 PR 2)", async () => {
    const { gated } = await holdFirstRequest(true);

    const guest = screen.getByRole("link", {
      name: "Give as a guest instead",
    });

    expect(guest.getAttribute("aria-disabled")).toBe("true");
    expect(fireEvent.click(guest)).toBe(false);
    gated.open();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    expect(region()).not.toBeNull();
  });

  it.each(["checkout-amount", "checkout-cover"])(
    "B4: Escape with focus on #%s stops the open prompt",
    async (field) => {
      donateAnswers = [paidPause];
      await signedInGive();
      const entry34 = donates()[0];
      assert.isDefined(entry34);
      const key = String(entry34.body.key);
      const target = document.querySelector<HTMLElement>(`#${field}`);
      assert.isNotNull(target);
      expect(target).toBeTruthy();
      target.focus();
      fireEvent.keyDown(target, { key: "Escape" });
      await screen.findByText(CHECKOUT_WORDS.repeatStopped);
      await waitFor(() => expect(region()).toBeNull());
      await waitFor(() => expect(storedGiftKeys()).not.toContain(key));
    },
  );
});

describe("AL-2681 item 61 last list: a dropped answer forgets no key, the gift's controls are inert while it is given, and the terms are everything the gift sends (C1, C2, C3)", () => {
  const paidPause: Answer = {
    status: 200,
    body: {
      repeatCheck: {
        state: "paid",
        priorAmountCents: 2500,
        minutesAgo: 5,
        amountCents: 2500,
      },
    },
  };

  const region = () => screen.queryByRole("region", { name: /earlier gift/i });

  function gateDonate(which: number) {
    const original = globalThis.fetch;

    const { promise: gate, resolve: open }: PromiseWithResolvers<void> =
      Promise.withResolvers();

    const state = { calls: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url !== "/api/donate") {
          return await original(url, init);
        }

        state.calls += 1;
        const mine = state.calls;
        const response = await original(url, init);

        if (mine === which) {
          await gate;
        }

        return response;
      }),
    );

    return { open: () => open(), state };
  }

  it("C1: a fresh tab replays a handed-out key; the answer is dropped when the anonymity box changes in flight; the key is kept, the next press replays it and shows the 409's own sentence, and no second key is minted", async () => {
    const gated = gateDonate(2);
    donateAnswers = [
      created(),
      { status: 409, body: { error: "gift_already_completed" } },
      { status: 409, body: { error: "gift_already_completed" } },
    ];
    await secondTab();
    await waitFor(() => expect(gated.state.calls).toBe(2));
    const entry35 = donates()[0];
    assert.isDefined(entry35);
    const key = String(entry35.body.key);
    const entry36 = donates()[1];
    assert.isDefined(entry36);
    expect(entry36.body.key).toBe(key);
    fireEvent.click(screen.getByRole("checkbox", { name: /Give anonymously/ }));
    gated.open();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    const box = screen.queryByRole("checkbox", { name: /Give anonymously/ });

    if (box && box.getAttribute("aria-checked") === "true") {
      fireEvent.click(box);
    }

    if (screen.queryByRole("button", { name: /^Give( \$\S+)?$/ })) {
      await waitForEnabledGive();
      fireEvent.click(giveButton());
    }

    await expect(screen.findByText(ALREADY_RECEIVED)).resolves.toBeTruthy();
    expect(donates().every((d) => d.body.key === key)).toBe(true);
    expect(storedGiftKeys()).toEqual([key]);
  });

  it("C2: while the card step is awaited every control that feeds the gift is inert, the checkout says it is busy, and Give keeps focus; a card error brings them all back with focus on Give", async () => {
    render(<CheckoutPageClient {...props()} />);
    await fill();
    let release: (value: SubmitResult) => void = () => undefined;
    stripe.submit.mockImplementationOnce(
      () =>
        new Promise<SubmitResult>((resolve) => {
          release = resolve;
        }),
    );
    const give = giveButton();
    give.focus();
    fireEvent.click(give);
    const root = document.querySelector("[data-checkout-gift]");
    assert.isNotNull(root);
    await waitFor(() => expect(root.getAttribute("aria-busy")).toBe("true"));

    const controls = [
      "checkout-amount",
      "checkout-cover",
      "checkout-anonymous",
      "checkout-email",
      "checkout-first-name",
      "checkout-last-name",
    ].map((id) => {
      const control = document.querySelector(`#${id}`);
      assert.isNotNull(control);

      return control;
    });

    for (const control of controls) {
      expect(inert(control), control.id).toBe(true);
    }

    expect(give.getAttribute("aria-disabled")).toBe("true");
    expect(give).not.toHaveProperty("disabled", true);
    expect(document.activeElement).toBe(give);
    release({
      error: {
        type: "validation_error",
        message: "Your card number is incomplete.",
      },
    });
    await screen.findByText("Your card number is incomplete.");
    await waitFor(() => {
      for (const control of controls) {
        expect(inert(control), control.id).toBe(false);
      }

      expect(root.getAttribute("aria-busy")).not.toBe("true");
    });
    expect(document.activeElement).toBe(giveButton());
  });

  it("C2: while the request is in flight the controls stay inert, and a refusal brings them back", async () => {
    const gated = gateDonate(1);
    donateAnswers = [{ status: 503, body: { error: "giving_unavailable" } }];
    render(<CheckoutPageClient {...props()} />);
    await fill();
    fireEvent.click(giveButton());
    await waitFor(() => expect(gated.state.calls).toBe(1));
    const amount = document.querySelector("#checkout-amount");
    assert.isNotNull(amount);
    expect(inert(amount)).toBe(true);
    gated.open();
    await alerted();
    await waitFor(() => expect(inert(amount)).toBe(false));
  });

  it("C2: Confirm keeps focus through its card step, and after a card error focus is still on Confirm", async () => {
    donateAnswers = [paidPause, created()];
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    const panel = await openedPanel();

    const confirm = within(panel).getByRole("button", {
      name: /^Give \$25(\.00)? again$/,
    });

    await waitFor(() => expect(confirm).not.toHaveProperty("disabled", true));
    let release: (value: SubmitResult) => void = () => undefined;
    stripe.submit.mockImplementationOnce(
      () =>
        new Promise<SubmitResult>((resolve) => {
          release = resolve;
        }),
    );
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(confirm.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(confirm).not.toHaveProperty("disabled", true);
    expect(document.activeElement).toBe(confirm);
    release({
      error: { type: "validation_error", message: "Your card expired." },
    });
    await screen.findByText("Your card expired.");
    expect(document.activeElement).toBe(confirm);
    expect(confirm.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("C3: an answer that arrives after the signed-in address changed is dropped and its lock let go", async () => {
    const gated = gateDonate(1);
    donateAnswers = [paidPause];

    const view = render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );

    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await waitFor(() => expect(gated.state.calls).toBe(1));
    view.rerender(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "other@example.test",
        })}
      />,
    );
    gated.open();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(region()).toBeNull();
    await waitFor(() => expect(pageLocks.held.size).toBe(0));
  });
});

describe("N5 part 2 invariant 4 (AL-2671): on an organization's name the checkout offers no sign-in link, and giving signed in only by the hand-off to Core", () => {
  it("'Give signed in' is not rendered without Core's address or without the Site", async () => {
    for (const over of [
      { accountOrigin: null, siteId: SITE },
      { accountOrigin: "https://give.asymmetric.al", siteId: null },
    ]) {
      const view = render(
        <CheckoutPageClient
          {...props({
            accountLinks: false,
            websiteHost: "www.hope-mission.org",
            ...over,
          })}
        />,
      );

      await expect(
        screen.findByLabelText("Amount (USD)"),
      ).resolves.toBeTruthy();
      expect(
        screen.queryByRole("link", { name: "Give signed in" }),
        JSON.stringify(over),
      ).toBeNull();
      view.unmount();
    }
  });

  it("'Sign in to give from your account' is not rendered on an organization's name, on the website or on the account surface", async () => {
    for (const over of [{}, { surface: "donor_account" as const }]) {
      const view = render(
        <CheckoutPageClient {...props({ accountLinks: false, ...over })} />,
      );

      await new Promise((resolve) => {
        setTimeout(resolve, 120);
      });
      expect(
        screen.queryByRole("link", {
          name: "Sign in to give from your account",
        }),
        JSON.stringify(over),
      ).toBeNull();
      expect(document.querySelector('a[href^="/login"]')).toBeNull();
      view.unmount();
    }
  });

  it("AL-2671 N6 3f B1 & B2: withholds pre-upgrade untagged payment and cross-owner signed-in payment from a different signed-in donor", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");

    const { browserSessionCookiePolicy } =
      await import("../../../../packages/database/session-cookie");

    const policy = browserSessionCookiePolicy();
    assert.isNotNull(policy);

    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "legacy-k",
        clientSecret: "pi_legacy_secret",
        account: "acct_1",
        publishableKey: "pk_test_1",
        target: { kind: "fund", id: FUND },
      }),
    );
    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=sig-donor-b; Path=/`,
      document.URL,
    );

    const first = render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "b@example.test",
        })}
      />,
    );

    await new Promise((resolve) => {
      setTimeout(resolve, 40);
    });
    expect(stripe.retrieved).toEqual([]);
    first.unmount();

    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "donor-a-k",
        clientSecret: "pi_a_secret",
        account: "acct_1",
        publishableKey: "pk_test_1",
        target: { kind: "fund", id: FUND },
        mode: "signed_in",
        owner: "sig-donor-a",
      }),
    );

    const second = render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "b@example.test",
        })}
      />,
    );

    await new Promise((resolve) => {
      setTimeout(resolve, 40);
    });
    expect(stripe.retrieved).toEqual([]);
    second.unmount();

    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=; Path=/; Max-Age=0`,
      document.URL,
    );
    vi.unstubAllEnvs();
  });

  it("keeps this session's held signed-in payment when the sign-in lookup fails, and forgets it once the browser holds no session or another one", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");

    const { browserSessionCookiePolicy } =
      await import("../../../../packages/database/session-cookie");

    const policy = browserSessionCookiePolicy();
    assert.isNotNull(policy);

    const stored = JSON.stringify({
      key: "donor-a-k",
      clientSecret: "pi_a_secret",
      account: "acct_1",
      publishableKey: "pk_test_1",
      target: { kind: "fund", id: FUND },
      mode: "signed_in",
      owner: "sig-donor-a",
    });

    const reload = async () => {
      const view = render(
        <CheckoutPageClient
          {...props({ surface: "donor_account", signedInEmail: null })}
        />,
      );

      await new Promise((resolve) => {
        setTimeout(resolve, 40);
      });
      view.unmount();

      return window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE);
    };

    try {
      window.sessionStorage.setItem(GIFT_PAYMENT_STORAGE, stored);
      jsdom.cookieJar.setCookieSync(
        `${policy.signalName}=sig-donor-a; Path=/`,
        document.URL,
      );
      await expect(reload()).resolves.toBe(stored);
      expect(stripe.retrieved).toEqual([]);

      jsdom.cookieJar.setCookieSync(
        `${policy.signalName}=sig-donor-b; Path=/`,
        document.URL,
      );
      await expect(reload()).resolves.toBeNull();

      window.sessionStorage.setItem(GIFT_PAYMENT_STORAGE, stored);
      jsdom.cookieJar.setCookieSync(
        `${policy.signalName}=; Path=/; Max-Age=0`,
        document.URL,
      );
      await expect(reload()).resolves.toBeNull();
    } finally {
      jsdom.cookieJar.setCookieSync(
        `${policy.signalName}=; Path=/; Max-Age=0`,
        document.URL,
      );
      vi.unstubAllEnvs();
    }
  });
});

describe("AL-2671 N5 part 2 PR 2: giving signed in on Core, and a giver with no donor account there", () => {
  const ORIGIN = "https://give.asymmetric.al";
  const WEBSITE = "www.hope-mission.org";

  it("on the website, 'Give signed in' goes to Core's hand-off with the Site, the checkout, every term and the website's checkout as the public return", async () => {
    render(
      <CheckoutPageClient
        {...props({
          accountOrigin: ORIGIN,
          siteId: SITE,
          websiteHost: WEBSITE,
          websiteHomeName: WEBSITE,
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 2500,
            monthly: false,
            coverFees: true,
            sourceSiteId: null,
            returnUrl: null,
          },
        })}
      />,
    );
    const link = await screen.findByRole("link", { name: "Give signed in" });
    const url = new URL(hrefOf(link));
    expect(url.origin + url.pathname).toBe(`${ORIGIN}/auth/hand-off`);
    expect([...url.searchParams]).toEqual([
      ["site", SITE],
      ["to", "checkout"],
      ["fund_id", FUND],
      ["amount", "25.00"],
      ["coverFees", "1"],
      [
        "return",
        `https://${WEBSITE}/checkout?fund_id=${FUND}&amount=25.00&coverFees=1`,
      ],
    ]);
  });

  it("beside 'Give signed in', says before anyone leaves that it is for people who already have a donor account here, and that others give on this page as a guest (FR-102)", async () => {
    render(
      <CheckoutPageClient
        {...props({
          accountOrigin: ORIGIN,
          siteId: SITE,
          websiteHost: WEBSITE,
        })}
      />,
    );
    const link = await screen.findByRole("link", { name: "Give signed in" });
    const id = link.getAttribute("aria-describedby");
    assert.isNotNull(id);
    const words = document.querySelector(`#${id}`);
    assert.isNotNull(words);
    expect(words.textContent).toBe(
      "For people who already have a donor account with this ministry. New here? Give as a guest on this page: you don't need an account.",
    );
    expect(words.className).not.toContain("invisible");
  });

  it("beside 'Sign in to give from your account' on Core, says the same before anyone signs in, and points others to the ministry's website (FR-102)", async () => {
    render(
      <CheckoutPageClient
        {...props({ surface: "donor_account", accountLinks: true })}
      />,
    );

    const link = await screen.findByRole("link", {
      name: "Sign in to give from your account",
    });

    const id = link.getAttribute("aria-describedby");
    assert.isNotNull(id);
    expect(document.querySelector(`#${id}`)?.textContent).toBe(
      "For people who already have a donor account with this ministry. New here? Go back to the ministry's website and give as a guest: you don't need an account.",
    );
  });

  it("still gives the website's checkout as the return when the website has no live home page", async () => {
    render(
      <CheckoutPageClient
        {...props({
          accountOrigin: ORIGIN,
          siteId: SITE,
          websiteHost: WEBSITE,
          websiteHomeName: null,
        })}
      />,
    );

    const link = await screen.findByRole("link", { name: "Give signed in" });

    const back = new URL(
      new URL(hrefOf(link)).searchParams.get("return") ?? "",
    );

    expect(back.origin + back.pathname).toBe(`https://${WEBSITE}/checkout`);
    expect(back.searchParams.get("fund_id")).toBe(FUND);
  });

  it.each([
    [`${WEBSITE}:3000`, false],
    [`${WEBSITE}:3000`, true],
    [`${WEBSITE}.`, false],
  ])(
    "keeps the gift but omits a return that Core would refuse, for a website opened as %s (monthly %s)",
    async (websiteHost, monthly) => {
      const client = props({
        accountOrigin: ORIGIN,
        siteId: SITE,
        websiteHost,
        websiteHomeName: null,
      });

      render(
        <CheckoutPageClient {...client} link={{ ...client.link, monthly }} />,
      );
      const link = await screen.findByRole("link", { name: "Give signed in" });
      const url = new URL(hrefOf(link));
      expect(url.origin + url.pathname).toBe(`${ORIGIN}/auth/hand-off`);
      expect(url.searchParams.get("site")).toBe(SITE);
      expect(url.searchParams.get("fund_id")).toBe(FUND);
      expect(url.searchParams.get("amount")).toBe("25.00");
      expect(url.searchParams.get("frequency")).toBe(
        monthly ? "monthly" : null,
      );
      expect(url.searchParams.has("return")).toBe(false);
    },
  );

  it("on the website with a monthly link, the monthly notice offers 'Give signed in', and it keeps monthly", async () => {
    render(
      <CheckoutPageClient
        {...props({
          accountOrigin: ORIGIN,
          siteId: SITE,
          websiteHost: WEBSITE,
          websiteHomeName: WEBSITE,
          link: {
            target: { kind: "missionary", id: FUND },
            amountCents: 2500,
            monthly: true,
            coverFees: false,
            sourceSiteId: null,
            returnUrl: null,
          },
        })}
      />,
    );
    const link = await screen.findByRole("link", { name: "Give signed in" });
    const url = new URL(hrefOf(link));
    expect(url.searchParams.get("missionary_id")).toBe(FUND);
    expect(url.searchParams.get("frequency")).toBe("monthly");
    expect(url.searchParams.get("return")).toBe(
      `https://${WEBSITE}/checkout?missionary_id=${FUND}&amount=25.00&frequency=monthly&coverFees=0`,
    );
  });

  it("a 403 no_donor_account from the config says so and links to giving as a guest on the organization's website with the gift's terms; no payment form, nothing is sent", async () => {
    configAnswer = {
      status: 403,
      body: { error: "no_donor_account", guestGivingHost: WEBSITE },
    };
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 2500,
            monthly: false,
            coverFees: true,
            sourceSiteId: SITE,
            returnUrl: null,
          },
        })}
      />,
    );
    await expect(
      screen.findByText(CHECKOUT_WORDS.noDonorAccount),
    ).resolves.toBeTruthy();

    const guest = screen.getByRole("link", {
      name: `Give as a guest on ${WEBSITE}`,
    });

    expect(guest.getAttribute("href")).toBe(
      `https://${WEBSITE}/checkout?fund_id=${FUND}&amount=25.00&coverFees=1`,
    );
    expect(screen.queryByTestId("payment-element")).toBeNull();
    expect(stripe.loads).toEqual([]);
    expect(donates()).toEqual([]);
  });

  it("a 403 no_donor_account with no website says so and offers no link", async () => {
    configAnswer = {
      status: 403,
      body: { error: "no_donor_account", guestGivingHost: null },
    };
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );
    await expect(
      screen.findByText(CHECKOUT_WORDS.noDonorAccount),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("link", { name: /Give as a guest/ })).toBeNull();
    expect(screen.queryByTestId("payment-element")).toBeNull();
  });

  it("a 403 no_donor_account from the intake (the account ended after the config read) says so with the guest link, and nothing is confirmed", async () => {
    donateAnswers = [
      {
        status: 403,
        body: { error: "no_donor_account", guestGivingHost: WEBSITE },
      },
    ];
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    const alert = await alerted();
    expect(alert.textContent).toContain(CHECKOUT_WORDS.noDonorAccount);
    expect(
      within(alert)
        .getByRole("link", { name: `Give as a guest on ${WEBSITE}` })
        .getAttribute("href"),
    ).toBe(
      `https://${WEBSITE}/checkout?fund_id=${FUND}&amount=25.00&coverFees=0`,
    );
    expect(stripe.confirms).toEqual([]);
  });

  it("after a gift on Core, the way back is the public return when it is on the organization's website", async () => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: WEBSITE,
      },
    };
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 2500,
            monthly: false,
            coverFees: false,
            sourceSiteId: SITE,
            returnUrl: `https://${WEBSITE}/about-us`,
          },
        })}
      />,
    );
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText("Your gift was received.");
    expect(
      screen
        .getByRole("link", { name: `Back to ${WEBSITE}` })
        .getAttribute("href"),
    ).toBe(`https://${WEBSITE}/about-us`);
  });

  it("signed out on Core, the page asks for no config and offers the sign-in link with no unavailable notice", async () => {
    render(<CheckoutPageClient {...props({ surface: "donor_account" })} />);
    await expect(
      screen.findByRole("link", {
        name: "Sign in to give from your account",
      }),
    ).resolves.toBeTruthy();
    expect(calls).toEqual([]);
    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
  });

  it("a config read that answers 401 (the sign-in ended) offers the sign-in link, not the unavailable notice", async () => {
    configAnswer = { status: 401, body: { error: "sign_in_required" } };
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );
    await expect(
      screen.findByRole("link", {
        name: "Sign in to give from your account",
      }),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
    expect(screen.queryByTestId("payment-element")).toBeNull();
  });

  it("signed in on Core with giving off, says giving is unavailable and never offers to sign in", async () => {
    configAnswer = { status: 503, body: { error: "giving_unavailable" } };
    render(
      <CheckoutPageClient
        {...props({
          surface: "donor_account",
          signedInEmail: "dana@example.test",
        })}
      />,
    );
    await expect(screen.findByText(UNAVAILABLE)).resolves.toBeTruthy();
    expect(
      screen.queryByRole("link", { name: "Sign in to give from your account" }),
    ).toBeNull();
    expect(screen.queryByTestId("payment-element")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    expect(donates()).toEqual([]);
  });
});

describe("AL-2671 N5 part 2 PR 2 fix round: a held payment is its own account's, and is read or confirmed only while that login may still give (H3, H4, A1, A2, N2, N17)", () => {
  const ORIGIN = "https://give.asymmetric.al";
  const WEBSITE = "www.hope-mission.org";
  beforeEach(setupCheckoutSessionSignal);
  const DANA = "dana@example.test";

  const NO_ACCOUNT_UNCONFIRMED =
    /isn't a donor account with this ministry.*could not confirm what happened to your earlier payment/;

  const configReads = () =>
    calls.filter((c) => c.url === "/api/checkout/config");

  const noAccount: Answer = {
    status: 403,
    body: { error: "no_donor_account", guestGivingHost: WEBSITE },
  };

  const suspended: Answer = {
    status: 503,
    body: { error: "giving_unavailable" },
  };

  function core(
    over: Partial<React.ComponentProps<typeof CheckoutPageClient>> = {},
    monthly = false,
  ) {
    return props({
      surface: "donor_account",
      signedInEmail: DANA,
      link: {
        target: { kind: "fund", id: FUND },
        amountCents: 2500,
        monthly,
        coverFees: false,
        sourceSiteId: SITE,
        returnUrl: null,
      },
      ...over,
    });
  }

  async function giveOnCore(outcome: Outcome) {
    stripe.outcomes = [outcome];
    const view = render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText(
      outcome === "succeed"
        ? "Your gift was received."
        : /We lost the connection/,
    );

    return view;
  }

  function nextLoad(view: ReturnType<typeof render>) {
    view.unmount();
    newPage();
    calls = [];
    stripe.retrieved = [];
    stripe.loads = [];
  }

  const quiet = () =>
    new Promise((resolve) => {
      setTimeout(resolve, 120);
    });

  it("H3: signed out after a signed-in gift, the next load forgets the tab's payment before any read and shows nothing of it", async () => {
    nextLoad(await giveOnCore("succeed"));
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();

    const { browserSessionCookiePolicy } =
      await import("../../../../packages/database/session-cookie");

    const policy = browserSessionCookiePolicy();
    assert.isNotNull(policy);
    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=; Path=/; Max-Age=0`,
      document.URL,
    );
    render(<CheckoutPageClient {...core({ signedInEmail: null })} />);
    await expect(
      screen.findByRole("link", {
        name: "Sign in to give from your account",
      }),
    ).resolves.toBeTruthy();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
    expect(screen.queryByText("Your gift was received.")).toBeNull();
    expect(screen.queryByText(CHECKOUT_WORDS.checkingPayment)).toBeNull();
  });

  it("H3: another login in the same tab never sees the earlier login's payment: it is forgotten unread, and the page gives as the new login", async () => {
    nextLoad(await giveOnCore("succeed"));
    render(
      <CheckoutPageClient {...core({ signedInEmail: "other@example.test" })} />,
    );
    await expect(screen.findByTestId("payment-element")).resolves.toBeTruthy();
    expect(screen.getByText("Giving as other@example.test")).toBeTruthy();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
    expect(screen.queryByText("Your gift was received.")).toBeNull();
  });

  it("H3: a 403 no_donor_account on the next load shows its notice with no old result ahead of it, and the payment is never read", async () => {
    nextLoad(await giveOnCore("succeed"));
    configAnswer = noAccount;
    render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByText(CHECKOUT_WORDS.noDonorAccount),
    ).resolves.toBeTruthy();
    await quiet();
    expect(screen.queryByText("Your gift was received.")).toBeNull();
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
  });

  it("H4: a login whose donor assignment ended after the page loaded presses Give on its held payment: the server is asked first, nothing is read or confirmed, the payment is forgotten, and the refusal's own words are shown", async () => {
    stripe.outcomes = ["lost"];
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText(/We lost the connection/);
    configAnswer = noAccount;
    stripe.retrieved = [];
    const readsBefore = configReads().length;
    await waitFor(() => expect(turnstile.resets).toBe(1));
    await waitForEnabledGive();
    fireEvent.click(giveButton());

    const alert = await waitFor(() => {
      const region = screen.getByRole("alert");
      expect(region.textContent).toMatch(NO_ACCOUNT_UNCONFIRMED);

      return region;
    });

    expect(configReads()).toHaveLength(readsBefore + 1);
    expect(configReads().at(-1)?.body).toMatchObject({
      surface: "donor_account",
      targets: [{ fundId: FUND }],
      sourceSiteId: SITE,
    });
    expect(stripe.confirms).toHaveLength(1);
    expect(stripe.retrieved).toEqual([]);
    expect(donates()).toHaveLength(1);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
    expect(alert.textContent).not.toMatch(NOT_CHARGED);
    expect(
      within(alert).queryByRole("link", { name: /Give as a guest/ }),
    ).toBeNull();
  });

  it("H4, PR 3 rule 3: a structured 503 on a press's recheck reads and confirms nothing, keeps the held payment, says giving is unavailable and the payment unconfirmed, and the next press reads it", async () => {
    stripe.outcomes = ["lost"];
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText(/We lost the connection/);
    configAnswer = suspended;
    stripe.retrieved = [];
    await waitFor(() => expect(turnstile.resets).toBe(1));
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await expect(
      screen.findByText(CHECKOUT_WORDS.unavailableUnconfirmed),
    ).resolves.toBeTruthy();
    expect(stripe.confirms).toHaveLength(1);
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
    configAnswer = {
      status: 200,
      body: { publishableKey: "pk_test_1", connectedAccountId: "acct_1" },
    };
    await quiet();
    fireEvent.click(giveButton());
    await waitFor(() => expect(stripe.retrieved).toHaveLength(1));
  });

  it("H4: on the next load, a revoked login's held payment is forgotten unread, and the notice warns about the earlier payment instead of saying nothing was charged", async () => {
    nextLoad(await giveOnCore("lost"));
    configAnswer = noAccount;
    render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByText(NO_ACCOUNT_UNCONFIRMED),
    ).resolves.toBeTruthy();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBeNull();
    expect(screen.queryByText(CHECKOUT_WORDS.noDonorAccount)).toBeNull();
    expect(screen.queryByRole("link", { name: /Give as a guest/ })).toBeNull();
  });

  it("H4, PR 3 rule 3: a structured 503 on the next load keeps the signed-in held payment unread, says giving is unavailable and the payment unconfirmed, and a later load that can check reads it", async () => {
    const view = await giveOnCore("lost");
    nextLoad(view);
    configAnswer = suspended;
    const second = render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByText(CHECKOUT_WORDS.unavailableUnconfirmed),
    ).resolves.toBeTruthy();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
    nextLoad(second);
    configAnswer = {
      status: 200,
      body: { publishableKey: "pk_test_1", connectedAccountId: "acct_1" },
    };
    render(<CheckoutPageClient {...core()} />);
    await waitFor(() => expect(stripe.retrieved).toHaveLength(1));
  });

  it("PR 3 rule 3: after a received gift, a structured 503 on the next load keeps the payment unread and never says nothing was charged", async () => {
    nextLoad(await giveOnCore("succeed"));
    configAnswer = suspended;
    render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByText(CHECKOUT_WORDS.unavailableUnconfirmed),
    ).resolves.toBeTruthy();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
    expect(screen.queryByText(CHECKOUT_WORDS.unavailable)).toBeNull();
  });

  it("A1: an unknown earlier payment of this login for this designation, with 403 no_donor_account, is never called unpaid and offers no guest link", async () => {
    nextLoad(await giveOnCore("lost"));
    window.sessionStorage.clear();
    configAnswer = noAccount;
    render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByText(NO_ACCOUNT_UNCONFIRMED),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(CHECKOUT_WORDS.noDonorAccount)).toBeNull();
    expect(screen.queryByRole("link", { name: /Give as a guest/ })).toBeNull();
  });

  it("A1: another login's unknown payment in this browser does not change this login's no-account notice", async () => {
    nextLoad(await giveOnCore("lost"));
    window.sessionStorage.clear();
    configAnswer = noAccount;
    render(
      <CheckoutPageClient {...core({ signedInEmail: "other@example.test" })} />,
    );
    await expect(
      screen.findByText(CHECKOUT_WORDS.noDonorAccount),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("link", { name: `Give as a guest on ${WEBSITE}` }),
    ).toBeTruthy();
  });

  it("N2: a monthly link on Core with no donor account shows the no-account notice and its guest link, not 'Give once instead'", async () => {
    configAnswer = noAccount;
    render(<CheckoutPageClient {...core({}, true)} />);
    await expect(
      screen.findByText(CHECKOUT_WORDS.noDonorAccount),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("link", { name: `Give as a guest on ${WEBSITE}` }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Give once instead" }),
    ).toBeNull();
  });

  it("A2: on the website, 'Give signed in' is not offered while a payment is being confirmed, nor while its result is unknown", async () => {
    let release!: () => void;
    stripe.confirmGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stripe.outcomes = ["lost"];
    render(
      <CheckoutPageClient
        {...props({
          accountOrigin: ORIGIN,
          siteId: SITE,
          websiteHost: WEBSITE,
        })}
      />,
    );
    await expect(
      screen.findByRole("link", { name: "Give signed in" }),
    ).resolves.toBeTruthy();
    await fillAndGive();
    await waitFor(() => expect(stripe.confirms).toHaveLength(1));
    expect(screen.queryByRole("link", { name: "Give signed in" })).toBeNull();
    release();
    await screen.findByText(/We lost the connection/);
    expect(screen.queryByRole("link", { name: "Give signed in" })).toBeNull();
  });

  it("A2: while 'Give signed in' is withheld, an invisible stand-in with no address keeps its place, so Give does not move after a decline", async () => {
    stripe.outcomes = ["decline"];
    render(
      <CheckoutPageClient
        {...props({
          accountOrigin: ORIGIN,
          siteId: SITE,
          websiteHost: WEBSITE,
        })}
      />,
    );
    await screen.findByRole("link", { name: "Give signed in" });
    await fillAndGive();
    await screen.findByText(/declined/);
    expect(screen.queryByRole("link", { name: "Give signed in" })).toBeNull();
    const standIn = screen.getByText("Give signed in");
    expect(standIn.tagName).toBe("SPAN");
    expect(standIn.getAttribute("aria-hidden")).toBe("true");
    expect(standIn.className).toContain("invisible");
    expect(standIn.closest("a")).toBeNull();
    expect(
      screen.getByText(/^For people who already have a donor account/)
        .className,
    ).toContain("invisible");
  });

  it("N17: on the website, 'Give signed in' keeps the page's public return on the website, and falls back to the website's checkout for a return elsewhere", async () => {
    for (const [returnUrl, expected] of [
      [`https://${WEBSITE}/about-us`, `https://${WEBSITE}/about-us`],
      [
        "https://elsewhere.example/page",
        `https://${WEBSITE}/checkout?fund_id=${FUND}&amount=25.00&coverFees=0`,
      ],
    ] as const) {
      const view = render(
        <CheckoutPageClient
          {...props({
            accountOrigin: ORIGIN,
            siteId: SITE,
            websiteHost: WEBSITE,
            websiteHomeName: WEBSITE,
            link: {
              target: { kind: "fund", id: FUND },
              amountCents: 2500,
              monthly: false,
              coverFees: false,
              sourceSiteId: null,
              returnUrl,
            },
          })}
        />,
      );

      const link = await screen.findByRole("link", { name: "Give signed in" });
      expect(new URL(hrefOf(link)).searchParams.get("return"), returnUrl).toBe(
        expected,
      );
      view.unmount();
    }
  });
});

describe("AL-2671 N5 part 2 PR 2 round 2: an earlier payment that may exist keeps every guest way and the hand-off closed, in this tab and the next, and a held payment is kept until its own login can be checked", () => {
  const ORIGIN = "https://give.asymmetric.al";
  const WEBSITE = "www.hope-mission.org";
  beforeEach(setupCheckoutSessionSignal);
  const DANA = "dana@example.test";

  const NO_ACCOUNT_UNCONFIRMED =
    /isn't a donor account with this ministry.*could not confirm what happened to your earlier payment/;

  const noAccount: Answer = {
    status: 403,
    body: { error: "no_donor_account", guestGivingHost: WEBSITE },
  };

  const withWayBack = () => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: WEBSITE,
      },
    };
  };

  const guestLinks = () =>
    screen.queryAllByRole("link", { name: /as a guest/ });

  function core(
    over: Partial<React.ComponentProps<typeof CheckoutPageClient>> = {},
    monthly = false,
  ) {
    return props({
      surface: "donor_account",
      signedInEmail: DANA,
      link: {
        target: { kind: "fund", id: FUND },
        amountCents: 2500,
        monthly,
        coverFees: false,
        sourceSiteId: SITE,
        returnUrl: null,
      },
      ...over,
    });
  }

  const website = () =>
    props({ accountOrigin: ORIGIN, siteId: SITE, websiteHost: WEBSITE });

  async function lostOnCore(over = {}, Client = CheckoutPageClient) {
    stripe.outcomes = ["lost"];
    const view = render(<Client {...core(over)} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText(/We lost the connection/);
    await waitFor(() => expect(turnstile.resets).toBe(1));
    await waitForEnabledGive();

    return view;
  }

  function plantHandedOut(target: string) {
    const name = `${GIFT_KEY_PREFIX}${"a".repeat(64)}`;
    window.localStorage.setItem(
      name,
      JSON.stringify({
        key: "another-tab-key",
        at: Date.now(),
        handedOut: true,
        known: false,
        target,
      }),
    );

    return name;
  }

  function fromAnotherTab(target: string) {
    const name = plantHandedOut(target);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: name }));
    });
  }

  const quiet = () =>
    new Promise((resolve) => {
      setTimeout(resolve, 120);
    });

  it("keeps a changed amount from opening a second signed-in gift", async () => {
    await lostOnCore();
    typeInto(screen.getByLabelText("Amount (USD)"), "30.00");
    fireEvent.click(giveButton());
    await screen.findByText(CHECKOUT_WORDS.earlierUnconfirmed);
    expect(donates()).toHaveLength(1);
  });

  it("keeps a changed anonymity choice from opening a second signed-in gift", async () => {
    await lostOnCore();
    fireEvent.click(screen.getByRole("checkbox", { name: /Give anonymously/ }));
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await screen.findByText(CHECKOUT_WORDS.earlierUnconfirmed);
    expect(donates()).toHaveLength(1);
    expect(stripe.confirms).toHaveLength(1);
  });

  async function pressAgainstAnotherTab() {
    fireEvent.click(giveButton());
    expect(giveButton().getAttribute("aria-busy")).toBe("true");
    await screen.findByText(CHECKOUT_WORDS.earlierUnconfirmed);
    await waitFor(() =>
      expect(giveButton().getAttribute("aria-busy")).toBe("false"),
    );
    expect(screen.getByText(CHECKOUT_WORDS.earlierUnconfirmed)).toBeTruthy();
    expect(donates()).toEqual([]);
    expect(stripe.confirms).toEqual([]);
  }

  function gate() {
    const { promise: shut, resolve: open }: PromiseWithResolvers<void> =
      Promise.withResolvers();

    return { shut, open };
  }

  it("keeps a separate tab from starting another amount for the same designation", async () => {
    withWayBack();
    const load = gate();
    stripe.loadGate = load.shut;
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    expect(guestLinks()).toHaveLength(1);
    fromAnotherTab(DANA_SCOPE);
    await waitFor(() => expect(guestLinks()).toEqual([]));
    expect(giveButton()).toHaveProperty("disabled", true);
    load.open();
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    await pressAgainstAnotherTab();
  });

  it("keeps a separate tab from starting another amount for the same designation when the other tab hands out its payment after Give can be pressed", async () => {
    withWayBack();
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    expect(guestLinks()).toHaveLength(1);
    fromAnotherTab(DANA_SCOPE);
    await waitFor(() => expect(guestLinks()).toEqual([]));
    await pressAgainstAnotherTab();
  });

  it("keeps a separate tab from starting another amount for the same designation when the other tab hands out its payment after this press has read the shared record and before it takes the designation's sending lock", async () => {
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    const request = pageLocks.request;
    const heldWhenAsked: string[][] = [];
    pageLocks.request = (name, a, b) => {
      if (name.startsWith("asym.checkout.sending:")) {
        heldWhenAsked.push([name, ...pageLocks.held]);
        fromAnotherTab(DANA_SCOPE);
      }

      return request(name, a, b);
    };

    await pressAgainstAnotherTab();
    expect(heldWhenAsked).toEqual([
      [
        `asym.checkout.sending:${DANA_SCOPE}`,
        expect.stringMatching(new RegExp(`^${GIFT_KEY_PREFIX}`)),
      ],
    ]);
  });

  it("checks the live server session before confirmation", async () => {
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    sessionUser = null;
    fireEvent.click(giveButton());
    await waitFor(() => expect(donates()).toHaveLength(1));
    await waitFor(() =>
      expect(giveButton().getAttribute("aria-busy")).toBe("false"),
    );
    expect(stripe.confirms).toHaveLength(0);
  });

  it("keeps confirmation under the tab lock while waiting for the server session", async () => {
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (url === "/api/auth/session") {
        newPage();
      }

      return original(url, init);
    });
    render(<CheckoutPageClient {...core()} />);
    await giveIn(true);
    await screen.findByText(CHECKOUT_WORDS.lostConnection);
    expect(donates()).toHaveLength(1);
    expect(stripe.confirms).toEqual([]);
  });

  it("uses the same cautious notice with an unknown session and empty storage", async () => {
    render(
      <CheckoutPageClient
        {...core({ signedInEmail: null, sessionUnavailable: true })}
      />,
    );
    await expect(
      screen.findByText(CHECKOUT_WORDS.unavailableUnconfirmed),
    ).resolves.toBeTruthy();
  });

  it("T-7APzm8, PR 3 rule 2: while this tab's earlier payment may exist the ready form offers no 'Give as a guest instead', and a held payment's recheck refused 403 withholds it in the notice too", async () => {
    withWayBack();
    await lostOnCore();
    expect(guestLinks()).toEqual([]);
    configAnswer = noAccount;
    fireEvent.click(giveButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(
        NO_ACCOUNT_UNCONFIRMED,
      ),
    );
    expect(guestLinks()).toEqual([]);
  });

  it("A2: a website tab already open withholds 'Give signed in' once another tab hands out a payment for this designation", async () => {
    render(<CheckoutPageClient {...website()} />);
    await screen.findByTestId("payment-element");
    await quiet();
    expect(screen.getByRole("link", { name: "Give signed in" })).toBeTruthy();
    fromAnotherTab(`guest|fund:${FUND}`);
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Give signed in" })).toBeNull(),
    );
  });

  it("T-7APzm-: a no-account notice already shown turns cautious and drops its guest link once another tab hands out this login's payment for this designation", async () => {
    configAnswer = noAccount;
    render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByRole("link", {
        name: `Give as a guest on ${WEBSITE}`,
      }),
    ).resolves.toBeTruthy();
    fromAnotherTab(`login:${DANA}|fund:${FUND}`);
    await expect(
      screen.findByText(NO_ACCOUNT_UNCONFIRMED),
    ).resolves.toBeTruthy();
    expect(guestLinks()).toEqual([]);
  });

  it("T-7APzm6: a payment handed out before signed-in giving, stored with the older target form, still withholds 'Give signed in'", async () => {
    plantHandedOut(`fund:${FUND}`);
    render(<CheckoutPageClient {...website()} />);
    await screen.findByTestId("payment-element");
    await quiet();
    expect(screen.queryByRole("link", { name: "Give signed in" })).toBeNull();
  });

  it("T-7APzm7: a network failure on the next load's config keeps the tab's payment unread, and a later load that can check reads it", async () => {
    const first = await lostOnCore();
    first.unmount();
    newPage();
    stripe.retrieved = [];
    configAnswer = { status: 0, body: {} };
    const second = render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByText(CHECKOUT_WORDS.unavailableUnconfirmed),
    ).resolves.toBeTruthy();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
    second.unmount();
    newPage();
    configAnswer = {
      status: 200,
      body: { publishableKey: "pk_test_1", connectedAccountId: "acct_1" },
    };
    render(<CheckoutPageClient {...core()} />);
    await waitFor(() => expect(stripe.retrieved).toHaveLength(1));
  });

  it("T-7APzm7: a network failure on the press's recheck keeps the held payment, reads and confirms nothing, and the next press reads it", async () => {
    await lostOnCore();
    stripe.retrieved = [];
    configAnswer = { status: 0, body: {} };
    let release!: () => void;
    configGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const configAsked = () =>
      calls.filter((c) => c.url === "/api/checkout/config").length;

    const asked = configAsked();
    fireEvent.click(giveButton());
    await waitFor(() => expect(configAsked()).toBe(asked + 1));
    expect(giveButton().getAttribute("aria-busy")).toBe("true");
    release();
    await waitFor(() =>
      expect(giveButton().getAttribute("aria-busy")).toBe("false"),
    );
    configGate = null;
    await quiet();
    expect(turnstile.resets).toBe(1);
    expect(stripe.retrieved).toEqual([]);
    expect(stripe.confirms).toHaveLength(1);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(
      /We lost the connection/,
    );
    configAnswer = {
      status: 200,
      body: { publishableKey: "pk_test_1", connectedAccountId: "acct_1" },
    };
    fireEvent.click(giveButton());
    await waitFor(() => expect(stripe.retrieved).toHaveLength(1));
  });

  it("T-7APznf: a login that changes while the held payment's recheck is in flight never reads or confirms that payment", async () => {
    const view = await lostOnCore();
    stripe.retrieved = [];
    let release!: () => void;
    configGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fireEvent.click(giveButton());
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url === "/api/checkout/config"),
      ).toHaveLength(2),
    );
    view.rerender(
      <CheckoutPageClient {...core({ signedInEmail: "other@example.test" })} />,
    );
    release();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(stripe.confirms).toHaveLength(1);
  });

  it("T-7APzm_: a monthly link refused for no donor account sends the guest to the website's monthly prompt", async () => {
    configAnswer = noAccount;
    render(<CheckoutPageClient {...core({}, true)} />);

    const link = await screen.findByRole("link", {
      name: `Give as a guest on ${WEBSITE}`,
    });

    expect(new URL(hrefOf(link)).searchParams.get("frequency")).toBe("monthly");
  });

  it("T-7APznB: an amount that is not valid withholds 'Give signed in' rather than carry the last valid amount", async () => {
    render(<CheckoutPageClient {...website()} />);
    await screen.findByRole("link", { name: "Give signed in" });
    typeInto(screen.getByLabelText("Amount (USD)"), "12.345");
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Give signed in" })).toBeNull(),
    );
    expect(screen.getByText("Give signed in").tagName).toBe("SPAN");
  });

  async function readyOnCore() {
    withWayBack();
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
  }

  const CHARGED_NOTHING =
    /Nothing was charged|wasn't charged|haven't been charged/;

  it("PR 3 rule 2: a ready signed-in form already open drops 'Give as a guest instead' once another tab hands out this login's payment for this designation", async () => {
    await readyOnCore();
    expect(
      screen.getByRole("link", { name: "Give as a guest instead" }),
    ).toBeTruthy();
    fromAnotherTab(`login:${DANA}|fund:${FUND}`);
    await waitFor(() => expect(guestLinks()).toEqual([]));
  });

  it("PR 3 rule 2: a 403 no_donor_account already on screen turns cautious and drops every guest link once another tab hands out this login's payment for this designation", async () => {
    await readyOnCore();
    donateAnswers = [noAccount];
    fireEvent.click(giveButton());
    await expect(
      screen.findByRole("link", {
        name: `Give as a guest on ${WEBSITE}`,
      }),
    ).resolves.toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(CHARGED_NOTHING);
    fromAnotherTab(`login:${DANA}|fund:${FUND}`);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(
        NO_ACCOUNT_UNCONFIRMED,
      ),
    );
    expect(screen.getByRole("alert").textContent).not.toMatch(CHARGED_NOTHING);
    expect(guestLinks()).toEqual([]);
  });

  it("PR 3 rule 2: any other intake refusal already on screen stops saying nothing was charged once another tab hands out this login's payment for this designation", async () => {
    await readyOnCore();
    donateAnswers = [
      { status: 429, body: { error: "too_many_requests", bucket: "person" } },
    ];
    fireEvent.click(giveButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(CHARGED_NOTHING),
    );
    fromAnotherTab(`login:${DANA}|fund:${FUND}`);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        CHECKOUT_WORDS.unconfirmed,
      ),
    );
    expect(guestLinks()).toEqual([]);
  });

  it("PR 3 rule 1: a session that ends while the held payment's recheck is answered, with no new props, stops the press before Stripe reads or confirms anything", async () => {
    const { Client, retire } = await isolatedCheckout();
    await lostOnCore({}, Client);
    stripe.retrieved = [];
    const config = gate();
    configGate = config.shut;
    fireEvent.click(giveButton());
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url === "/api/checkout/config"),
      ).toHaveLength(2),
    );
    retire();
    config.open();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(stripe.confirms).toHaveLength(1);
  });

  it("PR 3 rule 1: a session that ends while Stripe reads the held payment, with no new props, confirms nothing", async () => {
    const { Client, retire } = await isolatedCheckout();
    await lostOnCore({}, Client);
    const read = gate();
    stripe.retrieveGate = read.shut;
    fireEvent.click(giveButton());
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url === "/api/checkout/config"),
      ).toHaveLength(2),
    );
    await quiet();
    retire();
    read.open();
    await quiet();
    expect(stripe.confirms).toHaveLength(1);
  });

  it("PR 3 rule 1: on the next load, a session that ends while Stripe's library loads reads nothing", async () => {
    const { Client, retire, forgetPageGifts } = await isolatedCheckout();
    const first = await lostOnCore({}, Client);
    first.unmount();
    forgetPageGifts();
    stripe.retrieved = [];
    stripe.loads = [];
    const load = gate();
    stripe.loadGate = load.shut;
    render(<Client {...core()} />);
    await waitFor(() => expect(stripe.loads.length).toBeGreaterThan(1));
    retire();
    load.open();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
  });

  const READY = {
    status: 200,
    body: { publishableKey: "pk_test_1", connectedAccountId: "acct_1" },
  };

  const UNREADABLE: Answer = { status: 200, body: undefined };

  const configCalls = () =>
    calls.filter((c) => c.url === "/api/checkout/config");

  it("PR 3 rule 9, T-7ARWeb: a press whose config answer is a 200 that cannot be read reads and confirms nothing and keeps the held payment; the next press, answered, reads it", async () => {
    await lostOnCore();
    stripe.retrieved = [];
    configAnswer = UNREADABLE;
    fireEvent.click(giveButton());
    await waitFor(() => expect(configCalls()).toHaveLength(2));
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(stripe.confirms).toHaveLength(1);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
    expect(screen.getByText(/We lost the connection/)).toBeTruthy();
    configAnswer = READY;
    fireEvent.click(giveButton());
    await waitFor(() => expect(stripe.retrieved).toHaveLength(1));
  });

  it("PR 3 rule 9, T-7ARWeb: a load whose config answer is a 200 that cannot be read keeps the held payment unread and says the payment is unconfirmed", async () => {
    const first = await lostOnCore();
    first.unmount();
    newPage();
    stripe.retrieved = [];
    configAnswer = UNREADABLE;
    render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByText(CHECKOUT_WORDS.unavailableUnconfirmed),
    ).resolves.toBeTruthy();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
  });

  it("PR 3 rule 9, T-7ARWeh: a load whose read of the session was unavailable keeps the held payment unread and says the payment is unconfirmed", async () => {
    const first = await lostOnCore();
    first.unmount();
    newPage();
    stripe.retrieved = [];
    render(
      <CheckoutPageClient
        {...core({ signedInEmail: null, sessionUnavailable: true })}
      />,
    );
    await expect(
      screen.findByText(CHECKOUT_WORDS.unavailableUnconfirmed),
    ).resolves.toBeTruthy();
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
  });

  it("releases the mounted form's gift claim when only the browser session signal changes", async () => {
    const response = gate();
    donateGate = response.shut;

    const { browserSessionCookiePolicy } =
      await import("../../../../packages/database/session-cookie");

    const policy = browserSessionCookiePolicy();
    assert.isNotNull(policy);
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await waitFor(() => expect(donates()).toHaveLength(1));
    expect(pageLocks.held.size).toBe(1);
    jsdom.cookieJar.setCookieSync(
      `${policy.signalName}=next-session; Path=/`,
      document.URL,
    );
    response.open();
    await waitFor(() => expect(pageLocks.held.size).toBe(0));
    expect(stripe.confirms).toEqual([]);
  });

  it("PR 3 rule 9, T-7ARWed: a session that ends while the press's claim settles lets the gift's lock go and sends nothing", async () => {
    const { Client, retire } = await isolatedCheckout();
    render(<Client {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await waitFor(() => expect(pageLocks.held.size).toBe(1), { interval: 1 });
    retire();
    await quiet();
    expect(pageLocks.held.size).toBe(0);
    expect(donates()).toEqual([]);
  });

  it("PR 3 rule 9, T-7ARWek: while a new login's config request is in flight, the previous login's ready form is not shown; the new login's answer then shows its own", async () => {
    const view = render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    let release!: () => void;
    configGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    view.rerender(
      <CheckoutPageClient {...core({ signedInEmail: "other@example.test" })} />,
    );
    await waitFor(() => expect(configCalls()).toHaveLength(2));
    expect(screen.queryByTestId("payment-element")).toBeNull();
    release();
    await expect(screen.findByTestId("payment-element")).resolves.toBeTruthy();
    expect(screen.getByText("Giving as other@example.test")).toBeTruthy();
  });

  const NEW_ADDRESS = "dana.new@example.test";

  const sameLoginNewAddress = () =>
    core({ signedInEmail: NEW_ADDRESS, signedInUserId: userIdOf(DANA) });

  const plantHeld = (owner: string) =>
    window.sessionStorage.setItem(
      GIFT_PAYMENT_STORAGE,
      JSON.stringify({
        key: "earlier-key",
        intakeId: "i-1",
        clientSecret: SECRET,
        account: "acct_1",
        publishableKey: "pk_test_1",
        target: { kind: "fund", id: FUND },
        owner,
      }),
    );

  const heldOwner = () => heldPayment().owner;

  it("PR 3 rule 8, T-7ARWeX: a giver whose confirmed address changed while a payment's result is unknown still finds it on the next load: it is read, not forgotten", async () => {
    const first = await lostOnCore();
    first.unmount();
    newPage();
    stripe.retrieved = [];
    render(<CheckoutPageClient {...sameLoginNewAddress()} />);
    await waitFor(() => expect(stripe.retrieved).toHaveLength(1));
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).not.toBeNull();
  });

  it("PR 3 rule 8, T-7ARWeX: after an address change, this login's earlier payment that may exist still withholds every guest way", async () => {
    const first = await lostOnCore();
    first.unmount();
    newPage();
    window.sessionStorage.clear();
    configAnswer = noAccount;
    render(<CheckoutPageClient {...sameLoginNewAddress()} />);
    await expect(
      screen.findByText(NO_ACCOUNT_UNCONFIRMED),
    ).resolves.toBeTruthy();
    expect(guestLinks()).toEqual([]);
  });

  it("warns about a damaged older record without using the matching email as proof of ownership", async () => {
    plantHeld(`login:${DANA}`);
    const damaged = JSON.stringify({ ...heldPayment(), target: null });
    window.sessionStorage.setItem(GIFT_PAYMENT_STORAGE, damaged);
    render(<CheckoutPageClient {...core()} />);

    await screen.findByText(CHECKOUT_WORDS.unmatchedPayment);
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(paymentReads).toEqual([]);
    expect(stripe.retrieved).toEqual([]);
    expect(stripe.confirms).toEqual([]);
    expect(window.sessionStorage.getItem(GIFT_PAYMENT_STORAGE)).toBe(damaged);
  });

  it("PR 3 rule 8: a held payment stored in the old form under another address is kept unread, not dropped", async () => {
    plantHeld("login:dana.old@example.test");
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await quiet();
    expect(stripe.retrieved).toEqual([]);
    expect(heldOwner()).toBe("login:dana.old@example.test");
  });

  it("PR 3 rule 8: a held payment stored in the old form under this login's address is read, and kept under the login itself", async () => {
    plantHeld(`login:${DANA}`);
    configAnswer = {
      status: 200,
      body: {
        ...READY.body,
        verifiedHeldKey: "earlier-key",
        actorUserId: userIdOf(DANA),
      },
    };
    render(<CheckoutPageClient {...core()} />);
    await waitFor(() => expect(stripe.retrieved).toHaveLength(1));
    expect(heldOwner()).toBe(`user:${userIdOf(DANA)}`);
  });

  it.each(["owner", "checkoutOwner"] as const)(
    "retains the verified %s while retrying an older signed-in payment after a failed reload",
    async (field) => {
      const first = await lostOnCore();
      first.unmount();

      const stored = heldPayment();
      const address = `login:${DANA}`;

      window.sessionStorage.setItem(
        GIFT_PAYMENT_STORAGE,
        JSON.stringify({
          ...stored,
          intakeId: undefined,
          ...(field === "owner"
            ? { owner: address, mode: undefined, checkoutOwner: undefined }
            : { checkoutOwner: address }),
        }),
      );
      newPage();
      configAnswer = {
        status: 200,
        body: {
          ...READY.body,
          nameStart: "show",
          verifiedHeldKey: stored.key,
          actorUserId: userIdOf(DANA),
        },
      };
      stripe.retrieveGate = Promise.reject(new Error("unavailable"));
      stripe.retrieveGate.catch(() => undefined);
      render(<CheckoutPageClient {...core()} />);

      const again = await screen.findByRole("button", { name: "Check again" });

      expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
      stripe.retrieveGate = null;
      stripe.intents.set(SECRET, { status: "requires_action", id: "pi_1" });
      fireEvent.click(again);
      await screen.findByText(CHECKOUT_WORDS.cardCheckUnfinished);
      expect(heldPayment()[field]).toBe(`user:${userIdOf(DANA)}`);
      expect(heldPayment().key).toBe(stored.key);
      await waitForEnabledGive();
      fireEvent.click(giveButton());
      await screen.findByText(CHECKOUT_WORDS.received);
      expect(paymentReads.map((read) => read.body)).toEqual([
        expect.objectContaining({ key: stored.key, paymentIntentId: "pi_1" }),
      ]);
      expect(donates()).toHaveLength(1);
      expect(stripe.confirms.map((call) => call.clientSecret)).toEqual([
        SECRET,
        SECRET,
      ]);
    },
  );

  it("keeps a legacy payment unread for a new account with the same email", async () => {
    plantHeld(`login:${DANA}`);
    render(<CheckoutPageClient {...core({ signedInUserId: "new-user" })} />);
    await screen.findByTestId("payment-element");
    expect(configCalls()[0]?.body.key).toBe("earlier-key");
    expect(heldOwner()).toBe(`login:${DANA}`);
    expect(stripe.retrieved).toEqual([]);
  });

  it("a shared held key reaches config after the tab with its secret closes", async () => {
    plantHandedOut(DANA_SCOPE);
    render(<CheckoutPageClient {...core()} />);
    await waitFor(() =>
      expect(configCalls()[0]?.body.key).toBe("another-tab-key"),
    );
  });

  it("rechecks the server after the payment library loads for a held read", async () => {
    plantHeld(`user:${userIdOf(DANA)}`);
    const load = gate();
    stripe.loadGate = load.shut;
    render(<CheckoutPageClient {...core()} />);
    await waitFor(() => expect(stripe.loads.length).toBeGreaterThan(1));
    sessionUser = null;
    load.open();
    await screen.findByText(CHECKOUT_WORDS.lostConnection);
    expect(stripe.retrieved).toEqual([]);
  });

  it("sends the admitted guest Site and alias to config and avoids returning to checkout", async () => {
    withWayBack();
    const page = website();
    render(
      <CheckoutPageClient
        {...page}
        link={{
          ...page.link,
          returnUrl: `https://${WEBSITE}/checkout?amount=25`,
        }}
      />,
    );
    await fillAndGive();
    await screen.findByText(CHECKOUT_WORDS.received);
    expect(configCalls()[0]?.body).toMatchObject({
      sourceSiteId: SITE,
      returnHost: WEBSITE,
    });
    expect(
      screen
        .getByRole("link", { name: `Back to ${WEBSITE}` })
        .getAttribute("href"),
    ).toBe(`https://${WEBSITE}`);
  });

  const DANA_SCOPE = `user:${userIdOf(DANA)}|fund:${FUND}`;

  function plantSending(target: string) {
    const name = `${GIFT_KEY_PREFIX}${"b".repeat(64)}`;
    window.localStorage.setItem(
      name,
      JSON.stringify({
        key: "sending-tab-key",
        at: Date.now(),
        handedOut: false,
        known: false,
        sending: true,
        target,
      }),
    );

    return name;
  }

  const giftEntry = () => {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const name = window.localStorage.key(i);

      if (name?.startsWith(GIFT_KEY_PREFIX)) {
        return z
          .object({ sending: z.boolean().optional() })
          .parse(JSON.parse(window.localStorage.getItem(name) ?? "{}"));
      }
    }

    return null;
  };

  it("PR 3 rule 5: while another tab's intake for this login and designation is in flight, the ready form offers no 'Give as a guest instead'", async () => {
    withWayBack();
    plantSending(DANA_SCOPE);
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await quiet();
    expect(guestLinks()).toEqual([]);
  });

  it("PR 3 rule 5: an open ready form learns of another tab's intake in flight through the storage event and drops 'Give as a guest instead'", async () => {
    withWayBack();
    render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByRole("link", { name: "Give as a guest instead" }),
    ).resolves.toBeTruthy();
    const name = plantSending(DANA_SCOPE);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: name }));
    });
    await waitFor(() => expect(guestLinks()).toEqual([]));
  });

  it("PR 3 rule 5: on an organization's website, while another tab's guest intake for this designation is in flight, 'Give signed in' is withheld", async () => {
    plantSending(`guest|fund:${FUND}`);
    render(<CheckoutPageClient {...website()} />);
    await screen.findByTestId("payment-element");
    await quiet();
    expect(screen.queryByRole("link", { name: "Give signed in" })).toBeNull();
  });

  it("PR 3 rule 5: a 403 no_donor_account while another tab's intake is in flight never says nothing was charged and offers no guest link", async () => {
    plantSending(DANA_SCOPE);
    configAnswer = noAccount;
    render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByText(NO_ACCOUNT_UNCONFIRMED),
    ).resolves.toBeTruthy();
    expect(guestLinks()).toEqual([]);
  });

  it("PR 3 rule 5: this tab marks its intake as in flight just before it sends, and clears the mark once the answer arrives", async () => {
    stripe.outcomes = ["succeed"];
    let release!: () => void;
    donateGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await waitFor(() => expect(donates()).toHaveLength(1));
    expect(giftEntry()?.sending).toBe(true);
    release();
    await screen.findByText("Your gift was received.");
    expect(giftEntry()?.sending ?? false).toBe(false);
  });

  it("PR 3 rule 5: a request that fails in transit leaves the mark, so other tabs stay cautious", async () => {
    donateAnswers = [{ status: 0, body: null }];
    render(<CheckoutPageClient {...core()} />);
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText(/We lost the connection/);
    expect(giftEntry()?.sending).toBe(true);
  });

  it("PR 3 rule 8, control: a marker written in the old form for this login's address still withholds every guest way", async () => {
    plantHandedOut(`login:${DANA}|fund:${FUND}`);
    configAnswer = noAccount;
    render(<CheckoutPageClient {...core()} />);
    await expect(
      screen.findByText(NO_ACCOUNT_UNCONFIRMED),
    ).resolves.toBeTruthy();
    expect(guestLinks()).toEqual([]);
  });

  const heldKey = () => heldPayment().key;

  it("PR 3 rule 4, T-7APznH: while this tab holds this login's payment for this designation, the load's config request carries that payment's key", async () => {
    plantHeld(`user:${userIdOf(DANA)}`);
    render(<CheckoutPageClient {...core()} />);
    await waitFor(() => expect(configCalls()).toHaveLength(1));
    const entry37 = configCalls()[0];
    assert.isDefined(entry37);
    expect(entry37.body).toMatchObject({ key: "earlier-key" });
  });

  it("PR 3 rule 4, T-7APznH: the press's recheck of a held payment carries that payment's key", async () => {
    await lostOnCore();
    const key = heldKey();
    expect(key).toEqual(expect.any(String));
    calls = [];
    fireEvent.click(giveButton());
    await waitFor(() => expect(configCalls()).toHaveLength(1));
    const entry38 = configCalls()[0];
    assert.isDefined(entry38);
    expect(entry38.body).toMatchObject({ key });
  });

  it("PR 3 rule 4: another login's held payment, a held payment for another designation, and a tab that holds none send no key with the config request", async () => {
    for (const plant of [
      () => plantHeld(`user:${userIdOf("other@example.test")}`),
      () => {
        plantHeld(`user:${userIdOf(DANA)}`);

        const stored = heldPayment();

        window.sessionStorage.setItem(
          GIFT_PAYMENT_STORAGE,
          JSON.stringify({
            ...stored,
            target: { kind: "fund", id: "another-fund" },
          }),
        );
      },
      () => undefined,
    ]) {
      cleanup();
      newPage();
      window.sessionStorage.clear();
      calls = [];
      plant();
      render(<CheckoutPageClient {...core()} />);
      await waitFor(() => expect(configCalls()).toHaveLength(1));
      const entry39 = configCalls()[0];
      assert.isDefined(entry39);
      expect(entry39.body).not.toHaveProperty("key");
    }
  });

  const ALIAS = "events.example.test";

  const fromAlias = (returnUrl: string | null) =>
    core({
      link: {
        target: { kind: "fund", id: FUND },
        amountCents: 2500,
        monthly: false,
        coverFees: false,
        sourceSiteId: SITE,
        returnUrl,
      },
    });

  it("PR 3 rule 10, T-7ARWeo: on Core, the config request carries the host of the public return the giver began on, and the way back keeps that return when the server answers that host", async () => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: ALIAS,
      },
    };
    render(<CheckoutPageClient {...fromAlias(`https://${ALIAS}/thanks`)} />);
    await waitFor(() => expect(configCalls()).toHaveLength(1));
    const entry40 = configCalls()[0];
    assert.isDefined(entry40);
    expect(entry40.body).toMatchObject({ returnHost: ALIAS });
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText("Your gift was received.");
    expect(
      screen
        .getByRole("link", { name: `Back to ${ALIAS}` })
        .getAttribute("href"),
    ).toBe(`https://${ALIAS}/thanks`);
  });

  it("PR 3 rule 10: a page on Core with no public return, and a page on an organization's website, send no return host", async () => {
    for (const page of [
      () => fromAlias(null),
      () => fromAlias("not a url"),
      () =>
        props({
          link: {
            target: { kind: "fund", id: FUND },
            amountCents: 2500,
            monthly: false,
            coverFees: false,
            sourceSiteId: SITE,
            returnUrl: `https://${ALIAS}/thanks`,
          },
        }),
    ]) {
      cleanup();
      newPage();
      window.sessionStorage.clear();
      calls = [];
      render(<CheckoutPageClient {...page()} />);
      await waitFor(() => expect(configCalls()).toHaveLength(1));
      const entry41 = configCalls()[0];
      assert.isDefined(entry41);
      expect(entry41.body).not.toHaveProperty("returnHost");
    }
  });
});

describe("AL-2681: signed-in checkout collects legal name only when needsLegalName is true", () => {
  const signedInProps = () =>
    props({
      surface: "donor_account",
      signedInEmail: "dana@example.test",
      signedInUserId: "user-dana",
    });

  it("when needsLegalName is false, shows only Giving as <email> with no name inputs and submits email only", async () => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: null,
        needsLegalName: false,
      },
    };
    render(<CheckoutPageClient {...signedInProps()} />);
    await expect(
      screen.findByText("Giving as dana@example.test"),
    ).resolves.toBeTruthy();
    expect(screen.queryByLabelText("First name")).toBeNull();
    expect(screen.queryByLabelText("Last name")).toBeNull();
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText("Your gift was received.");
    const entry42 = donates()[0];
    assert.isDefined(entry42);
    expect(entry42.body.contact).toEqual({ email: "dana@example.test" });
    expect(stripe.confirms[0]).toMatchObject({
      confirmParams: {
        payment_method_data: {
          billing_details: { email: "dana@example.test" },
        },
      },
    });
  });

  it("when needsLegalName is true, requires non-blank first and last name with accessible validation and focus, then submits legal name in contact and billing_details", async () => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: null,
        needsLegalName: true,
      },
    };
    render(<CheckoutPageClient {...signedInProps()} />);
    await expect(
      screen.findByText("Giving as dana@example.test"),
    ).resolves.toBeTruthy();
    const firstInput = await screen.findByLabelText("First name");
    const lastInput = screen.getByLabelText("Last name");
    expect(firstInput.hasAttribute("required")).toBe(true);
    expect(lastInput.hasAttribute("required")).toBe(true);
    expect(firstInput.getAttribute("autocomplete")).toBe("given-name");
    expect(lastInput.getAttribute("autocomplete")).toBe("family-name");

    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );

    fireEvent.change(firstInput, { target: { value: "   " } });
    fireEvent.change(lastInput, { target: { value: "   " } });
    fireEvent.click(giveButton());
    expect(donates()).toEqual([]);
    expect(stripe.submit).not.toHaveBeenCalled();
    expect(firstInput.getAttribute("aria-invalid")).toBe("true");
    expect(lastInput.getAttribute("aria-invalid")).toBe("true");
    expect(firstInput.getAttribute("aria-describedby")).toBe(
      "checkout-first-name-error",
    );
    expect(lastInput.getAttribute("aria-describedby")).toBe(
      "checkout-last-name-error",
    );
    expect(document.activeElement).toBe(firstInput);

    fireEvent.change(firstInput, { target: { value: "  Ada  " } });
    expect(firstInput.getAttribute("aria-invalid")).toBe("false");
    fireEvent.click(giveButton());
    expect(donates()).toEqual([]);
    expect(document.activeElement).toBe(lastInput);

    fireEvent.change(lastInput, { target: { value: "  Lovelace " } });
    expect(lastInput.getAttribute("aria-invalid")).toBe("false");
    fireEvent.click(giveButton());
    await screen.findByText("Your gift was received.");
    const entry43 = donates()[0];
    assert.isDefined(entry43);
    expect(entry43.body).toMatchObject({
      mode: "signed_in",
      contact: {
        email: "dana@example.test",
        firstName: "Ada",
        lastName: "Lovelace",
      },
    });
    expect(stripe.confirms[0]).toMatchObject({
      confirmParams: {
        payment_method_data: {
          billing_details: {
            email: "dana@example.test",
            name: "Ada Lovelace",
          },
        },
      },
    });
  });

  it("when needsLegalName is true, editing the legal name after a card decline starts the next attempt with a fresh key", async () => {
    configAnswer = {
      status: 200,
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: null,
        needsLegalName: true,
      },
    };
    stripe.outcomes = ["decline", "succeed"];
    donateAnswers = [created(SECRET), created("pi_2_secret_def")];
    const refresh = Promise.withResolvers<() => void>();
    turnstile.onRefresh = refresh.resolve;
    render(<CheckoutPageClient {...signedInProps()} />);
    fireEvent.change(await screen.findByLabelText("First name"), {
      target: { value: "Ada" },
    });
    fireEvent.change(screen.getByLabelText("Last name"), {
      target: { value: "Lovelac" },
    });
    await screen.findByTestId("payment-element");
    await waitFor(() =>
      expect(giveButton()).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(giveButton());
    await screen.findByText(/Your card was declined/);

    fireEvent.change(screen.getByLabelText("Last name"), {
      target: { value: "Lovelace" },
    });
    const deliverChallenge = await refresh.promise;
    await waitFor(() => expect(inert(giveButton())).toBe(false));
    await act(async () => deliverChallenge());
    fireEvent.click(giveButton());

    const read = await firstPaymentRead();
    expect(read).toMatchObject({ key: donates()[1]?.body.key, monthly: false });
    await screen.findByText("Your gift was received.");
    expect(donates()).toHaveLength(2);
    const entry44 = donates()[1];
    assert.isDefined(entry44);
    const entry45 = donates()[0];
    assert.isDefined(entry45);
    expect(entry44.body.key).not.toBe(entry45.body.key);
    const entry46 = donates()[1];
    assert.isDefined(entry46);
    expect(entry46.body.contact).toEqual({
      email: "dana@example.test",
      firstName: "Ada",
      lastName: "Lovelace",
    });
  });
});

describe("AL-813: a stopped monthly gift starts again as a new one", () => {
  const OLD = "44444444-4444-4444-8444-444444444444";
  const NEXT = "55555555-5555-4555-8555-555555555555";
  const WORKER = "66666666-6666-4666-8666-666666666666";
  const EMAIL = "giver@example.test";

  const wells = {
    fundId: FUND,
    amountCents: 4000,
    open: true,
    label: "Clean water",
  };

  const ruth = {
    missionaryId: WORKER,
    amountCents: 3500,
    open: true,
    label: "Ruth Example",
  };

  const running = {
    groupId: NEXT,
    startedFrom: OLD,
    startedOn: "2027-04-22",
    state: "running",
    targets: [FUND],
  };

  const terms = {
    state: "ready",
    groupId: OLD,
    stoppedOn: "2027-04-20",
    currency: "usd",
    coverFees: false,
    wasAnonymous: false,
    hadFinalDate: false,
    restartedAs: [],
    destinations: [wells],
  };

  const answers = (...bodies: object[]) => {
    restartAnswers = bodies.map((body) => ({ status: 200, body }));
  };

  const address = (search: Record<string, string> = {}) =>
    checkoutTargets.readCheckoutLink({
      restart: OLD,
      amount: "999",
      fund_id: OTHER_FUND,
      coverFees: "1",
      sourceSiteId: SITE,
      ...search,
    });

  const page = (
    over: Partial<React.ComponentProps<typeof CheckoutPageClient>> = {},
  ) => (
    <QueryClientProvider client={getQueryClient()}>
      <CheckoutPageClient
        {...props({
          link: address(),
          surface: "donor_account",
          signedInEmail: EMAIL,
          ...over,
        })}
      />
    </QueryClientProvider>
  );

  const open = (over?: Parameters<typeof page>[0]) => render(page(over));

  const submissions = () =>
    calls.filter(({ url }) => url === "/api/donate/recurring");

  const asked = () =>
    calls.filter(({ url }) => url === "/api/checkout/restart");

  async function give(amount = "$40.00") {
    const button = await screen.findByRole("button", {
      name: `Give ${amount} monthly`,
    });

    await screen.findByTestId("payment-element");
    await waitFor(() => expect(inert(button)).toBe(false));
    fireEvent.click(button);
  }

  beforeEach(() => {
    configAnswer.headers = { "X-Asym-Monthly-Start": "2027-04-30" };
    donateAnswers = [
      {
        status: 200,
        body: {
          intakeId: "i-1",
          clientSecret: SECRET,
          connectedAccountId: "acct_1",
          amountCents: 4000,
          anchorDate: "2027-04-30",
        },
      },
    ];
  });

  it("suggests the old gift's own terms, whatever the address says", async () => {
    answers(terms);
    open();

    await expect(
      screen.findByRole("button", { name: "Give $40.00 monthly" }),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Start your monthly gift again" }),
    ).toBeTruthy();
    expect(asked()[0]?.body).toEqual({ groupId: OLD });
    expect(
      screen.getByText(/The one that stopped on Apr 20, 2027 stays stopped/),
    ).toBeTruthy();
    expect(
      screen.getByText(/card, gift day, pause and skipped gifts/),
    ).toBeTruthy();
    expect(screen.getByText(/^By giving monthly/).textContent).toMatch(
      /one charge of \$40\.00 today \(Apr 30, 2027\) and \$40\.00 each month until you cancel\. Your next three gift dates are May 30, 2027, Jun 30, 2027 and Jul 30, 2027/,
    );
    expect(
      calls.find(({ url }) => url === "/api/checkout/config")?.body,
    ).toEqual({ targets: [{ fundId: FUND }], surface: "donor_account" });
    expect(screen.queryByRole("checkbox", { name: "Give monthly" })).toBeNull();
    expect(screen.queryByText(/last gift date/)).toBeNull();
    expect(screen.queryByText(/was anonymous/)).toBeNull();
  });

  it("sends the new gift with the old one's ID, and then leads back to the monthly gifts", async () => {
    answers(terms);
    getQueryClient().setQueryData(["donor", "recurring", "d-1"], []);
    open();
    await give();

    await screen.findByText("Your gift was received.");
    expect(submissions()).toHaveLength(1);
    expect(submissions()[0]?.body).toMatchObject({
      lines: [{ fundId: FUND, amountCents: 4000 }],
      restart: { groupId: OLD, known: [] },
    });
    expect(submissions()[0]?.body).not.toHaveProperty("sourceSiteId");
    expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    expect(
      hrefOf(screen.getByRole("link", { name: "See your monthly gifts" })),
    ).toBe("/donor-dashboard/pledges");
    render(<p>the next screen</p>);
    expect(
      getQueryClient().getQueryState(["donor", "recurring", "d-1"])
        ?.isInvalidated,
    ).toBe(true);
  });

  it("says nothing of ticking the box when the donor's setting has ticked it already", async () => {
    configAnswer.body = {
      publishableKey: "pk_test_1",
      connectedAccountId: "acct_1",
      wayBackHost: null,
      nameStart: "hide",
    };
    answers({ ...terms, wasAnonymous: true });
    open();

    const box = await screen.findByRole("checkbox", {
      name: /anonymously/i,
      description: /your settings hide your name/,
    });

    expect(box.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText(/Your earlier gift was anonymous/)).toBeNull();
    expect(screen.getByText(/your settings hide your name/)).toBeTruthy();
  });

  it("lets the donor change the amount and the fee, and says what was not carried over", async () => {
    answers({
      ...terms,
      coverFees: true,
      wasAnonymous: true,
      hadFinalDate: true,
    });
    open();

    await screen.findByRole("button", { name: /^Give \$41\.50 monthly$/ });

    const shown = () =>
      within(screen.getByRole("list", { name: "Your payment" }))
        .getAllByRole("listitem")
        .map((row) => row.textContent);

    expect(shown()).toEqual([
      "Gift to a fund of this ministry$40.00",
      "Card processing fee$1.50",
      "Total each month$41.50",
    ]);
    expect(
      screen.getByText(
        "Your earlier gift had a last gift date. This one has none and runs until you stop it.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Your earlier gift was anonymous, so this one starts that way. Untick the box to give with your name.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("checkbox", {
        name: /Give anonymously/,
        description: /Your earlier gift was anonymous/,
      }),
    ).toHaveProperty("ariaChecked", "true");

    typeInto(screen.getByLabelText("Amount (USD)"), "12.00");
    fireEvent.click(
      screen.getByRole("checkbox", { name: /card processing fee/ }),
    );
    expect(shown()).toEqual([
      "Gift to a fund of this ministry$12.00",
      "Total each month$12.00",
    ]);
    await give("$12.00");
    await waitFor(() => expect(submissions()).toHaveLength(1));
    expect(submissions()[0]?.body).toMatchObject({
      lines: [{ fundId: FUND, amountCents: 1200 }],
      coverFees: false,
      isAnonymous: true,
    });
  });

  describe("the box to give without a name (AL-2671)", () => {
    const box = () => screen.findByRole("checkbox", { name: /anonymously/i });

    const ticked = async () =>
      (await box()).getAttribute("aria-checked") === "true";

    const setting = (nameStart: string) => {
      configAnswer.body = {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: null,
        nameStart,
      };
    };

    const visit = (path: string) => {
      window.history.replaceState({}, "", path);
      const read = Object.fromEntries(new URL(path, "http://x").searchParams);

      return open({ link: checkoutTargets.readCheckoutLink(read) });
    };

    const here = () => `${window.location.pathname}${window.location.search}`;

    const sent = () => submissions().map(({ body }) => body.isAnonymous);

    const START = `/checkout?restart=${OLD}`;

    beforeEach(() => setting("show"));

    it.each([
      [false, "", "show", false],
      [true, "", "show", true],
      [false, "", "hide", true],
      [false, "&anonymous=1", "show", true],
      [true, "&anonymous=0", "show", true],
      [false, "&anonymous=0", "hide", true],
      [false, "&anonymous=0", "unread", true],
      [false, "&anonymous=0", "show", false],
    ])(
      "with an earlier gift that was anonymous (%s), '%s' in the address and a setting of %s, starts at %s",
      async (wasAnonymous, search, nameStart, start) => {
        setting(nameStart);
        answers({ ...terms, wasAnonymous });
        visit(`${START}${search}`);
        await screen.findByTestId("payment-element");
        await screen.findByRole("checkbox", {
          name: /anonymously/i,
          checked: start,
        });

        expect(here()).toBe(
          `${START}${search === "&anonymous=1" ? search : ""}`,
        );
        await give();
        await waitFor(() => expect(sent()).toEqual([start]));
      },
    );

    const reopen = (view: ReturnType<typeof open>, path: string) => {
      view.unmount();
      newPage();
      getQueryClient().clear();

      return visit(path);
    };

    const signInAgain = async () =>
      new URL(
        hrefOf(await screen.findByRole("link", { name: "Sign in again" })),
        "http://x",
      ).searchParams.get("next") ?? "";

    const SENTENCE = /Your earlier gift was anonymous, so this one starts that/;

    it("keeps the anonymous restart on its open first payment after a reload", async () => {
      onTestFinished(await setupCheckoutSessionSignal());
      answers(terms, {
        ...terms,
        restartedAs: [{ ...running, state: "unconfirmed" }],
      });
      stripe.outcomes = ["processing"];
      paymentAnswers = ["pending"];
      const first = visit(START);
      fireEvent.click(await box());
      await give();
      await screen.findByText(CHECKOUT_WORDS.pending);
      expect(sent()).toEqual([true]);
      expect(here()).toBe(`${START}&anonymous=1`);
      const reads = paymentReads.length;
      reopen(first, here());
      await screen.findByText(CHECKOUT_WORDS.pending);
      await waitFor(() => expect(paymentReads.length).toBeGreaterThan(reads));
      expect(paymentReads[0]?.body).toMatchObject({
        monthly: true,
        key: submissions()[0]?.body.key,
      });
      expect(paymentReads.at(-1)).toEqual(paymentReads[0]);
      expect(here()).toBe(`${START}&anonymous=1`);
      expect(screen.queryByText(CHECKOUT_WORDS.received)).toBeNull();
      expect(sent()).toEqual([true]);
      expect(stripe.confirms).toHaveLength(1);
    });

    it("a tick lasts through a reload and a new sign-in", async () => {
      answers(terms);
      const [accepted] = donateAnswers;
      assert.isDefined(accepted);
      const refused = { status: 401, body: { error: "sign_in_required" } };
      donateAnswers = [refused, refused, accepted];
      const first = visit(START);
      await screen.findByTestId("payment-element");
      fireEvent.click(await box());
      await expect(ticked()).resolves.toBe(true);
      await waitFor(() => expect(here()).toBe(`${START}&anonymous=1`));
      await give();
      await signInAgain();

      const reloaded = reopen(first, here());
      await expect(ticked()).resolves.toBe(true);
      await give();
      const next = await signInAgain();
      expect(next).toBe(`${START}&anonymous=1`);

      reopen(reloaded, next);
      await expect(ticked()).resolves.toBe(true);
      await give();
      await screen.findByText("Your gift was received.");
      expect(sent()).toEqual([true, true, true]);
    });

    it("an untick counts for this page only: a reload and a new sign-in start anonymous again and say so", async () => {
      answers({ ...terms, wasAnonymous: true });
      donateAnswers = [{ status: 401, body: { error: "sign_in_required" } }];
      const first = visit(START);
      await screen.findByTestId("payment-element");
      fireEvent.click(await box());
      await expect(ticked()).resolves.toBe(false);
      await give();
      const next = await signInAgain();
      expect(sent()).toEqual([false]);
      expect(next).toBe(START);
      expect(here()).toBe(START);

      const reloaded = reopen(first, here());
      await expect(ticked()).resolves.toBe(true);
      expect(screen.getByText(SENTENCE)).toBeTruthy();

      reopen(reloaded, next);
      await expect(ticked()).resolves.toBe(true);
      expect(screen.getByText(SENTENCE)).toBeTruthy();
      await give();
      await waitFor(() => expect(sent()).toEqual([false, true]));
    });

    it("an untick takes the 1 out of the address, too", async () => {
      answers(terms);
      visit(`${START}&anonymous=1`);
      await expect(ticked()).resolves.toBe(true);
      fireEvent.click(await box());
      await expect(ticked()).resolves.toBe(false);
      await waitFor(() => expect(here()).toBe(START));
    });

    it("follows a link that says it later, unless the donor has chosen on this page", async () => {
      answers(terms);
      const view = visit(START);
      await expect(ticked()).resolves.toBe(false);
      const link = address({ anonymous: "1" });
      view.rerender(page({ link }));
      await expect(ticked()).resolves.toBe(true);

      fireEvent.click(await box());
      await expect(ticked()).resolves.toBe(false);
      view.rerender(page());
      view.rerender(page({ link }));
      await expect(ticked()).resolves.toBe(false);
    });

    it("takes a box that the earlier gift ticked along to a new sign-in", async () => {
      answers({ ...terms, wasAnonymous: true });
      donateAnswers = [{ status: 401, body: { error: "sign_in_required" } }];
      visit(START);
      await give();
      expect(
        hrefOf(await screen.findByRole("link", { name: "Sign in again" })),
      ).toBe(`/login?next=${encodeURIComponent(`${START}&anonymous=1`)}`);
    });

    it.each([
      ["a tick", false, true],
      ["an untick", true, false],
    ])(
      "keeps %s when another tab was first and the donor starts another gift",
      async (_what, wasAnonymous, wanted) => {
        const own = { ...terms, wasAnonymous };
        answers(own, { ...own, restartedAs: [running] });
        donateAnswers = [
          { status: 409, body: { error: "restart_exists" } },
          ...donateAnswers,
        ];
        visit(START);
        await screen.findByTestId("payment-element");
        fireEvent.click(await box());
        await give();
        fireEvent.click(
          await screen.findByRole("button", {
            name: "Start another monthly gift",
          }),
        );
        await expect(ticked()).resolves.toBe(wanted);
        await give();
        await screen.findByText("Your gift was received.");
        expect(sent()).toEqual([wanted, wanted]);
      },
    );

    it.each([
      ["a tick", false, true, "&anonymous=1"],
      ["an untick", true, false, ""],
    ])(
      "keeps %s for another destination of the same gift",
      async (_what, wasAnonymous, wanted, search) => {
        answers({ ...terms, wasAnonymous, destinations: [wells, ruth] });
        visit(START);
        fireEvent.click(
          await screen.findByRole("button", {
            name: "Start Clean water again",
          }),
        );
        fireEvent.click(await box());
        fireEvent.click(
          await screen.findByRole("button", {
            name: "Choose another destination",
          }),
        );
        expect(here()).toBe(`${START}${search}`);
        fireEvent.click(
          screen.getByRole("button", { name: "Start Ruth Example again" }),
        );
        await expect(ticked()).resolves.toBe(wanted);
      },
    );

    it("forgets that the donor unticked it once that gift is given, so the next one starts anonymous", async () => {
      const both = {
        ...terms,
        wasAnonymous: true,
        destinations: [wells, ruth],
      };

      answers(both, { ...both, restartedAs: [running] });
      visit(START);
      fireEvent.click(
        await screen.findByRole("button", { name: "Start Clean water again" }),
      );
      await screen.findByTestId("payment-element");
      fireEvent.click(await box());
      await give();
      await screen.findByText("Your gift was received.");
      expect(sent()).toEqual([false]);

      fireEvent.click(
        screen.getByRole("button", { name: "Start another destination" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Start Ruth Example again" }),
      );
      await expect(ticked()).resolves.toBe(true);
    });

    it("goes along on every other way to sign in or to the donor's own account", async () => {
      const link = address({ anonymous: "1" });
      const next = `/login?next=${encodeURIComponent(`${START}&anonymous=1`)}`;
      const out = open({ link, signedInEmail: null, signedInUserId: null });
      expect(
        hrefOf(await screen.findByRole("link", { name: /^Sign in/ })),
      ).toBe(next);
      out.unmount();

      restartAnswers = [{ status: 401, body: { error: "sign_in_required" } }];
      const ended = open({ link });
      expect(
        hrefOf(await screen.findByRole("link", { name: /^Sign in/ })),
      ).toBe(next);
      ended.unmount();

      open({
        link,
        surface: "website",
        signedInEmail: null,
        signedInUserId: null,
        accountLinks: false,
        accountOrigin: "https://donor.asymmetric.al",
        siteId: SITE,
        websiteHost: "give.example.org",
      });
      expect(
        hrefOf(await screen.findByRole("link", { name: /Donor Portal/ })),
      ).toBe(`https://donor.asymmetric.al${START}&anonymous=1`);
    });
  });

  it.each([
    ["running", /still running/],
    ["stopping", /A stop for this gift hasn't been confirmed yet/],
    [
      "unresolved",
      /hasn't confirmed that this gift, or one linked to it by a restart, is fully closed/,
    ],
  ])("offers no form while the old gift is %s", async (state, words) => {
    answers({ state, groupId: OLD });
    open();

    await expect(screen.findByText(words)).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    expect(
      screen.getByRole("link", { name: "See your monthly gifts" }),
    ).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it("suggests no amount when nobody can tell which one was in force, and takes the donor's own", async () => {
    answers({ ...terms, destinations: [{ ...wells, amountCents: null }] });
    open();

    const amount = await screen.findByRole("textbox", { name: "Amount (USD)" });
    await screen.findByTestId("payment-element");
    expect(amount).toHaveProperty("value", "");
    expect(amount.getAttribute("aria-invalid")).toBe("false");
    expect(
      document.querySelector(
        `#${amount.getAttribute("aria-describedby") ?? "none"}`,
      )?.textContent,
    ).toBe(
      "We can't tell which amount was in force when this gift stopped. Enter the amount you want to give each month.",
    );
    expect(screen.queryByText(/^By giving monthly/)).toBeNull();
    expect(screen.queryByText(/\$25/)).toBeNull();
    expect(inert(screen.getByRole("button", { name: "Give" }))).toBe(true);

    typeInto(amount, "18");
    await give("$18.00");
    await waitFor(() => expect(submissions()).toHaveLength(1));
    expect(submissions()[0]?.body).toMatchObject({
      lines: [{ fundId: FUND, amountCents: 1800 }],
      restart: { groupId: OLD, known: [] },
    });
  });

  it("says in the list that a destination's amount is not known, and still offers it", async () => {
    answers({
      ...terms,
      destinations: [{ ...wells, amountCents: null }, ruth],
    });
    open();

    await expect(
      screen.findByText(
        "We can't tell which amount was in force when this gift stopped.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.getByText("$35.00 a month")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Start Clean water again" }),
    );
    await expect(
      screen.findByRole("textbox", { name: "Amount (USD)" }),
    ).resolves.toHaveProperty("value", "");
  });

  it("says the same for a gift that is not the donor's and for none", async () => {
    restartAnswers = [{ status: 404, body: { error: "restart_unavailable" } }];
    open();

    await expect(
      screen.findByText(
        "We can't start a gift from this link. Nothing was charged.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
  });

  it("reads again after a failure, with nothing suggested meanwhile", async () => {
    restartAnswers = [
      { status: 503, body: { error: "giving_unavailable" } },
      { status: 200, body: terms },
    ];
    open();

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await expect(
      screen.findByRole("button", { name: "Give $40.00 monthly" }),
    ).resolves.toBeTruthy();
  });

  it("keeps only the old gift's ID when the donor has to sign in", async () => {
    const { unmount } = open({ signedInEmail: null, signedInUserId: null });
    const link = await screen.findByRole("link", { name: /^Sign in/ });
    expect(hrefOf(link)).toBe(
      `/login?next=${encodeURIComponent(`/checkout?restart=${OLD}`)}`,
    );
    expect(calls).toEqual([]);
    unmount();

    restartAnswers = [{ status: 401, body: { error: "sign_in_required" } }];
    open();
    await expect(
      screen.findByRole("link", { name: /^Sign in/ }),
    ).resolves.toBeTruthy();
  });

  it("keeps only the old gift's ID when the sign-in ends on Give, and offers no guest way", async () => {
    answers(terms);
    configAnswer = {
      status: 200,
      headers: { "X-Asym-Monthly-Start": "2027-04-30" },
      body: {
        publishableKey: "pk_test_1",
        connectedAccountId: "acct_1",
        wayBackHost: "give.example.org",
        nameStart: "show",
      },
    };
    donateAnswers = [{ status: 401, body: { error: "sign_in_required" } }];
    open();
    await give();

    expect(
      hrefOf(await screen.findByRole("link", { name: "Sign in again" })),
    ).toBe(`/login?next=${encodeURIComponent(`/checkout?restart=${OLD}`)}`);
    expect(screen.queryByRole("link", { name: /as a guest/ })).toBeNull();
    expect(screen.getByText(CHECKOUT_WORDS.signInRequiredNoGuest)).toBeTruthy();
  });

  it("on an organization's name leads to the donor's own account", async () => {
    open({
      surface: "website",
      signedInEmail: null,
      signedInUserId: null,
      accountLinks: false,
      accountOrigin: "https://donor.asymmetric.al",
      siteId: SITE,
      websiteHost: "give.example.org",
    });

    expect(
      hrefOf(await screen.findByRole("link", { name: /Donor Portal/ })),
    ).toBe(`https://donor.asymmetric.al/checkout?restart=${OLD}`);
    expect(calls).toEqual([]);
  });

  it("names a gift that already runs and asks once more before another one", async () => {
    answers({ ...terms, restartedAs: [running] });
    open();

    await expect(
      screen.findByText(
        /This gift, or one linked to it, was started again on Apr 22, 2027, and that gift is running/,
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    expect(
      hrefOf(screen.getByRole("link", { name: "See the running gift" })),
    ).toBe(`/donor-dashboard/pledges#monthly-gift-${NEXT}`);

    fireEvent.click(
      screen.getByRole("button", { name: "Start another monthly gift" }),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toMatch(
        /^This is a new monthly gift/,
      ),
    );
    await give();
    await screen.findByText("Your gift was received.");
    expect(submissions()[0]?.body).toMatchObject({
      restart: { groupId: OLD, known: [NEXT] },
    });
  });

  const begun = { ...running, state: "unconfirmed" };

  const LOST_ANSWER = { status: 502, body: {} };

  it("asks before a second gift while the first payment of the first one is not known", async () => {
    answers({ ...terms, restartedAs: [begun] });
    open();

    await expect(
      screen.findByText(
        /A new gift was started from this one, or from one linked to it, on Apr 22, 2027, and its first payment isn't confirmed yet/,
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Look at it in your monthly gifts" })
        .getAttribute("href"),
    ).toMatch(new RegExp(`/donor-dashboard/pledges#.*${OLD}$`));

    fireEvent.click(
      screen.getByRole("button", { name: "Start another monthly gift" }),
    );
    await give();
    await screen.findByText("Your gift was received.");
    expect(submissions()[0]?.body).toMatchObject({
      restart: { groupId: OLD, known: [NEXT] },
    });
  });

  it("looks for an open gift where it was started, which can be another gift of the family", async () => {
    answers({
      ...terms,
      restartedAs: [{ ...begun, startedFrom: WORKER }],
    });
    open();

    const link = await screen.findByRole("link", {
      name: "Look at it in your monthly gifts",
    });

    expect(link.getAttribute("href")).toMatch(new RegExp(`#.*${WORKER}$`));
  });

  it("asks on the second device when the first one has begun a gift, and takes no payment", async () => {
    answers(terms, { ...terms, restartedAs: [begun] });
    donateAnswers = [{ status: 409, body: { error: "restart_exists" } }];
    open();
    await give();

    await expect(
      screen.findByText(/A new gift was started from this one/),
    ).resolves.toBeTruthy();
    expect(stripe.confirms).toHaveLength(0);
    expect(submissions()).toHaveLength(1);
  });

  it("sends the same gift again after a lost answer and a reload, although the page knows the gift by then", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    answers(terms);
    donateAnswers = [LOST_ANSWER, ...donateAnswers];
    const first = open();
    await give();
    await waitFor(() => expect(submissions()).toHaveLength(1));
    await waitFor(() => expect(turnstile.resets).toBe(1));
    first.unmount();
    newPage();
    getQueryClient().clear();

    answers({ ...terms, restartedAs: [begun] });
    open();
    await expect(
      screen.findByText(/A new gift was started from this one/),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Start another monthly gift" }),
    ).toBeNull();
    await give();
    await screen.findByText("Your gift was received.");
    expect(submissions()).toHaveLength(2);
    expect(submissions()[1]?.body.key).toBe(submissions()[0]?.body.key);
    expect(submissions()[1]?.body.restart).toEqual({ groupId: OLD, known: [] });
  });

  it("asks when the lost request never began a gift and another device did", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    answers(terms);
    donateAnswers = [
      LOST_ANSWER,
      { status: 409, body: { error: "restart_exists" } },
      ...donateAnswers,
    ];
    const first = open();
    await give();
    await waitFor(() => expect(turnstile.resets).toBe(1));
    first.unmount();
    newPage();
    getQueryClient().clear();

    answers(
      { ...terms, restartedAs: [begun] },
      { ...terms, restartedAs: [begun] },
    );
    open();
    await give();
    fireEvent.click(
      await screen.findByRole("button", { name: "Start another monthly gift" }),
    );
    expect(stripe.confirms).toHaveLength(0);
    await give();
    await screen.findByText("Your gift was received.");
    expect(submissions()).toHaveLength(3);
    expect(submissions()[2]?.body.restart).toEqual({
      groupId: OLD,
      known: [NEXT],
    });
  });

  it.each(["over", "running"])(
    "begins a new gift in another tab once the paid one is %s",
    async (state) => {
      onTestFinished(await setupCheckoutSessionSignal());
      answers(terms);
      const first = open();
      await give();
      await screen.findByText("Your gift was received.");
      first.unmount();
      newPage();
      getQueryClient().clear();
      window.sessionStorage.clear();

      answers({
        ...terms,
        restartedAs: state === "running" ? [running] : [],
      });
      donateAnswers = [
        {
          status: 200,
          body: {
            intakeId: "i-2",
            clientSecret: "pi_2_secret_def",
            connectedAccountId: "acct_1",
            amountCents: 4000,
            anchorDate: "2027-04-30",
          },
        },
      ];
      open();

      if (state === "running") {
        fireEvent.click(
          await screen.findByRole("button", {
            name: "Start another monthly gift",
          }),
        );
      }

      await give();
      await screen.findByText("Your gift was received.");
      expect(submissions()).toHaveLength(2);
      expect(submissions()[1]?.body.key).not.toBe(submissions()[0]?.body.key);
    },
  );

  const second = {
    status: 200,
    body: {
      intakeId: "i-2",
      clientSecret: "pi_2_secret_def",
      connectedAccountId: "acct_1",
      amountCents: 4000,
      anchorDate: "2027-04-30",
    },
  };

  const comeBack = () =>
    fireEvent(
      window,
      Object.assign(new Event("pageshow"), { persisted: true }),
    );

  it("begins a further gift after the browser's Back, and doesn't show the first one's thanks for it", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    answers(terms, { ...terms, restartedAs: [running] });
    donateAnswers = [...donateAnswers, second];
    open();
    await give();
    await screen.findByText("Your gift was received.");

    comeBack();
    await screen.findByText(
      /This gift, or one linked to it, was started again/,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Start another monthly gift" }),
    );
    await expect(
      screen.findByRole("textbox", { name: "Amount (USD)" }),
    ).resolves.toHaveProperty("value", "40.00");
    expect(screen.queryByText("Your gift was received.")).toBeNull();
    expect(submissions()).toHaveLength(1);

    await give();
    await screen.findByText("Your gift was received.");
    expect(submissions()).toHaveLength(2);
    expect(submissions()[1]?.body.key).not.toBe(submissions()[0]?.body.key);
  });

  it("stays with a payment that may still be open after the browser's Back", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    answers(terms, { ...terms, restartedAs: [begun] });
    paymentAnswers = ["pending"];
    stripe.outcomes = ["processing"];
    open();
    await give();
    await screen.findByText(CHECKOUT_WORDS.pending);

    comeBack();
    await waitFor(() => expect(asked()).toHaveLength(2));
    await expect(
      screen.findByText(CHECKOUT_WORDS.pending),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/A new gift was started/)).toBeNull();
  });

  it("keeps the way to a payment that may still be open, whatever the donor chooses after the browser's Back", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    answers(terms, { ...terms, restartedAs: [running] });
    paymentAnswers = ["pending"];
    stripe.outcomes = ["processing"];
    open();
    await give();
    await screen.findByText(CHECKOUT_WORDS.pending);

    comeBack();
    fireEvent.click(
      await screen.findByRole("button", { name: "Start another monthly gift" }),
    );
    await expect(
      screen.findByText(CHECKOUT_WORDS.pending),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Amount (USD)" })).toBeNull();
    expect(submissions()).toHaveLength(1);
  });

  it("leads back to the monthly gifts when monthly giving isn't available", async () => {
    answers(terms);
    configAnswer.headers = {};
    open();

    await expect(
      screen.findByText(
        "Monthly giving isn't available online right now. Nothing was charged.",
      ),
    ).resolves.toBeTruthy();
    expect(
      hrefOf(screen.getByRole("link", { name: "See your monthly gifts" })),
    ).toBe("/donor-dashboard/pledges");
  });

  it("offers no guest gift when the account was refused before the form", async () => {
    answers(terms);
    configAnswer = {
      status: 403,
      body: { error: "no_donor_account", guestGivingHost: "give.example.org" },
    };
    open();

    await expect(
      screen.findByText(CHECKOUT_WORDS.noDonorAccount),
    ).resolves.toBeTruthy();
    expect(
      screen
        .getAllByRole("link")
        .map((link) => [link.textContent, hrefOf(link)]),
    ).toEqual([["See your monthly gifts", "/donor-dashboard/pledges"]]);
  });

  it.each([
    [
      "no_donor_account",
      "Your account isn't a donor account with this ministry, so you can't give to it signed in. Nothing was charged.",
    ],
    [
      "monthly_account_required",
      "You need a linked donor account with this ministry to give monthly. Nothing was charged.",
    ],
    [
      "actor_not_admitted",
      "We couldn't use your sign-in for this gift. Your card wasn't charged.",
    ],
  ])(
    "names no control that a restart doesn't have when Give is refused with %s",
    async (reason, words) => {
      answers(terms);
      donateAnswers = [
        {
          status: 403,
          body: { error: reason, guestGivingHost: "give.example.org" },
        },
      ];
      open();
      await give();

      await expect(screen.findByText(words)).resolves.toBeTruthy();
      expect(
        screen
          .getAllByRole("link")
          .map((link) => [link.textContent, hrefOf(link)]),
      ).toEqual([["See your monthly gifts", "/donor-dashboard/pledges"]]);
      expect(document.body.textContent).not.toMatch(/guest|Turn off/);
    },
  );

  it("leads back to the list of destinations, from the question and from the form", async () => {
    answers({
      ...terms,
      restartedAs: [running],
      destinations: [wells, ruth],
    });
    open();
    fireEvent.click(
      await screen.findByRole("button", { name: "Start Clean water again" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Choose another destination" }),
    );
    expect(document.activeElement?.textContent).toMatch(
      /^Your earlier gift had 2 destinations/,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Start Ruth Example again" }),
    );
    await screen.findByRole("button", { name: "Give $35.00 monthly" });
    fireEvent.click(
      screen.getByRole("button", { name: "Choose another destination" }),
    );
    expect(document.activeElement?.textContent).toMatch(
      /^Your earlier gift had 2 destinations/,
    );
  });

  it("offers no other destination while a payment is unfinished", async () => {
    answers({ ...terms, destinations: [wells, ruth] });
    donateAnswers = [LOST_ANSWER];
    open();
    fireEvent.click(
      await screen.findByRole("button", { name: "Start Clean water again" }),
    );
    await give();
    await screen.findByText(CHECKOUT_WORDS.unconfirmed);
    expect(
      screen.queryByRole("button", { name: "Choose another destination" }),
    ).toBeNull();
  });

  it("tells two running gifts apart for a screen reader", async () => {
    answers({
      ...terms,
      restartedAs: [
        running,
        { ...running, groupId: WORKER, startedOn: "2027-04-25" },
      ],
    });
    open();

    const links = await screen.findAllByRole("link", {
      name: "See the running gift",
    });

    expect(
      links.map(
        (link) =>
          document.querySelector(`#${link.getAttribute("aria-describedby")}`)
            ?.textContent,
      ),
    ).toEqual([
      expect.stringContaining("Apr 22, 2027"),
      expect.stringContaining("Apr 25, 2027"),
    ]);
  });

  it.each([
    [{ status: 503, body: {} }, "We couldn't load your earlier gift."],
    [
      { status: 503, body: { error: "giving_unavailable" } },
      "Giving here is unavailable right now.",
    ],
    [
      { status: 200, body: { state: "stopping", groupId: OLD } },
      "A stop for this gift hasn't been confirmed yet. You can start it again after that.",
    ],
  ])(
    "says that nothing was charged only while this browser sent no gift (%#)",
    async (answer, words) => {
      onTestFinished(await setupCheckoutSessionSignal());
      restartAnswers = [answer, { status: 200, body: terms }, answer];
      const first = open();
      await expect(
        screen.findByText(`${words} Nothing was charged.`),
      ).resolves.toBeTruthy();
      first.unmount();
      newPage();
      getQueryClient().clear();

      const paying = open();
      await give();
      await screen.findByText("Your gift was received.");
      paying.unmount();
      newPage();
      getQueryClient().clear();

      open();
      await expect(screen.findByText(words)).resolves.toBeTruthy();
    },
  );

  it("shows only the amount of a single destination that takes no new gift", async () => {
    answers({ ...terms, destinations: [{ amountCents: 4000, open: false }] });
    open();

    await expect(screen.findByText("$40.00 a month")).resolves.toBeTruthy();
    expect(
      screen.getByText(/Giving here is unavailable right now/),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      hrefOf(screen.getByRole("link", { name: "See your monthly gifts" })),
    ).toBe("/donor-dashboard/pledges");
    expect(calls).toHaveLength(1);
  });

  it("still shows what happened to a payment when the destination has closed since", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    answers(terms);
    const first = open();
    await give();

    const read = await firstPaymentRead();

    expect(submissions()).toHaveLength(1);
    expect(read).toMatchObject({
      key: submissions()[0]?.body.key,
      monthly: true,
    });
    await screen.findByText("Your gift was received.");
    first.unmount();
    newPage();
    getQueryClient().clear();

    answers({ ...terms, destinations: [{ amountCents: 4000, open: false }] });
    open();
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
  });

  it("asks when another tab was first, and takes no payment", async () => {
    answers(terms, { ...terms, restartedAs: [running] });
    donateAnswers = [{ status: 409, body: { error: "restart_exists" } }];
    open();
    await give();

    await expect(
      screen.findByRole("button", { name: "Start another monthly gift" }),
    ).resolves.toBeTruthy();
    expect(document.activeElement?.textContent).toMatch(
      /^This gift, or one linked to it, was started again/,
    );
    expect(stripe.confirms).toHaveLength(0);
    expect(asked()).toHaveLength(2);
  });

  it("asks about the destination that another tab was first with, not about all of them", async () => {
    const both = { ...terms, destinations: [ruth, wells] };
    answers(both, { ...both, restartedAs: [running] });
    donateAnswers = [{ status: 409, body: { error: "restart_exists" } }];
    open();
    fireEvent.click(
      await screen.findByRole("button", { name: "Start Clean water again" }),
    );
    await give();

    await expect(
      screen.findByRole("button", { name: "Start another monthly gift" }),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("listitem", { name: /Ruth/ })).toBeNull();
    expect(screen.queryByText(/one at a time/)).toBeNull();
  });

  it("leads on in the same tab after a gift was received", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    answers(terms, { ...terms, restartedAs: [running] });
    const first = open();
    await give();
    await screen.findByText("Your gift was received.");

    fireEvent.click(
      screen.getByRole("button", { name: "Start another monthly gift" }),
    );
    await expect(
      screen.findByText(/This gift, or one linked to it, was started again/),
    ).resolves.toBeTruthy();
    first.unmount();
    newPage();
    getQueryClient().clear();

    answers(terms);
    donateAnswers = [
      {
        status: 200,
        body: {
          intakeId: "i-2",
          clientSecret: "pi_2_secret_def",
          connectedAccountId: "acct_1",
          amountCents: 4000,
          anchorDate: "2027-04-30",
        },
      },
    ];
    open();
    await give();
    await screen.findByText("Your gift was received.");
    expect(submissions()).toHaveLength(2);
    expect(submissions()[1]?.body.key).not.toBe(submissions()[0]?.body.key);
  });

  it("does not take the thanks for one restart for another one's", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    answers(terms);
    const first = open();
    await give();
    await screen.findByText("Your gift was received.");
    first.unmount();
    newPage();
    getQueryClient().clear();

    answers({ ...terms, groupId: NEXT });
    open({ link: checkoutTargets.readCheckoutLink({ restart: NEXT }) });
    await expect(
      screen.findByRole("button", { name: "Give $40.00 monthly" }),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Your gift was received.")).toBeNull();
  });

  it("reads the gifts again when the donor comes back to the page", async () => {
    answers({ ...terms, restartedAs: [running] }, terms);
    open();
    await screen.findByText(
      /This gift, or one linked to it, was started again/,
    );

    fireEvent(
      window,
      Object.assign(new Event("pageshow"), { persisted: true }),
    );
    await expect(
      screen.findByRole("button", { name: "Give $40.00 monthly" }),
    ).resolves.toBeTruthy();
  });

  it("says why when the old gift changed after the page was read", async () => {
    answers(terms, { state: "unresolved", groupId: OLD });
    donateAnswers = [{ status: 409, body: { error: "restart_not_ready" } }];
    open();
    await give();

    await expect(
      screen.findByText(
        /hasn't confirmed that this gift, or one linked to it by a restart, is fully closed/,
      ),
    ).resolves.toBeTruthy();
    expect(stripe.confirms).toHaveLength(0);
  });

  it("starts several destinations one at a time and drops none", async () => {
    const closed = { amountCents: 1500, open: false };

    answers(
      { ...terms, destinations: [wells, ruth, closed] },
      {
        ...terms,
        restartedAs: [running],
        destinations: [wells, ruth, closed],
      },
    );
    open();

    await expect(
      screen.findByText(/Start them again one at a time/),
    ).resolves.toBeTruthy();
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/Clean water.*\$40\.00 a month/),
      expect.stringMatching(/Ruth Example.*\$35\.00 a month/),
      expect.stringMatching(
        /\$15\.00 a month.*Giving here is unavailable right now/,
      ),
    ]);
    expect(screen.getAllByRole("button")).toHaveLength(2);

    fireEvent.click(
      screen.getByRole("button", { name: "Start Clean water again" }),
    );
    await give();
    await screen.findByText("Your gift was received.");

    fireEvent.click(
      screen.getByRole("button", { name: "Start another destination" }),
    );
    await expect(
      screen.findByText(/Started again on Apr 22, 2027/),
    ).resolves.toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Start Ruth Example again" }),
    );
    await expect(
      screen.findByRole("button", { name: "Give $35.00 monthly" }),
    ).resolves.toBeTruthy();
  });

  it("shows what happened to the payment after a reload, before it asks anything", async () => {
    onTestFinished(await setupCheckoutSessionSignal());
    answers(terms);
    stripe.outcomes = ["lost_after_success"];
    const first = open();
    await give();

    const read = await firstPaymentRead();
    expect(read).toMatchObject({
      key: submissions()[0]?.body.key,
      monthly: true,
    });
    await screen.findByText("Your gift was received.");
    first.unmount();
    newPage();
    getQueryClient().clear();

    answers({ ...terms, restartedAs: [running] });
    open();
    await expect(
      screen.findByText("Your gift was received."),
    ).resolves.toBeTruthy();
    expect(submissions()).toHaveLength(1);
  });

  it("keeps the gifts the donor was shown out of the request's key", async () => {
    const gift = {
      monthly: true,
      lines: [{ fundId: FUND, amountCents: 4000 }],
      coverFees: false,
      isAnonymous: false,
      surface: "donor_account",
      mode: "signed_in" as const,
      contact: { email: EMAIL },
      sourceSiteId: null,
    };

    const plain = await digestGiftInputs(gift);
    const again = { groupId: OLD, known: [] };
    const further = { groupId: OLD, known: [NEXT] };
    const key = await digestGiftInputs({ ...gift, restart: again });

    expect(key).not.toBe(plain);
    await expect(digestGiftInputs({ ...gift, restart: further })).resolves.toBe(
      key,
    );
  });
});

describe("AL-2671: a challenge token that changes while Give is still working", () => {
  const holdCardStep = () => {
    const gate = Promise.withResolvers<SubmitResult>();
    stripe.submit.mockImplementationOnce(async () => await gate.promise);

    return () => gate.resolve({});
  };

  const sentTokens = () => donates().map(({ body }) => body.challengeToken);

  it("sends a fresh token that arrives while the press waits for the card step", async () => {
    const refresh = Promise.withResolvers<() => void>();
    turnstile.onRefresh = refresh.resolve;
    donateAnswers = [
      { status: 409, body: { error: "payment_unconfirmed" } },
      created(),
    ];
    render(<CheckoutPageClient {...props()} />);
    await fillAndGive();
    await alerted();
    const deliverChallenge = await refresh.promise;
    await waitForEnabledGive();

    const finishCardStep = holdCardStep();
    const earlierSteps = stripe.submit.mock.calls.length;
    fireEvent.click(giveButton());
    await waitFor(() =>
      expect(stripe.submit).toHaveBeenCalledTimes(earlierSteps + 1),
    );
    await act(async () => deliverChallenge());
    await act(async () => finishCardStep());

    await waitFor(() => expect(sentTokens()).toEqual(["token-0", "token-1"]));
    expect(donates()[1]?.body.key).toBe(donates()[0]?.body.key);
  });

  it("doesn't send a token that expires while the press waits, and sends the next one once", async () => {
    const challenge = window.turnstile;
    assert.isDefined(challenge);
    const drawn = vi.spyOn(challenge, "render");
    render(<CheckoutPageClient {...props()} />);
    await fill();
    const options = drawn.mock.calls[0]?.[1];

    const finishCardStep = holdCardStep();
    fireEvent.click(giveButton());
    await waitFor(() => expect(stripe.submit).toHaveBeenCalledOnce());
    await act(async () => options?.["expired-callback"]());
    await act(async () => finishCardStep());
    await screen.findByText(CHECKOUT_WORDS.challenge);
    expect(sentTokens()).toEqual([]);

    await act(async () => options?.callback("token-new"));
    await waitForEnabledGive();
    fireEvent.click(giveButton());
    await screen.findByText(CHECKOUT_WORDS.received);
    expect(sentTokens()).toEqual(["token-new"]);
    expect(stripe.confirms).toHaveLength(1);
  });
});
