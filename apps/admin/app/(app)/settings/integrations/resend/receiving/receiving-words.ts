import { receivingImpactSchema } from "@asym/api/email/receiving/answers";
import type {
  ReceivingChange,
  ReceivingChangeAnswer,
  ReceivingCheckAnswer,
  ReceivingDomainAnswer,
  ReceivingKeyAnswer,
  ReceivingImpact,
  ReceivingStatus,
} from "@asym/api/email/receiving/answers";

type AccountOutcome = NonNullable<ReceivingStatus["account"]>["outcome"];

type AddressOutcome = NonNullable<ReceivingStatus["address"]>["outcome"];

type DomainStep = "receiving" | "move" | "records" | "check" | "none";

type Problems<Outcome extends string, Good extends Outcome> = Record<
  Exclude<Outcome, Good>,
  string
>;

export type ReceivingDomain = NonNullable<
  ReceivingStatus["domains"]
>["items"][number];

interface ChangeAct {
  kind: "change";
  revision: number;
  change: ReceivingChange;
  domain?: string;
  impact?: ReceivingImpact;
}

export type ReceivingAct =
  | { kind: "save_key"; revision: number; key: string }
  | { kind: "check"; revision: number }
  | { kind: "check_domain"; domain: string }
  | ChangeAct;

interface ReceivingBadge {
  variant: "success" | "warning" | "secondary";
  text: string;
}

interface DomainWords {
  variant: "success" | "info" | "warning" | "destructive-subtle" | "secondary";
  label: string;
  text: string;
}

export interface ReceivingNotice {
  tone: "info" | "warning";
  title: string;
  text: string;
}

export type ReceivingAsk =
  | { change: "move_domain"; domain: string }
  | { change: "stop_secrets" }
  | { change: "remove" };

export interface ReceivingQuestion {
  act: ChangeAct;
  title: string;
  lines: string[];
  confirm: string;
  confirming: string;
}

const info = (title: string, text: string): ReceivingNotice => ({
  tone: "info",
  title,
  text,
});

const warning = (title: string, text: string): ReceivingNotice => ({
  tone: "warning",
  title,
  text,
});

const NOT_AVAILABLE = info(
  "Not available here yet",
  "This installation can’t receive mail through your own Resend account yet. Shared reply delivery is unchanged.",
);

function switchedOff(status: ReceivingStatus): ReceivingNotice {
  const moved = status.movedDomains;

  const arrivals =
    moved.length > 0
      ? `No mail comes in for ${listed(moved)}. These domains can’t use shared delivery again.`
      : "Mail can’t arrive through your own Resend account. Shared reply delivery is unchanged.";

  let reading = "";

  if (status.state === "paused") {
    reading = " Reading is paused.";
  } else if (status.keyHint && status.reason !== "key_unproved") {
    reading = " Asym can still read mail already stored.";
  } else if (status.waitingMessages > 0) {
    reading = " Waiting mail needs a working receiving key.";
  }

  return warning(
    "Receiving is switched off in this installation",
    arrivals + reading,
  );
}

const OTHER_INSTALLATION = info(
  "Set up in another Asym installation",
  "You can pause, stop or remove receiving here. Make every other change where it was set up.",
);

const CONNECT_FIRST = info(
  "Connect Resend for sending first",
  "Save your sending key above. Receiving uses the same Resend account with a key of its own.",
);

const WEBHOOK_UNCONFIRMED = warning(
  "The webhook couldn’t be checked",
  "Resend didn’t confirm the webhook. Check again in a few minutes before making changes at Resend.",
);

const NOT_CHECKED = info(
  "Check this key",
  "Asym hasn’t confirmed yet that this key belongs to the account you send from.",
);

const SENT_SINCE = info(
  "Your test email is on its way",
  "Check again. Asym looks for it with the receiving key.",
);

const CHECK_ACCOUNT = info(
  "Check again",
  "The sending key was saved again. Check that both keys belong to the same Resend account.",
);

const NOT_TESTED = info(
  "Your key is confirmed",
  "This version of Asym hasn’t been tested with Resend’s mail servers yet, so there is no address to add. You have nothing to do now.",
);

const NO_PUBLIC_ADDRESS = warning(
  "This installation has no public address",
  "Resend can’t reach it. Ask the people who run this installation to set its public address.",
);

