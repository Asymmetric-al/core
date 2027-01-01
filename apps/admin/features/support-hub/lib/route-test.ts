import type { ReplyDestinations } from "@asym/api/email/reply-destination-answers";

import type { OpenAddressDetails } from "./address-steps";

export type RouteTest = NonNullable<ReplyDestinations["route"]>;

export type TestMailbox = ReplyDestinations["mailboxes"][number];

export interface RouteProof {
  readonly reason: string | null;
  readonly state: string;
}

export type TestView = "passed" | "running" | "start";

export function testView(
  test: RouteTest | null,
  {
    generation,
    hasPassed,
    replaced,
  }: { generation: number; hasPassed: boolean; replaced: string | null },
): TestView {
  const startsNew =
    replaced !== null &&
    (test?.id === replaced || test?.state === "not_written");

  if (startsNew) {
    return "start";
  }

  if (test?.state === "open" && test.generation === generation) {
    return "running";
  }

  return hasPassed ? "passed" : "start";
}

const RAN_OUT = "The last test ran out before everything had arrived.";

const LAST = new Map([
  ["check_expired", RAN_OUT],
  [
    "connection_changed",
    "The receiving connection changed after the last test, so it no longer counts.",
  ],
  [
    "not_used_in_time",
    "The last test passed, but the address wasn’t activated within seven days.",
  ],
  [
    "person_inactive",
    "The person who accepted the last test no longer checks reply addresses here.",
  ],
  [
    "receiving_not_ready",
    "Asym can’t receive mail at this address now, so the last test doesn’t count.",
  ],
  [
    "setup_changed",
    "The address or its inbox changed after the last test, so it no longer counts.",
  ],
]);

const LAST_WHILE_LIVE = new Map([
  ...LAST,
  [
    "not_used_in_time",
    "The last test passed, but nobody used it within seven days.",
  ],
]);

const UNWRITTEN =
  "Asym hasn’t written the last test message yet. Send it again: nothing is sent twice.";

export function lastTestWords(
  test: RouteTest | null,
  route: RouteProof | null,
  isLive: boolean,
): string | null {
  if (test?.state === "not_written") {
    return UNWRITTEN;
  }

  const last = isLive ? LAST_WHILE_LIVE : LAST;

  return (
    last.get(route?.reason ?? "") ??
    (test?.state === "expired" ? RAN_OUT : null)
  );
}

export function proofWords(route: RouteProof | null, isLive: boolean): string {
  if (route === null || route.state === "missing") {
    return "No test has run yet.";
  }

  return route.state === "checking"
    ? "A test is running."
    : (lastTestWords(null, route, isLive) ??
        "The last test doesn’t count any more.");
}

const maskOf = (address: string) =>
  `${address.slice(0, 1)}•••${address.slice(address.indexOf("@"))}`;

export const testMailboxes = (
  mailboxes: readonly TestMailbox[],
  { mailbox: tested, setup }: OpenAddressDetails,
): TestMailbox[] => {
  const provedAt = tested?.provedAt ? Date.parse(tested.provedAt) : null;

  return mailboxes.filter(
    (known) =>
      Date.parse(known.provedAt) !== provedAt ||
      known.mailbox !== maskOf(setup.publicAddress ?? ""),
  );
};

export type PartState = "attention" | "done" | "open";

export interface TestPart {
  readonly key: "arrival" | "reply" | "sending";
  readonly state: PartState;
  readonly title: string;
  readonly at: string | null;
  readonly todo: string | null;
  readonly problem: string | null;
}

export const PART_WORDS: Record<PartState, string> = {
  attention: "Action needed",
  done: "Done",
  open: "Checking",
};

const RESULTS: Record<TestPart["key"], string> = {
  arrival: "Message reached this inbox's receiving route",
  reply: "Reply returned correctly",
  sending: "Sending qualified",
};

const done = (key: TestPart["key"], at: string | null = null): TestPart => ({
  key,
  state: "done",
  title: RESULTS[key],
  at,
  todo: null,
  problem: null,
});

