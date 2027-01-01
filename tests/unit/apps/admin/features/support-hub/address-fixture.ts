import {
  supportAddressDeskAnswer,
  supportAddressDetailsAnswer,
  supportAddressReviewAnswer,
  supportAddressSetupAnswer,
} from "@asym/api/admin/support-hub/address-setup-answers";
import type {
  SupportAddressDesk,
  SupportAddressDetails,
  SupportAddressReview,
  SupportAddressSetup,
} from "@asym/api/admin/support-hub/address-setup-answers";
import { supportCoverAnswer } from "@asym/api/admin/support-hub/answers";
import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import { replyDestinationsSchema } from "@asym/api/email/reply-destination-answers";
import type { ReplyDestinations } from "@asym/api/email/reply-destination-answers";

export type OpenDesk = Extract<SupportAddressDesk, { allowed: true }>;

export type OpenDetails = Extract<SupportAddressDetails, { allowed: true }>;

export type OpenReview = Extract<SupportAddressReview, { allowed: true }>;

type Domain = OpenDetails["connection"]["domains"][number];

type Proof = NonNullable<OpenDetails["route"]>;

type MailboxCheck = NonNullable<ReplyDestinations["check"]>;

type TestMailbox = ReplyDestinations["mailboxes"][number];

type RouteTest = NonNullable<ReplyDestinations["route"]>;

export const CHECK_ID = "00000000-0000-4000-8000-00000000c001";
export const MAILBOX_ID = "00000000-0000-4000-8000-00000000d001";
export const TEST_ID = "00000000-0000-4000-8000-00000000e001";
export const SETUP_ID = "00000000-0000-4000-8000-00000000a001";
export const OTHER_SETUP_ID = "00000000-0000-4000-8000-00000000a002";
export const ANA = "00000000-0000-4000-8000-0000000000a1";
export const BO = "00000000-0000-4000-8000-0000000000b2";
export const PUBLIC = "care@church.example";
export const DEDICATED = "care@support.church.example";
export const FORWARDING = "support-1f0c@in.church.example";
export const HOME = "ana@home.example";
export const HIDDEN_HOME = "a•••@home.example";
export const REFERENCE = "TEST-1F0C9A3B";

export function setup(change: Partial<SupportAddressSetup> = {}) {
  const { path = "existing", publicAddress = PUBLIC } = change;

  return supportAddressSetupAnswer.parse({
    id: SETUP_ID,
    revision: 1,
    generation: 1,
    stage: "draft",
    inboxId: "care",
    path,
    publicAddress,
    addresses:
      path === "new"
        ? { existing: null, new: publicAddress }
        : { existing: publicAddress, new: null },
    mailService: "google",
    receivingAddress: null,
    startedBy: { id: ANA, name: "Ana" },
    startedAt: "2026-12-29T09:00:00.000Z",
    changedBy: { id: ANA, name: "Ana" },
    changedAt: "2026-12-29T09:00:00.000Z",
    activatedBy: null,
    activatedAt: null,
    ...change,
  } satisfies SupportAddressSetup);
}

export const capturing = (change: Partial<SupportAddressSetup> = {}) =>
  setup({
    revision: 2,
    generation: 2,
    stage: "capturing",
    receivingAddress: FORWARDING,
    ...change,
  });

export const live = (change: Partial<SupportAddressSetup> = {}) =>
  capturing({
    revision: 3,
    stage: "active",
    activatedBy: { id: ANA, name: "Ana" },
    activatedAt: "2026-12-29T10:00:00.000Z",
    ...change,
  });

export const dedicated = (change: Partial<SupportAddressSetup> = {}) =>
  setup({
    path: "new",
    publicAddress: DEDICATED,
    mailService: null,
    ...change,
  });

export const domain = (change: Partial<Domain> = {}): Domain => ({
  name: "in.church.example",
  state: "ready",
  checkedAt: "2026-12-29T08:55:00.000Z",
  ...change,
});

export const proof = (change: Partial<Proof> = {}): Proof => ({
  state: "missing",
  reason: null,
  newMessageAt: null,
  replyAt: null,
  provedAt: null,
  expiresAt: null,
  ...change,
});

export const proved = (change: Partial<Proof> = {}) =>
  proof({
    state: "proved",
    provedAt: "2026-12-29T09:30:00.000Z",
    expiresAt: "2027-01-05T09:30:00.000Z",
    ...change,
  });