const DOMAIN_NOTICES: Record<DomainStep, ReceivingNotice[]> = {
  receiving: [],
  move: [
    info(
      "A domain is ready to move",
      "Its mail still comes in the way it does today. Move it below when you want to receive it through your own Resend account.",
    ),
  ],
  records: [
    info(
      "Add the DNS records below",
      "Enter them at your DNS provider, then check again. It can take a few hours until Resend finds them.",
    ),
  ],
  check: [
    info(
      "Check your domains again",
      "Resend was ready for a domain at the last check. Asym asks once more before its mail comes in this way.",
    ),
  ],
  none: [
    info(
      "No domain receives mail yet",
      "Turn on receiving for a domain at Resend and add its DNS records. Then check again.",
    ),
  ],
};

const ACCOUNT_NOTICES: Record<AccountOutcome, ReceivingNotice> = {
  same: NOT_CHECKED,
  same_key: warning(
    "This is your sending key",
    "Receiving needs a key of its own. Create a second key at Resend with Full access and save it here.",
  ),
  other_account: warning(
    "This key belongs to another Resend account",
    "Asym looked for an email you sent in the last seven days and didn’t find it with this key. Create the key in the account you send from.",
  ),
  account_in_use: warning(
    "Another organization already receives with this Resend account",
    "A Resend account can receive for one organization in Asym. Use an account that only your organization uses.",
  ),
  key_sends_only: warning(
    "This key can only send",
    "Create a key with Full access at Resend and save it here.",
  ),
  key_refused: warning(
    "Resend refused this key",
    "It may have been deleted at Resend. Create a new key with Full access and save it here.",
  ),
  no_recent_message: warning(
    "Send a test email first",
    "Asym recognizes your account by an email that left with your saved sending key in the last seven days. Send a test email above, then check again.",
  ),
  too_early: info(
    "Check again in a minute",
    "Resend doesn’t show your latest email yet.",
  ),
  unavailable: warning(
    "Resend gave no clear answer",
    "Nothing was changed. Check again in a few minutes.",
  ),
};

const ADDRESS_NOTICES: Record<AddressOutcome, ReceivingNotice> = {
  ready: CHECK_ACCOUNT,
  missing: info(
    "Add your address at Resend",
    "Create a webhook there with the address below, then check again.",
  ),
  several: warning(
    "Your address is registered more than once",
    "Keep one webhook with this address at Resend and delete the others. Then check again.",
  ),
  disabled: warning(
    "The webhook is switched off at Resend",
    "Switch it on again there, then check again.",
  ),
  events_missing: warning(
    "Some events are missing",
    "Add them to the webhook at Resend, then check again.",
  ),
  secret_stopped: warning(
    "Change the signing secret at Resend",
    "The one in use was stopped here. Rotate the secret of this webhook at Resend, then check again.",
  ),
};

const listed = (names: readonly string[]): string =>
  new Intl.ListFormat("en").format(names);

export const messages = (count: number): string =>
  count === 1 ? "1 message" : `${count} messages`;

export const waitingCount = (count: number): string =>
  count >= 1000 ? "At least 1,000 messages" : messages(count);

export const hasKey = ({ keyHint, waitingKeyHint }: ReceivingStatus): boolean =>
  keyHint !== null || waitingKeyHint !== null;

export const canSetUp = (status: ReceivingStatus): boolean =>
  status.isOn && status.isConnected && !status.isOtherEnvironment;

export const needsRecords = ({ state }: ReceivingDomain): boolean =>
  state === "pending" || state === "failed";

function domainStep({ domains, movedDomains }: ReceivingStatus): DomainStep {
  const items = domains?.items ?? [];

  const isReceiving = ({ name, state }: ReceivingDomain) =>
    state === "ready" || (state === "unknown" && movedDomains.includes(name));

  const isMovable = ({ state, isOnSharedPath }: ReceivingDomain) =>
    state === "not_moved" && isOnSharedPath;

  if (items.some(isReceiving)) {
    return "receiving";
  }

  if (items.some(isMovable)) {
    return "move";
  }

  if (items.some(needsRecords)) {
    return "records";
  }

  return items.some(({ state }) => state === "not_moved" || state === "unknown")
    ? "check"
    : "none";
}

