import type {
  SupportAddressObstacle,
  SupportAddressSetup,
} from "@asym/api/admin/support-hub/address-setup-answers";
import { SETUP_REFUSALS } from "@asym/api/admin/support-hub/address-setup-words";
import type { ReceivingDomainAnswer } from "@asym/api/email/receiving/answers";

import { domainOf } from "./address-steps";
import { proofWords } from "./route-test";

type Outcome = SupportAddressObstacle["outcome"];

type WordedSetup = Pick<
  SupportAddressSetup,
  "publicAddress" | "receivingAddress" | "stage"
>;

type NextStep =
  | "address"
  | "connection"
  | "cover"
  | "delivery"
  | "domain"
  | "mailbox"
  | "none"
  | "verify"
  | "where";

export interface ObstacleWords {
  readonly title: string;
  readonly text: string;
  readonly next: NextStep;
}

const FULL_ACCESS =
  "To receive mail, Asym needs a second key from your organization’s Resend account. It has to be a key with Full access, because Resend asks for that to read received mail. Asym keeps it apart from the key for sending, and uses it only to receive mail and to test that.";

const STAYS = "Your setup stays saved.";

const CONNECTION = new Map<string, ObstacleWords>([
  [
    "missing",
    {
      title: "Receiving isn’t set up yet",
      text: FULL_ACCESS,
      next: "delivery",
    },
  ],
  [
    "no_key",
    {
      title: "The key for receiving is missing",
      text: FULL_ACCESS,
      next: "delivery",
    },
  ],
  [
    "disconnected",
    {
      title: "The email connection is off",
      text: "Your organization’s Resend account isn’t connected. Connect it first.",
      next: "delivery",
    },
  ],
  [
    "paused",
    {
      title: "Receiving is paused",
      text: "Somebody paused receiving for your organization. Switch it on again first.",
      next: "delivery",
    },
  ],
  [
    "key_unproved",
    {
      title: "The key for receiving isn’t confirmed",
      text: "Resend hasn’t confirmed this key, or it doesn’t accept it any more. Check it first.",
      next: "delivery",
    },
  ],
  [
    "account_changed",
    {
      title: "The Resend account has changed",
      text: "The connection for sending has changed since the key for receiving was checked. Check the key again first.",
      next: "delivery",
    },
  ],
  [
    "source_unqualified",
    {
      title: "Asym can’t receive this mail yet",
      text: `Asym still has to be tested with the servers that bring in the mail. There is nothing you have to do for it. ${STAYS}`,
      next: "none",
    },
  ],
  [
    "events_missing",
    {
      title: "Resend doesn’t report new mail",
      text: "The webhook in your organization’s Resend account has to report received mail. Add the event email.received there, then check the connection again.",
      next: "delivery",
    },
  ],
  [
    "no_signed_address",
    {
      title: "Resend can’t reach Asym yet",
      text: "Your organization’s Resend account needs a webhook with the address that Email delivery shows. Add it there first.",
      next: "delivery",
    },
  ],
]);

const NOT_CONNECTED: ObstacleWords = {
  title: "The email connection isn’t ready",
  text: SETUP_REFUSALS.connection_not_ready,
  next: "delivery",
};

