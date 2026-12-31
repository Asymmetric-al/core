import { assert } from "vitest";

import { GIFT_KEY_PREFIX } from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";
import type {
  GiftKeyInputs,
  GiftLocks,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";

export const GIFT_CENTS = 10_000;
const LAG_MS = 20;
export const TARGET = { kind: "fund", id: "fund-1" } as const;
export const SCOPE = "guest|fund:fund-1";

const FEE_CENTS = new Map([
  [220, 256],
  [290, 330],
  [500, 558],
]);

const RATE_OF_THE_EARLIER_SERVER = 290;

export type Offered = { startsTicked: boolean; rateBps: number } | null;

export const feeAt = (rateBps: number | undefined) =>
  FEE_CENTS.get(rateBps ?? RATE_OF_THE_EARLIER_SERVER) ?? 0;

export const rateWithFee = (feeCents: number) =>
  [...FEE_CENTS].find(([, cents]) => cents === feeCents)?.[0];

export const gift = (coverFees: boolean): GiftKeyInputs => ({
  lines: [{ fundId: TARGET.id, amountCents: GIFT_CENTS }],
  coverFees,
  isAnonymous: false,
  surface: "website",
  mode: "guest",
  contact: { email: "gail@example.test" },
  sourceSiteId: null,
});

type Tab = {
  number: number;
  open: boolean;
  closed: Promise<void>;
  close: () => void;
};

export function newTab(number: number): Tab {
  const { promise, resolve } = Promise.withResolvers<undefined>();

  const tab: Tab = {
    number,
    open: true,
    closed: promise.then(() => undefined),
    close: () => {
      tab.open = false;
      resolve(undefined);
    },
  };

  return tab;
}

function browserLocks() {
  const held = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();

  const letGo = (name: string) => {
    held.delete(name);
    waiting.get(name)?.shift()?.();
  };

  return (tab: Tab): GiftLocks => ({
    async request(name, { ifAvailable }, onGrant) {
      while (held.has(name)) {
        if (ifAvailable) {
          await onGrant(null);

          return;
        }

        const { promise, resolve } = Promise.withResolvers<undefined>();
        const queue = waiting.get(name) ?? [];
        queue.push(() => resolve(undefined));
        waiting.set(name, queue);
        await promise;
      }

      if (!tab.open) {
        waiting.get(name)?.shift()?.();

        return;
      }

      held.add(name);

      try {
        await Promise.race([onGrant({ name }), tab.closed]);
      } finally {
        letGo(name);
      }
    },
  });
}

function browserStorage() {
  const truth = new Map<string, string>();
  const views = new Map<Tab, Map<string, string>>();
  const refusals = new Map<Tab, number>();

  const change = (tab: Tab, name: string, value: string | null) => {
    if (!tab.open) {
      return;
    }

    const apply = (store: Map<string, string>) => {
      if (value === null) {
        store.delete(name);
      } else {
        store.set(name, value);
      }
    };

    apply(truth);

    for (const [other, view] of views) {
      if (other === tab) {
        apply(view);
      } else {
        setTimeout(() => apply(view), LAG_MS);
      }
    }
  };

  return {
    damage: (index: number) => {
      const names = [...truth.keys()].sort();
      const name = names[index % Math.max(1, names.length)];

      if (name) {
        for (const store of [truth, ...views.values()]) {
          store.set(name, "{");
        }
      }
    },
    refuseRead: (tab: Tab, after: number) => refusals.set(tab, after),
    viewOf: (tab: Tab) => {
      const view = new Map(truth);
      views.set(tab, view);

      return {
        getItem: (name: string) => {
          const left = refusals.get(tab);

          if (left !== undefined && name.startsWith(GIFT_KEY_PREFIX)) {
            refusals.set(tab, left - 1);

            if (left <= 0) {
              refusals.delete(tab);
              throw new DOMException("Refused", "SecurityError");
            }
          }

          return view.get(name) ?? null;
        },
        setItem: (name: string, value: string) => change(tab, name, value),
        removeItem: (name: string) => change(tab, name, null),
        key: (index: number) => [...view.keys()][index] ?? null,
        get length() {
          return view.size;
        },
      };
    },
  };
}

function sessionStorage() {
  const items = new Map<string, string>();

  return {
    getItem: (name: string) => items.get(name) ?? null,
    setItem: (name: string, value: string) => {
      items.set(name, value);
    },
    removeItem: (name: string) => {
      items.delete(name);
    },
  };
}

type Payment = {
  secret: string;
  amountCents: number;
  status: "requires_payment_method" | "succeeded";
};

export type Attempt = {
  press: number;
  told: ReadonlySet<string>;
  payment: Payment;
  state: "on its way" | "paid" | "declined" | "never arrived";
  answer: (result: "paid" | "declined" | "lost") => void;
};

type DonateRequest = { key: string; coverFees: boolean; rateBps?: number };

type DonateAnswer =
  | { status: 200; secret: string; amountCents: number }
  | { status: 409; error: "fee_changed"; offered: Offered }
  | { status: 409; error: "idempotency_key_reused" | "gift_already_completed" }
  | { status: 502 };

export type Sent = {
  request: DonateRequest;
  answered: DonateAnswer | null;
  answer: (answer: DonateAnswer) => void;
};

export function newWorld(first: Offered) {
  const storage = browserStorage();
  const locks = browserLocks();
  const sessions = [sessionStorage(), sessionStorage()];
  const requests: Sent[] = [];
  const attempts: Attempt[] = [];
  const payments = new Map<string, Payment>();
  const told = new Set<string>();
  const givenAgain = new Set<string>();
  const failures: unknown[] = [];

  const gifts = new Map<
    string,
    { coverFees: boolean; feeCents: number; payment: Payment }
  >();

  const world = { offered: first, earlierServer: false, presses: 0 };

  const taken = ({ secret, amountCents }: Payment): DonateAnswer => ({
    status: 200,
    secret,
    amountCents,
  });

  const serve = (request: DonateRequest): DonateAnswer => {
    const { key, coverFees, rateBps } = request;

    const chargedRate = world.earlierServer
      ? RATE_OF_THE_EARLIER_SERVER
      : rateBps;

    const feeCents = coverFees ? feeAt(chargedRate) : 0;
    const known = gifts.get(key);

    if (known) {
      if (known.coverFees !== coverFees || known.feeCents !== feeCents) {
        return { status: 409, error: "idempotency_key_reused" };
      }

      return known.payment.status === "succeeded"
        ? { status: 409, error: "gift_already_completed" }
        : taken(known.payment);
    }

    if (
      coverFees &&
      !world.earlierServer &&
      world.offered?.rateBps !== rateBps
    ) {
      return { status: 409, error: "fee_changed", offered: world.offered };
    }

    const payment: Payment = {
      secret: `pi_${gifts.size + 1}`,
      amountCents: GIFT_CENTS + feeCents,
      status: "requires_payment_method",
    };

    gifts.set(key, { coverFees, feeCents, payment });
    payments.set(payment.secret, payment);

    return taken(payment);
  };

  return {
    world,
    storage,
    locks,
    sessions,
    told,
    givenAgain,
    failures,
    attempts,
    requests,
    payment: (secret: string) => {
      const payment = payments.get(secret);
      assert.isDefined(payment);

      return payment;
    },
    paymentUnder: (key: string) => gifts.get(key)?.payment.secret ?? "none",
    donate: (request: DonateRequest) => {
      const { promise, resolve } = Promise.withResolvers<DonateAnswer>();
      requests.push({ request, answered: null, answer: resolve });

      return promise;
    },
    arrive: (sent: Sent) => {
      sent.answered ??= serve(sent.request);
    },
    confirm: (payment: Payment, press: number, heard: ReadonlySet<string>) => {
      const { promise, resolve } = Promise.withResolvers<
        "paid" | "declined" | "lost"
      >();

      attempts.push({
        press,
        told: heard,
        payment,
        state: "on its way",
        answer: resolve,
      });

      return promise;
    },
    land: (attempt: Attempt, result: "paid" | "declined") => {
      if (attempt.state !== "on its way") {
        return;
      }

      for (const before of attempts.slice(0, attempts.indexOf(attempt))) {
        if (
          before.payment === attempt.payment &&
          before.state === "on its way"
        ) {
          before.state = "never arrived";
        }
      }

      if (attempt.payment.status === "succeeded") {
        attempt.state = "never arrived";

        return;
      }

      attempt.state = result;

      if (result === "paid") {
        attempt.payment.status = "succeeded";
      }
    },
  };
}

export type World = ReturnType<typeof newWorld>;