export const receivesForADomain = (status: ReceivingStatus): boolean =>
  domainStep(status) === "receiving";

function doubtfulDomains({ domains, movedDomains }: ReceivingStatus): string[] {
  if (domains === null) {
    return [];
  }

  return movedDomains.filter((name) => {
    const found = domains.items.find((item) => item.name === name);

    return found ? needsRecords(found) : domains.isComplete;
  });
}

function domainNotices(status: ReceivingStatus): ReceivingNotice[] {
  const doubtful = doubtfulDomains(status);

  if (!status.domains?.isComplete && domainStep(status) === "none") {
    return [];
  }

  return doubtful.length === 0
    ? DOMAIN_NOTICES[domainStep(status)]
    : [
        warning(
          `Mail for ${listed(doubtful)} may not come in`,
          "At the last check Resend wasn’t ready to receive it. Look at the domain and its DNS records there, then check again.",
        ),
      ];
}

export function webhookUnconfirmed({
  signedAddress,
  address,
  domains,
  account,
}: ReceivingStatus): boolean {
  if (!signedAddress) {
    return false;
  }

  const previous = address ? Date.parse(address.checkedAt) : 0;

  return (
    (domains && Date.parse(domains.checkedAt) > previous) ||
    (account?.outcome === "same" && Date.parse(account.checkedAt) > previous)
  );
}

const isTakingMail = (status: ReceivingStatus): boolean => {
  const { address } = status;

  return (
    canSetUp(status) &&
    status.keyHint !== null &&
    !webhookUnconfirmed(status) &&
    (address?.outcome === "ready" ||
      (address?.outcome === "events_missing" &&
        !address.missingEvents.includes("email.received")))
  );
};

function stoppedKey({ movedDomains }: ReceivingStatus): ReceivingNotice {
  const lost =
    movedDomains.length === 0
      ? ""
      : `No mail comes in for ${listed(movedDomains)} meanwhile. `;

  return warning(
    "The receiving key was stopped",
    `${lost}Save a new key, change the signing secret of the webhook at Resend and check again. Then resume.`,
  );
}

const NEEDS_OTHER_KEY: ReadonlySet<AccountOutcome> = new Set([
  "same_key",
  "other_account",
  "account_in_use",
  "key_sends_only",
  "key_refused",
]);

export const needsOtherKey = ({ account }: ReceivingStatus): boolean =>
  account !== null && NEEDS_OTHER_KEY.has(account.outcome);

const hasOpenKey = ({
  account,
  keyHint,
  waitingKeyHint,
}: ReceivingStatus): boolean =>
  keyHint !== null && waitingKeyHint !== null && account?.outcome !== "same";

export const isCheckDue = (status: ReceivingStatus): boolean =>
  !needsOtherKey(status) &&
  (hasOpenKey(status) ||
    (status.state === "unproved" && status.reason !== "source_unqualified"));

function newestKeyNotice({ account, hasRecentMessage }: ReceivingStatus) {
  if (account?.outcome === "no_recent_message" && hasRecentMessage) {
    return SENT_SINCE;
  }

  return account ? ACCOUNT_NOTICES[account.outcome] : NOT_CHECKED;
}

function keyNotice(status: ReceivingStatus): ReceivingNotice {
  const notice = newestKeyNotice(status);

  return hasOpenKey(status)
    ? {
        ...notice,
        text: `${notice.text} This is about the new key that ends in ${status.waitingKeyHint}.`,
      }
    : notice;
}

function addressNotice(status: ReceivingStatus) {
  if (!status.signedAddress) {
    return NO_PUBLIC_ADDRESS;
  }

  return !status.address || webhookUnconfirmed(status)
    ? WEBHOOK_UNCONFIRMED
    : ADDRESS_NOTICES[status.address.outcome];
}

function pausedNotices(status: ReceivingStatus): ReceivingNotice[] {
  if (status.pausedReason === "compromised" && !hasKey(status)) {
    return [stoppedKey(status)];
  }

  const title =
    status.pausedReason === "compromised" && !isTakingMail(status)
      ? "The receiving key was stopped"
      : "Receiving is paused";

  const paused = info(
    title,
    isTakingMail(status)
      ? "Mail can still arrive. Resume to read the messages that are waiting."
      : "Reading is paused. Check the receiving setup before you resume.",
  );

  if (status.account?.outcome !== "same") {
    return [paused, keyNotice(status)];
  }

  if (status.address?.outcome === "ready" && !webhookUnconfirmed(status)) {
    return [paused];
  }

  return [paused, addressNotice(status)];
}