const missing = (
  part: Pick<TestPart, "key" | "problem" | "title" | "todo">,
): TestPart => ({
  ...part,
  at: null,
  state: part.problem === null ? "open" : "attention",
});

function sendingPart({ mail, mailbox, reply }: RouteTest): TestPart {
  return reply.arrivedAt === null
    ? missing({
        key: "sending",
        title:
          mail === "sent"
            ? `A test message went to ${mailbox}`
            : `Asym sends a test message to ${mailbox}`,
        problem:
          mail === "unknown"
            ? "It isn’t clear whether the message left. If it doesn’t arrive within a few minutes, start a new test."
            : null,
        todo: null,
      })
    : done("sending");
}

function replyPart({ mailbox, publicAddress, reply }: RouteTest): TestPart {
  return reply.arrivedAt === null
    ? missing({
        key: "reply",
        title: "Answer the test message",
        problem: reply.problem,
        todo: `Open it in ${mailbox} and answer it in your own words. The answer goes to ${publicAddress}.`,
      })
    : done("reply", reply.arrivedAt);
}

function arrivalPart({
  mailbox,
  newMessage,
  otherSenderAt,
  publicAddress,
}: RouteTest): TestPart {
  if (newMessage.arrivedAt !== null) {
    return done("arrival", newMessage.arrivedAt);
  }

  const wrongSender =
    otherSenderAt === null
      ? null
      : "A message with this subject came from another mailbox, so it doesn’t count.";

  return missing({
    key: "arrival",
    title: "Write a new message",
    problem: newMessage.problem ?? wrongSender,
    todo: `Write it in ${mailbox}, to ${publicAddress}. Use only the text below as its subject.`,
  });
}

const LOST = new Set<string>([
  "connection_changed",
  "expired",
  "setup_changed",
]);

const ARRIVALS = new Set<string>(["new_message_missing", "reply_missing"]);

const hasFailed = ({ mail, reply }: RouteTest) =>
  reply.arrivedAt === null && (mail === "returned" || mail === "not_sent");

export const isLost = (test: RouteTest) =>
  hasFailed(test) || test.unmet.some(({ code }) => LOST.has(code));

export const needsConnection = ({ unmet }: RouteTest) =>
  unmet.some(({ code }) => code === "receiving_not_ready");

export const isWaiting = (test: RouteTest | null) =>
  test?.state === "open" &&
  !isLost(test) &&
  test.unmet.some(({ code }) => ARRIVALS.has(code));

export function testParts(test: RouteTest): TestPart[] {
  const parts = [sendingPart(test), replyPart(test), arrivalPart(test)];

  return isLost(test) ? parts.filter(({ state }) => state === "done") : parts;
}

export const provedParts = ({
  newMessageAt,
  provedAt,
  replyAt,
}: Pick<
  NonNullable<OpenAddressDetails["route"]>,
  "newMessageAt" | "provedAt" | "replyAt"
>): TestPart[] => [
  done("sending"),
  done("reply", provedAt === null ? null : replyAt),
  done("arrival", provedAt === null ? null : newMessageAt),
];

export const spokenPart = ({ problem, state, title }: TestPart) =>
  [`${title}: ${PART_WORDS[state]}.`, problem].filter(Boolean).join(" ");

export const RUNNING = "The test is running";

function situationTitle(test: RouteTest) {
  if (hasFailed(test)) {
    return "The test message didn’t arrive";
  }

  if (isLost(test)) {
    return "This test can’t pass any more";
  }

  return test.unmet.length === 0 ? "Both messages arrived" : RUNNING;
}

export function testSituation(test: RouteTest) {
  const title = situationTitle(test);

  const obstacles = test.unmet
    .filter(({ code }) => !ARRIVALS.has(code))
    .map(({ message }) => message);

  const problems =
    hasFailed(test) && test.reason !== null
      ? [test.reason, ...obstacles]
      : obstacles;

  return {
    title,
    problems,
    spoken: problems.length === 0 ? title : `${title}. ${problems.join(" ")}`,
  };
}
