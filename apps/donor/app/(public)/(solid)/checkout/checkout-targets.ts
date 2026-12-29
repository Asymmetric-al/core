import {
  parseCheckoutAmountCents,
  readCheckoutTarget,
} from "@asym/lib/payments/checkout-designations";
import type {
  CheckoutSearchParams,
  CheckoutTarget,
} from "@asym/lib/payments/checkout-designations";

export type {
  CheckoutSearchParams,
  CheckoutTarget,
} from "@asym/lib/payments/checkout-designations";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Restart = {
  groupId: string;
  known: string[];
  amountUnknown?: boolean;
  hadFinalDate?: boolean;
  wasAnonymous?: boolean;
};

export type CheckoutLink = {
  target: CheckoutTarget | null;
  amountCents: number | null;
  monthly: boolean;
  coverFees: boolean;
  anonymous?: boolean | null;
  sourceSiteId: string | null;
  returnUrl: string | null;
  restart?: Restart;
};

export type CheckoutTerms = {
  target: CheckoutTarget | null;
  amountCents: number | null;
  monthly?: boolean;
  coverFees: boolean;
  anonymous?: boolean | null;
  sourceSiteId: string | null;
  returnUrl?: string | null;
  restart?: Restart;
};

export const giftScope = (
  owner: string | null,
  target: CheckoutTarget | null,
) => (owner && target ? `${owner}|${target.kind}:${target.id}` : null);

const first = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value)?.trim() || null;

const PLAIN_AMOUNT = /^\d{1,8}(\.\d{0,2})?$/;
const GROUPED_AMOUNT = /^[1-9]\d{0,2}(,\d{3}){1,2}(\.\d{0,2})?$/;

export function parseTypedAmount(text: string): number | null {
  const typed = text.trim().replace(/^\$/, "");

  if (!PLAIN_AMOUNT.test(typed) && !GROUPED_AMOUNT.test(typed)) {
    return null;
  }

  const cents = Math.round(Number(typed.replaceAll(",", "")) * 100);

  return cents > 0 && cents < 10_000_000_000 ? cents : null;
}

export function anonymousFlag(
  choice: boolean | null | undefined,
  isRestart: boolean,
): "1" | "0" | null {
  if (choice) {
    return "1";
  }

  return isRestart && choice === false ? "0" : null;
}

export function readCheckoutLink(
  params: CheckoutSearchParams,
  publicReturn: (raw: string | null) => string | null = () => null,
): CheckoutLink {
  const restarted = first(params.restart);
  const flag = first(params.anonymous);
  const anonymous = flag === "1" || null;

  if (restarted && UUID.test(restarted)) {
    return {
      target: null,
      amountCents: null,
      monthly: true,
      coverFees: false,
      anonymous: flag === "0" ? false : anonymous,
      sourceSiteId: null,
      returnUrl: null,
      restart: { groupId: restarted.toLowerCase(), known: [] },
    };
  }

  const target = readCheckoutTarget(params);
  const source = first(params.sourceSiteId);

  return {
    target,
    amountCents: parseCheckoutAmountCents(first(params.amount)),
    monthly: first(params.frequency)?.toLowerCase() === "monthly",
    coverFees: first(params.coverFees) === "1",
    anonymous,
    sourceSiteId: source && UUID.test(source) ? source.toLowerCase() : null,
    returnUrl: publicReturn(first(params.return)),
  };
}

export function checkoutSurface(input: {
  coreName: boolean;
}): "website" | "donor_account" {
  return input.coreName ? "donor_account" : "website";
}

function setGiftTerms(params: URLSearchParams, input: CheckoutTerms) {
  if (input.target) {
    params.set(
      input.target.kind === "fund" ? "fund_id" : "missionary_id",
      input.target.id,
    );
  }

  if (
    input.amountCents !== null &&
    Number.isFinite(input.amountCents) &&
    input.amountCents !== 0
  ) {
    params.set("amount", (input.amountCents / 100).toFixed(2));
  }

  if (input.monthly) {
    params.set("frequency", "monthly");
  }

  params.set("coverFees", input.coverFees ? "1" : "0");

  const flag = anonymousFlag(input.anonymous, false);

  if (flag) {
    params.set("anonymous", flag);
  }
}

export function restartPath(
  groupId: string,
  anonymous: boolean | null | undefined,
): string {
  const params = new URLSearchParams({ restart: groupId });
  const flag = anonymousFlag(anonymous, true);

  if (flag) {
    params.set("anonymous", flag);
  }

  return `/checkout?${params.toString()}`;
}

export function checkoutPath(input: CheckoutTerms): string {
  if (input.restart) {
    return restartPath(input.restart.groupId, input.anonymous);
  }

  const params = new URLSearchParams();
  setGiftTerms(params, input);

  if (input.sourceSiteId) {
    params.set("sourceSiteId", input.sourceSiteId);
  }

  if (input.returnUrl) {
    params.set("return", input.returnUrl);
  }

  return `/checkout?${params.toString()}`;
}

export function giftHandOffHref(input: {
  accountOrigin: string;
  siteId: string;
  target: CheckoutTarget;
  amountCents: number | null;
  monthly: boolean;
  coverFees: boolean;
  anonymous?: boolean;
  returnUrl: string | null;
}): string {
  const params = new URLSearchParams({ site: input.siteId, to: "checkout" });
  setGiftTerms(params, { ...input, sourceSiteId: null });

  if (input.returnUrl) {
    params.set("return", input.returnUrl);
  }

  return `${input.accountOrigin}/auth/hand-off?${params.toString()}`;
}

export function handOffReturn(
  websiteHost: string,
  returnUrl: string | null,
  checkout: string,
): string | null {
  if (/:|\.$/.test(websiteHost)) {
    return null;
  }

  const back = returnUrl && URL.canParse(returnUrl) ? new URL(returnUrl) : null;

  return back && back.host === websiteHost
    ? back.href
    : `https://${websiteHost}${checkout}`;
}

export function wayBackHref(
  wayBackHost: string | null,
  returnUrl: string | null,
): string | null {
  if (!wayBackHost) {
    return null;
  }

  const back = returnUrl && URL.canParse(returnUrl) ? new URL(returnUrl) : null;

  return back &&
    back.host === wayBackHost &&
    !/^\/checkout(?:\/|$)/i.test(back.pathname)
    ? back.href
    : `https://${wayBackHost}`;
}