function noticesByReason(status: ReceivingStatus): ReceivingNotice[] {
  switch (status.reason) {
    case "disconnected": {
      return [CONNECT_FIRST];
    }

    case "no_key": {
      return [];
    }

    case "paused": {
      return pausedNotices(status);
    }

    case "key_unproved": {
      return [keyNotice(status)];
    }

    case "account_changed": {
      return status.account &&
        status.account.outcome !== "same" &&
        !hasOpenKey(status)
        ? [keyNotice(status)]
        : [CHECK_ACCOUNT];
    }

    case "source_unqualified": {
      return [NOT_TESTED];
    }

    case "events_missing":
    case "no_signed_address": {
      return [addressNotice(status)];
    }

    case null: {
      if (webhookUnconfirmed(status)) {
        return [WEBHOOK_UNCONFIRMED];
      }

      if (status.account?.outcome === "unavailable" && !hasOpenKey(status)) {
        return [keyNotice(status)];
      }

      return domainNotices(status);
    }

    default: {
      return status.reason satisfies never;
    }
  }
}

function stepNotices(status: ReceivingStatus): ReceivingNotice[] {
  const notices = noticesByReason(status);

  return hasOpenKey(status) &&
    status.reason !== "paused" &&
    status.reason !== "key_unproved"
    ? [keyNotice(status), ...notices]
    : notices;
}

export function noticesOf(status: ReceivingStatus): ReceivingNotice[] {
  if (status.isOtherEnvironment) {
    return [OTHER_INSTALLATION];
  }

  if (!status.isOn) {
    return [
      hasKey(status) ||
      status.movedDomains.length > 0 ||
      status.waitingMessages > 0 ||
      status.state === "paused"
        ? switchedOff(status)
        : NOT_AVAILABLE,
    ];
  }

  const isSilent =
    status.movedDomains.length > 0 &&
    (status.reason === "disconnected" || status.reason === "no_key");

  const silent = warning(
    `No mail comes in for ${listed(status.movedDomains)}`,
    "These domains can’t use shared delivery again. Set up receiving with your own Resend account.",
  );

  return isSilent ? [silent, ...stepNotices(status)] : stepNotices(status);
}

export function badgeOf(status: ReceivingStatus): ReceivingBadge {
  if (status.state === "paused") {
    return { variant: "warning", text: "Paused" };
  }

  if (!hasKey(status)) {
    return { variant: "secondary", text: "Not set up" };
  }

  if (!status.isOn) {
    return { variant: "warning", text: "Switched off" };
  }

  if (webhookUnconfirmed(status)) {
    return { variant: "warning", text: "Webhook not confirmed" };
  }

  if (status.state === "unproved") {
    return { variant: "warning", text: "Setup not finished" };
  }

  if (receivesForADomain(status)) {
    return { variant: "success", text: "Receiving" };
  }

  return doubtfulDomains(status).length > 0
    ? { variant: "warning", text: "Domain not ready" }
    : { variant: "secondary", text: "Ready for a domain" };
}

const DOMAIN_WORDS: Record<
  Extract<ReceivingDomain["state"], "pending" | "failed" | "unqualified">,
  DomainWords
> = {
  pending: {
    variant: "warning",
    label: "Waiting for DNS",
    text: "Resend hasn’t found the DNS records yet. This can take a few hours.",
  },
  failed: {
    variant: "destructive-subtle",
    label: "DNS not correct",
    text: "Resend can’t confirm the DNS records. Compare them with the ones at your DNS provider.",
  },
  unqualified: {
    variant: "secondary",
    label: "Not tested yet",
    text: "Resend is ready, but this version of Asym hasn’t been tested with the mail server of this domain.",
  },
};

const readyAtResend = (text: string): DomainWords => ({
  variant: "info",
  label: "Ready at Resend",
  text,
});