const WORDS: Record<Exclude<Outcome, "connection_not_ready">, ObstacleWords> = {
  incomplete: {
    title: "Something is still missing",
    text: "Fill in the address step first.",
    next: "address",
  },
  too_many: {
    title: "Too many unfinished setups",
    text: SETUP_REFUSALS.too_many,
    next: "none",
  },
  inbox_gone: {
    title: "Choose another inbox",
    text: "The inbox of this setup isn’t there any more.",
    next: "address",
  },
  inbox_has_address: {
    title: "This inbox already has an address",
    text: "Changing the address of an inbox isn’t possible here yet. Choose another inbox, or add a new one.",
    next: "address",
  },
  inbox_in_setup: {
    title: "This inbox is in another setup",
    text: "Finish or cancel that setup first, or choose another inbox.",
    next: "where",
  },
  address_in_setup: {
    title: "Another setup has this address",
    text: "Finish or cancel that setup first, or use another address.",
    next: "where",
  },
  address_in_use: {
    title: "This address is in use",
    text: "An address can belong to one inbox only. Use another address here.",
    next: "where",
  },
  address_forwards: {
    title: "This is a forwarding address",
    text: SETUP_REFUSALS.address_forwards,
    next: "address",
  },
  address_signs_in: {
    title: "Somebody signs in with this address",
    text: SETUP_REFUSALS.address_signs_in,
    next: "address",
  },
  address_unavailable: {
    title: "This address can’t be used here",
    text: "Choose another address.",
    next: "address",
  },
  takes_from: {
    title: "This address goes to another inbox today",
    text: SETUP_REFUSALS.takes_from,
    next: "connection",
  },
  domain_unknown: {
    title: "Connect the domain first",
    text: "Add the domain to your organization’s Resend account and turn on receiving for it there. Then check it here. Use a domain that gets no other mail: its new DNS records take over all of its mail.",
    next: "domain",
  },
  domain_unchecked: {
    title: "Check the domain again",
    text: "The last check is more than a day old. A new one takes a few seconds and sends no mail.",
    next: "domain",
  },
  domain_not_moved: {
    title: "The domain has to be moved first",
    text: "Mail to this domain still takes the old way into Asym. An administrator moves the whole domain in Email delivery.",
    next: "delivery",
  },
  domain_not_ready: {
    title: "Forwarded mail needs its own domain",
    text: "Mail that is forwarded to Asym arrives at a separate part of your domain, such as in.example.org. Add one to your organization’s Resend account, turn on receiving for it there, and add the DNS records that Resend shows. Then check it here. Use a domain that gets no other mail.",
    next: "domain",
  },
  mailbox_unproved: {
    title: "Show that you can read this mailbox",
    text: "This has to be done before the mailbox forwards its mail. After it, you get the forwarding address.",
    next: "mailbox",
  },
  not_available: {
    title: "Not available yet",
    text: `This step isn’t available here yet. ${STAYS}`,
    next: "none",
  },
  not_registered: {
    title: "The connection isn’t finished",
    text: SETUP_REFUSALS.not_registered,
    next: "connection",
  },
  route_unproved: {
    title: "The test isn’t finished",
    text: SETUP_REFUSALS.route_unproved,
    next: "verify",
  },
  test_unused: {
    title: "The new test isn’t in use yet",
    text: "A newer test has passed, but this address still counts on the one that was lost.",
    next: "verify",
  },
  inbox_not_covered: {
    title: "Nobody covers this inbox",
    text: SETUP_REFUSALS.inbox_not_covered,
    next: "cover",
  },
  sender_missing: {
    title: "There is no sender yet",
    text: SETUP_REFUSALS.sender_missing,
    next: "delivery",
  },
};

const connectionWords = (reason: string) =>
  CONNECTION.get(reason) ?? NOT_CONNECTED;

export function obstacleDomain(
  obstacle: SupportAddressObstacle,
  { publicAddress, receivingAddress }: WordedSetup,
): string | null {
  if (obstacle.outcome === "domain_unknown") {
    const arrivesAt = receivingAddress ?? publicAddress;

    return arrivesAt === null ? null : domainOf(arrivesAt);
  }

  return "domain" in obstacle ? (obstacle.domain ?? null) : null;
}

const DOMAIN_TITLES: Partial<Record<Outcome, (domain: string) => string>> = {
  domain_unknown: (domain) => `Connect ${domain} first`,
  domain_unchecked: (domain) => `Check ${domain} again`,
  domain_not_moved: (domain) => `${domain} has to be moved first`,
  domain_not_ready: (domain) => `${domain} isn’t ready to receive mail`,
};

const NAMED_DOMAIN = "New mail for this inbox arrives at this domain.";

const WHILE_LIVE: Partial<Record<Outcome, ObstacleWords>> = {
  domain_unknown: {
    title: "Its domain isn’t connected any more",
    text: "Add the domain to your organization’s Resend account again, and turn on receiving for it there. Then check it here.",
    next: "domain",
  },
  not_available: {
    title: "This address can’t be checked here",
    text: "A part of Asym that it needs isn’t available here right now. There is nothing you can do about it on this page.",
    next: "none",
  },
  not_registered: {
    title: "This address has lost its connection",
    text: "Its setup belongs to an email connection that isn’t there any more. This can’t be put right here yet.",
    next: "none",
  },
};