export function details(change: Partial<OpenDetails> = {}): OpenDetails {
  const answer = supportAddressDetailsAnswer.parse({
    allowed: true,
    setup: setup(),
    forwards: true,
    goesTo: null,
    obstacle: { outcome: "mailbox_unproved", state: "missing", reason: null },
    connection: { state: "ready", reason: null, domains: [domain()] },
    mailbox: proof(),
    route: null,
    records: [],
    ...change,
  } satisfies OpenDetails);

  if (!answer.allowed) {
    throw new Error("This fixture is for an administrator.");
  }

  return answer;
}

export function desk(change: Partial<OpenDesk> = {}): OpenDesk {
  const answer = supportAddressDeskAnswer.parse({
    allowed: true,
    canStart: true,
    inboxes: [
      { id: "care", name: "Care", address: null, activeSetupId: null },
      { id: "gifts", name: "Gifts", address: null, activeSetupId: null },
    ],
    setups: [],
    ...change,
  } satisfies OpenDesk);

  if (!answer.allowed) {
    throw new Error("This fixture is for an administrator.");
  }

  return answer;
}

export function review(change: Partial<OpenReview> = {}): OpenReview {
  const answer = supportAddressReviewAnswer.parse({
    allowed: true,
    setup: capturing(),
    unmet: [],
    sender: { email: "hello@mail.church.example", name: "Church Example" },
    cover: [{ id: ANA, name: "Ana" }],
    waiting: { count: 0, oldestAt: null, expiresAt: null },
    olderMail: {
      count: 0,
      onItsWay: 0,
      more: false,
      oldestAt: null,
      until: "2026-12-29T10:00:00.000Z",
    },
    ...change,
  } satisfies OpenReview);

  if (!answer.allowed) {
    throw new Error("This fixture is for an administrator.");
  }

  return answer;
}

export const mailboxCheck = (
  change: Partial<MailboxCheck> = {},
): MailboxCheck => ({
  id: CHECK_ID,
  label: null,
  mailbox: PUBLIC,
  state: "open",
  expiresAt: "2026-12-29T10:15:00.000Z",
  againAt: "2026-12-29T10:01:00.000Z",
  mail: "sent",
  reason: null,
  ...change,
});

export const destinations = (
  change: Partial<ReplyDestinations> = {},
): ReplyDestinations =>
  replyDestinationsSchema.parse({
    enabled: true,
    mailboxes: [],
    check: null,
    route: null,
    ...change,
  } satisfies ReplyDestinations);

export const testMailbox = (
  change: Partial<TestMailbox> = {},
): TestMailbox => ({
  id: MAILBOX_ID,
  label: null,
  mailbox: HIDDEN_HOME,
  provedAt: "2026-12-29T09:40:00.000Z",
  ...change,
});

export const NOTHING_ARRIVED: RouteTest["unmet"] = [
  {
    code: "new_message_missing",
    message: "The new message hasn’t arrived yet.",
  },
  { code: "reply_missing", message: "The reply hasn’t arrived yet." },
];

export const routeTest = (change: Partial<RouteTest> = {}): RouteTest => ({
  id: TEST_ID,
  generation: 2,
  state: "open",
  reference: REFERENCE,
  publicAddress: PUBLIC,
  mailbox: HIDDEN_HOME,
  mailboxLabel: null,
  expiresAt: "2026-12-30T10:00:00.000Z",
  againAt: "2026-12-29T10:01:00.000Z",
  mail: "sent",
  reason: null,
  newMessage: { arrivedAt: null, problem: null },
  reply: { arrivedAt: null, problem: null },
  otherSenderAt: null,
  unmet: NOTHING_ARRIVED,
  acceptedAt: null,
  monitoredBy: null,
  ...change,
});

export const cover = (change: Partial<SupportCover> = {}): SupportCover =>
  supportCoverAnswer.parse({
    inboxes: [
      { id: "care", name: "Care", people: [{ id: ANA, name: "Ana" }] },
      { id: "gifts", name: "Gifts", people: [] },
    ],
    agents: [ANA],
    staff: [
      { id: ANA, name: "Ana", email: "ana@church.example", isAgent: true },
      { id: BO, name: "Bo", email: null, isAgent: false },
    ],
    ...change,
  } satisfies SupportCover);
