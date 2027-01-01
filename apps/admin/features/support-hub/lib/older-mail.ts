import type { OpenReview } from "./address-review";

type OlderMail = OpenReview["olderMail"];

type Amount = Pick<OlderMail, "count" | "more">;

const NUMBER = new Intl.NumberFormat("en-US");

const SOON = "That can take up to half an hour.";

const LATER_ONES =
  "Nobody gets an automatic answer. Messages that come this way later wait for a new decision.";

const amountOf = ({ count, more }: Amount, atLeast = "At least") =>
  more ? `${atLeast} ${NUMBER.format(count)}` : NUMBER.format(count);

export const heldWords = (count: number) =>
  count === 1
    ? `1 message from the time of the setup is on its way into the inbox. ${SOON} It keeps the time when it arrived.`
    : `${NUMBER.format(count)} messages from the time of the setup are on their way into the inbox. ${SOON} They keep the times when they arrived.`;

export function comingWords({ more, onItsWay: count }: OlderMail) {
  const amount = amountOf({ count, more });

  return count === 1
    ? `${amount} older message is on its way into the inbox. ${SOON}`
    : `${amount} older messages are on their way into the inbox. ${SOON}`;
}

export const waitingWords = (mail: Amount) =>
  mail.count === 1
    ? `${amountOf(mail)} older message to this address waits for a decision`
    : `${amountOf(mail)} older messages to this address wait for a decision`;

export function decisionWords(mail: Amount, inbox: string) {
  const amount = amountOf(mail, "at least");

  const uncounted = mail.more
    ? "All of them go in, also those that aren’t counted here. "
    : "";

  return mail.count === 1
    ? {
        action: "Let it in",
        effect: `If you let it in, it shows up in ${inbox} with the time when it arrived. ${LATER_ONES}`,
        origin:
          "Asym couldn’t tell where it belongs when it arrived. It is from",
        question: `Let ${amount} message into ${inbox}?`,
        consequence: `${uncounted}Everyone on staff can read it there. You can’t undo this.`,
      }
    : {
        action: "Let them in",
        effect: `If you let them in, they show up in ${inbox} with the times when they arrived. ${LATER_ONES}`,
        origin:
          "Asym couldn’t tell where they belong when they arrived. The oldest is from",
        question: `Let ${amount} messages into ${inbox}?`,
        consequence: `${uncounted}Everyone on staff can read them there. You can’t undo this.`,
      };
}