const nextStep = (status: ReceivingStatus): string =>
  status.state === "paused" && isTakingMail(status)
    ? "you resume"
    : "the steps above are finished";

function notMovedWords(
  { isOnSharedPath }: ReceivingDomain,
  status: ReceivingStatus,
): DomainWords {
  const isReady = status.state === "ready" && !webhookUnconfirmed(status);

  if (!isOnSharedPath) {
    return readyAtResend(
      isReady
        ? "Check this domain once more to receive its mail."
        : `Its mail comes in once ${nextStep(status)}.`,
    );
  }

  return isReady
    ? {
        variant: "info",
        label: "Ready to move",
        text: "Resend is ready. Until you move it, mail to this domain comes in the way it does today.",
      }
    : readyAtResend(
        `You can move it once ${nextStep(status)}. Until then its mail comes in the way it does today.`,
      );
}

export function domainWords(
  domain: ReceivingDomain,
  status: ReceivingStatus,
): DomainWords {
  const isTaking = isTakingMail(status);

  switch (domain.state) {
    case "ready": {
      if (webhookUnconfirmed(status)) {
        return readyAtResend("Check the webhook again to confirm delivery.");
      }

      if (isTaking && status.state === "paused") {
        return readyAtResend(
          "Mail arrives and waits until you resume reading.",
        );
      }

      return isTaking
        ? {
            variant: "success",
            label: "Receiving",
            text: "Mail to this domain comes in through your own Resend account.",
          }
        : readyAtResend(`Its mail comes in again once ${nextStep(status)}.`);
    }

    case "unknown": {
      const isReceiving = isTaking && status.movedDomains.includes(domain.name);

      return {
        variant: "secondary",
        label: "Check is old",
        text: `The last check was more than a day ago. ${isReceiving ? "Mail still comes in as before." : "Check this domain again."}`,
      };
    }

    case "not_moved": {
      return notMovedWords(domain, status);
    }

    case "pending":
    case "failed":
    case "unqualified": {
      return DOMAIN_WORDS[domain.state];
    }

    default: {
      return domain.state satisfies never;
    }
  }
}

const CHANGED =
  "Somebody changed receiving meanwhile. Review the details before trying again.";

const ELSEWHERE =
  "Receiving was set up in another Asym installation. Make this change there.";

const OFF = "Receiving is switched off in this installation.";
const MOMENT_AGO = "The last check was a moment ago. Try again in ten seconds.";

export const KEY_PROBLEMS: Problems<ReceivingKeyAnswer["outcome"], "saved"> = {
  same_key:
    "This is your sending key. Create a second key at Resend with Full access.",
  key_stopped:
    "This key was stopped here and can’t be used again. Create a new key at Resend.",
  not_connected: "Connect Resend for sending first.",
  other_environment: ELSEWHERE,
  changed: CHANGED,
  off: OFF,
};

export const CHECK_PROBLEMS: Problems<
  ReceivingCheckAnswer["outcome"],
  "checked"
> = {
  wait: MOMENT_AGO,
  no_key: "Save a receiving key first.",
  other_environment: ELSEWHERE,
  changed: CHANGED,
  off: OFF,
};

export const DOMAIN_PROBLEMS: Problems<
  ReceivingDomainAnswer["outcome"],
  "checked"
> = {
  missing:
    "This Resend account has no domain with this name. Add it there, then check again.",
  not_receiving:
    "Receiving is off for this domain at Resend. Turn it on there, then check again.",
  in_use:
    "This domain already receives mail for another organization in Asym. Use another domain.",
  unavailable:
    "Resend gave no clear answer. The last result stays. Try again in a few minutes.",
  wait: MOMENT_AGO,
  no_key: "Save a receiving key first.",
  key_unproved: "Resend didn’t accept the receiving key. Check again above.",
  other_environment: ELSEWHERE,
  changed: CHANGED,
  off: OFF,
};

const CHANGE_PROBLEMS: Problems<
  ReceivingChangeAnswer["outcome"],
  "done" | "not_needed"
> = {
  not_ready: "Receiving isn’t ready yet. Finish the steps above first.",
  other_environment: ELSEWHERE,
  changed: CHANGED,
  off: OFF,
};

