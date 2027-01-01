import type { SupportMailService } from "@asym/api/admin/support-hub/address-setup-answers";

import { obstacleWords } from "./address-obstacles";
import { domainOf } from "./address-steps";
import type { OpenAddressDetails } from "./address-steps";

type DnsRecord = OpenAddressDetails["records"][number];

interface ForwardingSteps {
  readonly steps: readonly string[];
  readonly notes: readonly string[];
}

interface Place {
  readonly code: string;
  readonly target: string;
}

const ON_THE_PAGE: Place = {
  code: "It shows below as soon as it arrives.",
  target: "the address above",
};

const inTheText = (target: string): Place => ({
  code: "Administrators of your organization see it on the setup page in Asym.",
  target,
});

const FORWARDING: Record<
  SupportMailService,
  (address: string, place: Place) => ForwardingSteps
> = {
  google: (address, { code, target }) => ({
    steps: [
      `Open Gmail on a computer and sign in as ${address}.`,
      "Open Settings > See all settings, then the tab Forwarding and POP/IMAP.",
      `Choose Add a forwarding address and enter ${target}. Then choose Next, Proceed and OK.`,
      `Google usually sends a code to that address first. ${code} Enter it in the Gmail settings and choose Verify.`,
      "Load the Gmail settings again. Then select Forward a copy of incoming mail to, choose the address, and keep Gmail’s copy in the Inbox.",
      "Choose Save Changes at the bottom of the page.",
    ],
    notes: [
      `If Add a forwarding address is missing, your Google Workspace administrator can allow it for the organizational unit of ${address}: Apps > Google Workspace > Gmail > End User Access > Automatic forwarding.`,
      "Gmail doesn’t forward messages that it treats as spam.",
    ],
  }),
  microsoft: (address, { target }) => ({
    steps: [
      "Sign in to the Microsoft 365 admin center as an Exchange administrator.",
      `Open Users > Active users, choose the user of ${address}, then the Mail tab.`,
      "Choose Manage email forwarding, then Forward all emails sent to this mailbox.",
      `As the forwarding address, enter ${target}. Keep a copy of the forwarded emails.`,
      "Choose Save changes.",
    ],
    notes: [
      "For a shared mailbox, open Teams & groups > Shared mailboxes instead, and edit its email forwarding there.",
      "Microsoft 365 often blocks forwarding to addresses outside the organization (error 5.7.520). An administrator can allow it for this mailbox only, with an outbound spam policy of its own. Leave the rule for everybody else as it is. If that isn’t possible, use a new address instead.",
    ],
  }),
  other: (address, { target }) => ({
    steps: [
      `Open the settings of ${address} in your mail service, or ask the person who manages it.`,
      `Find the setting for forwarding. Forward every new message to ${target}.`,
      "Keep a copy in the mailbox, if your mail service offers that.",
    ],
    notes: [
      "If your mail service wants to confirm the address with a message first, you can’t go on this way: nobody can read that message in Asym. Use a new address instead.",
    ],
  }),
};

export const forwardingSteps = (
  service: SupportMailService | null,
  address: string,
  place = ON_THE_PAGE,
) => FORWARDING[service ?? "other"](address, place);

export const FORWARDING_LIMITS =
  "Older mail isn’t copied, and answers that somebody writes in the old mailbox don’t show in Support.";

export const recordsIntro = (domain: string) =>
  `Add these records where the DNS of ${domain} is managed. They concern only ${domain}. Leave all other records as they are, above all the MX records of your main domain.`;

export const NO_RECORDS =
  "Resend has named no records yet. Check the domain, then they show here.";

const numbered = (steps: readonly string[]) =>
  steps.map((step, index) => `${index + 1}. ${step}`).join("\n");

const writtenRecord = ({ type, name, value, priority }: DnsRecord) =>
  [
    `Type: ${type}`,
    `Name: ${name}`,
    `Value: ${value}`,
    ...(priority === null ? [] : [`Priority: ${priority}`]),
  ].join("\n");

function outsideWork(details: OpenAddressDetails): string[] {
  const { forwards, obstacle, records, setup } = details;
  const address = setup.publicAddress ?? "";

  if (setup.receivingAddress === null) {
    if (obstacle === null) {
      return ["The next step is in Asym."];
    }

    const { text, title } = obstacleWords(obstacle, setup);

    return [title, text];
  }

  if (setup.path === "new") {
    return [
      recordsIntro(domainOf(address)),
      ...(records.length > 0 ? records.map(writtenRecord) : [NO_RECORDS]),
    ];
  }

  if (forwards === false) {
    return ["Nothing has to change in the mail service."];
  }

  const { notes, steps } = forwardingSteps(
    setup.mailService,
    address,
    inTheText(setup.receivingAddress),
  );

  return [
    `Forward new mail for ${address} to ${setup.receivingAddress}.`,
    numbered(steps),
    notes.map((note) => `- ${note}`).join("\n"),
  ];
}

export const setupInstructions = (details: OpenAddressDetails, link: string) =>
  [
    `Email setup for ${details.setup.publicAddress ?? "a Support inbox"}`,
    ...outsideWork(details),
    `To go on, or to test the result, open this page in Asym:\n${link}`,
    "Only administrators of your organization can open it. This text holds no password and gives nobody new rights.",
  ].join("\n\n");