function liveWords(
  obstacle: SupportAddressObstacle,
  setup: WordedSetup,
): ObstacleWords | undefined {
  if (obstacle.outcome === "route_unproved") {
    return {
      title: "This address has to be tested again",
      text: proofWords(obstacle, true),
      next: "verify",
    };
  }

  const words = WHILE_LIVE[obstacle.outcome];
  const domain = obstacleDomain(obstacle, setup);

  return words && domain !== null
    ? { ...words, title: `${domain} isn’t connected any more` }
    : words;
}

export function obstacleWords(
  obstacle: SupportAddressObstacle,
  setup: WordedSetup,
): ObstacleWords {
  const inUse =
    setup.stage === "active" ? liveWords(obstacle, setup) : undefined;

  if (inUse) {
    return inUse;
  }

  const words =
    obstacle.outcome === "connection_not_ready"
      ? connectionWords(obstacle.reason)
      : WORDS[obstacle.outcome];

  if (obstacle.outcome === "mailbox_unproved" && setup.publicAddress !== null) {
    return { ...words, title: `Show that you can read ${setup.publicAddress}` };
  }

  const domain = obstacleDomain(obstacle, setup);
  const title = DOMAIN_TITLES[obstacle.outcome];

  if (domain === null || title === undefined) {
    return words;
  }

  return {
    ...words,
    title: title(domain),
    text: obstacle.outcome === "domain_not_ready" ? NAMED_DOMAIN : words.text,
  };
}

const KEEPS_MAIL = new Set<Outcome>(["route_unproved", "test_unused"]);

export const stopsMail = ({ outcome }: SupportAddressObstacle) =>
  !KEEPS_MAIL.has(outcome);

export const impactWords = (obstacle: SupportAddressObstacle) =>
  stopsMail(obstacle)
    ? "New mail may not arrive, and replies can’t leave, until this is put right."
    : "New mail still comes in. Replies can’t leave until this is put right.";

type CheckedDomain = Extract<ReceivingDomainAnswer, { outcome: "checked" }>;

type DomainState = CheckedDomain["domain"]["state"];

const NO_ANSWER = "Resend gave no clear answer. Check again.";

const DOMAIN_WORDS: Record<DomainState, string> = {
  ready: "Ready to receive mail.",
  pending:
    "Resend hasn’t found all its DNS records yet. New records can take a while to show, so check again later.",
  failed:
    "Resend couldn’t confirm its DNS records. Compare them with the ones that Resend shows, then check again.",
  not_moved: WORDS.domain_not_moved.text,
  unqualified:
    "Resend is ready, but Asym still has to be tested with this mail server. There is nothing you have to do for it.",
  unknown: NO_ANSWER,
};

export const storedDomainWords = (state: DomainState) =>
  state === "unknown"
    ? "It was ready at the last check. That was more than a day ago."
    : DOMAIN_WORDS[state];

const UNFINISHED = "Finish the email connection in Email delivery first.";

const UNCHECKED: Record<
  Exclude<ReceivingDomainAnswer, CheckedDomain>["outcome"],
  string
> = {
  missing:
    "Your organization’s Resend account doesn’t have this domain. Add it there, then check again.",
  not_receiving:
    "Receiving is off for this domain at Resend. Turn it on there, then check again.",
  in_use: "This domain can’t be used here. Choose another one.",
  unavailable: NO_ANSWER,
  wait: "This domain was checked a moment ago. Wait ten seconds, then check again.",
  no_key: UNFINISHED,
  key_unproved: UNFINISHED,
  other_environment:
    "This email connection belongs to another copy of Asym, so domains can’t be checked here.",
  changed: "Somebody changed the email connection meanwhile. Check again.",
  off: "Checking a domain isn’t available here yet.",
};

export const domainAnswerWords = (answer: ReceivingDomainAnswer) =>
  answer.outcome === "checked"
    ? DOMAIN_WORDS[answer.domain.state]
    : UNCHECKED[answer.outcome];