export const changeProblem = (
  change: ReceivingChange,
  outcome: keyof typeof CHANGE_PROBLEMS,
): string =>
  change === "move_domain" && outcome === "not_ready"
    ? "This domain isn’t ready to move right now. Cancel and check it again."
    : CHANGE_PROBLEMS[outcome];

const DONE: Record<ReceivingChange, string> = {
  pause: "Receiving paused",
  resume: "Receiving resumed",
  stop_secrets: "Receiving key stopped",
  cancel_key: "New key dropped",
  move_domain: "Mail moved",
  remove: "Receiving removed",
};

export function doneWords(act: ReceivingAct): string {
  if (act.kind === "change") {
    return DONE[act.change];
  }

  return act.kind === "save_key" ? "Receiving key saved" : "Check finished";
}

export function endOfReceiving({
  movedDomains,
  waitingMessages,
  lookupSince,
}: ReceivingStatus): string[] {
  const lines: string[] = [];

  if (movedDomains.length > 0) {
    lines.push(
      `Mail to ${listed(movedDomains)} no longer comes in. If you set up receiving again with the same Resend account within 30 days, Asym looks for the mail that arrived meanwhile.`,
    );
  }

  if (lookupSince !== null) {
    lines.push("Asym will stop looking for missed mail.");
  }

  if (waitingMessages > 0) {
    lines.push(
      `${waitingCount(waitingMessages)} that still ${waitingMessages === 1 ? "waits" : "wait"} can’t be read any more.`,
    );
  }

  return lines;
}

export const END_OF_UNREAD_RECEIVING = [
  "Asym couldn’t read what is set up under Receiving mail, so it can’t show the details here. If you disconnect, all of it ends:",
  "Asym erases all receiving keys and signing secrets, and stops looking for missed mail.",
  "Mail to domains that only your own Resend account receives no longer comes in, and messages that still wait can’t be read any more.",
];

export function endOfDisconnect(known: ReceivingStatus | "unread"): string[] {
  if (known === "unread") {
    return END_OF_UNREAD_RECEIVING;
  }

  return hasKey(known)
    ? [
        "Asym erases all receiving keys and signing secrets, too.",
        ...endOfReceiving(known),
      ]
    : endOfReceiving(known);
}

export function questionOf(
  ask: ReceivingAsk,
  status: ReceivingStatus,
  reviewed: ReceivingImpact,
): ReceivingQuestion {
  const { revision } = reviewed;
  const { movedDomains, keyHint, waitingKeyHint } = status;
  const hints = [keyHint, waitingKeyHint].filter((hint) => hint !== null);

  const keys =
    hints.length === 0 ? [] : [`Receiving keys ending in ${listed(hints)}.`];

  const impact =
    ask.change === "move_domain"
      ? undefined
      : receivingImpactSchema.parse(reviewed);

  const act = { kind: "change", revision, ...ask, impact } as const;

  switch (ask.change) {
    case "move_domain": {
      return {
        act,
        title: `Move mail for ${ask.domain}?`,
        lines: [
          "From now on Asym takes mail to this domain only from your own Resend account. You can’t move it back.",
        ],
        confirm: "Move mail",
        confirming: "Moving…",
      };
    }

    case "stop_secrets": {
      return {
        act,
        title: "Stop all receiving keys now?",
        lines: [
          "Asym blocks all receiving keys and signing secrets, including replacements and any older ones still in use. They can’t be used here again.",
          ...keys,
          ...(movedDomains.length > 0
            ? [`Mail to ${listed(movedDomains)} will stop coming in.`]
            : []),
          ...(status.waitingMessages > 0
            ? [
                `${waitingCount(status.waitingMessages)} still waiting may become unreadable.`,
              ]
            : []),
          "Revoke the keys at Resend, save a new key, change the webhook signing secret and check again. Then resume. Asym can look back up to 30 days for missed mail.",
        ],
        confirm: "Stop key",
        confirming: "Stopping…",
      };
    }

    case "remove": {
      return {
        act,
        title: "Remove receiving?",
        lines: [
          "Asym erases all receiving keys and signing secrets. Delete the keys and webhook at Resend if you no longer need them.",
          ...keys,
          ...endOfReceiving(status),
        ],
        confirm: "Remove receiving",
        confirming: "Removing…",
      };
    }

    default: {
      return ask satisfies never;
    }
  }
}
