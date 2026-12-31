import { assert } from "vitest";

import {
  createGiftBook,
  forgetPayment,
  rememberedPayment,
  rememberPayment,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";
import {
  GIFT_CENTS,
  TARGET,
  SCOPE,
  feeAt,
  rateWithFee,
  gift,
  newTab,
} from "./checkout-one-payment-world";
import type { Offered, World } from "./checkout-one-payment-world";

type ShownPage = {
  offered: Offered;
  chosen: boolean | null;
  earlier: { coverFees: boolean; feeCents?: number } | null;
  final: string | null;
  busy: boolean;
};

type Press = { number: number; told: ReadonlySet<string> };

type NotSent = Exclude<
  Awaited<ReturnType<ReturnType<typeof createGiftBook>["beginSending"]>>,
  "sent"
>;

export function openPage(at: World, number: number) {
  const tab = newTab(number);
  const shared = at.storage.viewOf(tab);
  const session = at.sessions[number];
  assert.isDefined(session);
  const events = new EventTarget();
  const book = createGiftBook({ locks: at.locks(tab), events });

  const page: ShownPage = {
    offered: at.world.offered,
    chosen: null,
    earlier: null,
    final: null,
    busy: false,
  };

  const noted = async (step: Promise<void>) => {
    try {
      await step;
    } catch (error) {
      at.failures.push(error);
    }
  };

  const covers = () =>
    page.earlier?.coverFees ??
    (page.offered !== null && (page.chosen ?? page.offered.startsTicked));

  const fee = () => {
    if (!covers()) {
      return 0;
    }

    return (
      page.earlier?.feeCents ?? (page.offered ? feeAt(page.offered.rateBps) : 0)
    );
  };

  const showOtherAnswer = (other: NotSent, coverFees: boolean) => {
    if (
      other === "unreadable" ||
      other === "unresolved" ||
      other === "unstorable" ||
      "state" in other
    ) {
      return;
    }

    page.earlier = {
      coverFees: !coverFees,
      feeCents: coverFees ? undefined : feeAt(other.cardRateBps),
    };
  };

  const received = (key: string) => {
    at.told.add(at.paymentUnder(key));
    page.final = key;
  };

  const confirm = async (
    secret: string,
    key: string,
    mayBePaid: boolean,
    press: Press,
  ) => {
    const payment = at.payment(secret);

    if (!book.holds(key)) {
      return;
    }

    if (payment.amountCents !== GIFT_CENTS + fee()) {
      if (!mayBePaid) {
        book.markUnpaid(shared, key);
      }

      const feeCents = payment.amountCents - GIFT_CENTS;
      const paymentRate = covers() ? rateWithFee(feeCents) : undefined;

      if (paymentRate !== undefined) {
        book.replaceCardRate(shared, key, paymentRate);
        page.earlier = { coverFees: true, feeCents };
      }

      book.release(key);

      return;
    }

    const result = await at.confirm(
      payment,
      press.number,
      new Set([...press.told, ...at.givenAgain]),
    );

    if (!tab.open) {
      return;
    }

    if (result === "declined") {
      book.markUnpaid(shared, key);
    } else if (at.payment(secret).status === "succeeded") {
      await book.markKnown(shared, key);
      received(key);
    }
  };

  const give = async (press: Press) => {
    const pressedAt = Date.now();
    const coverFees = covers();
    const inputs = gift(coverFees);

    const other = await book.withOtherFeeAnswer(
      shared,
      session,
      inputs,
      pressedAt,
    );

    if (!tab.open) {
      return;
    }

    if (other !== null) {
      showOtherAnswer(other, coverFees);

      return;
    }

    const claimed = await book.claim(inputs, shared, {
      tab: session,
      target: SCOPE,
      cardRateBps: coverFees ? page.offered?.rateBps : undefined,
      pressedAt,
    });

    if (!tab.open || claimed.state !== "held") {
      return;
    }

    const { key, digest, cardRateBps } = claimed;
    const mayBePaid = book.mayBePaid(shared, key, []);
    const held = rememberedPayment(session);

    if (held?.key !== key && coverFees && feeAt(cardRateBps) !== fee()) {
      book.release(key);
      page.earlier =
        cardRateBps === page.offered?.rateBps
          ? null
          : { coverFees, feeCents: feeAt(cardRateBps) };

      return;
    }

    if (held?.key === key) {
      if (at.payment(held.clientSecret).status === "succeeded") {
        await book.markKnown(shared, key);
        received(key);

        return;
      }

      const reserved = await book.beginSending(shared, key, SCOPE, null);

      if (!tab.open) {
        return;
      }

      if (reserved !== "sent") {
        book.release(key);
        showOtherAnswer(reserved, coverFees);

        return;
      }

      if (!(await book.markHandedOut(shared, key))) {
        forgetPayment(session);
        book.release(key);

        return;
      }

      await confirm(held.clientSecret, key, mayBePaid, press);

      return;
    }

    const wasUnresolved = book.mayHavePayment(shared, key);
    const reserved = await book.beginSending(shared, key, SCOPE, null);

    if (!tab.open) {
      return;
    }

    if (reserved !== "sent") {
      book.release(key);
      showOtherAnswer(reserved, coverFees);

      return;
    }

    const answer = await at.donate({
      key,
      coverFees,
      rateBps: coverFees ? cardRateBps : undefined,
    });

    if (!tab.open) {
      return;
    }

    if (answer.status === 502) {
      book.release(key);

      return;
    }

    if (answer.status === 409) {
      if (!mayBePaid) {
        await book.markAnswered(shared, key);
      }

      if (answer.error === "fee_changed") {
        const { offered } = answer;

        if (offered && book.replaceCardRate(shared, key, offered.rateBps)) {
          book.release(key);
        } else if (offered && book.mayHavePayment(shared, key)) {
          book.release(key);

          return;
        } else {
          await book.forget(shared, key, session);
        }

        page.earlier = null;
        page.offered = offered;
        page.chosen = offered ? true : page.chosen;

        return;
      }

      if (answer.error === "idempotency_key_reused") {
        if (wasUnresolved) {
          book.release(key);

          return;
        }

        page.earlier = null;
        await book.forget(shared, key, session);

        return;
      }

      await book.markKnown(shared, key);
      received(key);

      return;
    }

    if (!(await book.markHandedOut(shared, key))) {
      forgetPayment(session);
      book.release(key);

      return;
    }

    rememberPayment(session, {
      key,
      cardRateBps: coverFees ? cardRateBps : undefined,
      digest,
      clientSecret: answer.secret,
      account: "acct_1",
      publishableKey: "pk_test_1",
      target: TARGET,
      mode: "guest",
    });
    await confirm(answer.secret, key, mayBePaid, press);
  };

  const held = rememberedPayment(session);

  if (held && at.payment(held.clientSecret).status === "succeeded") {
    received(held.key);
    book.markKnown(shared, held.key).catch(() => undefined);
  }

  return {
    tab,
    close: () => {
      events.dispatchEvent(new Event("pagehide"));
      tab.close();
    },
    tick: () => {
      if (!page.busy && page.final === null && page.offered) {
        page.chosen = !covers();
        page.earlier = null;
      }
    },
    press: async () => {
      if (page.busy) {
        return;
      }

      if (page.final !== null) {
        at.givenAgain.add(at.paymentUnder(page.final));
        forgetPayment(session);
        const again = page.final;
        page.final = null;
        page.earlier = null;
        await noted(book.forget(shared, again));

        return;
      }

      page.busy = true;
      at.world.presses += 1;

      await noted(give({ number: at.world.presses, told: new Set(at.told) }));
      page.busy = false;
    },
  };
}
